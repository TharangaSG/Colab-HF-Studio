export type ConnectionMode = "cli" | "mcp" | "modal" | "demo";

export type ComputePlatform = "colab" | "modal";

export type ModelKind = "llm" | "image";

export type ImageEngine = "diffusers" | "sdcpp-qwen-image";

export type QuantizationMode = "4bit" | "8bit" | "fp16" | "bf16" | "auto";

export interface ColabCredentials {
  oauthToken?: string;
  quotaProject?: string;
  mcpUrl?: string;
  hfToken?: string;
  modalTokenId?: string;
  modalTokenSecret?: string;
  modalAppName?: string;
}

export interface RuntimeSpecKey {
  variant: string;
  accelerator: string;
  shape?: string;
}

export interface RuntimeSpec {
  id: string;
  specKey: RuntimeSpecKey;
  displayName: string;
  accelerator: string;
  vramGb: number;
  ramGb?: number;
  tier: "Free" | "Pro" | "Pro+" | "Enterprise" | "Custom";
  eligible: boolean;
  computeUnitsPerHour?: string;
  description?: string;
}

export interface ColabRuntime {
  name: string;
  runtimeSpec: string;
  specKey?: RuntimeSpecKey;
  state: string;
  accelerator?: string;
  createdAt?: string;
}

export interface ColabSession {
  name: string;
  runtimeName: string;
  sessionId: string;
}

export interface SubscriptionInfo {
  tier: string;
  computeUnitsRemaining?: number | null;
  eligibleAccelerators?: string[];
  raw?: unknown;
}

export interface GpuTelemetry {
  gpuName: string;
  vramUsedGb: number;
  vramTotalGb: number;
  utilizationPct: number;
  temperatureC?: number | null;
  cudaAvailable: boolean;
  loadedModel: string | null;
  loadedModelKind?: ModelKind | null;
  quantization: QuantizationMode | null;
  hfCacheGb?: number | null;
}

export interface ImageModelPreset {
  id: string;
  name: string;
  author: string;
  architecture: string;
  engine: ImageEngine;
  minVramGb: number;
  gated?: boolean;
  defaultSteps: number;
  defaultGuidance: number;
  defaultWidth: number;
  defaultHeight: number;
  supportsEdit: boolean;
  recommendedQuant: QuantizationMode;
  description: string;
  downloads?: number;
}

export interface ImageGenConfig {
  prompt: string;
  negativePrompt: string;
  width: number;
  height: number;
  steps: number;
  guidanceScale: number;
  strength: number;
  seed: number | null;
}

export interface GeneratedImageItem {
  id: string;
  prompt: string;
  negativePrompt?: string;
  mode: "txt2img" | "img2img";
  modelId: string;
  gpuName?: string;
  width: number;
  height: number;
  steps: number;
  guidanceScale: number;
  strength?: number;
  seed: number;
  latencyMs: number;
  imageDataUrl: string;
  inputImageDataUrl?: string;
  createdAt: string;
}

export interface HfModelPreset {
  id: string;
  name: string;
  author: string;
  params: string;
  minVramGb: number;
  task: "chat" | "code" | "reasoning";
  gated?: boolean;
  recommendedQuant: QuantizationMode;
  description: string;
  downloads?: number;
  likes?: number;
}

export interface GenerationConfig {
  systemPrompt: string;
  temperature: number;
  topP: number;
  maxNewTokens: number;
  repetitionPenalty: number;
  doSample: boolean;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  createdAt: string;
  latencyMs?: number;
  tokensGenerated?: number;
  modelId?: string;
  gpuName?: string;
}

export interface McpLogEntry {
  id: string;
  timestamp: string;
  tool: string;
  status: "ok" | "error";
  durationMs: number;
  requestPreview: string;
  responsePreview: string;
  mode: ConnectionMode;
}
