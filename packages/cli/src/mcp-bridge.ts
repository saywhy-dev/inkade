import { createInterface } from "node:readline";
import {
  normalizeBaseUrl,
  normalizeHostKind,
  truncateText,
  type HarnessWakeProfile,
} from "@inkade/core";
import { parseSseDataPayloads } from "@inkade/sdk";
import { resolveMcpTargetBaseUrlWithSecret } from "./local-discovery.ts";
import type { IsPidAliveFn } from "./nudge.ts";

export interface McpBridgeHeaderOptions {
  readonly harnessName: string;
  readonly sessionId?: string | undefined;
  readonly workspacePath?: string | undefined;
  readonly token?: string | undefined;
  readonly sidecarSecret?: string | undefined;
  readonly mcpSessionId?: string | undefined;
  readonly toolsets?: string | undefined;
}

export function buildMcpBridgeHeaders(options: McpBridgeHeaderOptions): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "x-inkade-host": normalizeHostKind(options.harnessName),
  };
  if (options.token) {
    headers.authorization = `Bearer ${options.token}`;
  }
  if (options.sidecarSecret) {
    headers["x-inkade-sidecar-secret"] = options.sidecarSecret;
  }
  if (options.sessionId) {
    headers["x-inkade-session-id"] = options.sessionId;
  }
  if (options.workspacePath) {
    headers["x-inkade-workspace"] = options.workspacePath;
  }
  if (options.mcpSessionId) {
    headers["mcp-session-id"] = options.mcpSessionId;
  }
  if (options.toolsets) {
    headers["x-inkade-toolsets"] = options.toolsets;
  }
  return headers;
}

type JsonRpcId = string | number | null;

interface ParsedJsonRpcRequestLine {
  readonly validJson: boolean;
  readonly isBatch: boolean;
  readonly requestIds: readonly JsonRpcId[];
}

function extractRequestId(item: unknown): JsonRpcId | undefined {
  if (typeof item !== "object" || item === null || Array.isArray(item)) {
    return undefined;
  }
  const rec = item as Record<string, unknown>;
  if (!("id" in rec) || rec.id === undefined) {
    return undefined;
  }
  if (typeof rec.id === "string" || typeof rec.id === "number" || rec.id === null) {
    return rec.id;
  }
  return null;
}

function inspectJsonRpcRequestLine(rawLine: string): ParsedJsonRpcRequestLine {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawLine) as unknown;
  } catch {
    // intentional-fallback: best-effort operation failed; return structured fallback result
    return { validJson: false, isBatch: false, requestIds: [] };
  }
  if (Array.isArray(parsed)) {
    const requestIds: JsonRpcId[] = [];
    for (const item of parsed) {
      const id = extractRequestId(item);
      if (id !== undefined) {
        requestIds.push(id);
      }
    }
    return { validJson: true, isBatch: true, requestIds };
  }
  const singleId = extractRequestId(parsed);
  return {
    validJson: true,
    isBatch: false,
    requestIds: singleId !== undefined ? [singleId] : [],
  };
}

function isJsonRpc20Object(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const rec = value as Record<string, unknown>;
  if (rec.jsonrpc !== "2.0") {
    return false;
  }
  if ("result" in rec) {
    return true;
  }
  const err = rec.error;
  return (
    typeof err === "object" &&
    err !== null &&
    !Array.isArray(err) &&
    typeof (err as Record<string, unknown>).code === "number" &&
    typeof (err as Record<string, unknown>).message === "string"
  );
}

function inspectUpstreamJsonRpcBody(rawBody: string): {
  readonly isJsonRpc20: boolean;
  readonly parsed?: unknown;
} {
  try {
    const parsed = JSON.parse(rawBody) as unknown;
    if (Array.isArray(parsed)) {
      return {
        isJsonRpc20: parsed.length > 0 && parsed.every(isJsonRpc20Object),
        parsed,
      };
    }
    return { isJsonRpc20: isJsonRpc20Object(parsed), parsed };
  } catch {
    // intentional-fallback: best-effort operation failed; return structured fallback result
    return { isJsonRpc20: false };
  }
}

