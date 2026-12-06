import { execFile, spawn } from "child_process";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { promisify } from "util";
import { formatRuntimeSpecId, parseRuntimeSpecId } from "@/lib/models";
import type {
  ColabRuntime,
  ColabSession,
  McpLogEntry,
  RuntimeSpec,
  RuntimeSpecKey,
  SubscriptionInfo,
} from "@/types/colab";

const execFileAsync = promisify(execFile);

function resolveColabBin(): string {
  if (process.env.COLAB_CLI_BIN) return process.env.COLAB_CLI_BIN;
  const localBin = path.join(os.homedir(), ".local", "bin", "colab");
  if (fs.existsSync(localBin)) return localBin;
  return "colab";
}

function makeCliLog(tool: string, req: unknown, res: unknown, durationMs: number, status: "ok" | "error" = "ok"): McpLogEntry {
  return {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    tool: `cli:${tool}`,
    status,
    durationMs,
    requestPreview: JSON.stringify(req).slice(0, 260),
    responsePreview: (typeof res === "string" ? res : JSON.stringify(res)).slice(0, 320),
    mode: "cli",
  };
}

export const CLI_RUNTIME_SPECS: RuntimeSpec[] = [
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
    description: "22.5 GB VRAM + 53 GB RAM + BF16. Ideal for 7B–14B models (Qwen3-14B 4-bit).",
  },
  {
    id: "VARIANT_GPU:T4:SHAPE_STANDARD",
    specKey: { variant: "VARIANT_GPU", accelerator: "T4", shape: "SHAPE_STANDARD" },
    displayName: "NVIDIA T4 GPU (Standard)",
    accelerator: "T4",
    vramGb: 15,
    ramGb: 12.7,
    tier: "Free",
    eligible: true,
    computeUnitsPerHour: "~1.96 CU/hr",
    description: "Best value for 1B–7B models (4-bit/FP16).",
  },
  {
    id: "VARIANT_GPU:T4:SHAPE_HIGHMEM",
    specKey: { variant: "VARIANT_GPU", accelerator: "T4", shape: "SHAPE_HIGHMEM" },
    displayName: "NVIDIA T4 GPU (High-RAM)",
    accelerator: "T4",
    vramGb: 15,
    ramGb: 51,
    tier: "Pro",
    eligible: true,
    computeUnitsPerHour: "~2.90 CU/hr",
    description: "15 GB VRAM with 51 GB system RAM so large shards never OOM during load.",
  },
  {
    id: "VARIANT_GPU:A100:SHAPE_STANDARD",
    specKey: { variant: "VARIANT_GPU", accelerator: "A100", shape: "SHAPE_STANDARD" },
    displayName: "NVIDIA A100 GPU (Standard)",
    accelerator: "A100",
    vramGb: 40,
    ramGb: 83.5,
    tier: "Pro",
    eligible: true,
    computeUnitsPerHour: "~11.77 CU/hr",
    description: "40 GB HBM2e datacenter GPU for 14B–32B models & BF16.",
  },
  {
    id: "VARIANT_GPU:A100:SHAPE_HIGHMEM",
    specKey: { variant: "VARIANT_GPU", accelerator: "A100", shape: "SHAPE_HIGHMEM" },
    displayName: "NVIDIA A100 GPU (High-RAM)",
    accelerator: "A100",
    vramGb: 40,
    ramGb: 167,
    tier: "Pro",
    eligible: true,
    computeUnitsPerHour: "~13.0 CU/hr",
    description: "40 GB VRAM + High-RAM for heavy models and datasets.",
  },
  {
    id: "VARIANT_GPU:G4:SHAPE_STANDARD",
    specKey: { variant: "VARIANT_GPU", accelerator: "G4", shape: "SHAPE_STANDARD" },
    displayName: "NVIDIA G4 GPU",
    accelerator: "G4",
    vramGb: 24,
    ramGb: 48,
    tier: "Pro",
    eligible: true,
    computeUnitsPerHour: "~5.0 CU/hr",
    description: "Colab Pro GPU accelerator.",
  },
  {
    id: "VARIANT_GPU:H100:SHAPE_STANDARD",
    specKey: { variant: "VARIANT_GPU", accelerator: "H100", shape: "SHAPE_STANDARD" },
    displayName: "NVIDIA H100 GPU",
    accelerator: "H100",
    vramGb: 80,
    ramGb: 167,
    tier: "Pro+",
    eligible: true,
    computeUnitsPerHour: "~26.0 CU/hr",
    description: "80 GB Hopper GPU (requires Colab Pro+ entitlement).",
  },
  {
    id: "VARIANT_TPU:V5E1:SHAPE_STANDARD",
    specKey: { variant: "VARIANT_TPU", accelerator: "V5E1", shape: "SHAPE_STANDARD" },
    displayName: "Google TPU V5E1",
    accelerator: "V5E1",
    vramGb: 16,
    ramGb: 48,
    tier: "Pro",
    eligible: true,
    description: "TPU v5e-1 runtime.",
  },
  {
    id: "VARIANT_CPU:NONE:SHAPE_STANDARD",
    specKey: { variant: "VARIANT_CPU", accelerator: "NONE", shape: "SHAPE_STANDARD" },
    displayName: "CPU Runtime (Standard)",
    accelerator: "CPU",
    vramGb: 0,
    ramGb: 12.7,
    tier: "Free",
    eligible: true,
    computeUnitsPerHour: "~0.07 CU/hr",
    description: "Low-cost CPU runtime for lightweight testing.",
  },
  {
    id: "VARIANT_CPU:NONE:SHAPE_HIGHMEM",
    specKey: { variant: "VARIANT_CPU", accelerator: "NONE", shape: "SHAPE_HIGHMEM" },
    displayName: "CPU Runtime (High-RAM)",
    accelerator: "CPU",
    vramGb: 0,
    ramGb: 51,
    tier: "Pro",
    eligible: true,
    computeUnitsPerHour: "~0.11 CU/hr",
    description: "High-RAM CPU runtime.",
  },
];

