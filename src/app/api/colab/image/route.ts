import crypto from "crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { cliCreateSession, cliExecCode, cliListSessions, isCliSessionLostError } from "@/lib/colab-cli";
import { ColabMcpClient, isDemoResourceName, isNotFoundError, resolveCredentials } from "@/lib/colab-mcp";
import { demoGetStatus, demoLoadModel } from "@/lib/demo-engine";
import {
  buildImageGenStatusCode,
  buildSetupImageDepsCode,
  buildStartGenerateImageCode,
  buildStartLoadImageModelCode,
} from "@/lib/image-templates";
import { isModalSandboxLostError, modalCreateSandbox, modalExecCode, modalGetStatus } from "@/lib/modal-backend";
import { detectImageEngine, isValidHfRepoId } from "@/lib/models";
import { buildLoadStatusCode, extractSentinelJson } from "@/lib/python-templates";
import type { ColabRuntime, ColabSession, GpuTelemetry, McpLogEntry, RuntimeSpecKey } from "@/types/colab";

const imageActionSchema = z.object({
  mode: z.enum(["cli", "mcp", "modal", "demo"]).default("cli"),
  action: z.enum(["setup_deps", "start_load", "load_status", "start_generate", "gen_status"]),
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
  engine: z.enum(["diffusers", "sdcpp-qwen-image"]).optional(),
  quantization: z.enum(["4bit", "8bit", "fp16", "bf16", "auto"]).default("4bit"),
  config: z
    .object({
      prompt: z.string().min(1),
      negativePrompt: z.string().default(""),
      width: z.number().int().min(256).max(2048).default(1024),
      height: z.number().int().min(256).max(2048).default(1024),
      steps: z.number().int().min(1).max(80).default(25),
      guidanceScale: z.number().min(0).max(20).default(4.0),
      strength: z.number().min(0.05).max(0.99).default(0.65),
      seed: z.number().int().nullable().default(null),
    })
    .optional(),
  initImageBase64: z.string().nullable().optional(),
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

function makeDemoSvgImage(prompt: string, modelId: string, isEdit: boolean, w: number, h: number, seed: number): string {
  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const safePrompt = esc(prompt.slice(0, 110) + (prompt.length > 110 ? "…" : ""));
  const safeModel = esc(modelId);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 800 800">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${isEdit ? "#1e1b4b" : "#0f172a"}"/>
        <stop offset="50%" stop-color="${isEdit ? "#3b0764" : "#1e293b"}"/>
        <stop offset="100%" stop-color="#451a03"/>
      </linearGradient>
    </defs>
    <rect width="800" height="800" fill="url(#bg)"/>
    <circle cx="620" cy="180" r="140" fill="#f59e0b" opacity="0.16"/>
    <circle cx="200" cy="620" r="190" fill="#38bdf8" opacity="0.12"/>
    <rect x="64" y="64" width="672" height="672" rx="28" fill="rgba(15,23,42,0.55)" stroke="rgba(245,158,11,0.45)" stroke-width="2"/>
    <text x="104" y="136" fill="#fbbf24" font-family="sans-serif" font-size="22" font-weight="700">DEMO PREVIEW · ${isEdit ? "IMAGE EDIT (IMG2IMG)" : "TEXT TO IMAGE"}</text>
    <text x="104" y="176" fill="#94a3b8" font-family="monospace" font-size="16">${safeModel}</text>
    <text x="104" y="210" fill="#64748b" font-family="monospace" font-size="14">${w}×${h} · Seed ${seed}</text>
    <foreignObject x="104" y="270" width="592" height="300">
      <div xmlns="http://www.w3.org/1999/xhtml" style="color:#f1f5f9;font-family:sans-serif;font-size:28px;line-height:1.4;">
        “${safePrompt}”
      </div>
    </foreignObject>
    <text x="104" y="680" fill="#cbd5e1" font-family="sans-serif" font-size="16">Switch to Colab Direct (CLI) or Hosted MCP to generate real images on your Colab GPU.</text>
  </svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
}

async function ensureMcpSession(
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

  const listRes = await client.listRuntimes();
  logs.push(listRes.log);
  let targetRuntime: ColabRuntime | null =
    listRes.data.find((r) => opts.runtimeName && r.name === opts.runtimeName) ?? listRes.data[0] ?? null;

  if (!targetRuntime) {
    if (!opts.runtimeSpec) {
      throw new Error("No active Colab runtime found. Provision a GPU runtime first.");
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
    const body = imageActionSchema.parse(await req.json());

    if (body.mode === "demo") {
      if (body.action === "setup_deps") {
        return NextResponse.json({ ok: true, engine: body.engine ?? "diffusers", logs: [] });
      }
      if (body.action === "start_load") {
        if (!body.modelId || !isValidHfRepoId(body.modelId)) {
          return NextResponse.json({ error: "Provide a valid Hugging Face image model ID." }, { status: 400 });
        }
        const loaded = demoLoadModel(body.modelId.trim(), body.quantization);
        return NextResponse.json({
          ...loaded,
          telemetry: { ...loaded.telemetry, loadedModelKind: "image" },
          status: "ready",
          started: true,
        });
      }
      if (body.action === "load_status") {
        const st = demoGetStatus();
        return NextResponse.json({
          status: st.telemetry?.loadedModel ? "ready" : "idle",
          modelId: st.telemetry?.loadedModel ?? null,
          telemetry: st.telemetry ? { ...st.telemetry, loadedModelKind: "image" } : null,
          logs: [],
        });
      }
      if (body.action === "start_generate" || body.action === "gen_status") {
        const st = demoGetStatus();
        const cfg = body.config;
        const seed = cfg?.seed ?? Math.floor(Math.random() * 1_000_000);
        const w = cfg?.width ?? 1024;
        const h = cfg?.height ?? 1024;
        const isEdit = Boolean(body.initImageBase64);
        const modelId = st.telemetry?.loadedModel || body.modelId || "lodestones/Chroma1-HD";
        return NextResponse.json({
          ok: true,
          status: "ready",
          mode: isEdit ? "img2img" : "txt2img",
          modelId,
          seed,
          width: w,
          height: h,
          latencyMs: 650,
          gpuName: st.telemetry?.gpuName || "NVIDIA L4 GPU (Demo)",
          imageDataUrl: makeDemoSvgImage(cfg?.prompt || "Demo prompt", modelId, isEdit, w, h, seed),
          telemetry: st.telemetry ? { ...st.telemetry, loadedModelKind: "image" } : null,
          logs: [
            {
              id: crypto.randomUUID(),
              timestamp: new Date().toISOString(),
              tool: isEdit ? "image_edit" : "image_generate",
              status: "ok",
              durationMs: 650,
              requestPreview: JSON.stringify({ modelId, w, h, isEdit }).slice(0, 200),
              responsePreview: "Demo SVG image generated",
              mode: "demo",
            },
          ],
        });
      }
    }

    const resolved = resolveCredentials(body.credentials);
    const logs: McpLogEntry[] = [];
    let runtimeOut: ColabRuntime | undefined;
    let sessionOut: ColabSession | undefined;

    const executeOnColab = async (code: string, timeoutSec = 180): Promise<{ stdout: string; stderr: string }> => {
      if (body.mode === "modal") {
        const resolveOrCreateModal = async (ignoreProvided = false): Promise<ColabSession> => {
          if (!ignoreProvided && body.sessionName && body.sessionName.startsWith("sb-")) {
            return { name: body.sessionName, runtimeName: body.sessionName, sessionId: body.sessionName };
          }
          const st = await modalGetStatus(body.credentials);
          logs.push(st.log);
          if (st.activeSession && (!ignoreProvided || st.activeSession.name !== body.sessionName)) {
            runtimeOut = st.activeRuntime ?? undefined;
            return st.activeSession;
          }
          if (!body.runtimeSpec) {
            throw new Error("No active Modal Sandbox. Pick a Modal GPU and click 'Provision GPU' first.");
          }
          const created = await modalCreateSandbox(body.runtimeSpec, body.specKey, body.credentials);
          logs.push(created.log);
          runtimeOut = created.runtime;
          return created.session;
        };

        let modalSess = await resolveOrCreateModal(false);
        sessionOut = modalSess;
        try {
          const res = await modalExecCode(modalSess.name, code, body.credentials, timeoutSec);
          logs.push(res.log);
          return { stdout: res.stdout, stderr: res.stderr };
        } catch (err) {
          if (!isModalSandboxLostError(err)) throw err;
          modalSess = await resolveOrCreateModal(true);
          sessionOut = modalSess;
          const retryRes = await modalExecCode(modalSess.name, code, body.credentials, timeoutSec);
          logs.push(retryRes.log);
          return { stdout: retryRes.stdout, stderr: retryRes.stderr };
        }
      }

      if (body.mode === "cli") {
        const resolveOrCreateCliSession = async (ignoreProvided = false): Promise<ColabSession> => {
          if (!ignoreProvided && body.sessionName && !body.sessionName.startsWith("runtimes/")) {
            return { name: body.sessionName, runtimeName: body.sessionName, sessionId: body.sessionName };
          }
          const listed = await cliListSessions();
          logs.push(listed.log);
          if (listed.activeSession && (!ignoreProvided || listed.activeSession.name !== body.sessionName)) {
            runtimeOut = listed.activeRuntime ?? undefined;
            return listed.activeSession;
          }
          if (!body.runtimeSpec) {
            throw new Error("Colab session expired. Pick a GPU and click 'Provision GPU' to start a new one.");
          }
          const created = await cliCreateSession(body.runtimeSpec, body.specKey);
          logs.push(created.log);
          runtimeOut = created.runtime;
          return created.session;
        };

        let cliSession = await resolveOrCreateCliSession(false);
        sessionOut = cliSession;
        try {
          const res = await cliExecCode(cliSession.name, code, timeoutSec);
          logs.push(res.log);
          return { stdout: res.stdout, stderr: res.stderr };
        } catch (err) {
          if (!isCliSessionLostError(err)) throw err;
          // Session expired/cleaned up on Colab: automatically provision a fresh one and retry once
          cliSession = await resolveOrCreateCliSession(true);
          sessionOut = cliSession;
          const retryRes = await cliExecCode(cliSession.name, code, timeoutSec);
          logs.push(retryRes.log);
          return { stdout: retryRes.stdout, stderr: retryRes.stderr };
        }
      }

      const client = new ColabMcpClient(body.credentials);
      let ensured = await ensureMcpSession(
        client,
        {
          sessionName: body.sessionName,
          runtimeName: body.runtimeName,
          runtimeSpec: body.runtimeSpec,
          specKey: body.specKey,
        },
        logs
      );
      runtimeOut = ensured.runtime ?? undefined;
      sessionOut = ensured.session;

      try {
        const res = await client.executeCode(ensured.session.name, code, timeoutSec * 1000);
        logs.push(res.log);
        return res.data;
      } catch (err) {
        if (!isNotFoundError(err)) throw err;
        ensured = await ensureMcpSession(
          client,
          {
            runtimeName: body.runtimeName,
            runtimeSpec: body.runtimeSpec,
            specKey: body.specKey,
            forceFresh: true,
          },
          logs
        );
        runtimeOut = ensured.runtime ?? undefined;
        sessionOut = ensured.session;
        const retryRes = await client.executeCode(ensured.session.name, code, timeoutSec * 1000);
        logs.push(retryRes.log);
        return retryRes.data;
      }
    };

    if (body.action === "setup_deps") {
      const engine = body.engine ?? (body.modelId ? detectImageEngine(body.modelId) : "diffusers");
      const exec = await executeOnColab(buildSetupImageDepsCode(engine), 240);
      const parsed = extractSentinelJson<Record<string, unknown>>(exec.stdout);
      if (!parsed?.ok) {
        throw new Error(`Image dependency setup failed:\n${(exec.stderr || exec.stdout).slice(0, 700)}`);
      }
      return NextResponse.json({
        ok: true,
        ...parsed,
        runtime: runtimeOut,
        session: sessionOut,
        logs,
      });
    }

    if (body.action === "start_load") {
      if (!body.modelId || !isValidHfRepoId(body.modelId)) {
        return NextResponse.json({ error: "Invalid Hugging Face image model repo ID (expected org/model-name)." }, { status: 400 });
      }
      const engine = body.engine ?? detectImageEngine(body.modelId);
      const code = buildStartLoadImageModelCode({
        modelId: body.modelId.trim(),
        engine,
        quantization: body.quantization,
        hfToken: resolved.hfToken,
      });
      const exec = await executeOnColab(code, 60);
      const parsed = extractSentinelJson<{ ok?: boolean; started?: boolean; alreadyRunning?: boolean; status?: string; modelId?: string }>(
        exec.stdout
      );
      if (!parsed?.ok) {
        throw new Error(`Failed to start image model download:\n${(exec.stderr || exec.stdout).slice(0, 700)}`);
      }
      return NextResponse.json({
        ok: true,
        started: Boolean(parsed.started),
        alreadyRunning: Boolean(parsed.alreadyRunning),
        status: parsed.status ?? "downloading",
        modelId: parsed.modelId ?? body.modelId.trim(),
        runtime: runtimeOut,
        session: sessionOut,
        logs,
      });
    }

    if (body.action === "load_status") {
      const exec = await executeOnColab(buildLoadStatusCode(), 60);
      const parsed = extractSentinelJson<Record<string, unknown>>(exec.stdout);
      return NextResponse.json({
        status: parsed?.status ?? "idle",
        stage: parsed?.stage ?? "",
        modelId: parsed?.modelId ?? null,
        modelKind: parsed?.modelKind ?? "image",
        quantization: parsed?.quantization ?? null,
        elapsedSeconds: parsed?.elapsedSeconds ?? 0,
        loadSeconds: parsed?.loadSeconds ?? null,
        error: parsed?.error ?? null,
        telemetry: (parsed?.telemetry as GpuTelemetry | null) ?? null,
        runtime: runtimeOut,
        session: sessionOut,
        logs,
      });
    }

    if (body.action === "start_generate") {
      if (!body.config?.prompt?.trim()) {
        return NextResponse.json({ error: "Prompt is required to generate or edit an image." }, { status: 400 });
      }
      const code = buildStartGenerateImageCode({
        config: body.config,
        initImageBase64: body.initImageBase64,
      });
      const exec = await executeOnColab(code, 60);
      const parsed = extractSentinelJson<{ ok?: boolean; started?: boolean; seed?: number; mode?: string; status?: string; error?: string }>(
        exec.stdout
      );
      if (!parsed?.ok) {
        throw new Error(parsed?.error || `Failed to start image generation:\n${(exec.stderr || exec.stdout).slice(0, 700)}`);
      }
      return NextResponse.json({
        ok: true,
        started: true,
        seed: parsed.seed,
        mode: parsed.mode,
        status: parsed.status ?? "generating",
        runtime: runtimeOut,
        session: sessionOut,
        logs,
      });
    }

    // action === "gen_status"
    const exec = await executeOnColab(buildImageGenStatusCode(), 60);
    const parsed = extractSentinelJson<Record<string, unknown>>(exec.stdout);
    return NextResponse.json({
      status: parsed?.status ?? "idle",
      stage: parsed?.stage ?? "",
      mode: parsed?.mode ?? "txt2img",
      modelId: parsed?.modelId ?? null,
      seed: parsed?.seed ?? null,
      width: parsed?.width ?? null,
      height: parsed?.height ?? null,
      elapsedSeconds: parsed?.elapsedSeconds ?? 0,
      latencyMs: parsed?.latencyMs ?? null,
      error: parsed?.error ?? null,
      gpuName: parsed?.gpuName ?? null,
      imageDataUrl: parsed?.imageDataUrl ?? null,
      telemetry: (parsed?.telemetry as GpuTelemetry | null) ?? null,
      runtime: runtimeOut,
      session: sessionOut,
      logs,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Image operation failed on Colab.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
