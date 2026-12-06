import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  asDocumentArtifactId,
  asDocumentId,
  asSpaceId,
  documentIdSchema,
  evaluateScopeAccess,
  InkadeError,
  INKADE_MCP_INSTRUCTIONS,
  INKADE_MCP_TOOL_NAMES,
  INKADE_TOOL_DEFINITIONS,
  INKADE_TOOL_DEFINITIONS_BY_NAME,
  isInkadeError,
  isPrefixedId,
  ID_PREFIXES,
  parseMcpToolsets,
  resolveDocumentDisplayTitle,
  selectVisibleMcpTools,
  todayLocalDateString,
  type AgentToolActivityPayload,
  type AuditBatchId,
  type DocumentArtifactId,
  type DocumentId,
  type DocumentKind,
  type InkadeMcpToolName,
  type InkadeToolArgsMap,
  type McpToolset,
  type SpaceId,
} from "@inkade/core";
import type { DocumentRepo, SpaceRepo } from "@inkade/db";
import type { EmbedTicketManager } from "../auth/embed-ticket.ts";
import {
  createExecutionContext,
  type AuditSink,
  type BridgeRequestContext,
} from "../application/execution-context.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { InkadeServices } from "../services/index.ts";
import { getAllWorkspaceSpaces } from "../services/scope-guard.ts";
import type { Principal } from "../types.ts";
import {
  formatMcpErrorPayload,
  mcpFailure,
  resolveMcpConflictContext,
  type McpExecutionStatus,
  type McpFailureExtra,
  type McpStructuredErrorPayload,
} from "./errors.ts";
import { createMcpToolHandlers } from "./handlers.ts";
import {
  McpAppsCardStore,
  registerMcpAppsExtension,
  supportsMcpAppsUi,
} from "./mcp-apps.ts";
import { mcpSuccess } from "./projections.ts";
import { registerInkadeMcpPrompts } from "./prompts.ts";

export {
  formatMcpErrorPayload,
  mcpFailure,
  type McpExecutionStatus,
  type McpFailureExtra,
  type McpStructuredErrorPayload,
};

export const REGISTERED_MCP_TOOL_NAMES = INKADE_MCP_TOOL_NAMES;

export interface McpVisibleToolPartition {
  readonly visible: readonly (typeof INKADE_TOOL_DEFINITIONS)[number][];
  readonly hiddenByScope: ReadonlySet<InkadeMcpToolName>;
  readonly hiddenByToolset: ReadonlySet<InkadeMcpToolName>;
}

export interface InkadeMcpServerDeps {
  readonly sseHub?: SseHub | undefined;
  readonly spaceRepo: SpaceRepo;
  readonly documentRepo: DocumentRepo;
  readonly activeToolsets?: readonly McpToolset[] | undefined;
  readonly visibleToolPartition?: McpVisibleToolPartition | undefined;
  readonly batchId?: AuditBatchId | undefined;
  readonly bridgeContext?: BridgeRequestContext | undefined;
  readonly embedTickets?: EmbedTicketManager | undefined;
  readonly clientCapabilities?: unknown;
  readonly requestOrigin?: string | undefined;
  readonly mcpAppCardStore?: McpAppsCardStore | undefined;
}

function extractRawTargetIds(args: Record<string, unknown>): {
  readonly spaceId: SpaceId | null;
  readonly documentId: DocumentId | null;
  readonly artifactId: DocumentArtifactId | null;
} {
  const rawSpace = typeof args.spaceId === "string" ? args.spaceId : typeof args.parentId === "string" ? args.parentId : null;
  const rawDoc = typeof args.documentId === "string" ? args.documentId : null;
  const rawArt = typeof args.artifactId === "string" ? args.artifactId : null;
  return {
    spaceId: rawSpace && isPrefixedId(ID_PREFIXES.space, rawSpace) ? asSpaceId(rawSpace) : null,
    documentId: rawDoc && isPrefixedId(ID_PREFIXES.document, rawDoc) ? asDocumentId(rawDoc) : null,
    artifactId:
      rawArt && isPrefixedId(ID_PREFIXES.documentArtifact, rawArt)
        ? asDocumentArtifactId(rawArt)
        : null,
  };
}

function resolveMcpToolMutating(toolName: InkadeMcpToolName, args: Record<string, unknown>): boolean {
  if (toolName === "get_thread_binding") {
    return Boolean((args as InkadeToolArgsMap["get_thread_binding"]).consumeSteering);
  }
  if (toolName === "poll_wake_events") {
    return (args as InkadeToolArgsMap["poll_wake_events"]).markDelivered !== false;
  }
  return INKADE_TOOL_DEFINITIONS_BY_NAME[toolName].mutating;
}

