import { NextResponse } from "next/server";
import { z } from "zod";
import { cliExecCode } from "@/lib/colab-cli";
import { ColabMcpClient } from "@/lib/colab-mcp";
import { demoChat } from "@/lib/demo-engine";
import { modalExecCode } from "@/lib/modal-backend";
import { buildChatInferenceCode, extractSentinelJson } from "@/lib/python-templates";

const chatSchema = z.object({
  mode: z.enum(["cli", "mcp", "modal", "demo"]).default("cli"),
  sessionName: z.string().optional(),
  messages: z.array(
    z.object({
      role: z.enum(["system", "user", "assistant"]),
      content: z.string(),
    })
  ),
  config: z.object({
    systemPrompt: z.string().default("You are a helpful AI assistant running on a cloud GPU."),
    temperature: z.number().min(0).max(2).default(0.7),
    topP: z.number().min(0.05).max(1).default(0.9),
    maxNewTokens: z.number().int().min(16).max(4096).default(512),
    repetitionPenalty: z.number().min(1).max(2).default(1.05),
    doSample: z.boolean().default(true),
  }),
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

export async function POST(req: Request) {
  try {
    const body = chatSchema.parse(await req.json());

    const conversation: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
      ...(body.config.systemPrompt.trim()
        ? [{ role: "system" as const, content: body.config.systemPrompt.trim() }]
        : []),
      ...body.messages.filter((m) => m.role !== "system"),
    ];

    if (body.mode === "demo") {
      return NextResponse.json(demoChat(conversation, body.config));
    }

    if (!body.sessionName) {
      return NextResponse.json(
        { error: "No active Colab session. Provision a runtime and load a Hugging Face model first." },
        { status: 400 }
      );
    }

    const code = buildChatInferenceCode({
      messages: conversation,
      config: body.config,
    });

    const exec =
      body.mode === "modal"
        ? await (async () => {
            const r = await modalExecCode(body.sessionName!, code, body.credentials, 180);
            return { data: { stdout: r.stdout, stderr: r.stderr }, log: r.log };
          })()
        : body.mode === "cli"
          ? await (async () => {
              const r = await cliExecCode(body.sessionName!, code, 180);
              return { data: { stdout: r.stdout, stderr: r.stderr }, log: r.log };
            })()
          : await new ColabMcpClient(body.credentials).executeCode(body.sessionName, code, 180000);
    const parsed = extractSentinelJson<{
      ok: boolean;
      reply?: string;
      error?: string;
      tokensGenerated?: number;
      latencyMs?: number;
      modelId?: string;
      gpuName?: string;
    }>(exec.data.stdout);

    if (!parsed) {
      throw new Error(
        `Unexpected output from Colab inference:\n${(exec.data.stderr || exec.data.stdout).slice(0, 900)}`
      );
    }

    if (!parsed.ok) {
      return NextResponse.json({ error: parsed.error || "Inference failed on Colab.", logs: [exec.log] }, { status: 400 });
    }

    return NextResponse.json({
      ok: true,
      reply: parsed.reply ?? "",
      tokensGenerated: parsed.tokensGenerated,
      latencyMs: parsed.latencyMs,
      modelId: parsed.modelId,
      gpuName: parsed.gpuName,
      logs: [exec.log],
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Inference failed.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
