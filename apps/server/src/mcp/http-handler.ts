import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { Context } from "hono";
import {
  INKADE_TOOL_DEFINITIONS,
  INKADE_TOOL_DEFINITIONS_BY_NAME,
  InkadeError,
  parseMcpToolsets,
  selectVisibleMcpTools,
  type InkadeMcpToolName,
  type McpToolset,
  AUDIT_DECISIONS,
  AUDIT_TRANSPORTS,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { EmbedTicketManager } from "../auth/embed-ticket.ts";
import { recordAuditOutcomeSafe } from "../application/audit-runner.ts";
import { createExecutionContext } from "../application/execution-context.ts";
import { EphemeralTicketStore } from "../lib/ephemeral-ticket-store.ts";
import { resolveForwardedBaseUrl } from "../lib/forwarded-origin.ts";
import type { ServerLogger } from "../logger.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { InkadeServices } from "../services/index.ts";
import type { InkadeAppEnv } from "../types.ts";
import { scheduleConnectionCloseIfNeeded } from "../lib/http-connection-close.ts";
import { mcpFailure } from "./errors.ts";
import { MCP_APPS_UI_EXTENSION, McpAppsCardStore, principalKeyOf } from "./mcp-apps.ts";
import { createInkadeMcpServer } from "./server.ts";

const MCP_SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_MCP_SESSIONS = 2000;

interface StoredMcpSession {
  readonly principalKey: string;
  readonly clientCapabilities: unknown;
  readonly toolsets: readonly McpToolset[];
}

function extractInitializeCapabilities(body: unknown): {
  readonly isInitialize: boolean;
  readonly capabilities: unknown;
} {
  const messages = Array.isArray(body) ? body : [body];
  for (const msg of messages) {
    if (
      typeof msg === "object" &&
      msg !== null &&
      (msg as Record<string, unknown>).method === "initialize"
    ) {
      const params = (msg as Record<string, unknown>).params;
      const capabilities =
        typeof params === "object" && params !== null
          ? (params as Record<string, unknown>).capabilities ?? {}
          : {};
      return { isInitialize: true, capabilities };
    }
  }
  return { isInitialize: false, capabilities: undefined };
}

interface ParsedToolCallRequest {
  readonly id: string | number | null;
  readonly hasId: boolean;
  readonly toolName: string;
}

function extractToolCallFromMessage(body: unknown): ParsedToolCallRequest | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return null;
  }
  const rec = body as Record<string, unknown>;
  if (rec.method !== "tools/call") return null;
  const params = rec.params;
  if (typeof params !== "object" || params === null) return null;
  const name = (params as Record<string, unknown>).name;
  if (typeof name !== "string" || !name.trim()) return null;
  const hasId = "id" in rec && rec.id !== undefined;
  const id = typeof rec.id === "string" || typeof rec.id === "number" ? rec.id : null;
  return { id, hasId, toolName: name.trim() };
}

export interface InkadeMcpHttpHandlerDeps {
  readonly kernel: InkadeDbKernel;
  readonly services: InkadeServices;
  readonly sseHub: SseHub;
  readonly embedTickets: EmbedTicketManager;
  readonly configuredBasePath: string;
  readonly logger?: ServerLogger | undefined;
  /** Reads a request stream under a hard byte budget and marks early-abort errors for `Connection: close`. */
  readonly readRequestBody: (req: Request, maxBytes: number) => Promise<Uint8Array>;
  readonly shouldCloseConnectionAfterError?: ((err: InkadeError) => boolean) | undefined;
  readonly maxJsonBodyBytes: number;
  /** Honour `X-Forwarded-*` for card base URLs only when the deployment trusts a proxy. */
  readonly trustProxy?: boolean | undefined;
}

async function refreshMcpBridgeSession(
  services: InkadeServices,
  principal: Context<InkadeAppEnv>["var"]["principal"],
  method: string,
  bridgeContext: ReturnType<InkadeServices["wake"]["parseBridgeHeaders"]>,
  logger: ServerLogger | undefined,
): Promise<void> {
  if (!bridgeContext?.sessionId || method === "DELETE") return;
  await services.wake.touchBridgeSession(principal, bridgeContext).catch((err: unknown) => {
    logger?.warn({ err }, "Failed to refresh MCP bridge session heartbeat");
    return false;
  });
}

