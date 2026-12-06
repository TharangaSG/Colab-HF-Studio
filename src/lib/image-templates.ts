import { JSON_SENTINEL } from "@/lib/python-templates";
import type { ImageEngine, ImageGenConfig, QuantizationMode } from "@/types/colab";

export function buildSetupImageDepsCode(engine: ImageEngine): string {
  if (engine === "sdcpp-qwen-image") {
    return `
import importlib, json, os, subprocess, sys

missing = []
for mod, pkg in [
    ("huggingface_hub", "huggingface_hub>=0.26.0"),
    ("hf_transfer", "hf_transfer"),
    ("PIL", "pillow"),
]:
    try:
        importlib.import_module(mod)
    except Exception:
        missing.append(pkg)

if missing:
    subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", "-U", *missing])
    importlib.invalidate_caches()

import torch
os.makedirs("/content/sdcpp", exist_ok=True)
print("${JSON_SENTINEL}" + json.dumps({
    "ok": True,
    "engine": "sdcpp-qwen-image",
    "installed": missing,
    "cuda_available": bool(torch.cuda.is_available()),
    "gpu_name": torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU",
}))
`.trim();
  }

  // diffusers engine (FLUX.1-dev, Chroma1-HD, Pony V6 XL, Realistic Vision V5.1/V6, custom HF models)
  return `
import importlib, importlib.metadata, json, subprocess, sys

def version_tuple(v):
    nums = []
    for part in v.split("."):
        digits = "".join(ch for ch in part if ch.isdigit())
        nums.append(int(digits) if digits else 0)
    return tuple(nums[:3])

REQUIRED = {
    "torchvision": ("torchvision", (0, 0, 0)),
    "diffusers": ("diffusers>=0.34.0", (0, 34, 0)),
    "transformers": ("transformers>=4.51.0", (4, 51, 0)),
    "accelerate": ("accelerate>=0.34.0", (0, 34, 0)),
    "bitsandbytes": ("bitsandbytes>=0.44.0", (0, 44, 0)),
    "safetensors": ("safetensors", (0, 0, 0)),
    "sentencepiece": ("sentencepiece", (0, 0, 0)),
    "google.protobuf": ("protobuf", (0, 0, 0)),
    "PIL": ("pillow", (0, 0, 0)),
    "huggingface_hub": ("huggingface_hub>=0.26.0", (0, 26, 0)),
    "hf_transfer": ("hf_transfer", (0, 0, 0)),
}

missing_or_old = []
for mod, (pkg, min_ver) in REQUIRED.items():
    try:
        importlib.import_module(mod)
        if min_ver != (0, 0, 0):
            dist_name = mod.split(".")[0]
            cur = version_tuple(importlib.metadata.version(dist_name))
            if cur < min_ver:
                missing_or_old.append(pkg)
    except Exception:
        missing_or_old.append(pkg)

installed = []
if missing_or_old:
    subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", "-U", *missing_or_old])
    installed = missing_or_old
    importlib.invalidate_caches()
    # Evict cached transformers/diffusers DummyObject stubs if torchvision or diffusers was newly installed
    if any(p.startswith(("torchvision", "diffusers", "transformers")) for p in missing_or_old):
        for mod_name in list(sys.modules.keys()):
            if mod_name in ("transformers", "diffusers") or mod_name.startswith(("transformers.", "diffusers.")):
                sys.modules.pop(mod_name, None)

# Ensure ChromaPipeline, ZImagePipeline, and QwenImageEditPlusPipeline are available
try:
    import diffusers
    if (
        not hasattr(diffusers, "ChromaPipeline")
        or not hasattr(diffusers, "ZImagePipeline")
        or not hasattr(diffusers, "QwenImageEditPlusPipeline")
    ):
        subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", "-U", "git+https://github.com/huggingface/diffusers.git"])
        importlib.reload(diffusers)
        installed.append("diffusers@git")
except Exception:
    pass

import torch, diffusers
print("${JSON_SENTINEL}" + json.dumps({
    "ok": True,
    "engine": "diffusers",
    "installed": installed,
    "diffusers_version": diffusers.__version__,
    "has_chroma": hasattr(diffusers, "ChromaPipeline"),
    "cuda_available": bool(torch.cuda.is_available()),
    "gpu_name": torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU",
}))
`.trim();
}

