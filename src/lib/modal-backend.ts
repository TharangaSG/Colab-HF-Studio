import { spawn } from "child_process";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import type {
  ColabCredentials,
  ColabRuntime,
  ColabSession,
  McpLogEntry,
  RuntimeSpec,
  RuntimeSpecKey,
  SubscriptionInfo,
} from "@/types/colab";

export const MODAL_RUNTIME_SPECS: RuntimeSpec[] = [
  {
    id: "MODAL:L4",
    specKey: { variant: "VARIANT_GPU", accelerator: "L4", shape: "SHAPE_STANDARD" },
    displayName: "Modal NVIDIA L4",
    accelerator: "L4",
    vramGb: 24,
    ramGb: 32,
    tier: "Pro",
    eligible: true,
    computeUnitsPerHour: "~$0.80/hr",
    description: "24 GB VRAM + BF16 + persistent HF Volume. Great value for 14B 4-bit, FLUX, Chroma & Qwen-Image.",
  },
  {
    id: "MODAL:T4",
    specKey: { variant: "VARIANT_GPU", accelerator: "T4", shape: "SHAPE_STANDARD" },
    displayName: "Modal NVIDIA T4",
    accelerator: "T4",
    vramGb: 16,
    ramGb: 16,
    tier: "Free",
    eligible: true,
    computeUnitsPerHour: "~$0.59/hr",
    description: "16 GB VRAM budget GPU. Runs 3B–7B LLMs, Realistic Vision V5.1/V6 & Pony V6 XL fast.",
  },
  {
    id: "MODAL:A10G",
    specKey: { variant: "VARIANT_GPU", accelerator: "A10G", shape: "SHAPE_STANDARD" },
    displayName: "Modal NVIDIA A10G",
    accelerator: "A10G",
    vramGb: 24,
    ramGb: 32,
    tier: "Pro",
    eligible: true,
    computeUnitsPerHour: "~$1.10/hr",
    description: "24 GB Ampere GPU with fast FP16/BF16 throughput for LLMs and diffusers.",
  },
  {
    id: "MODAL:L40S",
    specKey: { variant: "VARIANT_GPU", accelerator: "L40S", shape: "SHAPE_HIGHMEM" },
    displayName: "Modal NVIDIA L40S",
    accelerator: "L40S",
    vramGb: 48,
    ramGb: 64,
    tier: "Pro",
    eligible: true,
    computeUnitsPerHour: "~$1.95/hr",
    description: "48 GB Ada Lovelace GPU. Fits FLUX.1-dev, Chroma1-HD & 14B models in full BF16 with zero CPU offload.",
  },
  {
    id: "MODAL:A100-40GB",
    specKey: { variant: "VARIANT_GPU", accelerator: "A100-40GB", shape: "SHAPE_STANDARD" },
    displayName: "Modal NVIDIA A100 40GB",
    accelerator: "A100-40GB",
    vramGb: 40,
    ramGb: 64,
    tier: "Pro+",
    eligible: true,
    computeUnitsPerHour: "~$2.10/hr",
    description: "40 GB HBM2e datacenter GPU for fast inference and large diffusion models.",
  },
  {
    id: "MODAL:A100-80GB",
    specKey: { variant: "VARIANT_GPU", accelerator: "A100-80GB", shape: "SHAPE_HIGHMEM" },
    displayName: "Modal NVIDIA A100 80GB",
    accelerator: "A100-80GB",
    vramGb: 80,
    ramGb: 128,
    tier: "Pro+",
    eligible: true,
    computeUnitsPerHour: "~$2.50/hr",
    description: "80 GB HBM2e GPU for 32B–70B quantized models or multi-model pipelines.",
  },
  {
    id: "MODAL:H100",
    specKey: { variant: "VARIANT_GPU", accelerator: "H100", shape: "SHAPE_HIGHMEM" },
    displayName: "Modal NVIDIA H100 80GB",
    accelerator: "H100",
    vramGb: 80,
    ramGb: 128,
    tier: "Enterprise",
    eligible: true,
    computeUnitsPerHour: "~$3.95/hr",
    description: "Flagship 80 GB Hopper GPU with FP8/BF16 Tensor Cores for ultra-fast generation.",
  },
  {
    id: "MODAL:H200",
    specKey: { variant: "VARIANT_GPU", accelerator: "H200", shape: "SHAPE_HIGHMEM" },
    displayName: "Modal NVIDIA H200 141GB",
    accelerator: "H200",
    vramGb: 141,
    ramGb: 192,
    tier: "Enterprise",
    eligible: true,
    computeUnitsPerHour: "~$4.54/hr",
    description: "141 GB HBM3e flagship GPU for the heaviest models in full precision.",
  },
  {
    id: "MODAL:CPU",
    specKey: { variant: "VARIANT_CPU", accelerator: "NONE", shape: "SHAPE_STANDARD" },
    displayName: "Modal CPU Sandbox",
    accelerator: "CPU",
    vramGb: 0,
    ramGb: 16,
    tier: "Free",
    eligible: true,
    computeUnitsPerHour: "~$0.10/hr",
    description: "Lightweight CPU sandbox for quick scripts and tokenizer checks.",
  },
];