function summarizeUpstreamError(
  status: number,
  rawBody: string,
  parsedUpstream?: unknown,
): { readonly message: string; readonly data?: Record<string, unknown> | undefined } {
  if (
    typeof parsedUpstream === "object" &&
    parsedUpstream !== null &&
    !Array.isArray(parsedUpstream)
  ) {
    const rec = parsedUpstream as Record<string, unknown>;
    const errObj =
      typeof rec.error === "object" && rec.error !== null && !Array.isArray(rec.error)
        ? (rec.error as Record<string, unknown>)
        : null;
    if (errObj) {
      const upstreamCode =
        typeof errObj.code === "string" || typeof errObj.code === "number"
          ? errObj.code
          : undefined;
      const upstreamMessage =
        typeof errObj.message === "string" && errObj.message.trim().length > 0
          ? errObj.message.trim()
          : truncateText(rawBody.trim(), 300, "");
      const codePrefix = upstreamCode !== undefined ? ` (${String(upstreamCode)})` : "";
      return {
        message: `Inkade MCP HTTP ${status}${codePrefix}: ${truncateText(upstreamMessage, 300, "")}`,
        data: {
          httpStatus: status,
          ...(upstreamCode !== undefined ? { upstreamCode } : {}),
        },
      };
    }
  }
  return {
    message: `Inkade MCP HTTP ${status}: ${truncateText(rawBody, 300, "")}`,
  };
}

function buildJsonRpcErrorResponse(
  reqInfo: ParsedJsonRpcRequestLine,
  code: number,
  message: string,
  data?: Record<string, unknown>,
): string | null {
  if (!reqInfo.validJson) {
    return JSON.stringify({
      jsonrpc: "2.0",
      id: null,
      error: {
        code,
        message,
        ...(data ? { data } : {}),
      },
    });
  }
  if (reqInfo.requestIds.length === 0) {
    return null;
  }
  if (reqInfo.isBatch) {
    return JSON.stringify(
      reqInfo.requestIds.map((id) => ({
        jsonrpc: "2.0",
        id,
        error: {
          code,
          message,
          ...(data ? { data } : {}),
        },
      })),
    );
  }
  return JSON.stringify({
    jsonrpc: "2.0",
    id: reqInfo.requestIds[0]!,
    error: {
      code,
      message,
      ...(data ? { data } : {}),
    },
  });
}

export type BridgeFetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface ForwardMcpLineOptions {
  readonly baseUrl: string;
  readonly line: string;
  readonly profile: Pick<HarnessWakeProfile, "name">;
  readonly sessionId?: string | undefined;
  readonly workspacePath?: string | undefined;
  readonly token?: string | undefined;
  readonly sidecarSecret?: string | undefined;
  readonly mcpSessionId?: string | undefined;
  readonly toolsets?: string | undefined;
  readonly fetchImpl?: BridgeFetchLike | undefined;
  /** Aborts the upstream call (bridge request timeout or `notifications/cancelled`). */
  readonly signal?: AbortSignal | undefined;
}

export interface ForwardMcpResult {
  readonly responses: readonly string[];
  readonly mcpSessionId?: string | undefined;
  /** Set only when the request never reached the upstream server (transport/network failure). */
  readonly transportError?: string | undefined;
}

