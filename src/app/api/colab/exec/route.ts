import { NextResponse } from "next/server";
import { z } from "zod";
import { cliExecCode } from "@/lib/colab-cli";
import { ColabMcpClient } from "@/lib/colab-mcp";
import { demoExecCode } from "@/lib/demo-engine";

const execSchema = z.object({
  mode: z.enum(["cli", "mcp", "demo"]).default("cli"),
  action: z.enum(["execute_code", "list_tools"]).default("execute_code"),
  sessionName: z.string().optional(),
  code: z.string().optional(),
  credentials: z
    .object({
      oauthToken: z.string().optional(),
      quotaProject: z.string().optional(),
      mcpUrl: z.string().optional(),
      hfToken: z.string().optional(),
    })
    .optional(),
});

export async function POST(req: Request) {
  try {
    const body = execSchema.parse(await req.json());

    if (body.mode === "demo") {
      if (body.action === "list_tools") {
        return NextResponse.json({
          tools: [
            { name: "get_subscription", description: "Check Colab subscription & compute units" },
            { name: "list_runtime_specs", description: "List eligible GPU/TPU/CPU specs" },
            { name: "list_runtimes", description: "List active Colab runtimes" },
            { name: "create_runtime", description: "Provision a new Colab GPU/TPU/CPU runtime" },
            { name: "delete_runtime", description: "Terminate a Colab runtime" },
            { name: "create_session", description: "Create a stateful Jupyter Python kernel session" },
            { name: "execute_code", description: "Execute Python code inside a Colab session" },
          ],
          logs: [],
        });
      }
      return NextResponse.json(demoExecCode(body.code ?? ""));
    }

    if (body.mode === "cli") {
      if (body.action === "list_tools") {
        return NextResponse.json({
          tools: [
            { name: "cli:usage", description: "Read live Colab Compute Units balance & burn rate" },
            { name: "cli:sessions", description: "List active Colab CLI sessions & GPUs" },
            { name: "cli:new", description: "Provision T4 / L4 / A100 / G4 / H100 / TPU / CPU via Colab Direct" },
            { name: "cli:exec", description: "Execute Python inside persistent Colab kernel over WebSocket" },
            { name: "cli:stop", description: "Unassign & terminate Colab session" },
          ],
          logs: [],
        });
      }
      if (!body.sessionName) {
        return NextResponse.json({ error: "No active Colab session to run code in." }, { status: 400 });
      }
      if (!body.code?.trim()) {
        return NextResponse.json({ error: "Python code cannot be empty." }, { status: 400 });
      }
      const res = await cliExecCode(body.sessionName, body.code, 120);
      return NextResponse.json({ stdout: res.stdout, stderr: res.stderr, logs: [res.log] });
    }

    const client = new ColabMcpClient(body.credentials);

    if (body.action === "list_tools") {
      const res = await client.listTools();
      return NextResponse.json({ tools: res.data, logs: [res.log] });
    }

    if (!body.sessionName) {
      return NextResponse.json({ error: "No active Colab session to run code in." }, { status: 400 });
    }
    if (!body.code?.trim()) {
      return NextResponse.json({ error: "Python code cannot be empty." }, { status: 400 });
    }

    const res = await client.executeCode(body.sessionName, body.code);
    return NextResponse.json({
      stdout: res.data.stdout,
      stderr: res.data.stderr,
      logs: [res.log],
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "MCP execution failed.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
