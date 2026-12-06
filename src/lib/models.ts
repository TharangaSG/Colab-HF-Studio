import type { HfModelPreset, ImageModelPreset, RuntimeSpec, RuntimeSpecKey } from "@/types/colab";

export function formatRuntimeSpecId(key: RuntimeSpecKey): string {
  return `${key.variant || "VARIANT_UNSPECIFIED"}:${key.accelerator || "NONE"}:${key.shape || "SHAPE_STANDARD"}`;
}

export function parseRuntimeSpecId(id: string): RuntimeSpecKey {
  const parts = id.split("#")[0].split(":");
  if (parts.length === 3) {
    return {
      variant: parts[0],
      accelerator: parts[1],
      shape: parts[2] && parts[2] !== "DEFAULT" ? parts[2] : "SHAPE_STANDARD",
    };
  }
  const upper = id.toUpperCase();
  if (upper.includes("CPU") || upper.includes("NONE")) {
    return { variant: "VARIANT_CPU", accelerator: "NONE", shape: "SHAPE_STANDARD" };
  }
  const accel = upper.includes("H100")
    ? "H100"
    : upper.includes("A100")
      ? "A100"
      : upper.includes("L4")
        ? "L4"
        : "T4";
  return { variant: "VARIANT_GPU", accelerator: accel, shape: "SHAPE_STANDARD" };
}

export const CURATED_HF_MODELS: HfModelPreset[] = [
  {
    id: "Qwen/Qwen2.5-3B-Instruct",
    name: "Qwen 2.5 3B Instruct",
    author: "Qwen",
    params: "3B",
    minVramGb: 4,
    task: "chat",
    recommendedQuant: "fp16",
    description: "Fast, capable multilingual chat model. Runs effortlessly on Colab Free T4.",
  },
  {
    id: "Qwen/Qwen2.5-7B-Instruct",
    name: "Qwen 2.5 7B Instruct",
    author: "Qwen",
    params: "7.6B",
    minVramGb: 7,
    task: "chat",
    recommendedQuant: "4bit",
    description: "Strong general assistant; fits comfortably in 15 GB T4 VRAM with 4-bit NF4.",
  },
  {
    id: "Qwen/Qwen2.5-Coder-7B-Instruct",
    name: "Qwen 2.5 Coder 7B",
    author: "Qwen",
    params: "7.6B",
    minVramGb: 7,
    task: "code",
    recommendedQuant: "4bit",
    description: "Specialized for TypeScript, Python, debugging, and code generation.",
  },
  {
    id: "deepseek-ai/DeepSeek-R1-Distill-Qwen-7B",
    name: "DeepSeek R1 Distill 7B",
    author: "deepseek-ai",
    params: "7.6B",
    minVramGb: 7,
    task: "reasoning",
    recommendedQuant: "4bit",
    description: "Step-by-step chain-of-thought reasoning distilled into a compact 7B footprint.",
  },
  {
    id: "mistralai/Mistral-7B-Instruct-v0.3",
    name: "Mistral 7B Instruct v0.3",
    author: "mistralai",
    params: "7.2B",
    minVramGb: 7,
    task: "chat",
    recommendedQuant: "4bit",
    description: "Reliable 7B instruction-tuned model with 32K context window.",
  },
  {
    id: "meta-llama/Llama-3.2-3B-Instruct",
    name: "Llama 3.2 3B Instruct",
    author: "meta-llama",
    params: "3.2B",
    minVramGb: 5,
    task: "chat",
    gated: true,
    recommendedQuant: "fp16",
    description: "Meta's lightweight instruction model. Requires a Hugging Face token with license access.",
  },
  {
    id: "google/gemma-2-2b-it",
    name: "Gemma 2 2B IT",
    author: "google",
    params: "2.6B",
    minVramGb: 4,
    task: "chat",
    gated: true,
    recommendedQuant: "bf16",
    description: "Compact Google Gemma 2 model. Requires accepting license on Hugging Face.",
  },
  {
    id: "nicoboss/Qwen3-14B-Uncensored",
    name: "Qwen3 14B Uncensored",
    author: "nicoboss",
    params: "14.8B",
    minVramGb: 10,
    task: "chat",
    recommendedQuant: "4bit",
    description: "Uncensored Qwen3-14B (6-shard safetensors). Use 4-bit NF4 on T4/L4 or BF16 on A100/H100.",
  },
  {
    id: "Qwen/Qwen2.5-14B-Instruct",
    name: "Qwen 2.5 14B Instruct",
    author: "Qwen",
    params: "14.7B",
    minVramGb: 12,
    task: "chat",
    recommendedQuant: "4bit",
    description: "High-accuracy 14B model. Recommended on Colab L4 (22.5 GB) or A100 (40 GB).",
  },
  {
    id: "TinyLlama/TinyLlama-1.1B-Chat-v1.0",
    name: "TinyLlama 1.1B Chat",
    author: "TinyLlama",
    params: "1.1B",
    minVramGb: 2.5,
    task: "chat",
    recommendedQuant: "fp16",
    description: "Ultra-fast download & load (< 20s) for testing Colab pipelines or CPU fallback.",
  },
];

