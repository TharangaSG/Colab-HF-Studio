import type { GenerationConfig, QuantizationMode } from "@/types/colab";

export const JSON_SENTINEL = "__COLAB_STUDIO_JSON__:";

/**
 * Extracts the structured JSON payload emitted by our Colab worker scripts.
 */
export function extractSentinelJson<T>(stdout: string): T | null {
  const lines = stdout.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    const idx = line.indexOf(JSON_SENTINEL);
    if (idx !== -1) {
      const payload = line.slice(idx + JSON_SENTINEL.length);
      try {
        return JSON.parse(payload) as T;
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function buildSetupEnvCode(): string {
  return `
import importlib, importlib.metadata, json, subprocess, sys

def version_tuple(v):
    nums = []
    for part in v.split("."):
        digits = "".join(ch for ch in part if ch.isdigit())
        nums.append(int(digits) if digits else 0)
    return tuple(nums[:3])

REQUIRED = {
    "transformers": ("transformers>=4.51.0", (4, 51, 0)),
    "accelerate": ("accelerate>=0.34.0", (0, 34, 0)),
    "bitsandbytes": ("bitsandbytes>=0.44.0", (0, 44, 0)),
    "huggingface_hub": ("huggingface_hub>=0.26.0", (0, 26, 0)),
    "sentencepiece": ("sentencepiece", (0, 0, 0)),
    "hf_transfer": ("hf_transfer", (0, 0, 0)),
}

missing_or_old = []
for mod, (pkg, min_ver) in REQUIRED.items():
    try:
        importlib.import_module(mod)
        if min_ver != (0, 0, 0):
            cur = version_tuple(importlib.metadata.version(mod))
            if cur < min_ver:
                missing_or_old.append(pkg)
    except Exception:
        missing_or_old.append(pkg)

installed = []
if missing_or_old:
    subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", "-U", *missing_or_old])
    installed = missing_or_old

import torch
import transformers

result = {
    "ok": True,
    "installed": installed,
    "torch_version": torch.__version__,
    "transformers_version": transformers.__version__,
    "cuda_available": bool(torch.cuda.is_available()),
    "gpu_name": torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU",
}
print("${JSON_SENTINEL}" + json.dumps(result))
`.trim();
}

export function buildTelemetryCode(): string {
  return `
import json, subprocess, shutil, os
try:
    import torch
    cuda_available = bool(torch.cuda.is_available())
except Exception:
    cuda_available = False

gpu_name = "CPU"
vram_used_gb = 0.0
vram_total_gb = 0.0
utilization_pct = 0
temperature_c = None

if cuda_available:
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=name,memory.used,memory.total,utilization.gpu,temperature.gpu", "--format=csv,noheader,nounits"],
            text=True
        ).strip().splitlines()[0]
        parts = [p.strip() for p in out.split(",")]
        gpu_name = parts[0]
        vram_used_gb = round(float(parts[1]) / 1024.0, 2)
        vram_total_gb = round(float(parts[2]) / 1024.0, 2)
        utilization_pct = int(float(parts[3]))
        temperature_c = int(float(parts[4])) if parts[4].isdigit() else None
    except Exception:
        gpu_name = torch.cuda.get_device_name(0)
        props = torch.cuda.get_device_properties(0)
        vram_total_gb = round(props.total_memory / (1024 ** 3), 2)
        vram_used_gb = round(torch.cuda.memory_allocated(0) / (1024 ** 3), 2)

state = globals().get("_STUDIO_STATE", {})
img_state = globals().get("_STUDIO_IMAGE_STATE", {})
active_model_id = img_state.get("model_id") or state.get("model_id")
active_model_kind = "image" if img_state.get("model_id") else ("llm" if state.get("model_id") else None)
active_quant = img_state.get("quantization") or state.get("quantization")
hf_cache_dir = os.path.expanduser("~/.cache/huggingface/hub")
hf_cache_gb = None
if os.path.isdir(hf_cache_dir):
    total_bytes = 0
    for root, _, files in os.walk(hf_cache_dir):
        for f in files:
            fp = os.path.join(root, f)
            if not os.path.islink(fp):
                try:
                    total_bytes += os.path.getsize(fp)
                except OSError:
                    pass
    hf_cache_gb = round(total_bytes / (1024 ** 3), 2)

payload = {
    "gpuName": gpu_name,
    "vramUsedGb": vram_used_gb,
    "vramTotalGb": vram_total_gb,
    "utilizationPct": utilization_pct,
    "temperatureC": temperature_c,
    "cudaAvailable": cuda_available,
    "loadedModel": active_model_id,
    "loadedModelKind": active_model_kind,
    "quantization": active_quant,
    "hfCacheGb": hf_cache_gb,
}
print("${JSON_SENTINEL}" + json.dumps(payload))
`.trim();
}

export function buildStartLoadModelCode(params: {
  modelId: string;
  quantization: QuantizationMode;
  hfToken?: string;
  trustRemoteCode?: boolean;
}): string {
  const safePayload = JSON.stringify({
    model_id: params.modelId,
    quantization: params.quantization,
    hf_token: params.hfToken ?? "",
    trust_remote_code: Boolean(params.trustRemoteCode),
  });

  return `
import gc, json, os, threading, time, traceback
import torch

cfg = json.loads(${JSON.stringify(safePayload)})
model_id = cfg["model_id"]
quantization = cfg["quantization"]
hf_token = cfg["hf_token"] or os.environ.get("HF_TOKEN") or None
trust_remote_code = bool(cfg["trust_remote_code"])

# Prevent overlapping loads if one is already running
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
        "stage": "Initializing Hugging Face download...",
        "modelId": model_id,
        "quantization": quantization,
        "startedAt": time.time(),
        "loadSeconds": None,
        "error": None,
    }
    globals()["_STUDIO_LOAD_JOB"] = job

    def _worker():
        try:
            import importlib.util
            if importlib.util.find_spec("hf_transfer") is not None:
                os.environ["HF_HUB_ENABLE_HF_TRANSFER"] = "1"
            os.environ["PYTORCH_CUDA_ALLOC_CONF"] = "expandable_segments:True"

            # Unload previous model cleanly before downloading/loading new one
            if "_STUDIO_STATE" in globals():
                prev = globals()["_STUDIO_STATE"]
                for k in ("model", "tokenizer"):
                    if prev.get(k) is not None:
                        del prev[k]
                globals()["_STUDIO_STATE"] = {}
                gc.collect()
                if torch.cuda.is_available():
                    torch.cuda.empty_cache()

            t0 = time.perf_counter()

            if hf_token:
                from huggingface_hub import login
                login(token=hf_token, add_to_git_credential=False)

            job["stage"] = f"Downloading tokenizer & weights for {model_id}..."
            from transformers import AutoModelForCausalLM, AutoTokenizer

            tokenizer = AutoTokenizer.from_pretrained(
                model_id,
                token=hf_token,
                trust_remote_code=trust_remote_code,
            )
            if tokenizer.pad_token is None and tokenizer.eos_token is not None:
                tokenizer.pad_token = tokenizer.eos_token

            cuda_ok = torch.cuda.is_available()
            # Strictly require Ampere+ (compute capability >= 8.0) for native BF16; T4 (7.5) emulates BF16 ~20x slower!
            bf16_ok = cuda_ok and torch.cuda.get_device_capability(0)[0] >= 8

            model_kwargs = {
                "device_map": "auto" if cuda_ok else "cpu",
                "trust_remote_code": trust_remote_code,
                "low_cpu_mem_usage": True,
            }
            if hf_token:
                model_kwargs["token"] = hf_token

            if quantization in ("4bit", "8bit") and cuda_ok:
                from transformers import BitsAndBytesConfig
                if quantization == "4bit":
                    model_kwargs["quantization_config"] = BitsAndBytesConfig(
                        load_in_4bit=True,
                        bnb_4bit_quant_type="nf4",
                        bnb_4bit_use_double_quant=True,
                        bnb_4bit_compute_dtype=torch.bfloat16 if bf16_ok else torch.float16,
                    )
                else:
                    model_kwargs["quantization_config"] = BitsAndBytesConfig(load_in_8bit=True)
            elif quantization == "bf16" and bf16_ok:
                model_kwargs["torch_dtype"] = torch.bfloat16
            elif quantization == "fp16" and cuda_ok:
                model_kwargs["torch_dtype"] = torch.float16
            else:
                model_kwargs["torch_dtype"] = "auto"

            job["status"] = "loading"
            job["stage"] = f"Downloading shards & loading {model_id} onto GPU ({quantization})..."

            model = AutoModelForCausalLM.from_pretrained(model_id, **model_kwargs)
            model.eval()

            load_seconds = round(time.perf_counter() - t0, 2)
            globals()["_STUDIO_STATE"] = {
                "model_id": model_id,
                "quantization": quantization,
                "model": model,
                "tokenizer": tokenizer,
            }
            job["status"] = "ready"
            job["stage"] = "Model loaded and ready for inference."
            job["loadSeconds"] = load_seconds
        except Exception as exc:
            job["status"] = "error"
            job["error"] = f"{type(exc).__name__}: {exc}\\n{traceback.format_exc()[-600:]}"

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

export function buildLoadStatusCode(): string {
  return `
import json, os, subprocess, time
try:
    import torch
    cuda_ok = bool(torch.cuda.is_available())
except Exception:
    cuda_ok = False

job = globals().get("_STUDIO_LOAD_JOB") or {"status": "idle"}
state = globals().get("_STUDIO_STATE") or {}
img_state = globals().get("_STUDIO_IMAGE_STATE") or {}
active_model_id = img_state.get("model_id") or state.get("model_id")
active_model_kind = "image" if img_state.get("model_id") else ("llm" if state.get("model_id") else None)
active_quant = img_state.get("quantization") or state.get("quantization")

gpu_name = "CPU"
vram_used_gb = 0.0
vram_total_gb = 0.0
utilization_pct = 0
temperature_c = None

if cuda_ok:
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=name,memory.used,memory.total,utilization.gpu,temperature.gpu", "--format=csv,noheader,nounits"],
            text=True
        ).strip().splitlines()[0]
        parts = [p.strip() for p in out.split(",")]
        gpu_name = parts[0]
        vram_used_gb = round(float(parts[1]) / 1024.0, 2)
        vram_total_gb = round(float(parts[2]) / 1024.0, 2)
        utilization_pct = int(float(parts[3]))
        temperature_c = int(float(parts[4])) if parts[4].isdigit() else None
    except Exception:
        gpu_name = torch.cuda.get_device_name(0)
        props = torch.cuda.get_device_properties(0)
        vram_total_gb = round(props.total_memory / (1024 ** 3), 2)
        vram_used_gb = round(torch.cuda.memory_allocated(0) / (1024 ** 3), 2)

hf_cache_dir = os.path.expanduser("~/.cache/huggingface/hub")
hf_cache_gb = 0.0
if os.path.isdir(hf_cache_dir):
    try:
        du_out = subprocess.check_output(["du", "-sb", hf_cache_dir], text=True, timeout=3).strip()
        hf_cache_gb = round(int(du_out.split()[0]) / (1024 ** 3), 2)
    except Exception:
        hf_cache_gb = 0.0

started_at = job.get("startedAt")
elapsed_seconds = round(time.time() - started_at, 1) if started_at else 0

print("${JSON_SENTINEL}" + json.dumps({
    "status": job.get("status", "idle"),
    "stage": job.get("stage", ""),
    "modelId": job.get("modelId") or active_model_id,
    "modelKind": job.get("modelKind") or active_model_kind,
    "quantization": job.get("quantization") or active_quant,
    "elapsedSeconds": elapsed_seconds,
    "loadSeconds": job.get("loadSeconds"),
    "error": job.get("error"),
    "telemetry": {
        "gpuName": gpu_name,
        "vramUsedGb": vram_used_gb,
        "vramTotalGb": vram_total_gb,
        "utilizationPct": utilization_pct,
        "temperatureC": temperature_c,
        "cudaAvailable": cuda_ok,
        "loadedModel": active_model_id,
        "loadedModelKind": active_model_kind,
        "quantization": active_quant,
        "hfCacheGb": hf_cache_gb,
    },
}))
`.trim();
}

export function buildLoadModelCode(params: {
  modelId: string;
  quantization: QuantizationMode;
  hfToken?: string;
  trustRemoteCode?: boolean;
}): string {
  const safePayload = JSON.stringify({
    model_id: params.modelId,
    quantization: params.quantization,
    hf_token: params.hfToken ?? "",
    trust_remote_code: Boolean(params.trustRemoteCode),
  });

  return `
import gc, json, os, time
import torch
from transformers import AutoModelForCausalLM, AutoTokenizer

cfg = json.loads(${JSON.stringify(safePayload)})
model_id = cfg["model_id"]
quantization = cfg["quantization"]
hf_token = cfg["hf_token"] or os.environ.get("HF_TOKEN") or None
trust_remote_code = bool(cfg["trust_remote_code"])

# Unload any previous model to reclaim VRAM cleanly
if "_STUDIO_STATE" in globals():
    prev = globals()["_STUDIO_STATE"]
    if prev.get("model") is not None:
        del prev["model"]
    if prev.get("tokenizer") is not None:
        del prev["tokenizer"]
    globals()["_STUDIO_STATE"] = {}
    gc.collect()
    if torch.cuda.is_available():
        torch.cuda.empty_cache()

t0 = time.perf_counter()

if hf_token:
    from huggingface_hub import login
    login(token=hf_token, add_to_git_credential=False)

cuda_ok = torch.cuda.is_available()
bf16_ok = cuda_ok and torch.cuda.get_device_capability(0)[0] >= 8

model_kwargs = {
    "device_map": "auto" if cuda_ok else "cpu",
    "trust_remote_code": trust_remote_code,
    "low_cpu_mem_usage": True,
}
if hf_token:
    model_kwargs["token"] = hf_token

if quantization in ("4bit", "8bit") and cuda_ok:
    from transformers import BitsAndBytesConfig
    if quantization == "4bit":
        model_kwargs["quantization_config"] = BitsAndBytesConfig(
            load_in_4bit=True,
            bnb_4bit_quant_type="nf4",
            bnb_4bit_use_double_quant=True,
            bnb_4bit_compute_dtype=torch.bfloat16 if bf16_ok else torch.float16,
        )
    else:
        model_kwargs["quantization_config"] = BitsAndBytesConfig(load_in_8bit=True)
elif quantization == "bf16" and bf16_ok:
    model_kwargs["torch_dtype"] = torch.bfloat16
elif quantization == "fp16" and cuda_ok:
    model_kwargs["torch_dtype"] = torch.float16
else:
    model_kwargs["torch_dtype"] = "auto"

tokenizer = AutoTokenizer.from_pretrained(
    model_id,
    token=hf_token,
    trust_remote_code=trust_remote_code,
)
if tokenizer.pad_token is None and tokenizer.eos_token is not None:
    tokenizer.pad_token = tokenizer.eos_token

model = AutoModelForCausalLM.from_pretrained(model_id, **model_kwargs)
model.eval()

load_seconds = round(time.perf_counter() - t0, 2)
globals()["_STUDIO_STATE"] = {
    "model_id": model_id,
    "quantization": quantization,
    "model": model,
    "tokenizer": tokenizer,
}

vram_used = round(torch.cuda.memory_allocated(0) / (1024 ** 3), 2) if cuda_ok else 0.0
vram_total = round(torch.cuda.get_device_properties(0).total_memory / (1024 ** 3), 2) if cuda_ok else 0.0
gpu_name = torch.cuda.get_device_name(0) if cuda_ok else "CPU"

print("${JSON_SENTINEL}" + json.dumps({
    "ok": True,
    "modelId": model_id,
    "quantization": quantization,
    "loadSeconds": load_seconds,
    "gpuName": gpu_name,
    "vramUsedGb": vram_used,
    "vramTotalGb": vram_total,
    "cudaAvailable": cuda_ok,
}))
`.trim();
}

export function buildUnloadModelCode(): string {
  return `
import gc, json
import torch

for key_name in ("_STUDIO_STATE", "_STUDIO_IMAGE_STATE"):
    if key_name in globals():
        prev = globals()[key_name]
        if isinstance(prev, dict):
            for k in list(prev.keys()):
                prev[k] = None
        globals()[key_name] = {}

gc.collect()
cuda_ok = torch.cuda.is_available()
if cuda_ok:
    torch.cuda.empty_cache()
    torch.cuda.ipc_collect()

vram_used = round(torch.cuda.memory_allocated(0) / (1024 ** 3), 2) if cuda_ok else 0.0
vram_total = round(torch.cuda.get_device_properties(0).total_memory / (1024 ** 3), 2) if cuda_ok else 0.0

print("${JSON_SENTINEL}" + json.dumps({
    "ok": True,
    "loadedModel": None,
    "loadedModelKind": None,
    "quantization": None,
    "vramUsedGb": vram_used,
    "vramTotalGb": vram_total,
    "cudaAvailable": cuda_ok,
    "gpuName": torch.cuda.get_device_name(0) if cuda_ok else "CPU",
}))
`.trim();
}

export function buildChatInferenceCode(params: {
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
  config: GenerationConfig;
}): string {
  const safePayload = JSON.stringify({
    messages: params.messages,
    config: params.config,
  });

  return `
import json, time
import torch

state = globals().get("_STUDIO_STATE", {})
if not state.get("model") or not state.get("tokenizer"):
    print("${JSON_SENTINEL}" + json.dumps({"ok": False, "error": "No model loaded in this Colab session. Download & load a Hugging Face model first."}))
else:
    req = json.loads(${JSON.stringify(safePayload)})
    messages = req["messages"]
    cfg = req["config"]
    model = state["model"]
    tokenizer = state["tokenizer"]

    t0 = time.perf_counter()

    if hasattr(tokenizer, "apply_chat_template") and tokenizer.chat_template:
        prompt_text = tokenizer.apply_chat_template(
            messages,
            tokenize=False,
            add_generation_prompt=True,
        )
    else:
        prompt_text = "\\n".join(f"{m['role'].upper()}: {m['content']}" for m in messages) + "\\nASSISTANT:"

    inputs = tokenizer(prompt_text, return_tensors="pt")
    device = next(model.parameters()).device
    inputs = {k: v.to(device) for k, v in inputs.items()}
    input_len = inputs["input_ids"].shape[1]

    gen_kwargs = {
        "max_new_tokens": int(cfg.get("maxNewTokens", 512)),
        "repetition_penalty": float(cfg.get("repetitionPenalty", 1.05)),
        "pad_token_id": tokenizer.pad_token_id or tokenizer.eos_token_id,
    }
    do_sample = bool(cfg.get("doSample", True)) and float(cfg.get("temperature", 0.7)) > 0
    gen_kwargs["do_sample"] = do_sample
    if do_sample:
        gen_kwargs["temperature"] = max(0.05, float(cfg.get("temperature", 0.7)))
        gen_kwargs["top_p"] = float(cfg.get("topP", 0.9))

    with torch.inference_mode():
        output_ids = model.generate(**inputs, **gen_kwargs)

    new_tokens = output_ids[0][input_len:]
    reply = tokenizer.decode(new_tokens, skip_special_tokens=True).strip()
    latency_ms = int((time.perf_counter() - t0) * 1000)

    print("${JSON_SENTINEL}" + json.dumps({
        "ok": True,
        "reply": reply,
        "tokensGenerated": int(new_tokens.shape[0]),
        "latencyMs": latency_ms,
        "modelId": state.get("model_id"),
        "gpuName": torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU",
    }))
`.trim();
}
