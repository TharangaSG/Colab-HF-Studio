import { NextResponse } from "next/server";
import { z } from "zod";
import { CLI_RUNTIME_SPECS, cliExecCode, cliGetUsage, cliListSessions } from "@/lib/colab-cli";
import { ColabMcpClient, isDemoResourceName } from "@/lib/colab-mcp";
import { demoGetStatus } from "@/lib/demo-engine";
import { modalExecCode, modalGetStatus } from "@/lib/modal-backend";
import { buildTelemetryCode, extractSentinelJson } from "@/lib/python-templates";
import type { ColabSession, GpuTelemetry, McpLogEntry } from "@/types/colab";

const statusSchema = z.object({
  mode: z.enum(["cli", "mcp", "modal", "demo"]).default("cli"),
  sessionName: z.string().optional(),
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
    const body = statusSchema.parse(await req.json().catch(() => ({})));

    if (body.mode === "demo") {
      return NextResponse.json(demoGetStatus());
    }

    if (body.mode === "modal") {
      const logs: McpLogEntry[] = [];
      const st = await modalGetStatus(body.credentials);
      logs.push(st.log);

      let telemetry: GpuTelemetry | null = null;
      if (st.activeSession) {
        try {
          const exec = await modalExecCode(st.activeSession.name, buildTelemetryCode(), body.credentials, 15);
          logs.push(exec.log);
          telemetry = extractSentinelJson<GpuTelemetry>(exec.stdout);
        } catch {
          // Busy kernel or warming up; don't block Sync
        }
      }

      return NextResponse.json({
        subscription: st.subscription,
        specs: st.specs,
        runtimes: st.runtimes,
        activeRuntime: st.activeRuntime,
        activeSession: st.activeSession,
        telemetry,
        logs,
      });
    }

    if (body.mode === "cli") {
      const logs: McpLogEntry[] = [];
      const [usageRes, sessRes] = await Promise.allSettled([cliGetUsage(), cliListSessions()]);

      const subscription =
        usageRes.status === "fulfilled" ? usageRes.value.subscription : { tier: "Google Colab (Direct CLI)" };
      if (usageRes.status === "fulfilled") logs.push(usageRes.value.log);

      if (sessRes.status === "rejected" && usageRes.status === "rejected") {
        throw sessRes.reason;
      }

      const runtimes = sessRes.status === "fulfilled" ? sessRes.value.runtimes : [];
      const activeRuntime = sessRes.status === "fulfilled" ? sessRes.value.activeRuntime : null;
      const activeSession = sessRes.status === "fulfilled" ? sessRes.value.activeSession : null;
      if (sessRes.status === "fulfilled") logs.push(sessRes.value.log);

      let telemetry: GpuTelemetry | null = null;
      if (activeSession) {
        try {
          const exec = await cliExecCode(activeSession.name, buildTelemetryCode(), 12);
          logs.push(exec.log);
          telemetry = extractSentinelJson<GpuTelemetry>(exec.stdout);
        } catch {
          // Busy kernel or warming up; don't block Sync
        }
      }

      return NextResponse.json({
        subscription,
        specs: CLI_RUNTIME_SPECS,
        runtimes,
        activeRuntime,
        activeSession,
        telemetry,
        logs,
      });
    }

    const client = new ColabMcpClient(body.credentials);
    const logs: McpLogEntry[] = [];

    const [subRes, specsRes, runtimesRes] = await Promise.allSettled([
      client.getSubscription(),
      client.listRuntimeSpecs(),
      client.listRuntimes(),
    ]);

    const subscription = subRes.status === "fulfilled" ? subRes.value.data : { tier: "Google Colab" };
    if (subRes.status === "fulfilled") logs.push(subRes.value.log);

    if (specsRes.status === "rejected" && runtimesRes.status === "rejected") {
      throw specsRes.reason;
    }

    const specs = specsRes.status === "fulfilled" ? specsRes.value.data : [];
    if (specsRes.status === "fulfilled") logs.push(specsRes.value.log);

    const runtimes = runtimesRes.status === "fulfilled" ? runtimesRes.value.data : [];
    if (runtimesRes.status === "fulfilled") logs.push(runtimesRes.value.log);

    const activeRuntime = runtimes[0] ?? null;
    let activeSession: ColabSession | null = null;
    let telemetry: GpuTelemetry | null = null;

    if (activeRuntime) {
      const candidateSession =
        body.sessionName &&
        !isDemoResourceName(body.sessionName) &&
        body.sessionName.startsWith(`${activeRuntime.name}/sessions/`)
          ? body.sessionName
          : null;

      if (candidateSession) {
        activeSession = {
          name: candidateSession,
          runtimeName: activeRuntime.name,
          sessionId: candidateSession.split("/").pop() ?? "hf-studio-session",
        };
      } else {
        try {
          const createdSess = await client.createSession(activeRuntime.name);
          logs.push(createdSess.log);
          activeSession = createdSess.data;
        } catch {
          activeSession = null;
        }
      }

      if (activeSession) {
        try {
          // Short timeout so a busy Colab kernel never blocks Sync
          const execRes = await client.executeCode(activeSession.name, buildTelemetryCode(), 6000);
          logs.push(execRes.log);
          telemetry = extractSentinelJson<GpuTelemetry>(execRes.data.stdout);
        } catch {
          // Kernel is busy or session recycled; skip telemetry rather than blocking Sync
        }
      }
    }

    return NextResponse.json({
      subscription,
      specs,
      runtimes,
      activeRuntime,
      activeSession,
      telemetry,
      logs,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to query Colab MCP status.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