export const CURATED_IMAGE_MODELS: ImageModelPreset[] = [
  {
    id: "Qwen/Qwen-Image-Edit-2509",
    name: "Qwen-Image-Edit 2509 (Best Editor)",
    author: "Qwen",
    architecture: "Qwen-Edit · Diffusers",
    engine: "diffusers",
    minVramGb: 16,
    defaultSteps: 32,
    defaultGuidance: 4.0,
    defaultWidth: 1024,
    defaultHeight: 1024,
    supportsEdit: true,
    recommendedQuant: "4bit",
    description:
      "Apache-2.0 instruction-based image editor (QwenImageEditPlusPipeline). Preserves identity, lighting & text. Upload an image to edit.",
  },
  {
    id: "Tongyi-MAI/Z-Image-Turbo",
    name: "Z-Image Turbo (6B)",
    author: "Tongyi-MAI",
    architecture: "Z-Image · Diffusers",
    engine: "diffusers",
    minVramGb: 10,
    defaultSteps: 9,
    defaultGuidance: 0.0,
    defaultWidth: 1024,
    defaultHeight: 1024,
    supportsEdit: true,
    recommendedQuant: "4bit",
    description:
      "Fast 9-step Apache-2.0 6B DiT (CFG 0.0) with sharp photorealism, text rendering & img2img editing. Zero compile, no HF token.",
  },
  {
    id: "SG161222/RealVisXL_V5.0",
    name: "RealVisXL V5.0",
    author: "SG161222",
    architecture: "SDXL · Diffusers",
    engine: "diffusers",
    minVramGb: 8,
    defaultSteps: 25,
    defaultGuidance: 5.0,
    defaultWidth: 1024,
    defaultHeight: 1024,
    supportsEdit: true,
    recommendedQuant: "fp16",
    description:
      "Top photorealistic uncensored SDXL model (big upgrade over SD1.5 Realistic Vision). Fast on T4/L4 with img2img editing.",
  },
  {
    id: "RunDiffusion/Juggernaut-XL-v9",
    name: "Juggernaut XL v9",
    author: "RunDiffusion",
    architecture: "SDXL · Diffusers",
    engine: "diffusers",
    minVramGb: 8,
    defaultSteps: 28,
    defaultGuidance: 5.0,
    defaultWidth: 1024,
    defaultHeight: 1024,
    supportsEdit: true,
    recommendedQuant: "fp16",
    description:
      "Cinematic, photorealistic SDXL all-rounder with rich lighting & img2img editing. Runs fast in FP16 on T4/L4.",
  },
  {
    id: "shuttleai/shuttle-3.1-aesthetic",
    name: "Shuttle 3.1 Aesthetic (4-Step FLUX)",
    author: "shuttleai",
    architecture: "FLUX · Diffusers",
    engine: "diffusers",
    minVramGb: 12,
    defaultSteps: 4,
    defaultGuidance: 3.5,
    defaultWidth: 1024,
    defaultHeight: 1024,
    supportsEdit: true,
    recommendedQuant: "4bit",
    description:
      "Uncensored 4-step FLUX-based aesthetic model — FLUX quality in seconds, no HF token required, supports img2img.",
  },
  {
    id: "Laxhar/noobai-XL-1.1",
    name: "NoobAI XL 1.1",
    author: "Laxhar",
    architecture: "SDXL · Diffusers",
    engine: "diffusers",
    minVramGb: 8,
    defaultSteps: 28,
    defaultGuidance: 6.0,
    defaultWidth: 1024,
    defaultHeight: 1024,
    supportsEdit: true,
    recommendedQuant: "fp16",
    description:
      "Next-gen Illustrious/SDXL anime & illustration powerhouse (upgrade over Pony V6 XL) with img2img editing.",
  },
  {
    id: "lodestones/Chroma1-HD",
    name: "Chroma1-HD",
    author: "lodestones",
    architecture: "Chroma · Diffusers",
    engine: "diffusers",
    minVramGb: 12,
    defaultSteps: 28,
    defaultGuidance: 4.0,
    defaultWidth: 1024,
    defaultHeight: 1024,
    supportsEdit: true,
    recommendedQuant: "4bit",
    description: "Uncensored Apache-2.0 FLUX-derived Chroma1-HD pipeline. Use 4-bit on T4/L4 or BF16 on A100.",
  },
  {
    id: "black-forest-labs/FLUX.1-dev",
    name: "FLUX.1-dev",
    author: "black-forest-labs",
    architecture: "FLUX.1 · Diffusers",
    engine: "diffusers",
    minVramGb: 12,
    gated: true,
    defaultSteps: 28,
    defaultGuidance: 3.5,
    defaultWidth: 1024,
    defaultHeight: 1024,
    supportsEdit: true,
    recommendedQuant: "4bit",
    description: "Flagship 12B flow-matching image model with txt2img & img2img editing. Requires HF_TOKEN.",
  },
  {
    id: "LyliaEngine/Pony_Diffusion_V6_XL",
    name: "Pony Diffusion V6 XL",
    author: "LyliaEngine",
    architecture: "SDXL · Diffusers",
    engine: "diffusers",
    minVramGb: 7,
    defaultSteps: 28,
    defaultGuidance: 7.0,
    defaultWidth: 1024,
    defaultHeight: 1024,
    supportsEdit: true,
    recommendedQuant: "fp16",
    description: "Public Hugging Face SDXL Pony V6 XL (AstraliteHeart repo is private). Fast on T4/L4 with img2img editing.",
  },
  {
    id: "SG161222/Realistic_Vision_V5.1_noVAE",
    name: "Realistic Vision V5.1",
    author: "SG161222",
    architecture: "SD 1.5 · Diffusers",
    engine: "diffusers",
    minVramGb: 4,
    defaultSteps: 25,
    defaultGuidance: 7.0,
    defaultWidth: 768,
    defaultHeight: 768,
    supportsEdit: true,
    recommendedQuant: "fp16",
    description: "Fast photorealistic SD 1.5 model with txt2img & img2img editing. Runs effortlessly on T4.",
  },
  {
    id: "SG161222/Realistic_Vision_V6.0_B1_noVAE",
    name: "Realistic Vision V6.0 B1",
    author: "SG161222",
    architecture: "SD 1.5 · Diffusers",
    engine: "diffusers",
    minVramGb: 4,
    defaultSteps: 25,
    defaultGuidance: 7.0,
    defaultWidth: 768,
    defaultHeight: 768,
    supportsEdit: true,
    recommendedQuant: "fp16",
    description: "Photorealistic V6.0 B1 SD 1.5 checkpoint with txt2img & img2img editing.",
  },
  {
    id: "AtomicChat/Qwen-Image-2.1-Turbo-Uncensored-GGUF",
    name: "Qwen-Image 2.1 Turbo Uncensored (GGUF)",
    author: "AtomicChat",
    architecture: "Qwen-Image 2.1 · sd.cpp",
    engine: "sdcpp-qwen-image",
    minVramGb: 12,
    defaultSteps: 8,
    defaultGuidance: 1.0,
    defaultWidth: 1024,
    defaultHeight: 1024,
    supportsEdit: true,
    recommendedQuant: "4bit",
    description:
      "8-step Turbo GGUF via stable-diffusion.cpp with vision-based image editing (one-time CUDA sd-cli compile).",
  },
];

