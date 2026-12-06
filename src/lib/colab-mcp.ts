import { execFile } from "child_process";
import crypto from "crypto";
import { promisify } from "util";
import { DEFAULT_RUNTIME_SPECS, formatRuntimeSpecId, parseRuntimeSpecId } from "@/lib/models";
import type {
  ColabCredentials,
  ColabRuntime,
  ColabSession,
  McpLogEntry,
  RuntimeSpec,
  RuntimeSpecKey,
  SubscriptionInfo,
} from "@/types/colab";

const execFileAsync = promisify(execFile);
const DEFAULT_COLAB_MCP_URL = "https://colaboratory.googleapis.com/mcp";

interface CachedToken {
  token: string;
  fetchedAt: number;
}

const TOKEN_TTL_MS = 45 * 60 * 1000; // Refresh 15 min before Google's 60-min expiry
const globalForToken = globalThis as unknown as { __colabGcloudToken?: CachedToken };

async function getFreshGcloudAdcToken(forceRefresh = false): Promise<string | null> {
  if (process.env.COLAB_AUTO_REFRESH_GCLOUD === "false") return null;

  const cached = globalForToken.__colabGcloudToken;
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < TOKEN_TTL_MS) {
    return cached.token;
  }

  try {
    const { stdout } = await execFileAsync(
      "gcloud",
      ["auth", "application-default", "print-access-token"],
      { timeout: 10000 }
    );
    const token = stdout.trim();
    if (token.startsWith("ya29.")) {
      globalForToken.__colabGcloudToken = { token, fetchedAt: Date.now() };
      return token;
    }
  } catch {
    // gcloud not available or ADC not logged in
  }
  return null;
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: string | number | null;
  result?: {
    content?: Array<{ type?: string; text?: string; [key: string]: unknown }>;
    structuredContent?: unknown;
    isError?: boolean;
    tools?: Array<{ name: string; description?: string; inputSchema?: unknown }>;
    [key: string]: unknown;
  };
  error?: {
    code?: number;
    message?: string;
    data?: unknown;
  };
}

export interface McpCallOutcome<T = unknown> {
  data: T;
  rawText: string;
  log: McpLogEntry;
}

export function resolveCredentials(input?: ColabCredentials): Required<Pick<ColabCredentials, "mcpUrl">> & ColabCredentials {
  return {
    mcpUrl: input?.mcpUrl?.trim() || process.env.COLAB_MCP_URL || DEFAULT_COLAB_MCP_URL,
    oauthToken: input?.oauthToken?.trim() || process.env.COLAB_OAUTH_TOKEN || "",
    quotaProject: input?.quotaProject?.trim() || process.env.COLAB_QUOTA_PROJECT || "",
    hfToken: input?.hfToken?.trim() || process.env.HF_TOKEN || "",
  };
}

/**
 * Parses either JSON or Streamable HTTP SSE (`text/event-stream`) MCP responses.
 */
async function parseMcpHttpResponse(res: Response): Promise<JsonRpcResponse> {
  const contentType = res.headers.get("content-type") ?? "";
  const rawBody = await res.text();

  if (!res.ok) {
    let detail = rawBody.slice(0, 500);
    try {
      const parsedErr = JSON.parse(rawBody);
      detail = parsedErr?.error?.message || parsedErr?.message || detail;
    } catch {
      // keep text
    }
    throw new Error(`Colab MCP HTTP ${res.status}: ${detail}`);
  }

  if (contentType.includes("text/event-stream")) {
    const lines = rawBody.split(/\r?\n/);
    let lastJson: JsonRpcResponse | null = null;
    for (const line of lines) {
      if (line.startsWith("data:")) {
        const chunk = line.slice(5).trim();
        if (!chunk || chunk === "[DONE]") continue;
        try {
          lastJson = JSON.parse(chunk) as JsonRpcResponse;
        } catch {
          // ignore non-json SSE comments/events
        }
      }
    }
    if (lastJson) return lastJson;
    throw new Error(`Unexpected empty SSE response from Colab MCP: ${rawBody.slice(0, 300)}`);
  }

  try {
    return JSON.parse(rawBody) as JsonRpcResponse;
  } catch {
    throw new Error(`Invalid JSON from Colab MCP: ${rawBody.slice(0, 300)}`);
  }
}

