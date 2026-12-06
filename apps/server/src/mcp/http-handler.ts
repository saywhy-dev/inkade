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
} from "@inkade/core";
import type { InkadeRepositories } from "@inkade/db";
import type { EmbedTicketManager } from "../auth/embed-ticket.ts";
import { recordAuditOutcomeSafe } from "../application/audit-runner.ts";
import { createExecutionContext } from "../application/execution-context.ts";
import { EphemeralTicketStore } from "../lib/ephemeral-ticket-store.ts";
import { resolveForwardedBaseUrl } from "../lib/forwarded-origin.ts";
import type { ServerLogger } from "../logger.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { InkadeServices } from "../services/index.ts";
import type { InkadeAppEnv } from "../types.ts";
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
  readonly toolName: string;
}

function extractSingleToolCallRequest(body: unknown): ParsedToolCallRequest | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return null;
  }
  const rec = body as Record<string, unknown>;
  if (rec.method !== "tools/call") return null;
  const params = rec.params;
  if (typeof params !== "object" || params === null) return null;
  const name = (params as Record<string, unknown>).name;
  if (typeof name !== "string" || !name.trim()) return null;
  const id = typeof rec.id === "string" || typeof rec.id === "number" ? rec.id : null;
  return { id, toolName: name.trim() };
}

export interface InkadeMcpHttpHandlerDeps {
  readonly repos: InkadeRepositories;
  readonly services: InkadeServices;
  readonly sseHub: SseHub;
  readonly embedTickets: EmbedTicketManager;
  readonly configuredBasePath: string;
  readonly logger?: ServerLogger | undefined;
}

/**
 * Creates the Streamable HTTP `/mcp` route handler with:
 * - Per-session capability & `?toolsets=` / `X-Inkade-Toolsets` persistence
 * - Defense-in-depth Scope Gate for hidden-by-scope tools (audited FORBIDDEN)
 * - Helpful guidance if a caller invokes a tool outside the active `?toolsets=` slice
 */