/**
 * Creates the Streamable HTTP `/mcp` route handler with:
 * - Per-session capability & `?toolsets=` / `X-Inkade-Toolsets` persistence
 * - Defense-in-depth Scope Gate for hidden-by-scope tools (audited FORBIDDEN)
 * - Helpful guidance if a caller invokes a tool outside the active `?toolsets=` slice
 */
type McpSessionStore = EphemeralTicketStore<StoredMcpSession>;

interface ParsedMcpBodyResult {
  readonly ok: true;
  readonly parsedBody: unknown;
  readonly hasParsedBody: boolean;
  readonly transportRequest: Request;
}

interface ParsedMcpBodyError {
  readonly ok: false;
  readonly response: Response;
}

async function parseMcpPostBody(
  c: Context<InkadeAppEnv>,
  deps: InkadeMcpHttpHandlerDeps,
): Promise<ParsedMcpBodyResult | ParsedMcpBodyError> {
  if (c.req.method !== "POST") {
    return { ok: true, parsedBody: undefined, hasParsedBody: false, transportRequest: c.req.raw };
  }
  try {
    // Read the original stream once under a hard budget. Replaying the budgeted bytes to the
    // MCP transport avoids both an unbounded `text()` buffer and a cloned stream whose unused
    // branch can keep buffering after an early rejection.
    const bytes = await deps.readRequestBody(c.req.raw, deps.maxJsonBodyBytes);
    const transportRequest = new Request(c.req.raw.url, {
      method: c.req.method,
      headers: c.req.raw.headers,
      body: bytes.slice(),
      signal: c.req.raw.signal,
    });
    const rawText = new TextDecoder().decode(bytes);
    if (rawText.trim().length > 0) {
      return {
        ok: true,
        parsedBody: JSON.parse(rawText) as unknown,
        hasParsedBody: true,
        transportRequest,
      };
    }
    return { ok: true, parsedBody: undefined, hasParsedBody: false, transportRequest };
  } catch (err) {
    if (err instanceof InkadeError) {
      if (deps.shouldCloseConnectionAfterError?.(err)) {
        c.header("Connection", "close");
        scheduleConnectionCloseIfNeeded(err, c.req.raw);
      }
      return {
        ok: false,
        response: c.json(
          {
            jsonrpc: "2.0",
            id: null,
            error: {
              code: -32600,
              message: err.message,
              data: {
                code: err.code,
                ...(err.details ? { details: err.details } : {}),
              },
            },
          },
          err.httpStatus as 400,
        ),
      };
    }
    // Let StreamableHTTPServerTransport return standard JSON-RPC parse error (-32700)
    return { ok: true, parsedBody: undefined, hasParsedBody: false, transportRequest: c.req.raw };
  }
}

