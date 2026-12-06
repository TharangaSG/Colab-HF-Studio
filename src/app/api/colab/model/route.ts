import { NextResponse } from "next/server";
import { z } from "zod";
import { cliCreateSession, cliExecCode, cliListSessions, isCliSessionLostError } from "@/lib/colab-cli";
import { ColabMcpClient, isDemoResourceName, isNotFoundError, resolveCredentials } from "@/lib/colab-mcp";
import { demoGetStatus, demoLoadModel, demoUnloadModel } from "@/lib/demo-engine";
import { isModalSandboxLostError, modalCreateSandbox, modalExecCode, modalGetStatus } from "@/lib/modal-backend";
import { isValidHfRepoId } from "@/lib/models";
import {
  buildLoadModelCode,
  buildLoadStatusCode,
  buildSetupEnvCode,
  buildStartLoadModelCode,
  buildTelemetryCode,
  buildUnloadModelCode,
  extractSentinelJson,
} from "@/lib/python-templates";
import type { ColabRuntime, ColabSession, GpuTelemetry, McpLogEntry, RuntimeSpecKey } from "@/types/colab";

const modelActionSchema = z.object({
  mode: z.enum(["cli", "mcp", "modal", "demo"]).default("cli"),
  action: z.enum(["setup_deps", "load", "start_load", "load_status", "unload", "telemetry"]),
  sessionName: z.string().optional(),
  runtimeName: z.string().optional(),
  runtimeSpec: z.string().optional(),
  specKey: z
    .object({
      variant: z.string(),
      accelerator: z.string(),
      shape: z.string().optional(),
    })
    .optional(),
  modelId: z.string().optional(),
  quantization: z.enum(["4bit", "8bit", "fp16", "bf16", "auto"]).default("4bit"),
  trustRemoteCode: z.boolean().optional(),
  credentials: z
    .object({
      oauthToken: z.string().optional(),
      quotaProject: z.string().optional(),
      mcpUrl: z.string().optional(),
      hfToken: z.string().optional(),
      modalTokenId: z.string().optional(),
      modalTokenSecret: z.string().optional(),
      modalAppName: z.string().optional(),
    })
    .optional(),
});

async function ensureLiveSession(
  client: ColabMcpClient,
  opts: {
    sessionName?: string;
    runtimeName?: string;
    runtimeSpec?: string;
    specKey?: RuntimeSpecKey;
    forceFresh?: boolean;
  },
  logs: McpLogEntry[]
): Promise<{ runtime: ColabRuntime | null; session: ColabSession }> {
  const validSession =
    !opts.forceFresh &&
    opts.sessionName &&
    !isDemoResourceName(opts.sessionName) &&
    opts.sessionName.includes("/sessions/")
      ? opts.sessionName
      : null;

  if (validSession) {
    const rtName = validSession.split("/sessions/")[0];
    return {
      runtime: null,
      session: {
        name: validSession,
        runtimeName: rtName,
        sessionId: validSession.split("/").pop() ?? "hf-studio-session",
      },
    };
  }

  // Discover existing live runtimes on Colab first
  const listRes = await client.listRuntimes();
  logs.push(listRes.log);
  let targetRuntime: ColabRuntime | null =
    listRes.data.find((r) => opts.runtimeName && r.name === opts.runtimeName) ?? listRes.data[0] ?? null;

  // If no live runtime exists yet and caller provided a GPU spec, provision it automatically
  if (!targetRuntime) {
    if (!opts.runtimeSpec) {
      throw new Error("No active Colab runtime found. Click 'Provision GPU' first.");
    }
    const created = await client.createRuntime(opts.runtimeSpec, opts.specKey);
    logs.push(created.log);
    targetRuntime = created.data;
  }

  const sessionId = opts.forceFresh ? `hf-studio-${Date.now().toString(36)}` : "hf-studio-session";
  const sessRes = await client.createSession(targetRuntime.name, sessionId);
  logs.push(sessRes.log);

  return { runtime: targetRuntime, session: sessRes.data };
}