export function detectImageEngine(modelId: string): "diffusers" | "sdcpp-qwen-image" {
  const lower = modelId.toLowerCase();
  if (lower.includes("qwen-image") && lower.includes("gguf")) {
    return "sdcpp-qwen-image";
  }
  return "diffusers";
}

export const DEFAULT_RUNTIME_SPECS: RuntimeSpec[] = [
  {
    id: "VARIANT_GPU:T4:SHAPE_STANDARD",
    specKey: { variant: "VARIANT_GPU", accelerator: "T4", shape: "SHAPE_STANDARD" },
    displayName: "NVIDIA T4 GPU",
    accelerator: "T4",
    vramGb: 15,
    ramGb: 12.7,
    tier: "Free",
    eligible: true,
    computeUnitsPerHour: "~1.96 CU/hr",
    description: "Best value for 1B–7B models (4-bit/FP16). Available on Colab Free & Pro.",
  },
  {
    id: "VARIANT_GPU:L4:SHAPE_STANDARD",
    specKey: { variant: "VARIANT_GPU", accelerator: "L4", shape: "SHAPE_STANDARD" },
    displayName: "NVIDIA L4 GPU",
    accelerator: "L4",
    vramGb: 22.5,
    ramGb: 53,
    tier: "Pro",
    eligible: true,
    computeUnitsPerHour: "~4.82 CU/hr",
    description: "Ada Lovelace GPU with 22.5 GB VRAM & BF16 support. Ideal for 7B–14B models.",
  },
  {
    id: "VARIANT_GPU:A100:SHAPE_STANDARD",
    specKey: { variant: "VARIANT_GPU", accelerator: "A100", shape: "SHAPE_STANDARD" },
    displayName: "NVIDIA A100 GPU",
    accelerator: "A100",
    vramGb: 40,
    ramGb: 83.5,
    tier: "Pro+",
    eligible: true,
    computeUnitsPerHour: "~11.77 CU/hr",
    description: "High-bandwidth datacenter GPU for 14B–32B models, BF16, and fast batching.",
  },
  {
    id: "VARIANT_GPU:H100:SHAPE_STANDARD",
    specKey: { variant: "VARIANT_GPU", accelerator: "H100", shape: "SHAPE_STANDARD" },
    displayName: "NVIDIA H100 GPU",
    accelerator: "H100",
    vramGb: 80,
    ramGb: 167,
    tier: "Pro+",
    eligible: false,
    computeUnitsPerHour: "~26.0 CU/hr",
    description: "Flagship 80 GB Hopper GPU for 32B–70B quantized models (Colab Pro+).",
  },
  {
    id: "VARIANT_CPU:NONE:SHAPE_STANDARD",
    specKey: { variant: "VARIANT_CPU", accelerator: "NONE", shape: "SHAPE_STANDARD" },
    displayName: "Standard CPU",
    accelerator: "CPU",
    vramGb: 0,
    ramGb: 12.7,
    tier: "Free",
    eligible: true,
    computeUnitsPerHour: "~0.07 CU/hr",
    description: "Lightweight CPU runtime for small models, tokenizer tests, and minimal cost.",
  },
];

const HF_REPO_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/;

export function isValidHfRepoId(repoId: string): boolean {
  return HF_REPO_ID_REGEX.test(repoId.trim());
}