export function createInkadeMcpHttpHandler(deps: InkadeMcpHttpHandlerDeps) {
  const { repos, services, sseHub, embedTickets, configuredBasePath } = deps;
  const mcpAppCardStore = new McpAppsCardStore();
  const mcpClientSessions = new EphemeralTicketStore<StoredMcpSession>({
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
      }
    }

    const rawToolsetsSpec = c.req.query("toolsets") ?? c.req.header("x-inkade-toolsets");
    const explicitToolsets = rawToolsetsSpec ? parseMcpToolsets(rawToolsetsSpec) : undefined;

    let parsedBody: unknown;
    let hasParsedBody = false;
    if (c.req.method === "POST") {
      try {
        const rawText = await c.req.raw.clone().text();
        if (rawText.trim().length > 0) {
          parsedBody = JSON.parse(rawText) as unknown;
          hasParsedBody = true;
        }
      } catch {
        // Let StreamableHTTPServerTransport return standard JSON-RPC parse error (-32700)
        hasParsedBody = false;
      }
    }

    const nowUiHeader = c.req.header("x-inkade-mcp-ui")?.trim().toLowerCase();
    const headerCapabilities =
      nowUiHeader === "1" || nowUiHeader === "true"
        ? { experimental: { [MCP_APPS_UI_EXTENSION]: {} } }
        : undefined;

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
      } else if (reqMcpSessionId) {
        const existing = mcpClientSessions.get(reqMcpSessionId);
        if (existing && existing.principalKey === principalKey) {
          if (!headerCapabilities) {
            clientCapabilities = existing.clientCapabilities;
          }
          if (!explicitToolsets) {
            activeToolsets = existing.toolsets;
          }
          mcpClientSessions.set(reqMcpSessionId, {
            principalKey,
            clientCapabilities,
            toolsets: activeToolsets,
          });
        }
      }
    } else if (reqMcpSessionId) {
      const existing = mcpClientSessions.get(reqMcpSessionId);
      if (existing && existing.principalKey === principalKey) {
        if (!headerCapabilities) {
          clientCapabilities = existing.clientCapabilities;
        }
        if (!explicitToolsets) {
          activeToolsets = existing.toolsets;
        }
      }
    }

    const explicitBatchId =
      services.audit.resolveRequestBatchHeader(c.req.header("x-inkade-batch-id")) ??
      services.audit.resolveRequestBatchHeader(reqMcpSessionId);
    const bridgeContext = services.wake.parseBridgeHeaders(c.req.raw.headers);

    const visibleToolPartition = selectVisibleMcpTools(
      principal.scope,
      activeToolsets,
      INKADE_TOOL_DEFINITIONS,
    );

    // Defense-in-depth gate: tools hidden from `tools/list` by TokenScope still fail closed
    // with an audited FORBIDDEN payload if directly invoked by a raw/stale client.
    if (hasParsedBody) {
      const singleCall = extractSingleToolCallRequest(parsedBody);
      if (singleCall && singleCall.toolName in INKADE_TOOL_DEFINITIONS_BY_NAME) {
        const toolName = singleCall.toolName as InkadeMcpToolName;
        if (visibleToolPartition.hiddenByScope.has(toolName)) {
          const def = INKADE_TOOL_DEFINITIONS_BY_NAME[toolName];
          const deniedError = new InkadeError(
            "FORBIDDEN",
            `Token scope (${principal.scope.permission}) denies tool "${toolName}" (requires "${def.requiredPermission}").`,
          );
          const execCtx = createExecutionContext({
            transport: "mcp",
            ...(explicitBatchId !== undefined ? { batchId: explicitBatchId } : {}),
            ...(bridgeContext ? { bridgeContext } : {}),
          });
          const batchMeta = services.audit.ensureActiveBatchContext(principal, execCtx);
          await recordAuditOutcomeSafe(
            services.audit,
            principal,
            {
              transport: "mcp",
              action: toolName,
              resource: `op:${toolName}`,
              spaceId: null,
              documentId: null,
              decision: "denied",
              reason: deniedError.message,
              summary: `${toolName} denied by TokenScope`,
              reversible: false,
              irreversibleReason: "Access denied",
              batchId: batchMeta.batchId,
              executionMode: batchMeta.executionMode,
            },
            execCtx,
            deps.logger,
          );

          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: singleCall.id,
              result: mcpFailure(deniedError),
            }),
            {
              status: 200,
              headers: {
                "content-type": "application/json",
                ...(reqMcpSessionId ? { "mcp-session-id": reqMcpSessionId } : {}),
              },
            },
          );
        }

        if (visibleToolPartition.hiddenByToolset.has(toolName)) {
          const def = INKADE_TOOL_DEFINITIONS_BY_NAME[toolName];
          const toolsetErr = new InkadeError(
            "VALIDATION_ERROR",
            `Tool "${toolName}" belongs to toolset "${def.toolset}", which is not enabled on this MCP endpoint (active: ${activeToolsets.join(",")}).`,
          );
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: singleCall.id,
              result: mcpFailure(toolsetErr, {
                fix: `Reconnect with ?toolsets=${def.toolset} (or ?toolsets=all) to enable "${toolName}".`,
              }),
            }),
            {
              status: 200,
              headers: {
                "content-type": "application/json",
                ...(reqMcpSessionId ? { "mcp-session-id": reqMcpSessionId } : {}),
              },
            },
          );
        }
      }
    }

    const requestOrigin = resolveForwardedBaseUrl(c.req.raw, configuredBasePath).baseUrl;
    const mcpServer = createInkadeMcpServer(principal, services, {
      sseHub,
      spaceRepo: repos.space,
      documentRepo: repos.document,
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
    await mcpServer.connect(transport);
    const response = await transport.handleRequest(
      c.req.raw,
      hasParsedBody ? { parsedBody } : undefined,
    );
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
