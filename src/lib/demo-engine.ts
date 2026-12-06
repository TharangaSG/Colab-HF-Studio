import crypto from "crypto";
import { CURATED_HF_MODELS, DEFAULT_RUNTIME_SPECS } from "@/lib/models";
import type {
  ColabRuntime,
  ColabSession,
  GenerationConfig,
  GpuTelemetry,
  McpLogEntry,
  QuantizationMode,
  SubscriptionInfo,
} from "@/types/colab";

interface DemoState {
  runtime: ColabRuntime | null;
  session: ColabSession | null;
  specId: string;
  loadedModel: string | null;
  quantization: QuantizationMode | null;
  depsInstalled: boolean;
  computeUnitsRemaining: number;
}

const globalForDemo = globalThis as unknown as { __colabDemoState?: DemoState };

function getState(): DemoState {
  if (!globalForDemo.__colabDemoState) {
    globalForDemo.__colabDemoState = {
      runtime: {
        name: "runtimes/demo-t4-01",
        runtimeSpec: "VARIANT_GPU:T4:SHAPE_STANDARD",
        specKey: { variant: "VARIANT_GPU", accelerator: "T4", shape: "SHAPE_STANDARD" },
        state: "ACTIVE",
        accelerator: "T4",
        createdAt: new Date().toISOString(),
      },
      session: {
        name: "runtimes/demo-t4-01/sessions/hf-studio-session",
        runtimeName: "runtimes/demo-t4-01",
        sessionId: "hf-studio-session",
      },
      specId: "VARIANT_GPU:T4:SHAPE_STANDARD",
      loadedModel: null,
      quantization: null,
      depsInstalled: true,
      computeUnitsRemaining: 98.4,
    };
  }
  return globalForDemo.__colabDemoState;
}

function makeLog(tool: string, args: unknown, response: unknown, durationMs: number): McpLogEntry {
  return {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    tool,
    status: "ok",
    durationMs,
    requestPreview: JSON.stringify(args).slice(0, 260),
    responsePreview: JSON.stringify(response).slice(0, 320),
    mode: "demo",
  };
}

export function demoGetStatus() {
  const s = getState();
  const spec = DEFAULT_RUNTIME_SPECS.find((r) => r.id === s.specId) ?? DEFAULT_RUNTIME_SPECS[0];
  const modelPreset = CURATED_HF_MODELS.find((m) => m.id === s.loadedModel);
  const vramUsed = s.loadedModel
    ? Number(
        Math.min(
          Math.max(spec.vramGb - 1.2, 0),
          (modelPreset?.minVramGb ?? 4.8) * (s.quantization === "fp16" ? 1.55 : s.quantization === "8bit" ? 1.2 : 0.85)
        ).toFixed(2)
      )
    : spec.vramGb > 0
      ? 0.42
      : 0;

  const telemetry: GpuTelemetry | null = s.runtime
    ? {
        gpuName: spec.displayName,
        vramUsedGb: vramUsed,
        vramTotalGb: spec.vramGb,
        utilizationPct: s.loadedModel ? 18 : 2,
        temperatureC: spec.vramGb > 0 ? (s.loadedModel ? 48 : 34) : null,
        cudaAvailable: spec.vramGb > 0,
        loadedModel: s.loadedModel,
        quantization: s.quantization,
        hfCacheGb: s.loadedModel ? 4.35 : 0.12,
      }
    : null;

  const subscription: SubscriptionInfo = {
    tier: "Colab Pro (Demo Preview)",
    computeUnitsRemaining: Number(s.computeUnitsRemaining.toFixed(2)),
    eligibleAccelerators: ["CPU", "T4", "L4", "A100"],
  };

  return {
    subscription,
    specs: DEFAULT_RUNTIME_SPECS,
    runtimes: s.runtime ? [s.runtime] : [],
    activeRuntime: s.runtime,
    activeSession: s.session,
    telemetry,
    logs: [
      makeLog("list_runtime_specs", {}, { count: DEFAULT_RUNTIME_SPECS.length }, 42),
      makeLog("list_runtimes", {}, { active: s.runtime?.name ?? null }, 35),
    ],
  };
}