export function buildStartLoadImageModelCode(params: {
  modelId: string;
  engine: ImageEngine;
  quantization: QuantizationMode;
  hfToken?: string;
}): string {
  const safePayload = JSON.stringify({
    model_id: params.modelId,
    engine: params.engine,
    quantization: params.quantization,
    hf_token: params.hfToken ?? "",
  });

  return `
import gc, json, os, stat, threading, time, traceback
import torch

cfg = json.loads(${JSON.stringify(safePayload)})
model_id = cfg["model_id"]
engine = cfg["engine"]
quantization = cfg["quantization"]
hf_token = cfg["hf_token"] or os.environ.get("HF_TOKEN") or None

existing_job = globals().get("_STUDIO_LOAD_JOB")
if existing_job and existing_job.get("status") in ("downloading", "loading"):
    print("${JSON_SENTINEL}" + json.dumps({
        "ok": True,
        "alreadyRunning": True,
        "modelId": existing_job.get("modelId"),
        "status": existing_job.get("status"),
    }))
else:
    job = {
        "status": "downloading",
        "stage": f"Preparing to load image model {model_id}...",
        "modelId": model_id,
        "modelKind": "image",
        "quantization": quantization,
        "startedAt": time.time(),
        "loadSeconds": None,
        "error": None,
    }
    globals()["_STUDIO_LOAD_JOB"] = job

    def _clear_all_models():
        for key_name in ("_STUDIO_STATE", "_STUDIO_IMAGE_STATE"):
            if key_name in globals():
                prev = globals()[key_name]
                if isinstance(prev, dict):
                    for k in list(prev.keys()):
                        prev[k] = None
                globals()[key_name] = {}
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
            torch.cuda.ipc_collect()

    def _worker():
        try:
            import importlib.util
            if importlib.util.find_spec("hf_transfer") is not None:
                os.environ["HF_HUB_ENABLE_HF_TRANSFER"] = "1"
            os.environ["PYTORCH_CUDA_ALLOC_CONF"] = "expandable_segments:True"

            _clear_all_models()
            t0 = time.perf_counter()

            if hf_token:
                from huggingface_hub import login
                login(token=hf_token, add_to_git_credential=False)

            if engine == "sdcpp-qwen-image":
                import re, shutil, subprocess
                from huggingface_hub import hf_hub_download

                use_cuda = torch.cuda.is_available()
                cuda_arch = ""
                if use_cuda:
                    major, minor = torch.cuda.get_device_capability(0)
                    cuda_arch = f"{major}{minor}"

                arch_tag = f"sm{cuda_arch}" if use_cuda else "cpu"
                # Persist compiled sd-cli inside HF cache (lives on Modal persistent Volume!)
                cache_bin_dir = os.path.expanduser("~/.cache/huggingface/sdcpp")
                os.makedirs(cache_bin_dir, exist_ok=True)
                sd_bin_cached = os.path.join(cache_bin_dir, f"sd-cli-{arch_tag}")

                sd_dir = "/content/sdcpp"
                os.makedirs(sd_dir, exist_ok=True)
                sd_bin_target = os.path.join(sd_dir, f"sd-cli-{arch_tag}")

                if not os.path.isfile(sd_bin_target) and os.path.isfile(sd_bin_cached):
                    shutil.copy2(sd_bin_cached, sd_bin_target)
                    os.chmod(sd_bin_target, os.stat(sd_bin_target).st_mode | stat.S_IEXEC)

                if not os.path.isfile(sd_bin_target):
                    src_dir = os.path.join(sd_dir, "repo")
                    if not os.path.isdir(src_dir):
                        job["stage"] = "Cloning stable-diffusion.cpp..."
                        clone_res = subprocess.run(
                            ["git", "clone", "--recursive", "--depth", "1", "--shallow-submodules", "https://github.com/leejet/stable-diffusion.cpp.git", src_dir],
                            capture_output=True,
                            text=True,
                            timeout=180,
                        )
                        if clone_res.returncode != 0:
                            raise RuntimeError(f"git clone stable-diffusion.cpp failed:\\n{(clone_res.stderr or clone_res.stdout)[-600:]}")

                    build_dir = os.path.join(src_dir, "build")
                    if os.path.isdir(build_dir):
                        shutil.rmtree(build_dir, ignore_errors=True)

                    job["stage"] = f"Configuring CMake for CUDA sd-cli ({arch_tag})..." if use_cuda else "Configuring CMake for CPU sd-cli..."
                    cmake_args = [
                        "cmake", "-S", src_dir, "-B", build_dir,
                        "-DCMAKE_BUILD_TYPE=Release",
                        "-DSD_BUILD_EXAMPLES=ON",
                        "-DSD_OPENSSL=OFF",
                        "-DGGML_CUDA_FA_ALL_QUANTS=OFF",
                    ]
                    if shutil.which("ninja"):
                        cmake_args.extend(["-G", "Ninja"])
                    if use_cuda:
                        cmake_args.extend(["-DSD_CUDA=ON", f"-DCMAKE_CUDA_ARCHITECTURES={cuda_arch}"])

                    cfg_res = subprocess.run(cmake_args, capture_output=True, text=True, timeout=180)
                    if cfg_res.returncode != 0:
                        raise RuntimeError(f"CMake configure failed:\\n{(cfg_res.stderr or cfg_res.stdout)[-700:]}")

                    # Cap parallel nvcc jobs to <= 4 so host core count (e.g. 17+) never causes RAM thrashing
                    try:
                        avail_cpus = len(os.sched_getaffinity(0))
                    except Exception:
                        avail_cpus = os.cpu_count() or 2
                    jobs = str(min(4, max(2, avail_cpus)))

                    job["stage"] = f"Compiling CUDA sd-cli ({arch_tag}, {jobs} parallel jobs — cached after first build)..."
                    proc = subprocess.Popen(
                        ["cmake", "--build", build_dir, "--target", "sd-cli", "-j", jobs],
                        stdout=subprocess.PIPE,
                        stderr=subprocess.STDOUT,
                        text=True,
                    )
                    tail_lines = []
                    build_deadline = time.time() + 1200
                    assert proc.stdout is not None
                    for line in proc.stdout:
                        clean = line.strip()
                        if clean:
                            tail_lines.append(clean)
                            if len(tail_lines) > 40:
                                tail_lines.pop(0)
                            m = re.search(r"\\[\\s*(\\d+\\s*/\\s*\\d+|\\d+%)\\]", clean)
                            if m:
                                job["stage"] = f"Compiling CUDA sd-cli ({arch_tag}) {m.group(0)}..."
                        if time.time() > build_deadline:
                            proc.kill()
                            raise RuntimeError("Compiling sd-cli exceeded 20 minutes.")
                    ret = proc.wait(timeout=30)
                    if ret != 0:
                        raise RuntimeError("Building sd-cli failed:\\n" + "\\n".join(tail_lines[-20:]))

                    built_bin = None
                    for root, _, files in os.walk(build_dir):
                        if "sd-cli" in files:
                            built_bin = os.path.join(root, "sd-cli")
                            break
                    if not built_bin:
                        raise RuntimeError("sd-cli binary was not found after cmake build.")
                    shutil.copy2(built_bin, sd_bin_target)
                    os.chmod(sd_bin_target, os.stat(sd_bin_target).st_mode | stat.S_IEXEC)
                    try:
                        shutil.copy2(sd_bin_target, sd_bin_cached)
                        os.chmod(sd_bin_cached, os.stat(sd_bin_cached).st_mode | stat.S_IEXEC)
                    except Exception:
                        pass

                sd_bin = sd_bin_target

                if quantization == "8bit":
                    enc_file = "Qwen-Image-2.1-Turbo-Uncensored-Q8_0.gguf"
                    den_file = "Qwen-Image-2.1-Turbo-Q8_0.gguf"
                elif quantization in ("bf16", "fp16"):
                    enc_file = "Qwen-Image-2.1-Turbo-Uncensored-BF16.gguf"
                    den_file = "Qwen-Image-2.1-Turbo-BF16.gguf"
                else:
                    enc_file = "Qwen-Image-2.1-Turbo-Uncensored-AD-Q4_K.gguf"
                    den_file = "Qwen-Image-2.1-Turbo-AD-Q4_K.gguf"

                job["stage"] = f"Downloading uncensored Qwen3-VL encoder ({enc_file})..."
                llm_path = hf_hub_download(repo_id=model_id, filename=enc_file, token=hf_token)

                job["stage"] = "Downloading vision projector (mmproj) for image editing..."
                mmproj_path = hf_hub_download(
                    repo_id=model_id,
                    filename="mmproj-Qwen-Image-2.1-Turbo-Uncensored-F16.gguf",
                    token=hf_token,
                )

                job["stage"] = f"Downloading Qwen-Image-2.1 Turbo denoiser ({den_file})..."
                denoiser_path = hf_hub_download(
                    repo_id="AtomicChat/Qwen-Image-2.1-Turbo-GGUF",
                    filename=den_file,
                    token=hf_token,
                )

                job["stage"] = "Downloading Qwen-Image-2.1 VAE..."
                vae_path = hf_hub_download(
                    repo_id="Comfy-Org/Qwen-Image-2.1",
                    filename="vae/qwen_image_2.1_vae_bf16.safetensors",
                    token=hf_token,
                )

                load_seconds = round(time.perf_counter() - t0, 2)
                globals()["_STUDIO_IMAGE_STATE"] = {
                    "model_id": model_id,
                    "engine": "sdcpp-qwen-image",
                    "quantization": quantization,
                    "sd_bin": sd_bin,
                    "llm_path": llm_path,
                    "mmproj_path": mmproj_path,
                    "denoiser_path": denoiser_path,
                    "vae_path": vae_path,
                }
                job["status"] = "ready"
                job["stage"] = "Qwen-Image-2.1 Turbo (GGUF) ready for generation & editing."
                job["loadSeconds"] = load_seconds
                return

            # Diffusers engine (FLUX.1-dev, Chroma1-HD, Pony V6 XL, Realistic Vision V5.1/V6, custom HF models)
            import importlib
            importlib.invalidate_caches()
            import diffusers
            from diffusers import AutoPipelineForText2Image, DiffusionPipeline
            from huggingface_hub import hf_hub_download

            cuda_ok = torch.cuda.is_available()
            # Strictly require Ampere+ (compute capability >= 8.0) for native BF16; T4 (7.5) emulates BF16 ~20x slower!
            bf16_ok = cuda_ok and torch.cuda.get_device_capability(0)[0] >= 8

            class_name = ""
            model_index = {}
            try:
                idx_path = hf_hub_download(repo_id=model_id, filename="model_index.json", token=hf_token)
                with open(idx_path, "r") as f:
                    model_index = json.load(f)
                    class_name = model_index.get("_class_name", "")
            except Exception:
                pass

            def _load_safe_t5_tokenizer(subfolder_name):
                from transformers import AutoTokenizer, T5TokenizerFast
                # 1. Try slow SentencePiece tokenizer directly
                try:
                    return AutoTokenizer.from_pretrained(
                        model_id,
                        subfolder=subfolder_name,
                        use_fast=False,
                        token=hf_token,
                    )
                except Exception:
                    pass
                # 2. Fallback to prebuilt fast tokenizer.json (identical T5-XXL vocab; avoids transformers v5 spiece->tiktoken bug)
                return T5TokenizerFast.from_pretrained("google/flan-t5-xxl")

            # Pre-attach safe T5 tokenizer for ChromaPipeline / T5Tokenizer repos to avoid spiece.model -> tiktoken ValueError
            t5_tok_subfolders = []
            for comp_key in ("tokenizer", "tokenizer_2"):
                comp_val = model_index.get(comp_key)
                if isinstance(comp_val, list) and len(comp_val) >= 2 and "t5tokenizer" in str(comp_val[1]).lower():
                    t5_tok_subfolders.append(comp_key)

            is_large_dit = any(
                k in class_name.lower() or k in model_id.lower()
                for k in ("flux", "chroma", "sd3", "qwenimage", "qwen-image", "zimage", "z-image", "shuttle")
            )
            requires_bf16_range = any(
                k in class_name.lower() or k in model_id.lower()
                for k in ("qwenimage", "qwen-image")
            )

            if requires_bf16_range and cuda_ok:
                # Qwen-Image / Qwen-Image-Edit activations exceed FP16 max (65504) -> NaN black images; must use BF16
                torch_dtype = torch.bfloat16
            elif quantization == "bf16" and bf16_ok:
                torch_dtype = torch.bfloat16
            elif quantization == "fp16" and cuda_ok:
                torch_dtype = torch.float16
            elif is_large_dit and bf16_ok:
                torch_dtype = torch.bfloat16
            else:
                torch_dtype = torch.float16 if cuda_ok else torch.float32

            pipe_kwargs = {
                "torch_dtype": torch_dtype,
            }
            if hf_token:
                pipe_kwargs["token"] = hf_token

            # Disable SD1.5 safety checker if present so Realistic Vision doesn't blank out images
            if "stablediffusionpipeline" == class_name.lower():
                pipe_kwargs["safety_checker"] = None
                pipe_kwargs["requires_safety_checker"] = False

            # Apply 4-bit / 8-bit quantization on large DiT transformers (FLUX / Chroma) so they fit T4 / L4
            if cuda_ok and is_large_dit and quantization in ("4bit", "8bit"):
                try:
                    from diffusers import BitsAndBytesConfig as DiffusersBnB, PipelineQuantizationConfig
                    if quantization == "4bit":
                        q_cfg = PipelineQuantizationConfig(
                            quant_backend="bitsandbytes_4bit",
                            quant_kwargs={
                                "load_in_4bit": True,
                                "bnb_4bit_quant_type": "nf4",
                                "bnb_4bit_compute_dtype": torch_dtype,
                                "bnb_4bit_use_double_quant": True,
                            },
                            components_to_quantize=["transformer"],
                        )
                    else:
                        q_cfg = PipelineQuantizationConfig(
                            quant_backend="bitsandbytes_8bit",
                            quant_kwargs={"load_in_8bit": True},
                            components_to_quantize=["transformer"],
                        )
                    pipe_kwargs["quantization_config"] = q_cfg
                except Exception:
                    # Fallback if older diffusers doesn't have PipelineQuantizationConfig
                    pass

            job["status"] = "loading"
            job["stage"] = f"Downloading & loading {model_id} ({class_name or 'diffusers'}, {quantization})..."

            def _do_load(extra_kwargs):
                merged = {**pipe_kwargs, **extra_kwargs}
                try:
                    if class_name and hasattr(diffusers, class_name):
                        pipe_cls = getattr(diffusers, class_name)
                        return pipe_cls.from_pretrained(model_id, **merged)
                    return AutoPipelineForText2Image.from_pretrained(model_id, **merged)
                except Exception as first_err:
                    err_str = str(first_err)
                    if "spiece.model" in err_str or "tiktoken" in err_str:
                        raise first_err
                    merged.pop("safety_checker", None)
                    merged.pop("requires_safety_checker", None)
                    return DiffusionPipeline.from_pretrained(model_id, **merged)

            try:
                pipe = _do_load({})
            except Exception as load_err:
                err_msg = str(load_err)
                if "spiece.model" in err_msg or "tiktoken" in err_msg or t5_tok_subfolders:
                    job["stage"] = f"Applying T5 tokenizer workaround for {model_id}..."
                    tok_overrides = {}
                    for sf in (t5_tok_subfolders or ["tokenizer"]):
                        tok_overrides[sf] = _load_safe_t5_tokenizer(sf)
                    pipe = _do_load(tok_overrides)
                else:
                    raise load_err

            if hasattr(pipe, "safety_checker"):
                pipe.safety_checker = None

            if cuda_ok:
                vram_total_gb = torch.cuda.get_device_properties(0).total_memory / (1024 ** 3)
                if is_large_dit or vram_total_gb < 20:
                    pipe.enable_model_cpu_offload()
                else:
                    pipe.to("cuda")

            if hasattr(pipe, "vae") and pipe.vae is not None:
                # Prevent FP16 VAE NaN overflow (solid black images) on SDXL / SD pipelines
                if torch_dtype == torch.float16:
                    if hasattr(pipe, "upcast_vae"):
                        try:
                            pipe.upcast_vae()
                        except Exception:
                            pass
                    elif getattr(pipe.vae.config, "force_upcast", False):
                        pipe.vae.to(dtype=torch.float32)
                if hasattr(pipe.vae, "enable_slicing"):
                    pipe.vae.enable_slicing()
                if hasattr(pipe.vae, "enable_tiling"):
                    pipe.vae.enable_tiling()

            load_seconds = round(time.perf_counter() - t0, 2)
            globals()["_STUDIO_IMAGE_STATE"] = {
                "model_id": model_id,
                "engine": "diffusers",
                "quantization": quantization,
                "class_name": type(pipe).__name__,
                "pipe": pipe,
            }
            job["status"] = "ready"
            job["stage"] = f"{model_id} loaded and ready."
            job["loadSeconds"] = load_seconds
        except Exception as exc:
            job["status"] = "error"
            job["error"] = f"{type(exc).__name__}: {exc}\\n{traceback.format_exc()[-700:]}"

    t = threading.Thread(target=_worker, daemon=True)
    t.start()

    print("${JSON_SENTINEL}" + json.dumps({
        "ok": True,
        "started": True,
        "modelId": model_id,
        "quantization": quantization,
        "status": "downloading",
    }))
`.trim();
}