function extractResultPayload(rpc: JsonRpcResponse): { data: unknown; rawText: string } {
  if (rpc.error) {
    throw new Error(`MCP JSON-RPC Error (${rpc.error.code ?? "unknown"}): ${rpc.error.message ?? "Request failed"}`);
  }
  const result = rpc.result;
  if (!result) {
    return { data: null, rawText: "" };
  }

  if (result.isError) {
    const errText = (result.content ?? [])
      .map((c) => c.text ?? JSON.stringify(c))
      .join("\n");
    throw new Error(errText || "Colab MCP tool returned an error.");
  }

  if (result.structuredContent !== undefined) {
    return {
      data: result.structuredContent,
      rawText: JSON.stringify(result.structuredContent),
    };
  }

  const textParts = (result.content ?? [])
    .filter((c) => typeof c.text === "string")
    .map((c) => c.text as string);

  const joined = textParts.join("\n").trim();
  if (joined) {
    try {
      return { data: JSON.parse(joined), rawText: joined };
    } catch {
      return { data: joined, rawText: joined };
    }
  }

  return { data: result, rawText: JSON.stringify(result) };
}

export class ColabMcpClient {
  private readonly mcpUrl: string;
  private oauthToken: string;
  private readonly hasExplicitUiToken: boolean;
  private readonly quotaProject: string;
  private mcpSessionId: string | null = null;
  private rpcId = 1;

  constructor(credentials?: ColabCredentials) {
    const resolved = resolveCredentials(credentials);
    this.mcpUrl = resolved.mcpUrl;
    this.hasExplicitUiToken = Boolean(credentials?.oauthToken?.trim());
    this.oauthToken = resolved.oauthToken ?? "";
    this.quotaProject = resolved.quotaProject ?? "";
  }

  private async ensureAuthToken(forceRefresh = false): Promise<string> {
    // If user didn't manually paste a fresh token in UI Settings, prefer auto-refreshed gcloud ADC token
    if (!this.hasExplicitUiToken) {
      const fresh = await getFreshGcloudAdcToken(forceRefresh);
      if (fresh) {
        this.oauthToken = fresh;
        return fresh;
      }
    } else if (forceRefresh) {
      const fresh = await getFreshGcloudAdcToken(true);
      if (fresh) {
        this.oauthToken = fresh;
        return fresh;
      }
    }

    if (!this.oauthToken) {
      throw new Error(
        "Missing COLAB_OAUTH_TOKEN. Run `gcloud auth application-default login --scopes=...` or open Colab MCP Settings to provide a token."
      );
    }
    return this.oauthToken;
  }