export function demoSwitchRuntime(runtimeSpec: string) {
  const s = getState();
  const spec = DEFAULT_RUNTIME_SPECS.find((r) => r.id === runtimeSpec) ?? DEFAULT_RUNTIME_SPECS[0];
  const logs: McpLogEntry[] = [];

  if (s.runtime) {
    logs.push(makeLog("delete_runtime", { name: s.runtime.name }, { deleted: true }, 180));
  }

  const runtimeId = `demo-${spec.accelerator.toLowerCase()}-${Math.floor(100 + Math.random() * 900)}`;
  s.specId = spec.id;
  s.runtime = {
    name: `runtimes/${runtimeId}`,
    runtimeSpec: spec.id,
    state: "ACTIVE",
    accelerator: spec.accelerator,
    createdAt: new Date().toISOString(),
  };
  s.session = {
    name: `${s.runtime.name}/sessions/hf-studio-session`,
    runtimeName: s.runtime.name,
    sessionId: "hf-studio-session",
  };
  s.loadedModel = null;
  s.quantization = null;

  logs.push(
    makeLog("create_runtime", { requestId: crypto.randomUUID(), runtime: { runtimeSpec: spec.id } }, s.runtime, 640),
    makeLog("create_session", { parent: s.runtime.name, sessionId: "hf-studio-session" }, s.session, 210)
  );

  return {
    runtime: s.runtime,
    session: s.session,
    telemetry: demoGetStatus().telemetry,
    logs,
  };
}

export function demoDeleteRuntime() {
  const s = getState();
  const oldName = s.runtime?.name ?? "runtimes/none";
  s.runtime = null;
  s.session = null;
  s.loadedModel = null;
  s.quantization = null;
  return {
    deleted: true,
    logs: [makeLog("delete_runtime", { name: oldName }, { deleted: true }, 155)],
  };
}

export function demoLoadModel(modelId: string, quantization: QuantizationMode) {
  const s = getState();
  if (!s.runtime) {
    throw new Error("No active Colab runtime. Provision a GPU runtime first.");
  }
  s.loadedModel = modelId;
  s.quantization = quantization;
  s.computeUnitsRemaining = Math.max(0, s.computeUnitsRemaining - 0.15);

  const telemetry = demoGetStatus().telemetry!;
  const log = makeLog(
    "execute_code",
    { session: s.session?.name, action: "load_hf_model", modelId, quantization },
    { ok: true, modelId, quantization, vramUsedGb: telemetry.vramUsedGb, loadSeconds: 11.4 },
    820
  );

  return {
    ok: true,
    modelId,
    quantization,
    loadSeconds: 11.4,
    telemetry,
    logs: [log],
  };
}

export function demoUnloadModel() {
  const s = getState();
  s.loadedModel = null;
  s.quantization = null;
  const telemetry = demoGetStatus().telemetry;
  return {
    ok: true,
    telemetry,
    logs: [makeLog("execute_code", { session: s.session?.name, action: "unload_model" }, { ok: true, cleared: true }, 110)],
  };
}

export function demoChat(
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
  config: GenerationConfig
) {
  const s = getState();
  if (!s.loadedModel) {
    throw new Error("No Hugging Face model is loaded yet. Pick a model and click 'Download & Load Model'.");
  }
  const spec = DEFAULT_RUNTIME_SPECS.find((r) => r.id === s.specId) ?? DEFAULT_RUNTIME_SPECS[0];
  const lastUser = [...messages].reverse().find((m) => m.role === "user")?.content ?? "";

  const reply = [
    `**[Demo Mode · ${s.loadedModel} on ${spec.displayName} (${s.quantization ?? "4bit"})]**`,
    "",
    `You asked: *"${lastUser.slice(0, 180)}${lastUser.length > 180 ? "…" : ""}"*`,
    "",
    `In **Live Colab MCP Mode**, this prompt is sent through \`POST https://colaboratory.googleapis.com/mcp\` using MCP tool \`execute_code\` on session \`${s.session?.name}\`, running \`AutoModelForCausalLM.generate()\` directly on your Google Colab **${spec.displayName}** with:`,
    `- \`temperature\`: ${config.temperature} · \`top_p\`: ${config.topP} · \`max_new_tokens\`: ${config.maxNewTokens}`,
    "",
    "Click **Colab MCP Settings** in the top bar and switch to **Live Colab MCP** with your Google Colab OAuth token + GCP Project ID to execute real Hugging Face inference on Colab GPUs.",
  ].join("\n");

  const latencyMs = 460;
  const tokensGenerated = Math.max(48, Math.round(reply.length / 4));

  return {
    ok: true,
    reply,
    latencyMs,
    tokensGenerated,
    modelId: s.loadedModel,
    gpuName: spec.displayName,
    logs: [
      makeLog(
        "execute_code",
        { session: s.session?.name, action: "hf_generate", promptChars: lastUser.length, maxNewTokens: config.maxNewTokens },
        { ok: true, tokensGenerated, latencyMs },
        latencyMs
      ),
    ],
  };
}

export function demoExecCode(code: string) {
  const s = getState();
  const stdout = `[Demo Mode] Executed ${code.split("\n").length} line(s) on ${s.session?.name ?? "no-session"}.\nSwitch to Live Colab MCP mode to execute real Python on Google Colab.`;
  return {
    stdout,
    stderr: "",
    logs: [makeLog("execute_code", { session: s.session?.name, codePreview: code.slice(0, 140) }, { stdout }, 190)],
  };
}