export function buildStartGenerateImageCode(params: {
  config: ImageGenConfig;
  initImageBase64?: string | null;
}): string {
  const safePayload = JSON.stringify({
    prompt: params.config.prompt,
    negative_prompt: params.config.negativePrompt,
    width: params.config.width,
    height: params.config.height,
    steps: params.config.steps,
    guidance_scale: params.config.guidanceScale,
    strength: params.config.strength,
    seed: params.config.seed,
    init_image_b64: params.initImageBase64 ?? "",
  });

  return `
import base64, gc, inspect, io, json, os, random, subprocess, threading, time, traceback
import torch
from PIL import Image

img_state = globals().get("_STUDIO_IMAGE_STATE") or {}
if not img_state.get("model_id"):
    print("${JSON_SENTINEL}" + json.dumps({
        "ok": False,
        "error": "No image model is loaded on Colab. Pick an image model on the left and click 'Download & Load Model' first.",
    }))
else:
    req = json.loads(${JSON.stringify(safePayload)})
    is_edit = bool(req.get("init_image_b64"))
    seed = int(req["seed"]) if req.get("seed") is not None else random.randint(1, 2_147_483_647)

    gen_job = {
        "status": "generating",
        "stage": "Editing image on Colab GPU..." if is_edit else "Generating image on Colab GPU...",
        "mode": "img2img" if is_edit else "txt2img",
        "modelId": img_state.get("model_id"),
        "seed": seed,
        "startedAt": time.time(),
        "latencyMs": None,
        "imageDataUrl": None,
        "width": int(req.get("width", 1024)),
        "height": int(req.get("height", 1024)),
        "error": None,
    }
    globals()["_STUDIO_GEN_JOB"] = gen_job

    def _decode_input_image(b64_str, w, h):
        if "," in b64_str:
            b64_str = b64_str.split(",", 1)[1]
        raw = base64.b64decode(b64_str)
        im = Image.open(io.BytesIO(raw)).convert("RGB")
        im = im.resize((w, h), Image.LANCZOS)
        return im

    def _run_gen():
        try:
            t0 = time.perf_counter()
            w = max(256, (int(req.get("width", 1024)) // 16) * 16)
            h = max(256, (int(req.get("height", 1024)) // 16) * 16)
            steps = max(1, int(req.get("steps", 25)))
            guidance = float(req.get("guidance_scale", 3.5))
            strength = min(0.99, max(0.05, float(req.get("strength", 0.65))))
            prompt = req.get("prompt", "")
            neg = req.get("negative_prompt", "").strip()
            init_b64 = req.get("init_image_b64", "")

            if img_state.get("engine") == "sdcpp-qwen-image":
                out_path = "/tmp/studio_qwen_out.png"
                if os.path.exists(out_path):
                    os.remove(out_path)

                cmd = [
                    img_state["sd_bin"],
                    "--diffusion-model", img_state["denoiser_path"],
                    "--vae", img_state["vae_path"],
                    "--llm", img_state["llm_path"],
                    "-p", prompt,
                    "--steps", str(steps),
                    "--cfg-scale", str(guidance),
                    "--sampling-method", "euler",
                    "-W", str(w),
                    "-H", str(h),
                    "--seed", str(seed),
                    "--diffusion-fa",
                    "-o", out_path,
                ]
                if steps == 8:
                    cmd.extend([
                        "--sigmas",
                        "1.0,0.978453,0.95418,0.926626,0.89508,0.845148,0.704534,0.414568,0.0",
                    ])
                if neg:
                    cmd.extend(["-n", neg])

                if init_b64:
                    in_path = "/tmp/studio_edit_input.png"
                    _decode_input_image(init_b64, w, h).save(in_path, format="PNG")
                    cmd.extend(["--llm_vision", img_state["mmproj_path"], "-r", in_path])

                proc = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
                if proc.returncode != 0 or not os.path.exists(out_path):
                    raise RuntimeError(f"sd-cli failed (code {proc.returncode}):\\n{(proc.stderr or proc.stdout)[-800:]}")
                result_img = Image.open(out_path).convert("RGB")
            else:
                import diffusers
                from diffusers import AutoPipelineForImage2Image

                base_pipe = img_state["pipe"]
                cls_name = type(base_pipe).__name__
                is_dedicated_edit_pipe = any(
                    k in cls_name.lower() for k in ("imageedit", "kontext", "instructpix2pix")
                )
                run_pipe = base_pipe

                if is_dedicated_edit_pipe and not init_b64:
                    raise RuntimeError(
                        f"{cls_name} is an image-editing model and requires an uploaded input image. Drop or upload an image in 'Input Image (Optional Edit)' first."
                    )

                if init_b64:
                    init_img = _decode_input_image(init_b64, w, h)
                    if is_dedicated_edit_pipe:
                        run_pipe = base_pipe
                    else:
                        try:
                            run_pipe = AutoPipelineForImage2Image.from_pipe(base_pipe)
                        except Exception:
                            i2i_name = cls_name.replace("Pipeline", "Img2ImgPipeline")
                            if hasattr(diffusers, i2i_name):
                                run_pipe = getattr(diffusers, i2i_name).from_pipe(base_pipe)
                            else:
                                raise RuntimeError(
                                    f"{cls_name} does not expose an Img2Img pipeline in this diffusers version. "
                                    f"For image editing, use Qwen/Qwen-Image-Edit-2509, RealVisXL V5.0, Juggernaut XL v9, FLUX.1-dev, or AtomicChat Qwen-Image."
                                )

                sig_params = inspect.signature(run_pipe.__call__).parameters
                gen_device = "cuda" if torch.cuda.is_available() else "cpu"
                try:
                    generator = torch.Generator(device=gen_device).manual_seed(seed)
                except Exception:
                    generator = torch.Generator(device="cpu").manual_seed(seed)

                call_kwargs = {
                    "prompt": prompt,
                    "num_inference_steps": steps,
                    "generator": generator,
                }
                if "true_cfg_scale" in sig_params:
                    # QwenImageEditPlusPipeline uses true_cfg_scale (default 4.0) + guidance_scale=1.0 + negative_prompt=" "
                    call_kwargs["true_cfg_scale"] = guidance
                    if "guidance_scale" in sig_params:
                        call_kwargs["guidance_scale"] = 1.0
                    if "negative_prompt" in sig_params:
                        call_kwargs["negative_prompt"] = neg if neg else " "
                else:
                    if "guidance_scale" in sig_params:
                        call_kwargs["guidance_scale"] = guidance
                    if neg and "negative_prompt" in sig_params:
                        call_kwargs["negative_prompt"] = neg
                if "callback_on_step_end" in sig_params:
                    def _step_cb(_pipe, step_idx, _timestep, cb_kwargs):
                        gen_job["stage"] = f"Denoising step {step_idx + 1}/{steps}..."
                        return cb_kwargs
                    call_kwargs["callback_on_step_end"] = _step_cb

                if init_b64:
                    if "qwenimageeditplus" in cls_name.lower():
                        call_kwargs["image"] = [init_img]
                    else:
                        call_kwargs["image"] = init_img
                    if "strength" in sig_params and not is_dedicated_edit_pipe:
                        call_kwargs["strength"] = strength
                    if "width" in sig_params and not is_dedicated_edit_pipe:
                        call_kwargs["width"] = w
                    if "height" in sig_params and not is_dedicated_edit_pipe:
                        call_kwargs["height"] = h
                else:
                    if "width" in sig_params:
                        call_kwargs["width"] = w
                    if "height" in sig_params:
                        call_kwargs["height"] = h

                with torch.inference_mode():
                    out = run_pipe(**call_kwargs)
                result_img = out.images[0].convert("RGB")
                extrema = result_img.getextrema()
                if all(lo == 0 and hi == 0 for lo, hi in extrema):
                    raise RuntimeError(
                        "Output image was completely black (numerical NaN overflow, usually FP16 on a T4 GPU). "
                        "Switch to a BF16-capable GPU like NVIDIA L4 (24 GB) or L40S (48 GB), or reload the model."
                    )

            buf = io.BytesIO()
            result_img.save(buf, format="WEBP", quality=93)
            b64_out = base64.b64encode(buf.getvalue()).decode("ascii")

            gen_job["imageDataUrl"] = "data:image/webp;base64," + b64_out
            gen_job["width"] = result_img.width
            gen_job["height"] = result_img.height
            gen_job["latencyMs"] = int((time.perf_counter() - t0) * 1000)
            gen_job["status"] = "ready"
            gen_job["stage"] = "Done."
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except Exception as exc:
            gen_job["status"] = "error"
            gen_job["error"] = f"{type(exc).__name__}: {exc}\\n{traceback.format_exc()[-700:]}"

    t = threading.Thread(target=_run_gen, daemon=True)
    t.start()

    print("${JSON_SENTINEL}" + json.dumps({
        "ok": True,
        "started": True,
        "seed": seed,
        "mode": gen_job["mode"],
        "status": "generating",
    }))
`.trim();
}