  private buildHeaders(token: string): Record<string, string> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    };
    if (this.quotaProject) {
      headers["x-goog-user-project"] = this.quotaProject;
    }
    if (this.mcpSessionId) {
      headers["mcp-session-id"] = this.mcpSessionId;
    }
    return headers;
  }

  private async sendRpc(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = 25000,
    allowRetryOn401 = true
  ): Promise<JsonRpcResponse> {
    const token = await this.ensureAuthToken(false);
    const res = await fetch(this.mcpUrl, {
      method: "POST",
      headers: this.buildHeaders(token),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: this.rpcId++,
        method,
        params,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.status === 401 && allowRetryOn401) {
      this.mcpSessionId = null;
      const refreshed = await this.ensureAuthToken(true);
      if (refreshed && refreshed !== token) {
        return this.sendRpc(method, params, timeoutMs, false);
      }
    }

    const sid = res.headers.get("mcp-session-id");
    if (sid) this.mcpSessionId = sid;

    return parseMcpHttpResponse(res);
  }

  async initialize(): Promise<void> {
    if (this.mcpSessionId) return;
    try {
      await this.sendRpc(
        "initialize",
        {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "colab-hf-studio", version: "1.0.0" },
        },
        10000
      );
    } catch {
      // Some stateless Colab MCP deployments accept direct tools/call without initialize
    }
  }

  async listTools(): Promise<McpCallOutcome<Array<{ name: string; description?: string; inputSchema?: unknown }>>> {
    const t0 = Date.now();
    await this.initialize();
    const rpc = await this.sendRpc("tools/list", {}, 15000);
    const tools = rpc.result?.tools ?? [];
    const durationMs = Date.now() - t0;
    return {
      data: tools,
      rawText: JSON.stringify(tools),
      log: {
        id: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        tool: "tools/list",
        status: "ok",
        durationMs,
        requestPreview: "{}",
        responsePreview: `${tools.length} tools: ${tools.map((t) => t.name).join(", ")}`.slice(0, 320),
        mode: "mcp",
      },
    };
  }

  async callTool<T = unknown>(
    name: string,
    args: Record<string, unknown> = {},
    timeoutMs = 30000
  ): Promise<McpCallOutcome<T>> {
    const t0 = Date.now();
    await this.initialize();
    try {
      const rpc = await this.sendRpc(
        "tools/call",
        {
          name,
          arguments: args,
        },
        timeoutMs
      );
      const { data, rawText } = extractResultPayload(rpc);
      const durationMs = Date.now() - t0;
      return {
        data: data as T,
        rawText,
        log: {
          id: crypto.randomUUID(),
          timestamp: new Date().toISOString(),
          tool: name,
          status: "ok",
          durationMs,
          requestPreview: JSON.stringify(args).slice(0, 260),
          responsePreview: rawText.slice(0, 320),
          mode: "mcp",
        },
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`[MCP ${name}] ${message}`);
    }
  }

  async getSubscription(): Promise<McpCallOutcome<SubscriptionInfo>> {
    const res = await this.callTool<Record<string, unknown>>("get_subscription", {});
    const raw = res.data ?? {};
    const rawTier =
      (typeof raw.subscriptionTier === "string" && raw.subscriptionTier) ||
      (typeof raw.tier === "string" && raw.tier) ||
      "";
    const TIER_LABELS: Record<string, string> = {
      SUBSCRIPTION_TIER_FREE: "Colab Free",
      SUBSCRIPTION_TIER_PRO: "Colab Pro",
      SUBSCRIPTION_TIER_PRO_PLUS: "Colab Pro+",
    };
    const tier = TIER_LABELS[rawTier] ?? (rawTier || "Google Colab");
    const computeUnits =
      typeof raw.computeUnitsBalance === "number"
        ? raw.computeUnitsBalance
        : typeof raw.paidComputeUnitsBalance === "number"
          ? raw.paidComputeUnitsBalance
          : null;
    const eligible = Array.isArray(raw.eligibleAccelerators)
      ? raw.eligibleAccelerators.map(String)
      : undefined;

    return {
      data: { tier, computeUnitsRemaining: computeUnits, eligibleAccelerators: eligible, raw },
      rawText: res.rawText,
      log: res.log,
    };
  }

  async listRuntimeSpecs(): Promise<McpCallOutcome<RuntimeSpec[]>> {
    const res = await this.callTool<Record<string, unknown>>("list_runtime_specs", {});
    const rawList = Array.isArray(res.data)
      ? res.data
      : Array.isArray(res.data?.runtimeSpecs)
        ? (res.data.runtimeSpecs as Array<Record<string, unknown>>)
        : [];

    if (rawList.length === 0) {
      return { data: DEFAULT_RUNTIME_SPECS, rawText: res.rawText, log: res.log };
    }

    const seenIds = new Set<string>();
    const mapped: RuntimeSpec[] = [];

    for (let idx = 0; idx < rawList.length; idx++) {
      const item = rawList[idx];
      const keyObj =
        item.key && typeof item.key === "object"
          ? (item.key as Record<string, unknown>)
          : item.runtimeSpec && typeof item.runtimeSpec === "object"
            ? (item.runtimeSpec as Record<string, unknown>)
            : null;

      const variant = String(keyObj?.variant ?? item.variant ?? "VARIANT_UNSPECIFIED");
      const rawAccel = String(keyObj?.accelerator ?? item.acceleratorType ?? item.accelerator ?? "NONE");
      const rawShape = keyObj?.shape ?? item.shape;
      // create_runtime schema marks `shape` as REQUIRED, so always keep one
      const shape = typeof rawShape === "string" && rawShape.trim() ? rawShape.trim() : "SHAPE_STANDARD";

      const specKey: RuntimeSpecKey = {
        variant,
        accelerator: rawAccel,
        shape,
      };

      let id = keyObj
        ? formatRuntimeSpecId(specKey)
        : String(item.name ?? item.id ?? `${formatRuntimeSpecId(specKey)}:${idx}`);

      if (seenIds.has(id)) {
        id = `${id}#${idx}`;
      }
      seenIds.add(id);

      const isCpu = variant === "VARIANT_CPU" || rawAccel === "NONE" || rawAccel === "CPU";
      const isTpu = variant === "VARIANT_TPU" || rawAccel.toUpperCase().startsWith("V");
      const displayAccel = isCpu ? "CPU" : rawAccel;
      const shapeLabel =
        shape === "SHAPE_HIGHMEM" || shape === "HIGHMEM"
          ? "High-RAM"
          : shape === "SHAPE_STANDARD" || shape === "STANDARD"
            ? "Standard"
            : "";

      const known = DEFAULT_RUNTIME_SPECS.find(
        (d) => d.accelerator.toLowerCase() === displayAccel.toLowerCase()
      );

      const baseName = isCpu
        ? "CPU Runtime"
        : isTpu
          ? `Google TPU ${displayAccel}`
          : known?.displayName ?? `NVIDIA ${displayAccel} GPU`;

      const displayName = shapeLabel ? `${baseName} (${shapeLabel})` : baseName;

      mapped.push({
        id,
        specKey,
        displayName,
        accelerator: displayAccel,
        vramGb: typeof item.vramGb === "number" ? item.vramGb : known?.vramGb ?? 0,
        ramGb: typeof item.ramGb === "number" ? item.ramGb : known?.ramGb,
        tier: known?.tier ?? (shape === "SHAPE_HIGHMEM" || isTpu ? "Pro" : "Custom"),
        // Colab omits `eligible` (proto3 default false) for specs the account cannot use, e.g. H100 on Pro
        eligible: item.eligible === true,
        computeUnitsPerHour: known?.computeUnitsPerHour,
        description:
          typeof item.description === "string" && item.description
            ? item.description
            : !item.eligible
              ? "Not available on your current Colab plan."
              : known?.description ?? `${variant.replace("VARIANT_", "")} · ${shape.replace("SHAPE_", "")}`,
      });
    }

    // Sort eligible GPUs first, then CPU/TPU, then ineligible
    mapped.sort((a, b) => {
      if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
      const rank = (s: RuntimeSpec) =>
        s.specKey.variant === "VARIANT_GPU" ? 0 : s.specKey.variant === "VARIANT_TPU" ? 1 : 2;
      return rank(a) - rank(b);
    });

    return { data: mapped, rawText: res.rawText, log: res.log };
  }

  async listRuntimes(): Promise<McpCallOutcome<ColabRuntime[]>> {
    const res = await this.callTool<Record<string, unknown>>("list_runtimes", {});
    const rawList = Array.isArray(res.data)
      ? res.data
      : Array.isArray(res.data?.runtimes)
        ? (res.data.runtimes as Array<Record<string, unknown>>)
        : [];

    const mapped: ColabRuntime[] = rawList.map((r) => {
      const rawSpec = r.runtimeSpec ?? r.runtime_spec;
      let runtimeSpecId = "";
      let specKey: RuntimeSpecKey | undefined;
      let accelerator: string | undefined = r.accelerator ? String(r.accelerator) : undefined;

      if (rawSpec && typeof rawSpec === "object") {
        const obj = rawSpec as Record<string, unknown>;
        const rShape = typeof obj.shape === "string" && obj.shape.trim() ? obj.shape.trim() : undefined;
        specKey = {
          variant: String(obj.variant ?? "VARIANT_UNSPECIFIED"),
          accelerator: String(obj.accelerator ?? "NONE"),
          ...(rShape ? { shape: rShape } : {}),
        };
        runtimeSpecId = formatRuntimeSpecId(specKey);
        if (!accelerator) {
          accelerator = specKey.accelerator === "NONE" ? "CPU" : specKey.accelerator;
        }
      } else if (typeof rawSpec === "string") {
        runtimeSpecId = rawSpec;
      }

      return {
        name: String(r.name ?? ""),
        runtimeSpec: runtimeSpecId,
        specKey,
        state: String(r.state ?? "ACTIVE"),
        accelerator,
        createdAt: r.createTime ? String(r.createTime) : undefined,
      };
    });

    return { data: mapped, rawText: res.rawText, log: res.log };
  }

  async createRuntime(runtimeSpec: string, specKey?: RuntimeSpecKey): Promise<McpCallOutcome<ColabRuntime>> {
    const requestId = crypto.randomUUID();
    const rawKey = specKey ?? parseRuntimeSpecId(runtimeSpec);
    // `shape` is required by the create_runtime schema
    const resolvedKey: RuntimeSpecKey = {
      variant: rawKey.variant,
      accelerator: rawKey.accelerator,
      shape: rawKey.shape && rawKey.shape !== "DEFAULT" ? rawKey.shape : "SHAPE_STANDARD",
    };
    let lastErr: unknown;

    // Retry once if DEADLINE_EXCEEDED (Colab docs: repeating identical requestId continues waiting)
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await this.callTool<Record<string, unknown>>(
          "create_runtime",
          {
            requestId,
            runtime: { runtimeSpec: resolvedKey },
          },
          90000
        );
        const rawObj = (res.data ?? {}) as Record<string, unknown>;
        const r =
          rawObj.runtime && typeof rawObj.runtime === "object"
            ? (rawObj.runtime as Record<string, unknown>)
            : rawObj;
        const runtimeName = String(r.name ?? "");
        if (!runtimeName) {
          throw new Error(`create_runtime succeeded but returned no runtime name: ${res.rawText.slice(0, 300)}`);
        }
        const returnedSpec =
          r.runtimeSpec && typeof r.runtimeSpec === "object"
            ? (r.runtimeSpec as Record<string, unknown>)
            : null;
        const finalKey: RuntimeSpecKey = returnedSpec
          ? {
              variant: String(returnedSpec.variant ?? resolvedKey.variant),
              accelerator: String(returnedSpec.accelerator ?? resolvedKey.accelerator),
              shape: String(returnedSpec.shape ?? resolvedKey.shape),
            }
          : resolvedKey;

        return {
          data: {
            name: runtimeName,
            runtimeSpec: formatRuntimeSpecId(finalKey),
            specKey: finalKey,
            state: String(r.state ?? "ACTIVE"),
            accelerator:
              r.accelerator
                ? String(r.accelerator)
                : finalKey.accelerator === "NONE"
                  ? "CPU"
                  : finalKey.accelerator,
            createdAt: r.createTime ? String(r.createTime) : new Date().toISOString(),
          },
          rawText: res.rawText,
          log: res.log,
        };
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : "";
        if (!msg.includes("DEADLINE_EXCEEDED")) break;
      }
    }

    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  }

  async deleteRuntime(name: string): Promise<McpCallOutcome<{ deleted: boolean }>> {
    const res = await this.callTool("delete_runtime", { name });
    return { data: { deleted: true }, rawText: res.rawText, log: res.log };
  }

  async createSession(runtimeName: string, sessionId = "hf-studio-session"): Promise<McpCallOutcome<ColabSession>> {
    try {
      const res = await this.callTool<Record<string, unknown>>("create_session", {
        parent: runtimeName,
        sessionId,
      });
      const rawObj = (res.data ?? {}) as Record<string, unknown>;
      const raw =
        rawObj.session && typeof rawObj.session === "object"
          ? (rawObj.session as Record<string, unknown>)
          : rawObj;
      const name = String(raw.name ?? `${runtimeName}/sessions/${sessionId}`);
      return {
        data: { name, runtimeName, sessionId },
        rawText: res.rawText,
        log: res.log,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      // If sessionId already exists on this runtime, reuse it cleanly
      if (msg.includes("ALREADY_EXISTS") || msg.toLowerCase().includes("already exists")) {
        const name = `${runtimeName}/sessions/${sessionId}`;
        return {
          data: { name, runtimeName, sessionId },
          rawText: JSON.stringify({ name, reused: true }),
          log: {
            id: crypto.randomUUID(),
            timestamp: new Date().toISOString(),
            tool: "create_session",
            status: "ok",
            durationMs: 0,
            requestPreview: JSON.stringify({ parent: runtimeName, sessionId }),
            responsePreview: `Reused existing session ${name}`,
            mode: "mcp",
          },
        };
      }
      throw err;
    }
  }

  async executeCode(
    sessionName: string,
    code: string,
    timeoutMs = 120000
  ): Promise<McpCallOutcome<{ stdout: string; stderr: string }>> {
    const executionId = crypto.randomUUID();
    const res = await this.callTool<Record<string, unknown> | string>(
      "execute_code",
      {
        session: sessionName,
        code,
        executionId,
      },
      timeoutMs
    );

    let stdout = "";
    let stderr = "";
    if (typeof res.data === "string") {
      stdout = res.data;
    } else if (res.data && typeof res.data === "object") {
      const obj = res.data as Record<string, unknown>;
      stdout = [
        typeof obj.stdout === "string" ? obj.stdout : "",
        typeof obj.output === "string" ? obj.output : "",
        typeof obj.text === "string" ? obj.text : "",
        typeof obj.result === "string" ? obj.result : "",
        Array.isArray(obj.outputs)
          ? obj.outputs
              .map((o: Record<string, unknown>) => (typeof o.text === "string" ? o.text : JSON.stringify(o)))
              .join("\n")
          : "",
      ]
        .filter(Boolean)
        .join("\n");
      const execErr =
        obj.executionError && typeof obj.executionError === "object"
          ? JSON.stringify(obj.executionError)
          : typeof obj.executionError === "string"
            ? obj.executionError
            : "";
      stderr = [typeof obj.stderr === "string" ? obj.stderr : "", execErr].filter(Boolean).join("\n");
      if (!stdout && !stderr) {
        stdout = res.rawText;
      }
    }

    return {
      data: { stdout, stderr },
      rawText: res.rawText,
      log: res.log,
    };
  }
}

export function isNotFoundError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return msg.includes("not found") || msg.includes("not_found") || msg.includes("404");
}

export function isPreconditionError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return msg.includes("precondition") || msg.includes("failed_precondition");
}

export function isDemoResourceName(name?: string | null): boolean {
  return Boolean(name && name.startsWith("runtimes/demo-"));
}