function resolveUvBin(): string | null {
  const localUv = path.join(os.homedir(), ".local", "bin", "uv");
  if (fs.existsSync(localUv)) return localUv;
  return null;
}

function resolveBridgeScript(): string {
  return path.join(process.cwd(), "scripts", "modal_bridge.py");
}

function makeModalLog(
  tool: string,
  req: unknown,
  res: unknown,
  durationMs: number,
  status: "ok" | "error" = "ok"
): McpLogEntry {
  return {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    tool: `modal:${tool}`,
    status,
    durationMs,
    requestPreview: JSON.stringify(req).slice(0, 260),
    responsePreview: (typeof res === "string" ? res : JSON.stringify(res)).slice(0, 320),
    mode: "modal",
  };
}

function buildModalEnv(credentials?: ColabCredentials): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PYTHONUNBUFFERED: "1",
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    MODAL_IMAGE_BUILDER_VERSION: process.env.MODAL_IMAGE_BUILDER_VERSION || "2025.06",
  };
  const tokenId = credentials?.modalTokenId?.trim() || process.env.MODAL_TOKEN_ID?.trim();
  const tokenSecret = credentials?.modalTokenSecret?.trim() || process.env.MODAL_TOKEN_SECRET?.trim();
  const appName = credentials?.modalAppName?.trim() || process.env.MODAL_APP_NAME?.trim();

  if (tokenId) env.MODAL_TOKEN_ID = tokenId;
  if (tokenSecret) env.MODAL_TOKEN_SECRET = tokenSecret;
  if (appName) env.MODAL_APP_NAME = appName;
  return env;
}

async function runModalBridge<T extends Record<string, unknown>>(
  bridgeArgs: string[],
  credentials?: ColabCredentials,
  options?: { stdin?: string; timeoutMs?: number }
): Promise<{ data: T; durationMs: number }> {
  const scriptPath = resolveBridgeScript();
  const uvBin = resolveUvBin();
  const cmd = uvBin ?? "python3";
  const args = uvBin ? ["run", "--quiet", "--with", "modal", "python3", scriptPath, ...bridgeArgs] : [scriptPath, ...bridgeArgs];
  const timeoutMs = options?.timeoutMs ?? 60000;
  const t0 = Date.now();

  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: buildModalEnv(credentials),
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill("SIGKILL");
        reject(new Error(`[Modal ${bridgeArgs[0]}] Timed out after ${Math.round(timeoutMs / 1000)}s`));
      }
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });
    child.on("close", (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const durationMs = Date.now() - t0;

      // Parse the last JSON line emitted by modal_bridge.py
      const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
      let parsed: Record<string, unknown> | null = null;
      for (let i = lines.length - 1; i >= 0; i--) {
        try {
          parsed = JSON.parse(lines[i]) as Record<string, unknown>;
          break;
        } catch {
          // keep scanning upward
        }
      }

      if (parsed && parsed.ok === true) {
        resolve({ data: parsed as T, durationMs });
        return;
      }

      const rawErr =
        (parsed && typeof parsed.error === "string" && parsed.error) ||
        stderr.trim() ||
        stdout.trim() ||
        `Modal bridge exited with code ${exitCode}`;

      if (rawErr.toLowerCase().includes("token missing") || rawErr.toLowerCase().includes("modal setup") || rawErr.toLowerCase().includes("autherror")) {
        reject(
          new Error(
            "Modal is not authenticated yet. Run `bash scripts/setup-modal-auth.sh` (or `modal setup`), OR enter MODAL_TOKEN_ID and MODAL_TOKEN_SECRET in Settings."
          )
        );
        return;
      }

      reject(new Error(`[Modal ${bridgeArgs[0]}] ${rawErr}`));
    });

    if (options?.stdin !== undefined) {
      child.stdin.write(options.stdin);
    }
    child.stdin.end();
  });
}

function mapSandboxToRuntime(sb: { id: string; gpu?: string; specId?: string; createdAt?: string; state?: string }): {
  runtime: ColabRuntime;
  session: ColabSession;
} {
  const gpu = sb.gpu || "L4";
  const specId = sb.specId || `MODAL:${gpu}`;
  const isCpu = gpu.toUpperCase() === "CPU" || gpu.toUpperCase() === "NONE";
  const specKey: RuntimeSpecKey = {
    variant: isCpu ? "VARIANT_CPU" : "VARIANT_GPU",
    accelerator: isCpu ? "NONE" : gpu,
    shape: "SHAPE_STANDARD",
  };
  return {
    runtime: {
      name: sb.id,
      runtimeSpec: specId,
      specKey,
      state: sb.state || "ACTIVE",
      accelerator: gpu,
      createdAt: sb.createdAt || undefined,
    },
    session: {
      name: sb.id,
      runtimeName: sb.id,
      sessionId: sb.id,
    },
  };
}