export function buildImageGenStatusCode(): string {
  return `
import json, subprocess, time
try:
    import torch
    cuda_ok = bool(torch.cuda.is_available())
except Exception:
    cuda_ok = False

job = globals().get("_STUDIO_GEN_JOB") or {"status": "idle"}
img_state = globals().get("_STUDIO_IMAGE_STATE") or {}

gpu_name = "CPU"
vram_used_gb = 0.0
vram_total_gb = 0.0
utilization_pct = 0

if cuda_ok:
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=name,memory.used,memory.total,utilization.gpu", "--format=csv,noheader,nounits"],
            text=True
        ).strip().splitlines()[0]
        parts = [p.strip() for p in out.split(",")]
        gpu_name = parts[0]
        vram_used_gb = round(float(parts[1]) / 1024.0, 2)
        vram_total_gb = round(float(parts[2]) / 1024.0, 2)
        utilization_pct = int(float(parts[3]))
    except Exception:
        gpu_name = torch.cuda.get_device_name(0)

started_at = job.get("startedAt")
elapsed_seconds = round(time.time() - started_at, 1) if started_at else 0

payload = {
    "status": job.get("status", "idle"),
    "stage": job.get("stage", ""),
    "mode": job.get("mode", "txt2img"),
    "modelId": job.get("modelId") or img_state.get("model_id"),
    "seed": job.get("seed"),
    "width": job.get("width"),
    "height": job.get("height"),
    "elapsedSeconds": elapsed_seconds,
    "latencyMs": job.get("latencyMs"),
    "error": job.get("error"),
    "gpuName": gpu_name,
    "imageDataUrl": job.get("imageDataUrl") if job.get("status") == "ready" else None,
    "telemetry": {
        "gpuName": gpu_name,
        "vramUsedGb": vram_used_gb,
        "vramTotalGb": vram_total_gb,
        "utilizationPct": utilization_pct,
        "cudaAvailable": cuda_ok,
        "loadedModel": img_state.get("model_id"),
        "loadedModelKind": "image" if img_state.get("model_id") else None,
        "quantization": img_state.get("quantization"),
    },
}
print("${JSON_SENTINEL}" + json.dumps(payload))
`.trim();
}