export async function POST(req: Request) {
  try {
    const body = modelActionSchema.parse(await req.json());

    if (body.mode === "demo") {
      if (body.action === "setup_deps") {
        return NextResponse.json({
          ok: true,
          installed: [],
          torch_version: "2.6.0+cu124",
          transformers_version: "4.51.0",
          cuda_available: true,
          logs: [],
        });
      }
      if (body.action === "unload") {
        return NextResponse.json(demoUnloadModel());
      }
      if (body.action === "telemetry") {
        const st = demoGetStatus();
        return NextResponse.json({ telemetry: st.telemetry, logs: [] });
      }
      if (body.action === "load_status") {
        const st = demoGetStatus();
        return NextResponse.json({
          status: st.telemetry?.loadedModel ? "ready" : "idle",
          stage: st.telemetry?.loadedModel ? "Model loaded and ready." : "",
          modelId: st.telemetry?.loadedModel ?? null,
          quantization: st.telemetry?.quantization ?? null,
          elapsedSeconds: 1.2,
          loadSeconds: 1.2,
          error: null,
          telemetry: st.telemetry,
          logs: [],
        });
      }
      if (!body.modelId || !isValidHfRepoId(body.modelId)) {
        return NextResponse.json({ error: "Provide a valid Hugging Face model ID (e.g. Qwen/Qwen2.5-3B-Instruct)." }, { status: 400 });
      }
      const demoRes = demoLoadModel(body.modelId.trim(), body.quantization);
      if (body.action === "start_load") {
        return NextResponse.json({ ...demoRes, status: "ready", started: true });
      }
      return NextResponse.json(demoRes);
    }

    const resolved = resolveCredentials(body.credentials);
    const logs: McpLogEntry[] = [];

    if (body.mode === "cli" || body.mode === "modal") {
      const isModal = body.mode === "modal";
      let cliRuntime: ColabRuntime | null = null;
      let cliSession: ColabSession | null = null;

      const resolveOrCreate = async (ignoreProvided = false): Promise<ColabSession> => {
        if (
          !ignoreProvided &&
          body.sessionName &&
          (isModal ? body.sessionName.startsWith("sb-") : !body.sessionName.startsWith("runtimes/") && !body.sessionName.startsWith("sb-"))
        ) {
          return { name: body.sessionName, runtimeName: body.sessionName, sessionId: body.sessionName };
        }
        if (isModal) {
          const st = await modalGetStatus(body.credentials);
          logs.push(st.log);
          if (st.activeSession && (!ignoreProvided || st.activeSession.name !== body.sessionName)) {
            cliRuntime = st.activeRuntime;
            return st.activeSession;
          }
          if (!body.runtimeSpec) {
            throw new Error("Modal Sandbox expired. Pick a GPU and click 'Provision GPU' first.");
          }
          const created = await modalCreateSandbox(body.runtimeSpec, body.specKey, body.credentials);
          logs.push(created.log);
          cliRuntime = created.runtime;
          return created.session;
        }
        const listed = await cliListSessions();
        logs.push(listed.log);
        if (listed.activeSession && (!ignoreProvided || listed.activeSession.name !== body.sessionName)) {
          cliRuntime = listed.activeRuntime;
          return listed.activeSession;
        }
        if (!body.runtimeSpec) {
          throw new Error("Colab session expired. Pick a GPU and click 'Provision GPU' first.");
        }
        const created = await cliCreateSession(body.runtimeSpec, body.specKey);
        logs.push(created.log);
        cliRuntime = created.runtime;
        return created.session;
      };

      cliSession = await resolveOrCreate(false);

      const runCli = async (code: string, timeoutSec = 120) => {
        const execFn = (sid: string) =>
          isModal ? modalExecCode(sid, code, body.credentials, timeoutSec) : cliExecCode(sid, code, timeoutSec);
        try {
          const res = await execFn(cliSession!.name);
          logs.push(res.log);
          return res;
        } catch (err) {
          const isLost = isModal ? isModalSandboxLostError(err) : isCliSessionLostError(err);
          if (!isLost) throw err;
          cliSession = await resolveOrCreate(true);
          const retry = await execFn(cliSession.name);
          logs.push(retry.log);
          return retry;
        }
      };

      if (body.action === "setup_deps") {
        const exec = await runCli(buildSetupEnvCode(), 180);
        const parsed = extractSentinelJson<Record<string, unknown>>(exec.stdout);
        return NextResponse.json({
          ok: true,
          ...(parsed ?? {}),
          runtime: cliRuntime ?? undefined,
          session: cliSession,
          stdout: exec.stdout,
          stderr: exec.stderr,
          logs,
        });
      }

      if (body.action === "telemetry") {
        const exec = await runCli(buildTelemetryCode(), 20);
        const telemetry = extractSentinelJson<GpuTelemetry>(exec.stdout);
        return NextResponse.json({ telemetry, runtime: cliRuntime ?? undefined, session: cliSession, logs });
      }

      if (body.action === "unload") {
        const exec = await runCli(buildUnloadModelCode(), 30);
        const telemetry = extractSentinelJson<GpuTelemetry>(exec.stdout);
        return NextResponse.json({ ok: true, telemetry, runtime: cliRuntime ?? undefined, session: cliSession, logs });
      }

      if (body.action === "load_status") {
        const exec = await runCli(buildLoadStatusCode(), 60);
        const parsed = extractSentinelJson<{
          status: string;
          stage?: string;
          modelId?: string | null;
          quantization?: string | null;
          elapsedSeconds?: number;
          loadSeconds?: number | null;
          error?: string | null;
          telemetry?: GpuTelemetry | null;
        }>(exec.stdout);

        return NextResponse.json({
          status: parsed?.status ?? "idle",
          stage: parsed?.stage ?? "",
          modelId: parsed?.modelId ?? null,
          quantization: parsed?.quantization ?? null,
          elapsedSeconds: parsed?.elapsedSeconds ?? 0,
          loadSeconds: parsed?.loadSeconds ?? null,
          error: parsed?.error ?? null,
          telemetry: parsed?.telemetry ?? null,
          runtime: cliRuntime ?? undefined,
          session: cliSession,
          logs,
        });
      }

      if (!body.modelId || !isValidHfRepoId(body.modelId)) {
        return NextResponse.json(
          { error: "Invalid Hugging Face repo ID. Expected format: org/model-name." },
          { status: 400 }
        );
      }

      const startCode = buildStartLoadModelCode({
        modelId: body.modelId.trim(),
        quantization: body.quantization,
        hfToken: resolved.hfToken,
        trustRemoteCode: body.trustRemoteCode,
      });
      const startExec = await runCli(startCode, 45);
      const parsed = extractSentinelJson<{
        ok?: boolean;
        started?: boolean;
        alreadyRunning?: boolean;
        status?: string;
        modelId?: string;
      }>(startExec.stdout);

      if (!parsed?.ok) {
        throw new Error(`Failed to start download on Colab:\n${(startExec.stderr || startExec.stdout).slice(0, 700)}`);
      }

      return NextResponse.json({
        ok: true,
        started: Boolean(parsed.started),
        alreadyRunning: Boolean(parsed.alreadyRunning),
        status: parsed.status ?? "downloading",
        modelId: parsed.modelId ?? body.modelId.trim(),
        runtime: cliRuntime ?? undefined,
        session: cliSession,
        logs,
      });
    }

    const client = new ColabMcpClient(body.credentials);

    let ensured = await ensureLiveSession(
      client,
      {
        sessionName: body.sessionName,
        runtimeName: body.runtimeName,
        runtimeSpec: body.runtimeSpec,
        specKey: body.specKey,
      },
      logs
    );

    const runWithAutoRecover = async (code: string) => {
      try {
        const res = await client.executeCode(ensured.session.name, code);
        logs.push(res.log);
        return res;
      } catch (err) {
        if (!isNotFoundError(err)) throw err;
        // Session or runtime expired / not found: recover live runtime & fresh session and retry once
        ensured = await ensureLiveSession(
          client,
          {
            runtimeName: body.runtimeName,
            runtimeSpec: body.runtimeSpec,
            specKey: body.specKey,
            forceFresh: true,
          },
          logs
        );
        const retryRes = await client.executeCode(ensured.session.name, code);
        logs.push(retryRes.log);
        return retryRes;
      }
    };

    if (body.action === "setup_deps") {
      const exec = await runWithAutoRecover(buildSetupEnvCode());
      const parsed = extractSentinelJson<Record<string, unknown>>(exec.data.stdout);
      return NextResponse.json({
        ok: true,
        ...(parsed ?? {}),
        runtime: ensured.runtime ?? undefined,
        session: ensured.session,
        stdout: exec.data.stdout,
        stderr: exec.data.stderr,
        logs,
      });
    }

    if (body.action === "telemetry") {
      const exec = await runWithAutoRecover(buildTelemetryCode());
      const telemetry = extractSentinelJson<GpuTelemetry>(exec.data.stdout);
      return NextResponse.json({
        telemetry,
        runtime: ensured.runtime ?? undefined,
        session: ensured.session,
        stdout: exec.data.stdout,
        logs,
      });
    }

    if (body.action === "unload") {
      const exec = await runWithAutoRecover(buildUnloadModelCode());
      const parsed = extractSentinelJson<GpuTelemetry>(exec.data.stdout);
      return NextResponse.json({
        ok: true,
        telemetry: parsed,
        runtime: ensured.runtime ?? undefined,
        session: ensured.session,
        logs,
      });
    }

    if (body.action === "load_status") {
      const exec = await runWithAutoRecover(buildLoadStatusCode());
      const parsed = extractSentinelJson<{
        status: string;
        stage?: string;
        modelId?: string | null;
        quantization?: string | null;
        elapsedSeconds?: number;
        loadSeconds?: number | null;
        error?: string | null;
        telemetry?: GpuTelemetry | null;
      }>(exec.data.stdout);

      return NextResponse.json({
        status: parsed?.status ?? "idle",
        stage: parsed?.stage ?? "",
        modelId: parsed?.modelId ?? null,
        quantization: parsed?.quantization ?? null,
        elapsedSeconds: parsed?.elapsedSeconds ?? 0,
        loadSeconds: parsed?.loadSeconds ?? null,
        error: parsed?.error ?? null,
        telemetry: parsed?.telemetry ?? null,
        runtime: ensured.runtime ?? undefined,
        session: ensured.session,
        logs,
      });
    }

    if (body.action === "start_load") {
      if (!body.modelId || !isValidHfRepoId(body.modelId)) {
        return NextResponse.json(
          { error: "Invalid Hugging Face repo ID. Expected format: org/model-name (e.g. nicoboss/Qwen3-14B-Uncensored)." },
          { status: 400 }
        );
      }

      const startCode = buildStartLoadModelCode({
        modelId: body.modelId.trim(),
        quantization: body.quantization,
        hfToken: resolved.hfToken,
        trustRemoteCode: body.trustRemoteCode,
      });
      const startExec = await runWithAutoRecover(startCode);
      const parsed = extractSentinelJson<{
        ok?: boolean;
        started?: boolean;
        alreadyRunning?: boolean;
        status?: string;
        modelId?: string;
      }>(startExec.data.stdout);

      if (!parsed?.ok) {
        throw new Error(
          `Failed to start background download on Colab:\n${(startExec.data.stderr || startExec.data.stdout).slice(0, 700)}`
        );
      }

      return NextResponse.json({
        ok: true,
        started: Boolean(parsed.started),
        alreadyRunning: Boolean(parsed.alreadyRunning),
        status: parsed.status ?? "downloading",
        modelId: parsed.modelId ?? body.modelId.trim(),
        runtime: ensured.runtime ?? undefined,
        session: ensured.session,
        logs,
      });
    }

    // action === "load"
    if (!body.modelId || !isValidHfRepoId(body.modelId)) {
      return NextResponse.json(
        { error: "Invalid Hugging Face repo ID. Expected format: org/model-name (e.g. Qwen/Qwen2.5-3B-Instruct)." },
        { status: 400 }
      );
    }

    // 1. Ensure dependencies are present (fast no-op when already installed)
    await runWithAutoRecover(buildSetupEnvCode());

    // 2. Download & load the Hugging Face model onto Colab GPU
    const loadCode = buildLoadModelCode({
      modelId: body.modelId.trim(),
      quantization: body.quantization,
      hfToken: resolved.hfToken,
      trustRemoteCode: body.trustRemoteCode,
    });
    const loadExec = await runWithAutoRecover(loadCode);

    const parsed = extractSentinelJson<{
      ok: boolean;
      modelId: string;
      quantization: string;
      loadSeconds: number;
      gpuName: string;
      vramUsedGb: number;
      vramTotalGb: number;
      cudaAvailable: boolean;
    }>(loadExec.data.stdout);

    if (!parsed?.ok) {
      throw new Error(
        `Model load did not complete cleanly. Colab output:\n${(loadExec.data.stderr || loadExec.data.stdout).slice(0, 900)}`
      );
    }

    const telemetry: GpuTelemetry = {
      gpuName: parsed.gpuName,
      vramUsedGb: parsed.vramUsedGb,
      vramTotalGb: parsed.vramTotalGb,
      utilizationPct: 12,
      cudaAvailable: parsed.cudaAvailable,
      loadedModel: parsed.modelId,
      quantization: body.quantization,
    };

    return NextResponse.json({
      ok: true,
      modelId: parsed.modelId,
      quantization: body.quantization,
      loadSeconds: parsed.loadSeconds,
      runtime: ensured.runtime ?? undefined,
      session: ensured.session,
      telemetry,
      logs,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Model action failed on Colab.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