export function isModalSandboxLostError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes("not found") ||
    msg.includes("terminated") ||
    msg.includes("expired") ||
    msg.includes("sandbox") && msg.includes("no output")
  );
}

export async function modalGetStatus(credentials?: ColabCredentials): Promise<{
  subscription: SubscriptionInfo;
  specs: RuntimeSpec[];
  runtimes: ColabRuntime[];
  activeRuntime: ColabRuntime | null;
  activeSession: ColabSession | null;
  log: McpLogEntry;
}> {
  const appName = credentials?.modalAppName?.trim() || process.env.MODAL_APP_NAME || "colab-hf-studio";
  const { data, durationMs } = await runModalBridge<{
    ok: true;
    appName: string;
    appId: string;
    sandboxes: Array<{ id: string; gpu: string; specId: string; createdAt: string; state: string }>;
  }>(["status", "--app", appName], credentials, { timeoutMs: 45000 });

  const mapped = (data.sandboxes || []).map(mapSandboxToRuntime);
  const subscription: SubscriptionInfo = {
    tier: `Modal Cloud (${data.appName})`,
    computeUnitsRemaining: null,
  };

  return {
    subscription,
    specs: MODAL_RUNTIME_SPECS,
    runtimes: mapped.map((m) => m.runtime),
    activeRuntime: mapped[0]?.runtime ?? null,
    activeSession: mapped[0]?.session ?? null,
    log: makeModalLog("status", { app: appName }, { activeSandboxes: mapped.length }, durationMs),
  };
}

export async function modalCreateSandbox(
  runtimeSpec: string,
  specKey?: RuntimeSpecKey,
  credentials?: ColabCredentials
): Promise<{ runtime: ColabRuntime; session: ColabSession; log: McpLogEntry }> {
  const appName = credentials?.modalAppName?.trim() || process.env.MODAL_APP_NAME || "colab-hf-studio";
  const matched = MODAL_RUNTIME_SPECS.find((s) => s.id === runtimeSpec);
  const rawGpu =
    matched?.accelerator ||
    specKey?.accelerator ||
    (runtimeSpec.startsWith("MODAL:") ? runtimeSpec.slice(6) : "L4");
  const gpuArg = rawGpu.toUpperCase() === "CPU" || rawGpu.toUpperCase() === "NONE" ? "NONE" : rawGpu;
  const specId = matched?.id || (gpuArg === "NONE" ? "MODAL:CPU" : `MODAL:${gpuArg}`);

  // First launch may build & cache the Modal CUDA image (~2-4 min once); subsequent launches take ~5-15s
  const { data, durationMs } = await runModalBridge<{
    ok: true;
    sandbox: { id: string; gpu: string; specId: string; createdAt: string; state: string };
  }>(["create", "--app", appName, "--gpu", gpuArg, "--spec-id", specId], credentials, {
    timeoutMs: 480000,
  });

  const { runtime, session } = mapSandboxToRuntime(data.sandbox);
  return {
    runtime,
    session,
    log: makeModalLog("create_sandbox", { gpu: gpuArg, app: appName }, { sandboxId: runtime.name }, durationMs),
  };
}

export async function modalTerminateSandbox(
  sandboxId: string,
  credentials?: ColabCredentials
): Promise<{ deleted: boolean; log: McpLogEntry }> {
  const { durationMs } = await runModalBridge<{ ok: true; deleted: boolean }>(
    ["terminate", "--sandbox-id", sandboxId],
    credentials,
    { timeoutMs: 30000 }
  );
  return {
    deleted: true,
    log: makeModalLog("terminate_sandbox", { sandboxId }, { deleted: true }, durationMs),
  };
}

export async function modalExecCode(
  sandboxId: string,
  code: string,
  credentials?: ColabCredentials,
  timeoutSec = 120
): Promise<{ stdout: string; stderr: string; log: McpLogEntry }> {
  const { data, durationMs } = await runModalBridge<{
    ok: true;
    kernelOk?: boolean;
    stdout: string;
    stderr: string;
  }>(["exec", "--sandbox-id", sandboxId, "--timeout", String(timeoutSec)], credentials, {
    stdin: code,
    timeoutMs: Math.max(25000, (timeoutSec + 25) * 1000),
  });

  return {
    stdout: data.stdout ?? "",
    stderr: data.stderr ?? "",
    log: makeModalLog(
      "exec",
      { sandboxId, codeLines: code.split("\n").length },
      (data.stdout || data.stderr || "ok").slice(0, 320),
      durationMs,
      data.kernelOk === false ? "error" : "ok"
    ),
  };
}
