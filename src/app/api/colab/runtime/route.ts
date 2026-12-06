import { NextResponse } from "next/server";
import { z } from "zod";
import { cliCreateSession, cliExecCode, cliStopSession } from "@/lib/colab-cli";
import { ColabMcpClient, isPreconditionError } from "@/lib/colab-mcp";
import { demoDeleteRuntime, demoSwitchRuntime } from "@/lib/demo-engine";
import { modalCreateSandbox, modalExecCode, modalTerminateSandbox } from "@/lib/modal-backend";
import { buildTelemetryCode, extractSentinelJson } from "@/lib/python-templates";
import type { GpuTelemetry, McpLogEntry } from "@/types/colab";

const runtimeActionSchema = z.object({
  mode: z.enum(["cli", "mcp", "modal", "demo"]).default("cli"),
  action: z.enum(["create", "switch", "delete", "create_session"]),
  runtimeSpec: z.string().optional(),
  specKey: z
    .object({
      variant: z.string(),
      accelerator: z.string(),
      shape: z.string().optional(),
    })
    .optional(),
  currentRuntimeName: z.string().optional(),
  sessionId: z.string().optional(),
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
    const body = runtimeActionSchema.parse(await req.json());

    if (body.mode === "demo") {
      if (body.action === "delete") {
        return NextResponse.json(demoDeleteRuntime());
      }
      return NextResponse.json(demoSwitchRuntime(body.runtimeSpec || "VARIANT_GPU:T4:SHAPE_STANDARD"));
    }

    if (body.mode === "modal") {
      const logs: McpLogEntry[] = [];
      if (body.action === "delete") {
        if (!body.currentRuntimeName) {
          return NextResponse.json({ error: "No active Modal Sandbox to terminate." }, { status: 400 });
        }
        const term = await modalTerminateSandbox(body.currentRuntimeName, body.credentials);
        logs.push(term.log);
        return NextResponse.json({ deleted: true, logs });
      }
      if (!body.runtimeSpec) {
        return NextResponse.json({ error: "runtimeSpec is required to provision a Modal GPU." }, { status: 400 });
      }

      // Spin up new Modal Sandbox first so a failure doesn't kill a working one
      const created = await modalCreateSandbox(body.runtimeSpec, body.specKey, body.credentials);
      logs.push(created.log);

      if (body.action === "switch" && body.currentRuntimeName && body.currentRuntimeName !== created.runtime.name) {
        try {
          const term = await modalTerminateSandbox(body.currentRuntimeName, body.credentials);
          logs.push(term.log);
        } catch {
          // Old sandbox may have already expired
        }
      }

      let telemetry: GpuTelemetry | null = null;
      try {
        const tel = await modalExecCode(created.session.name, buildTelemetryCode(), body.credentials, 25);
        logs.push(tel.log);
        telemetry = extractSentinelJson<GpuTelemetry>(tel.stdout);
      } catch {
        // Optional telemetry check
      }

      return NextResponse.json({
        runtime: created.runtime,
        session: created.session,
        telemetry,
        logs,
      });
    }

    if (body.mode === "cli") {
      const logs: McpLogEntry[] = [];
      if (body.action === "delete") {
        const stopRes = await cliStopSession(body.currentRuntimeName);
        logs.push(stopRes.log);
        return NextResponse.json({ deleted: true, logs });
      }
      if (!body.runtimeSpec) {
        return NextResponse.json({ error: "runtimeSpec is required to provision or switch GPU." }, { status: 400 });
      }

      // Create the new session first so a failure doesn't kill a working session
      const created = await cliCreateSession(body.runtimeSpec, body.specKey);
      logs.push(created.log);

      if (body.action === "switch" && body.currentRuntimeName && body.currentRuntimeName !== created.session.name) {
        try {
          const stopRes = await cliStopSession(body.currentRuntimeName);
          logs.push(stopRes.log);
        } catch {
          // Old session may already have expired
        }
      }

      let telemetry: GpuTelemetry | null = null;
      try {
        const tel = await cliExecCode(created.session.name, buildTelemetryCode(), 25);
        logs.push(tel.log);
        telemetry = extractSentinelJson<GpuTelemetry>(tel.stdout);
      } catch {
        // Optional telemetry check
      }

      return NextResponse.json({
        runtime: created.runtime,
        session: created.session,
        telemetry,
        logs,
      });
    }

    const client = new ColabMcpClient(body.credentials);
    const logs: McpLogEntry[] = [];

    if (body.action === "delete") {
      if (!body.currentRuntimeName) {
        return NextResponse.json({ error: "currentRuntimeName is required to delete a runtime." }, { status: 400 });
      }
      const del = await client.deleteRuntime(body.currentRuntimeName);
      logs.push(del.log);
      return NextResponse.json({ deleted: true, logs });
    }

    if (body.action === "create_session") {
      if (!body.currentRuntimeName) {
        return NextResponse.json({ error: "currentRuntimeName is required to create a session." }, { status: 400 });
      }
      const sess = await client.createSession(body.currentRuntimeName, body.sessionId || "hf-studio-session");
      logs.push(sess.log);
      return NextResponse.json({ session: sess.data, logs });
    }

    // "create" or "switch"
    if (!body.runtimeSpec) {
      return NextResponse.json({ error: "runtimeSpec is required to provision or switch GPU." }, { status: 400 });
    }

    const accelLabel = body.specKey
      ? `${body.specKey.accelerator}${body.specKey.shape === "SHAPE_HIGHMEM" ? " (High-RAM)" : ""}`
      : body.runtimeSpec;

    // Create the new runtime FIRST so a capacity failure never destroys the working runtime
    let created;
    try {
      created = await client.createRuntime(body.runtimeSpec, body.specKey);
      logs.push(created.log);
    } catch (err) {
      if (isPreconditionError(err)) {
        const keepMsg =
          body.action === "switch" && body.currentRuntimeName
            ? " Your current runtime is still running and was not changed."
            : "";
        return NextResponse.json(
          {
            error:
              `Google Colab can't give you a ${accelLabel} runtime right now (FAILED_PRECONDITION). ` +
              `This usually means there is no free ${accelLabel} capacity at the moment, or you already have the maximum number of active runtimes. ` +
              `Try another eligible GPU (e.g. T4 or L4) or retry in a few minutes.${keepMsg}`,
            code: "FAILED_PRECONDITION",
            logs,
          },
          { status: 409 }
        );
      }
      throw err;
    }

    // New runtime is up; now release the old one (if switching)
    if (body.action === "switch" && body.currentRuntimeName && body.currentRuntimeName !== created.data.name) {
      try {
        const del = await client.deleteRuntime(body.currentRuntimeName);
        logs.push(del.log);
      } catch {
        // Old runtime may already have expired
      }
    }

    const sess = await client.createSession(created.data.name, body.sessionId || "hf-studio-session");
    logs.push(sess.log);

    let telemetry: GpuTelemetry | null = null;
    try {
      const tel = await client.executeCode(sess.data.name, buildTelemetryCode());
      logs.push(tel.log);
      telemetry = extractSentinelJson<GpuTelemetry>(tel.data.stdout);
    } catch {
      // Optional telemetry check
    }

    return NextResponse.json({
      runtime: created.data,
      session: sess.data,
      telemetry,
      logs,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Colab runtime operation failed.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