async function runColabCmd(
  args: string[],
  timeoutMs = 30000
): Promise<{ stdout: string; stderr: string; durationMs: number }> {
  const bin = resolveColabBin();
  const t0 = Date.now();
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024,
      env: {
        ...process.env,
        NO_COLOR: "1",
        FORCE_COLOR: "0",
        COLAB_CLI_ASSIGN_RETRIES: "1",
        COLAB_CLI_RETRY_BACKOFF: "3",
        COLAB_CLI_REQUEST_TIMEOUT: "45",
      },
    });
    return { stdout, stderr, durationMs: Date.now() - t0 };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; killed?: boolean; message?: string };
    const combined = [e.stderr, e.stdout].filter(Boolean).join("\n").trim();
    if (e.killed || combined.includes("503") || combined.includes("502") || combined.includes("504")) {
      throw new Error(
        combined ||
          "Google Colab returned HTTP 503 / timed out allocating that GPU (pool temporarily out of capacity). Try T4, L4, or A100."
      );
    }
    throw new Error(combined || e.message || `colab ${args.join(" ")} failed`);
  }
}

export async function cliGetUsage(): Promise<{ subscription: SubscriptionInfo; log: McpLogEntry }> {
  const { stdout, durationMs } = await runColabCmd(["usage"], 15000);
  const balanceMatch = stdout.match(/Current balance:\s*([\d.]+)\s*compute units/i);
  const rateMatch = stdout.match(/Usage rate:\s*([\d.]+)\/hr/i);
  const balance = balanceMatch ? Number.parseFloat(balanceMatch[1]) : null;
  const rate = rateMatch ? Number.parseFloat(rateMatch[1]) : null;

  const subscription: SubscriptionInfo = {
    tier: balance !== null && balance > 0 ? "Colab Pro (Direct CLI)" : "Google Colab (Direct CLI)",
    computeUnitsRemaining: balance,
    raw: { stdout: stdout.trim(), usageRatePerHr: rate },
  };

  return {
    subscription,
    log: makeCliLog("usage", {}, { balance, rate }, durationMs),
  };
}