function resolveMcpSessionState(params: {
  readonly mcpClientSessions: McpSessionStore;
  readonly principalKey: string;
  readonly reqMcpSessionId: string | undefined;
  readonly headerCapabilities: unknown;
  readonly explicitToolsets: readonly McpToolset[] | undefined;
  readonly parsedBody: unknown;
  readonly hasParsedBody: boolean;
}): {
  readonly clientCapabilities: unknown;
  readonly activeToolsets: readonly McpToolset[];
  readonly issuedMcpSessionId: string | undefined;
} {
  const {
    mcpClientSessions,
    principalKey,
    reqMcpSessionId,
    headerCapabilities,
    explicitToolsets,
    parsedBody,
    hasParsedBody,
  } = params;
  let clientCapabilities: unknown = headerCapabilities ?? {};
  let activeToolsets: readonly McpToolset[] = explicitToolsets ?? parseMcpToolsets(undefined);
  let issuedMcpSessionId: string | undefined;

  if (hasParsedBody) {
    const init = extractInitializeCapabilities(parsedBody);
    if (init.isInitialize) {
      clientCapabilities = headerCapabilities ?? init.capabilities;
      issuedMcpSessionId = `ink_mcp_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
      mcpClientSessions.set(issuedMcpSessionId, {
        principalKey,
        clientCapabilities,
        toolsets: activeToolsets,
      });
      return { clientCapabilities, activeToolsets, issuedMcpSessionId };
    }
  }

  if (reqMcpSessionId) {
    const existing = mcpClientSessions.get(reqMcpSessionId);
    if (existing && existing.principalKey === principalKey) {
      if (!headerCapabilities) {
        clientCapabilities = existing.clientCapabilities;
      }
      if (!explicitToolsets) {
        activeToolsets = existing.toolsets;
      }
      if (hasParsedBody) {
        mcpClientSessions.set(reqMcpSessionId, {
          principalKey,
          clientCapabilities,
          toolsets: activeToolsets,
        });
      }
    }
  }
  return { clientCapabilities, activeToolsets, issuedMcpSessionId };
}

interface InterceptedBatchEntry {
  readonly index: number;
  readonly payload: Record<string, unknown>;
}

async function evaluateMcpToolCallGate(params: {
  readonly call: ParsedToolCallRequest;
  readonly principal: Context<InkadeAppEnv>["var"]["principal"];
  readonly visibleToolPartition: ReturnType<typeof selectVisibleMcpTools>;
  readonly activeToolsets: readonly McpToolset[];
  readonly explicitBatchId: ReturnType<InkadeServices["audit"]["resolveRequestBatchHeader"]>;
  readonly bridgeContext: ReturnType<InkadeServices["wake"]["parseBridgeHeaders"]>;
  readonly services: InkadeServices;
  readonly logger: ServerLogger | undefined;
}): Promise<Record<string, unknown> | null> {
  const {
    call,
    principal,
    visibleToolPartition,
    activeToolsets,
    explicitBatchId,
    bridgeContext,
    services,
    logger,
  } = params;
  if (!Object.hasOwn(INKADE_TOOL_DEFINITIONS_BY_NAME, call.toolName)) {
    return null;
  }
  const toolName = call.toolName as InkadeMcpToolName;
  if (visibleToolPartition.hiddenByScope.has(toolName)) {
    const def = INKADE_TOOL_DEFINITIONS_BY_NAME[toolName];
    const deniedError = new InkadeError(
      "FORBIDDEN",
      `Token scope (${principal.scope.permission}) denies tool "${toolName}" (requires "${def.requiredPermission}").`,
    );
    const execCtx = createExecutionContext({
      transport: AUDIT_TRANSPORTS.byKey.Mcp,
      ...(explicitBatchId !== undefined ? { batchId: explicitBatchId } : {}),
      ...(bridgeContext ? { bridgeContext } : {}),
    });
    const batchMeta = services.audit.ensureActiveBatchContext(principal, execCtx);
    await recordAuditOutcomeSafe(
      services.audit,
      principal,
      {
        transport: AUDIT_TRANSPORTS.byKey.Mcp,
        action: toolName,
        resource: `op:${toolName}`,
        spaceId: null,
        documentId: null,
        decision: AUDIT_DECISIONS.byKey.Denied,
        reason: deniedError.message,
        summary: `${toolName} denied by TokenScope`,
        reversible: false,
        irreversibleReason: "Access denied",
        batchId: batchMeta.batchId,
        executionMode: batchMeta.executionMode,
      },
      execCtx,
      logger,
    );
    return { jsonrpc: "2.0", id: call.id, result: mcpFailure(deniedError) };
  }

  if (visibleToolPartition.hiddenByToolset.has(toolName)) {
    const def = INKADE_TOOL_DEFINITIONS_BY_NAME[toolName];
    const toolsetErr = new InkadeError(
      "VALIDATION_ERROR",
      `Tool "${toolName}" belongs to toolset "${def.toolset}", which is not enabled on this MCP endpoint (active: ${activeToolsets.join(",")}).`,
    );
    return {
      jsonrpc: "2.0",
      id: call.id,
      result: mcpFailure(toolsetErr, {
        fix: `Reconnect with ?toolsets=${def.toolset} (or ?toolsets=all) to enable "${toolName}".`,
      }),
    };
  }
  return null;
}

interface ToolCallInterceptionResult {
  readonly immediateResponse?: Response;
  readonly effectiveParsedBody: unknown;
  readonly interceptedBatchResponses: InterceptedBatchEntry[] | null;
  readonly remainingBatchIndices: number[] | null;
}

async function interceptMcpToolCalls(
  parsedBody: unknown,
  reqMcpSessionId: string | undefined,
  evaluateGate: (call: ParsedToolCallRequest) => Promise<Record<string, unknown> | null>,
): Promise<ToolCallInterceptionResult> {
  const jsonHeaders = {
    "content-type": "application/json",
    ...(reqMcpSessionId ? { "mcp-session-id": reqMcpSessionId } : {}),
  };

  if (Array.isArray(parsedBody)) {
    const intercepted: InterceptedBatchEntry[] = [];
    const remaining: unknown[] = [];
    const remainingIdx: number[] = [];

    for (let idx = 0; idx < parsedBody.length; idx += 1) {
      const item: unknown = parsedBody[idx];
      const call = extractToolCallFromMessage(item);
      if (call) {
        const blocked = await evaluateGate(call);
        if (blocked) {
          if (call.hasId) {
            intercepted.push({ index: idx, payload: blocked });
          }
          continue;
        }
      }
      remaining.push(item);
      remainingIdx.push(idx);
    }

    if (intercepted.length > 0 && remaining.length === 0) {
      return {
        immediateResponse: new Response(JSON.stringify(intercepted.map((entry) => entry.payload)), {
          status: 200,
          headers: jsonHeaders,
        }),
        effectiveParsedBody: parsedBody,
        interceptedBatchResponses: null,
        remainingBatchIndices: null,
      };
    }
    if (remaining.length === 0 && parsedBody.length > 0) {
      return {
        immediateResponse: new Response(null, {
          status: 202,
          headers: reqMcpSessionId ? { "mcp-session-id": reqMcpSessionId } : {},
        }),
        effectiveParsedBody: parsedBody,
        interceptedBatchResponses: null,
        remainingBatchIndices: null,
      };
    }
    if (intercepted.length > 0) {
      return {
        effectiveParsedBody: remaining,
        interceptedBatchResponses: intercepted,
        remainingBatchIndices: remainingIdx,
      };
    }
    return {
      effectiveParsedBody: parsedBody,
      interceptedBatchResponses: null,
      remainingBatchIndices: null,
    };
  }

  const singleCall = extractToolCallFromMessage(parsedBody);
  if (singleCall) {
    const blocked = await evaluateGate(singleCall);
    if (blocked) {
      if (!singleCall.hasId) {
        return {
          immediateResponse: new Response(null, {
            status: 202,
            headers: reqMcpSessionId ? { "mcp-session-id": reqMcpSessionId } : {},
          }),
          effectiveParsedBody: parsedBody,
          interceptedBatchResponses: null,
          remainingBatchIndices: null,
        };
      }
      return {
        immediateResponse: new Response(JSON.stringify(blocked), {
          status: 200,
          headers: jsonHeaders,
        }),
        effectiveParsedBody: parsedBody,
        interceptedBatchResponses: null,
        remainingBatchIndices: null,
      };
    }
  }
  return {
    effectiveParsedBody: parsedBody,
    interceptedBatchResponses: null,
    remainingBatchIndices: null,
  };
}

async function mergeInterceptedBatchResponse(
  response: Response,
  parsedBody: unknown,
  interceptedBatchResponses: readonly InterceptedBatchEntry[],
  remainingBatchIndices: readonly number[],
  issuedMcpSessionId: string | undefined,
): Promise<Response> {
  const headers = new Headers(response.headers);
  if (issuedMcpSessionId && !headers.has("mcp-session-id")) {
    headers.set("mcp-session-id", issuedMcpSessionId);
  }
  if (response.status === 202) {
    headers.set("content-type", "application/json");
    return new Response(
      JSON.stringify(interceptedBatchResponses.map((entry) => entry.payload)),
      { status: 200, headers },
    );
  }
  if (response.status === 200) {
    const rawTransportText = await response.text();
    try {
      const transportJson = JSON.parse(rawTransportText) as unknown;
      const transportItems: unknown[] = Array.isArray(transportJson)
        ? transportJson
        : [transportJson];
      const ordered: Array<{ readonly index: number; readonly payload: unknown }> = [
        ...interceptedBatchResponses,
      ];
      const remainingRequestIndices = remainingBatchIndices.filter((origIdx) => {
        const origMsg = (parsedBody as unknown[])[origIdx];
        return (
          typeof origMsg === "object" &&
          origMsg !== null &&
          "id" in origMsg &&
          (origMsg as Record<string, unknown>).id !== undefined
        );
      });
      for (let i = 0; i < transportItems.length; i += 1) {
        ordered.push({
          index: remainingRequestIndices[i] ?? Number.MAX_SAFE_INTEGER,
          payload: transportItems[i],
        });
      }
      ordered.sort((a, b) => a.index - b.index);
      headers.set("content-type", "application/json");
      return new Response(JSON.stringify(ordered.map((entry) => entry.payload)), {
        status: 200,
        headers,
      });
    } catch {
      // intentional-fallback: best-effort operation failed; use safe fallback value
      return new Response(rawTransportText, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    }
  }
  return response;
}

export function createInkadeMcpHttpHandler(deps: InkadeMcpHttpHandlerDeps) {
  const { kernel, services, sseHub, embedTickets, configuredBasePath } = deps;
  const forwardedTrust = { trustProxy: deps.trustProxy === true };
  const mcpAppCardStore = new McpAppsCardStore();
  const mcpClientSessions = new EphemeralTicketStore<StoredMcpSession>({
    ttlMs: MCP_SESSION_TTL_MS,
    maxEntries: MAX_MCP_SESSIONS,
    pruneThrottleMs: 0,
  });
  // Tombstones for sessions terminated with `DELETE /mcp`. Bounded + TTL-scoped so a terminated id
  // is rejected for exactly as long as a live session id would have been accepted.
  const terminatedMcpSessions = new EphemeralTicketStore<true>({
    ttlMs: MCP_SESSION_TTL_MS,
    maxEntries: MAX_MCP_SESSIONS,
    pruneThrottleMs: 0,
  });

  return async (c: Context<InkadeAppEnv>): Promise<Response> => {
    const principal = c.get("principal");
    const principalKey = principalKeyOf(principal);
    const reqMcpSessionId = c.req.header("mcp-session-id")?.trim();

    if (c.req.method === "DELETE" && reqMcpSessionId) {
      const existing = mcpClientSessions.get(reqMcpSessionId);
      if (existing && existing.principalKey === principalKey) {
        mcpClientSessions.delete(reqMcpSessionId);
        terminatedMcpSessions.set(reqMcpSessionId, true);
      }
    }

    const rawToolsetsSpec = c.req.query("toolsets") ?? c.req.header("x-inkade-toolsets");
    const explicitToolsets = rawToolsetsSpec ? parseMcpToolsets(rawToolsetsSpec) : undefined;

    const bodyResult = await parseMcpPostBody(c, deps);
    if (!bodyResult.ok) {
      return bodyResult.response;
    }
    const { parsedBody, hasParsedBody, transportRequest } = bodyResult;

    // A session terminated with `DELETE /mcp` must never execute another request, even if the
    // client keeps replaying the stale `mcp-session-id`. A fresh `initialize` always mints a new
    // session, so legitimate reconnects are unaffected.
    if (
      reqMcpSessionId &&
      c.req.method !== "DELETE" &&
      terminatedMcpSessions.get(reqMcpSessionId) &&
      !(hasParsedBody && extractInitializeCapabilities(parsedBody).isInitialize)
    ) {
      return c.json(
        {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32001,
            message: "Session not found: this MCP session was terminated by DELETE /mcp.",
          },
        },
        404,
      );
    }

    const nowUiHeader = c.req.header("x-inkade-mcp-ui")?.trim().toLowerCase();
    const headerCapabilities =
      nowUiHeader === "1" || nowUiHeader === "true"
        ? { experimental: { [MCP_APPS_UI_EXTENSION]: {} } }
        : undefined;

    const { clientCapabilities, activeToolsets, issuedMcpSessionId } = resolveMcpSessionState({
      mcpClientSessions,
      principalKey,
      reqMcpSessionId,
      headerCapabilities,
      explicitToolsets,
      parsedBody,
      hasParsedBody,
    });

    const explicitBatchId =
      services.audit.resolveRequestBatchHeader(c.req.header("x-inkade-batch-id")) ??
      services.audit.resolveRequestBatchHeader(reqMcpSessionId);
    const bridgeContext = services.wake.parseBridgeHeaders(c.req.raw.headers);
    await refreshMcpBridgeSession(services, principal, c.req.method, bridgeContext, deps.logger);

    const visibleToolPartition = selectVisibleMcpTools(
      principal.scope,
      activeToolsets,
      INKADE_TOOL_DEFINITIONS,
    );

    // Defense-in-depth gate: tools hidden from `tools/list` by TokenScope still fail closed
    // with an audited FORBIDDEN payload if directly invoked by a raw/stale client (single or JSON-RPC batch).
    let effectiveParsedBody: unknown = parsedBody;
    let interceptedBatchResponses: InterceptedBatchEntry[] | null = null;
    let remainingBatchIndices: number[] | null = null;

    if (hasParsedBody) {
      const interception = await interceptMcpToolCalls(parsedBody, reqMcpSessionId, (call) =>
        evaluateMcpToolCallGate({
          call,
          principal,
          visibleToolPartition,
          activeToolsets,
          explicitBatchId,
          bridgeContext,
          services,
          logger: deps.logger,
        }),
      );
      if (interception.immediateResponse) {
        return interception.immediateResponse;
      }
      effectiveParsedBody = interception.effectiveParsedBody;
      interceptedBatchResponses = interception.interceptedBatchResponses;
      remainingBatchIndices = interception.remainingBatchIndices;
    }

    const requestOrigin = resolveForwardedBaseUrl(
      c.req.raw,
      configuredBasePath,
      undefined,
      forwardedTrust,
    ).baseUrl;
    const mcpServer = createInkadeMcpServer(principal, services, {
      sseHub,
      kernel,
      activeToolsets,
      visibleToolPartition,
      batchId: explicitBatchId,
      bridgeContext,
      embedTickets,
      clientCapabilities,
      requestOrigin,
      mcpAppCardStore,
      logger: deps.logger,
    });
    const transport = new WebStandardStreamableHTTPServerTransport({
      enableJsonResponse: true,
    });
    const requestSignal = c.req.raw.signal;
    let closePromise: Promise<void> | null = null;
    const closeMcpSafely = (): Promise<void> => {
      closePromise ??= Promise.allSettled([transport.close(), mcpServer.close()]).then(() => undefined);
      return closePromise;
    };
    const onRequestAbort = (): void => {
      void closeMcpSafely();
    };
    const detachAbortListener = (): void => {
      requestSignal.removeEventListener("abort", onRequestAbort);
    };
    if (requestSignal.aborted) {
      await closeMcpSafely();
      return new Response(null, { status: 499 });
    }
    requestSignal.addEventListener("abort", onRequestAbort, { once: true });
    let keepOpenForSse = false;
    let response: Response;
    try {
      await mcpServer.connect(transport);
      response = await transport.handleRequest(
        transportRequest,
        hasParsedBody ? { parsedBody: effectiveParsedBody } : undefined,
      );
      const rawContentType = response.headers.get("content-type");
      const contentType = rawContentType === null ? "" : rawContentType.toLowerCase();
      keepOpenForSse = contentType.includes("text/event-stream") && response.body !== null && !requestSignal.aborted;
    } finally {
      if (!keepOpenForSse) {
        detachAbortListener();
        await closeMcpSafely();
      }
    }

    if (interceptedBatchResponses && remainingBatchIndices) {
      return mergeInterceptedBatchResponse(
        response,
        parsedBody,
        interceptedBatchResponses,
        remainingBatchIndices,
        issuedMcpSessionId,
      );
    }
    if (issuedMcpSessionId && !response.headers.has("mcp-session-id")) {
      const headers = new Headers(response.headers);
      headers.set("mcp-session-id", issuedMcpSessionId);
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    }
    return response;
  };
}