export function createInkadeMcpServer(
  principal: Principal,
  services: InkadeServices,
  deps: InkadeMcpServerDeps,
): McpServer {
  const activeToolsets = deps.activeToolsets ?? parseMcpToolsets(undefined);
  const server = new McpServer(
    {
      name: "inkade",
      version: "0.2.0",
    },
    {
      instructions: INKADE_MCP_INSTRUCTIONS,
    },
  );

  const handlers = createMcpToolHandlers({
    services,
    documentRepo: deps.documentRepo,
    activeToolsets,
  });

  async function resolveToolScopeTarget(
    documentId: DocumentId | null,
    spaceId: SpaceId | null,
  ): Promise<{
    readonly spaceId: SpaceId | null;
    readonly documentId?: DocumentId | undefined;
    readonly documentKind?: DocumentKind | undefined;
    readonly tags?: readonly string[] | undefined;
  }> {
    if (!documentId && !spaceId) {
      return { spaceId: null };
    }
    try {
      const allSpaces = await getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId);
      if (documentId) {
        const doc = await deps.documentRepo.getDocumentById(principal.workspaceId, documentId);
        if (
          doc &&
          doc.trashedAt === null &&
          evaluateScopeAccess(
            principal.scope,
            "read",
            { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
            allSpaces,
          ).allowed
        ) {
          return {
            spaceId: doc.spaceId,
            documentId: doc.id,
            documentKind: doc.kind,
            tags: doc.tags,
          };
        }
        return { spaceId: null };
      }
      if (
        spaceId &&
        evaluateScopeAccess(
          principal.scope,
          "read",
          { spaceId, resourceType: "space" },
          allSpaces,
        ).allowed
      ) {
        return { spaceId };
      }
    } catch {
      // Never fail tool execution on SSE metadata enrichment
    }
    return { spaceId: null };
  }

  async function runTool<K extends InkadeMcpToolName>(
    toolName: K,
    rawArgs: Record<string, unknown>,
    signal?: AbortSignal,
  ) {
    const { spaceId: argSpaceId, documentId: argDocumentId, artifactId: argArtifactId } =
      extractRawTargetIds(rawArgs);
    const mutating = resolveMcpToolMutating(toolName, rawArgs);
    const invocationId = `inv_${crypto.randomUUID().slice(0, 12)}`;
    const tokenId = principal.kind === "token" ? principal.tokenId : null;
    const tokenName = principal.kind === "token" ? principal.tokenName : null;
    const startedAt = performance.now();

    const sseHub = deps.sseHub;
    const sseActive = sseHub?.hasActiveListeners() ?? false;
    const startMeta = sseActive
      ? await resolveToolScopeTarget(argDocumentId, argSpaceId)
      : { spaceId: null };
    if (sseHub) {
      const startPayload: AgentToolActivityPayload = {
        invocationId,
        transport: "mcp",
        toolName,
        tokenId,
        tokenName,
        mutating,
      };
      sseHub.publish(
        {
          type: "agent.tool.started",
          workspaceId: principal.workspaceId,
          spaceId: startMeta.spaceId,
          documentId: startMeta.documentId,
          documentKind: startMeta.documentKind,
          tags: startMeta.tags,
          actorType: principal.actorType,
          payload: startPayload,
        },
        { transient: true },
      );
    }

    const sink: AuditSink = {};
    const execCtx = createExecutionContext({
      transport: "mcp",
      ...(deps.batchId !== undefined ? { batchId: deps.batchId } : {}),
      ...(deps.bridgeContext ? { bridgeContext: deps.bridgeContext } : {}),
      auditSink: sink,
    });
    const batchMeta = services.audit.ensureActiveBatchContext(principal, execCtx);
    const defaultResource = argDocumentId
      ? `document:${argDocumentId}`
      : argArtifactId
        ? `artifact:${argArtifactId}`
        : argSpaceId
          ? `space:${argSpaceId}`
          : `op:${toolName}`;

    try {
      const parsedArgs = INKADE_TOOL_DEFINITIONS_BY_NAME[toolName].inputSchema.parse(
        rawArgs,
      ) as InkadeToolArgsMap[K];
      const handler = handlers[toolName] as (
        p: Principal,
        a: InkadeToolArgsMap[K],
        c: typeof execCtx,
        s?: AbortSignal,
      ) => Promise<Record<string, unknown>>;
      const rawResult = await handler(principal, parsedArgs, execCtx, signal);

      if (mutating && !sink.recorded) {
        sink.recorded = true;
        await services.audit
          .recordPrincipalEvent(
            principal,
            {
              transport: "mcp",
              action: toolName,
              resource: sink.resource ?? defaultResource,
              spaceId: sink.spaceId ?? argSpaceId,
              documentId: sink.documentId ?? argDocumentId,
              decision: "allowed",
              summary: sink.summary ?? `${toolName} succeeded`,
              beforeRevisionId: sink.beforeRevisionId ?? null,
              afterRevisionId: sink.afterRevisionId ?? null,
              diffPreview: sink.diffPreview ?? null,
              reversible: sink.reversible ?? false,
              irreversibleReason: sink.irreversibleReason ?? null,
              batchId: sink.batchId ?? batchMeta.batchId,
              executionMode: sink.executionMode ?? batchMeta.executionMode,
            },
            execCtx,
          )
          .catch(() => {});
      }

      let finalResult = rawResult;
      if (execCtx.bridgeContext?.sessionId && toolName !== "poll_wake_events") {
        const piggybackWakes = await services.wake
          .pollWakeEvents(
            principal,
            {
              adeKind: execCtx.bridgeContext.host,
              externalThreadId: execCtx.bridgeContext.sessionId,
              workspacePath: execCtx.bridgeContext.workspacePath,
              markDelivered: true,
            },
            execCtx.bridgeContext,
          )
          .catch(() => []);
        if (piggybackWakes.length > 0) {
          finalResult = {
            ...rawResult,
            _inkadeWakeMessages: piggybackWakes,
          };
        }
      }

      if (sseHub) {
        const effectiveDocId = sink.documentId ?? argDocumentId;
        const effectiveSpaceId = sink.spaceId ?? argSpaceId;
        const finalMeta = !sseActive
          ? { spaceId: null }
          : sink.spaceId !== undefined &&
              (!effectiveDocId || sink.documentKind !== undefined)
            ? {
                spaceId: sink.spaceId,
                documentId: sink.documentId ?? undefined,
                documentKind: sink.documentKind,
                tags: sink.tags,
              }
            : effectiveDocId === (startMeta.documentId ?? null) &&
                effectiveSpaceId === startMeta.spaceId
              ? startMeta
              : await resolveToolScopeTarget(effectiveDocId, effectiveSpaceId);
        const finishPayload: AgentToolActivityPayload = {
          invocationId,
          transport: "mcp",
          toolName,
          tokenId,
          tokenName,
          mutating,
          status: "ok",
          durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
        };
        sseHub.publish(
          {
            type: "agent.tool.finished",
            workspaceId: principal.workspaceId,
            spaceId: finalMeta.spaceId,
            documentId: finalMeta.documentId,
            documentKind: finalMeta.documentKind,
            tags: finalMeta.tags,
            actorType: principal.actorType,
            payload: finishPayload,
          },
          { transient: true },
        );
      }

      return mcpSuccess(finalResult);
    } catch (error) {
      const denied =
        isInkadeError(error) &&
        (error.code === "FORBIDDEN" || error.code === "HARD_DELETE_BLOCKED");

      if ((denied || mutating) && !sink.recorded) {
        sink.recorded = true;
        await services.audit
          .recordPrincipalEvent(
            principal,
            {
              transport: "mcp",
              action: toolName,
              resource: sink.resource ?? defaultResource,
              spaceId: sink.spaceId ?? argSpaceId,
              documentId: sink.documentId ?? argDocumentId,
              decision: denied ? "denied" : "allowed",
              reason: error instanceof Error ? error.message : String(error),
              summary: `${toolName} failed`,
              reversible: false,
              irreversibleReason: denied ? "Access denied" : "Operation failed",
              batchId: sink.batchId ?? batchMeta.batchId,
              executionMode: sink.executionMode ?? batchMeta.executionMode,
            },
            execCtx,
          )
          .catch(() => {});
      }

      if (deps.sseHub) {
        const finishPayload: AgentToolActivityPayload = {
          invocationId,
          transport: "mcp",
          toolName,
          tokenId,
          tokenName,
          mutating,
          status: denied ? "denied" : "error",
          durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
        };
        deps.sseHub.publish(
          {
            type: "agent.tool.finished",
            workspaceId: principal.workspaceId,
            spaceId: startMeta.spaceId,
            documentId: startMeta.documentId,
            documentKind: startMeta.documentKind,
            tags: startMeta.tags,
            actorType: principal.actorType,
            payload: finishPayload,
          },
          { transient: true },
        );
      }

      const conflictCtx = await resolveMcpConflictContext(services, principal, error, {
        documentId: sink.documentId ?? argDocumentId,
        artifactId: argArtifactId,
      });
      return mcpFailure(error, conflictCtx);
    }
  }

  // Register strictly the tools visible to this principal's TokenScope AND requested toolsets.
  const { visible } =
    deps.visibleToolPartition ??
    selectVisibleMcpTools(principal.scope, activeToolsets, INKADE_TOOL_DEFINITIONS);

  for (const tool of visible) {
    server.registerTool(
      tool.mcpName,
      {
        title: tool.title,
        description: `${tool.description} When to use: ${tool.whenToUse}`,
        inputSchema: tool.inputShape,
        outputSchema: tool.outputSchema,
        annotations: tool.annotations,
      },
      async (
        rawArgs: Record<string, unknown>,
        extra: { readonly signal?: AbortSignal | undefined },
      ) => runTool(tool.mcpName, rawArgs, extra.signal),
    );
  }

  // --- Resources (4) ---

  server.registerResource(
    "scope",
    "inkade://scope",
    {
      title: "Current Scope",
      description: "Effective workspace scope and visible spaces for the authenticated caller.",
      mimeType: "application/json",
    },
    async (uri) => {
      const scopeInfo = await services.token.whoamiScope(principal);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify({ ...scopeInfo, activeToolsets }),
          },
        ],
      };
    },
  );

  server.registerResource(
    "daily-today",
    "inkade://daily/today",
    {
      title: "Today's Daily Outline",
      description: "Today's daily outline document and all active outline nodes.",
      mimeType: "application/json",
    },
    async (uri) => {
      const daily = await services.outline.getOrCreateDailyOutline(
        principal,
        todayLocalDateString(),
      );
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(daily),
          },
        ],
      };
    },
  );

  server.registerResource(
    "document-by-id",
    new ResourceTemplate("inkade://doc/{id}", {
      list: async () => {
        const docs = await services.document.listDocuments(principal, { limit: 100 });
        return {
          resources: docs.map((doc) => ({
            uri: `inkade://doc/${doc.id}`,
            name: resolveDocumentDisplayTitle(doc),
            description: `${doc.kind} in ${doc.spaceId}`,
            mimeType: "application/json",
          })),
        };
      },
    }),
    {
      title: "Inkade Document",
      description: "Read any authorized Inkade document by ID.",
      mimeType: "application/json",
    },
    async (uri, variables) => {
      const rawId = variables.id;
      const docId = Array.isArray(rawId) ? rawId[0] : rawId;
      const parsedDocId = documentIdSchema.safeParse(docId);
      if (!parsedDocId.success) {
        throw new InkadeError("VALIDATION_ERROR", "Missing or invalid document id");
      }
      const document = await services.document.getDocument(principal, parsedDocId.data);
      const nodes =
        document.kind === "outline"
          ? await services.outline.listNodes(principal, document.id)
          : undefined;
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(nodes ? { document, nodes } : { document }),
          },
        ],
      };
    },
  );

  server.registerResource(
    "context-pack-by-slug",
    new ResourceTemplate("inkade://pack/{slug}", {
      list: async () => {
        const packs = await services.contextPack.listPacks(principal);
        return {
          resources: packs.map((pack) => ({
            uri: `inkade://pack/${pack.slug}`,
            name: pack.name,
            description: pack.description || `Max ${pack.maxTokens} tokens`,
            mimeType: "text/markdown",
          })),
        };
      },
    }),
    {
      title: "Inkade Context Pack",
      description: "Scope-enforced, BPE-budgeted workspace Context Pack.",
      mimeType: "text/markdown",
    },
    async (uri, variables) => {
      const rawSlug = variables.slug;
      const slug = Array.isArray(rawSlug) ? rawSlug[0] : rawSlug;
      if (!slug) {
        throw new InkadeError("VALIDATION_ERROR", "Missing context pack slug");
      }
      const rendered = await services.contextPack.renderPackBySlug(principal, slug);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text: rendered.renderedMarkdown,
          },
        ],
      };
    },
  );

  // --- Prompts (3) ---
  registerInkadeMcpPrompts(server);

  // Conditionally expose `show_inkade_view` and `ui://inkade/view/{cardId}` strictly to
  // MCP Apps-capable clients advertising `io.modelcontextprotocol/ui`.
  if (deps.embedTickets) {
    const embedTickets = deps.embedTickets;
    const baseUrl = (deps.requestOrigin ?? "http://127.0.0.1:4311").replace(/\/+$/, "");
    const cardStore = deps.mcpAppCardStore ?? new McpAppsCardStore();
    let mcpAppsRegistered = false;

    const enableMcpApps = () => {
      if (mcpAppsRegistered) return;
      mcpAppsRegistered = true;
      registerMcpAppsExtension({
        server,
        principal,
        services,
        embedTickets,
        baseUrl,
        cardStore,
        wrapToolError: (error) => mcpFailure(error),
      });
    };

    if (supportsMcpAppsUi(deps.clientCapabilities)) {
      enableMcpApps();
    } else if (deps.clientCapabilities === undefined) {
      const prevOnInitialized = server.server.oninitialized;
      server.server.oninitialized = () => {
        prevOnInitialized?.();
        if (supportsMcpAppsUi(server.server.getClientCapabilities())) {
          enableMcpApps();
        }
      };
    }
  }

  return server;
}