export async function cliListSessions(): Promise<{
  runtimes: ColabRuntime[];
  activeRuntime: ColabRuntime | null;
  activeSession: ColabSession | null;
  log: McpLogEntry;
}> {
  const { stdout, durationMs } = await runColabCmd(["sessions"], 20000);
  const runtimes: ColabRuntime[] = [];
  const sessions: ColabSession[] = [];

  // Format: [name] endpoint | Hardware: L4 | Shape: Standard | Variant: GPU | Status: active
  const lineRegex = /^\s*\[([^\]]+)\]\s+(\S+)\s+\|\s+Hardware:\s+([^|]+)\|\s+Shape:\s+([^|]+)\|\s+Variant:\s+([^|\n]+)/;

  for (const line of stdout.split(/\r?\n/)) {
    const m = line.match(lineRegex);
    if (!m) continue;
    const sessionName = m[1].trim();
    const endpoint = m[2].trim();
    const hw = m[3].trim();
    const shapeRaw = m[4].trim();
    const variantRaw = m[5].trim().toUpperCase();

    const variant =
      variantRaw.includes("GPU")
        ? "VARIANT_GPU"
        : variantRaw.includes("TPU")
          ? "VARIANT_TPU"
          : "VARIANT_CPU";
    const accelerator = hw.toUpperCase() === "CPU" ? "NONE" : hw.toUpperCase();
    const shape = shapeRaw.toLowerCase().includes("high") ? "SHAPE_HIGHMEM" : "SHAPE_STANDARD";

    const specKey: RuntimeSpecKey = { variant, accelerator, shape };
    const specId = formatRuntimeSpecId(specKey);

    runtimes.push({
      name: sessionName === "?" ? endpoint : sessionName,
      runtimeSpec: specId,
      specKey,
      state: "ACTIVE",
      accelerator: hw,
    });

    if (sessionName !== "?") {
      sessions.push({
        name: sessionName,
        runtimeName: sessionName,
        sessionId: sessionName,
      });
    }
  }

  return {
    runtimes,
    activeRuntime: runtimes[0] ?? null,
    activeSession: sessions[0] ?? null,
    log: makeCliLog("sessions", {}, { count: runtimes.length, sessions: sessions.map((s) => s.name) }, durationMs),
  };
}

export async function cliCreateSession(
  runtimeSpec: string,
  specKey?: RuntimeSpecKey
): Promise<{ runtime: ColabRuntime; session: ColabSession; log: McpLogEntry }> {
  const key = specKey ?? parseRuntimeSpecId(runtimeSpec);
  const accel = key.accelerator.toUpperCase();
  const shortTag = crypto.randomBytes(2).toString("hex");
  const sessionName = `studio-${accel.toLowerCase()}-${shortTag}`;

  const args = ["new", "-s", sessionName];
  if (key.variant === "VARIANT_GPU" && accel !== "NONE" && accel !== "CPU") {
    args.push("--gpu", accel);
  } else if (key.variant === "VARIANT_TPU" && accel !== "NONE") {
    args.push("--tpu", accel);
  }
  if (key.shape === "SHAPE_HIGHMEM") {
    args.push("--high-mem");
  }

  const { stdout, stderr, durationMs } = await runColabCmd(args, 120000);

  const finalSpecId = formatRuntimeSpecId({
    variant: key.variant,
    accelerator: key.accelerator,
    shape: key.shape || "SHAPE_STANDARD",
  });

  const runtime: ColabRuntime = {
    name: sessionName,
    runtimeSpec: finalSpecId,
    specKey: key,
    state: "ACTIVE",
    accelerator: accel === "NONE" ? "CPU" : accel,
    createdAt: new Date().toISOString(),
  };

  const session: ColabSession = {
    name: sessionName,
    runtimeName: sessionName,
    sessionId: sessionName,
  };

  return {
    runtime,
    session,
    log: makeCliLog("new", { args }, (stdout || stderr).trim(), durationMs),
  };
}

export async function cliStopSession(sessionName?: string): Promise<{ deleted: boolean; log: McpLogEntry }> {
  const args = sessionName ? ["stop", "-s", sessionName] : ["stop", "--all"];
  const { stdout, stderr, durationMs } = await runColabCmd(args, 30000);
  return {
    deleted: true,
    log: makeCliLog("stop", { args }, (stdout || stderr || "stopped").trim(), durationMs),
  };
}

export function isCliSessionLostError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes("appears to be lost") ||
    msg.includes("404/401") ||
    msg.includes("session not found") ||
    msg.includes("no active sessions") ||
    msg.includes("no session")
  );
}

export async function cliExecCode(
  sessionName: string,
  code: string,
  timeoutSec = 120
): Promise<{ stdout: string; stderr: string; log: McpLogEntry }> {
  const bin = resolveColabBin();
  const t0 = Date.now();
  const args = ["exec", "-s", sessionName, "--timeout", String(timeoutSec)];

  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill("SIGKILL");
        reject(new Error(`[CLI exec] Timed out after ${timeoutSec}s`));
      }
    }, Math.max(15000, (timeoutSec + 15) * 1000));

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
      if (exitCode !== 0 && !stdout.includes("__COLAB_STUDIO_JSON__:")) {
        reject(new Error((stderr || stdout || `colab exec exited with code ${exitCode}`).trim()));
        return;
      }
      resolve({
        stdout,
        stderr,
        log: makeCliLog(
          "exec",
          { session: sessionName, codeLines: code.split("\n").length },
          (stdout || stderr).trim(),
          durationMs
        ),
      });
    });

    child.stdin.write(code);
    child.stdin.end();
  });
}