export async function forwardMcpJsonRpcLine(
  options: ForwardMcpLineOptions,
): Promise<ForwardMcpResult> {
  const trimmed = options.line.trim();
  if (!trimmed) {
    return { responses: [], mcpSessionId: options.mcpSessionId };
  }

  const reqInfo = inspectJsonRpcRequestLine(trimmed);
  if (!reqInfo.validJson) {
    const parseErr = buildJsonRpcErrorResponse(
      reqInfo,
      -32700,
      "Parse error: invalid JSON-RPC request",
    );
    return {
      responses: parseErr ? [parseErr] : [],
      mcpSessionId: options.mcpSessionId,
    };
  }

  const fetchFn: BridgeFetchLike =
    options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const headers = buildMcpBridgeHeaders({
    harnessName: options.profile.name,
    sessionId: options.sessionId,
    workspacePath: options.workspacePath,
    token: options.token,
    sidecarSecret: options.sidecarSecret,
    mcpSessionId: options.mcpSessionId,
    toolsets: options.toolsets,
  });

  try {
    const res = await fetchFn(`${normalizeBaseUrl(options.baseUrl)}/mcp`, {
      method: "POST",
      headers,
      body: trimmed,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    const nextSessionId = res.headers.get("mcp-session-id") ?? options.mcpSessionId;
    const rawBody = await res.text();

    if (!res.ok) {
      const inspected = inspectUpstreamJsonRpcBody(rawBody);
      if (inspected.isJsonRpc20) {
        return { responses: [JSON.stringify(inspected.parsed)], mcpSessionId: nextSessionId };
      }
      const summary = summarizeUpstreamError(res.status, rawBody, inspected.parsed);
      const errResp = buildJsonRpcErrorResponse(reqInfo, -32603, summary.message, summary.data);
      return {
        responses: errResp ? [errResp] : [],
        mcpSessionId: nextSessionId,
      };
    }

    if (!rawBody.trim()) {
      return { responses: [], mcpSessionId: nextSessionId };
    }

    const contentType = res.headers.get("content-type") ?? "";
    if (contentType.includes("text/event-stream")) {
      const payloads = parseSseDataPayloads(rawBody).filter((chunk) => chunk.trim().length > 0);
      return { responses: payloads, mcpSessionId: nextSessionId };
    }

    const inspected = inspectUpstreamJsonRpcBody(rawBody);
    if (inspected.isJsonRpc20) {
      return { responses: [rawBody.trim()], mcpSessionId: nextSessionId };
    }

    const summary = summarizeUpstreamError(res.status, rawBody, inspected.parsed);
    const errResp = buildJsonRpcErrorResponse(reqInfo, -32603, summary.message, summary.data);
    return {
      responses: errResp ? [errResp] : [],
      mcpSessionId: nextSessionId,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const errResp = buildJsonRpcErrorResponse(reqInfo, -32603, `Inkade MCP bridge error: ${message}`);
    return {
      responses: errResp ? [errResp] : [],
      mcpSessionId: options.mcpSessionId,
      transportError: message,
    };
  }
}

export interface McpBridgeWritableLike {
  write(chunk: string): unknown;
}

export interface RunMcpBridgeOptions {
  readonly baseUrl?: string | undefined;
  readonly profile: Pick<HarnessWakeProfile, "name"> & {
    readonly serverUrl?: string | undefined;
  };
  readonly sessionId?: string | undefined;
  readonly workspacePath?: string | undefined;
  readonly token?: string | undefined;
  readonly sidecarSecret?: string | undefined;
  readonly toolsets?: string | undefined;
  readonly input?: NodeJS.ReadableStream | undefined;
  readonly output?: McpBridgeWritableLike | undefined;
  /** Diagnostics channel only; never receives JSON-RPC payloads. */
  readonly stderr?: McpBridgeWritableLike | undefined;
  readonly fetchImpl?: BridgeFetchLike | undefined;
  readonly discoveryPath?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly homeDir?: string | undefined;
  readonly isPidAlive?: IsPidAliveFn | undefined;
  readonly discoveryTimeoutMs?: number | undefined;
  readonly healthTimeoutMs?: number | undefined;
}

const DEFAULT_MCP_BRIDGE_HEALTH_TIMEOUT_MS = 1500 as const;
const DEFAULT_MCP_BRIDGE_REQUEST_TIMEOUT_MS = 60_000 as const;
const MCP_BRIDGE_REQUEST_TIMEOUT_ENV = "INKADE_MCP_REQUEST_TIMEOUT_MS";

/**
 * Per-request upstream budget for the stdio bridge (`INKADE_MCP_REQUEST_TIMEOUT_MS`, 60s default).
 * Without it a single hung `/mcp` call wedged the whole JSON-RPC channel forever.
 */
export function resolveMcpBridgeRequestTimeoutMs(
  env: Readonly<Record<string, string | undefined>> | undefined = process.env,
): number {
  const raw = env?.[MCP_BRIDGE_REQUEST_TIMEOUT_ENV]?.trim();
  if (!raw) return DEFAULT_MCP_BRIDGE_REQUEST_TIMEOUT_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_MCP_BRIDGE_REQUEST_TIMEOUT_MS;
  return Math.min(Math.floor(parsed), 10 * 60_000);
}

/** `notifications/cancelled` carries the id of the request it cancels in `params.requestId`. */
function parseCancelledRequestId(rawLine: string): JsonRpcId | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawLine) as unknown;
  } catch {
    // intentional-fallback: not JSON at all; the forwarder reports the parse error itself
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  if (record.method !== "notifications/cancelled") return undefined;
  if (record.id !== undefined) return undefined;
  const params = record.params;
  if (typeof params !== "object" || params === null || Array.isArray(params)) return undefined;
  const requestId = (params as Record<string, unknown>).requestId;
  if (typeof requestId === "string" || typeof requestId === "number" || requestId === null) {
    return requestId;
  }
  return undefined;
}

/**
 * One-line OBS-2 diagnostic for the degenerate case where the bridge never completed a
 * JSON-RPC handshake because the resolved Inkade server is unreachable. Written to stderr
 * so the stdout JSON-RPC channel stays byte-clean. Returns `null` when the server is up
 * (or when it answers at all), in which case the bridge stays silent.
 */
async function buildUnreachableServerWarning(options: {
  readonly baseUrl: string;
  readonly lastTransportError?: string | undefined;
  readonly fetchImpl?: BridgeFetchLike | undefined;
  readonly healthTimeoutMs?: number | undefined;
}): Promise<string | null> {
  const fetchFn: BridgeFetchLike =
    options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    options.healthTimeoutMs ?? DEFAULT_MCP_BRIDGE_HEALTH_TIMEOUT_MS,
  );
  timer.unref?.();
  let detail = options.lastTransportError;
  try {
    const res = await fetchFn(`${options.baseUrl}/api/v1/health`, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    if (res.ok) return null;
    detail = `HTTP ${res.status}`;
  } catch (err) {
    detail = err instanceof Error ? err.message : String(err);
  } finally {
    clearTimeout(timer);
  }
  const reason = detail?.trim() || "connection failed";
  return `inkade mcp: warning: Inkade server at ${options.baseUrl} is unreachable (${reason}); no MCP handshake completed. Start Inkade or run \`inkade doctor\`.`;
}

/** Resolves `null` as soon as `signal` aborts, so a request slot never waits on a hung upstream call. */
function waitForAbortSignal(signal: AbortSignal): Promise<null> {
  if (signal.aborted) return Promise.resolve(null);
  return new Promise<null>((resolve) => {
    signal.addEventListener("abort", () => resolve(null), { once: true });
  });
}

export async function runMcpBridge(options: RunMcpBridgeOptions): Promise<void> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const target = await resolveMcpTargetBaseUrlWithSecret({
    explicitUrl: options.baseUrl,
    profileServerUrl: options.profile.serverUrl,
    env: options.env,
    homeDir: options.homeDir,
    discoveryPath: options.discoveryPath,
    fetchImpl: options.fetchImpl,
    isPidAlive: options.isPidAlive,
    timeoutMs: options.discoveryTimeoutMs,
  });
  const baseUrl = target.baseUrl;
  const sidecarSecret = options.sidecarSecret ?? target.sidecarSecret;
  const requestTimeoutMs = resolveMcpBridgeRequestTimeoutMs(options.env ?? process.env);
  const rl = createInterface({ input, crlfDelay: Infinity });
  const inFlight = new Map<JsonRpcId, AbortController>();
  const pending = new Set<Promise<void>>();
  let mcpSessionId: string | undefined;
  let successfulForwards = 0;
  let lastTransportError: string | undefined;

  // One `write()` per response keeps every stdout JSON-RPC line whole even when several concurrent
  // dispatches settle in the same tick.
  const writeResponses = (payloads: readonly string[]): void => {
    for (const payload of payloads) output.write(`${payload}\n`);
  };

  const dispatchLine = async (trimmed: string): Promise<void> => {
    const reqInfo = inspectJsonRpcRequestLine(trimmed);
    const controller = new AbortController();
    for (const id of reqInfo.requestIds) inFlight.set(id, controller);

    let abortedBy: "timeout" | "cancelled" | null = null;
    const timer = setTimeout(() => {
      abortedBy = "timeout";
      controller.abort(new Error(`request timed out after ${requestTimeoutMs}ms`));
    }, requestTimeoutMs);
    timer.unref?.();

    try {
      const forwardPromise = forwardMcpJsonRpcLine({
        baseUrl,
        line: trimmed,
        profile: options.profile,
        sessionId: options.sessionId,
        workspacePath: options.workspacePath,
        token: options.token,
        sidecarSecret,
        mcpSessionId,
        toolsets: options.toolsets,
        fetchImpl: options.fetchImpl,
        signal: controller.signal,
      });
      const result = await Promise.race([forwardPromise, waitForAbortSignal(controller.signal)]);
      if (result === null) {
        const reason =
          abortedBy === "timeout"
            ? `timed out after ${requestTimeoutMs}ms`
            : "cancelled by notifications/cancelled";
        const errorResponse = buildJsonRpcErrorResponse(
          reqInfo,
          -32603,
          `Inkade MCP bridge error: request ${reason}`,
        );
        if (errorResponse) writeResponses([errorResponse]);
        void forwardPromise.catch(() => undefined);
        return;
      }
      if (result.mcpSessionId) mcpSessionId = result.mcpSessionId;
      if (result.transportError) {
        lastTransportError = result.transportError;
      } else {
        successfulForwards += 1;
      }
      writeResponses(result.responses);
    } finally {
      clearTimeout(timer);
      for (const id of reqInfo.requestIds) {
        if (inFlight.get(id) === controller) inFlight.delete(id);
      }
    }
  };

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // Cancellation must reach the abort before the cancelled call's slot is released, and must never
    // queue behind the request it cancels (that is what used to wedge the whole channel).
    const cancelledId = parseCancelledRequestId(trimmed);
    if (cancelledId !== undefined) {
      inFlight.get(cancelledId)?.abort(new Error("cancelled by notifications/cancelled"));
    }
    const task = dispatchLine(trimmed).catch((error: unknown) => {
      lastTransportError = error instanceof Error ? error.message : String(error);
    });
    pending.add(task);
    void task.finally(() => pending.delete(task));
  }

  await Promise.allSettled([...pending]);

  if (successfulForwards === 0) {
    const warning = await buildUnreachableServerWarning({
      baseUrl,
      lastTransportError,
      fetchImpl: options.fetchImpl,
      healthTimeoutMs: options.healthTimeoutMs,
    });
    if (warning) {
      stderr.write(`${warning}\n`);
    }
  }
}
