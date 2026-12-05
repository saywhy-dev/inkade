import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  asDocumentId,
  evaluateScopeAccess,
  INKADE_MCP_TOOL_NAMES,
  INKADE_TOOL_DEFINITIONS,
  isInkadeError,
  resolveDocumentDisplayTitle,
  todayLocalDateString,
  type AgentToolActivityPayload,
  type AuditBatchId,
  type DocumentId,
  type DocumentKind,
  type InkadeErrorCode,
  type InkadeMcpToolName,
  type InkadeToolAnnotations,
  type SpaceId,
} from "@inkade/core";
import type { DocumentRepo, SpaceRepo } from "@inkade/db";
import type { z } from "zod";
import {
  extractDispatchTargetIds,
  resolveConflictErrorContext,
  resolveOperationMutating,
  type UseCaseDispatcher,
} from "../application/dispatcher.ts";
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
  McpAppsCardStore,
  registerMcpAppsExtension,
  supportsMcpAppsUi,
} from "./mcp-apps.ts";

function mcpSuccess(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  };
}

export type McpExecutionStatus = "not_executed" | "unknown";

export interface McpFailureExtra {
  readonly executionStatus?: McpExecutionStatus | undefined;
  readonly current?: unknown;
  readonly fix?: string | undefined;
}

export interface McpStructuredErrorPayload {
  readonly error: {
    readonly code: InkadeErrorCode;
    readonly message: string;
    readonly fix: string;
  };
  readonly executionStatus: McpExecutionStatus;
  readonly current?: unknown;
}

function defaultExecutionStatusForCode(code: InkadeErrorCode): McpExecutionStatus {
  switch (code) {
    case "UNAUTHORIZED":
    case "FORBIDDEN":
    case "HARD_DELETE_BLOCKED":
    case "NOT_FOUND":
    case "SECTION_NOT_FOUND":
    case "VALIDATION_ERROR":
    case "CONFLICT":
    case "VERSION_CONFLICT":
    case "INVALID_PARENT_CYCLE":
    case "RATE_LIMITED":
      return "not_executed";
    case "INTERNAL_ERROR":
      return "unknown";
    default: {
      const _exhaustive: never = code;
      return _exhaustive;
    }
  }
}

function defaultMcpFixForCode(code: InkadeErrorCode): string {
  switch (code) {
    case "VERSION_CONFLICT":
      return "请先调用 get_document 读取最新内容与版本号后再重试（Call get_document to read the latest content and version before retrying with updated expectedVersion）。";
    case "CONFLICT":
      return "资源状态冲突，请先调用 get_document 或 list_bound_threads 检查最新状态后再重试（Inspect the latest resource state before retrying）。";
    case "FORBIDDEN":
      return "当前 Token Scope 不允许此操作，请向管理员申请权限或缩小范围（Current token scope denies this action; request wider permissions from owner or narrow target scope）。";
    case "HARD_DELETE_BLOCKED":
      return "当前 Token 策略禁止硬删除，请改用 trash_document 执行可恢复软删（Hard delete is blocked by policy; use trash_document instead）。";
    case "UNAUTHORIZED":
      return "认证失败或 Token 已失效，请检查 Bearer Token 或向管理员重新申请（Authentication failed; verify Bearer token or request a new token）。";
    case "NOT_FOUND":
      return "未找到目标资源，请先调用 list_documents、list_spaces 或 search_documents 核对 ID 后重试（Resource not found; verify ID via list/search tools before retrying）。";
    case "SECTION_NOT_FOUND":
      return "未找到目标标题段落，请先调用 get_document 检查标题层级，或在 patch_document_section 中传入 createIfMissing: true（Heading section not found; inspect headings via get_document or pass createIfMissing: true）。";
    case "VALIDATION_ERROR":
      return "参数校验失败，请核对必填字段、ID 前缀或先调用 get_space_schema 检查属性定义后再重试（Invalid arguments; check input fields or inspect get_space_schema）。";
    case "INVALID_PARENT_CYCLE":
      return "父级关系会造成循环引用，请先检查空间或大纲树结构后再重试（Parent reference creates a cycle; verify hierarchy before retrying）。";
    case "RATE_LIMITED":
      return "唤醒发送频率已达到上限（每分钟最多 20 次），请稍候再重试（Wake dispatch rate limit exceeded; wait briefly before retrying）。";
    case "INTERNAL_ERROR":
      return "服务端内部异常，操作是否已生效未知；重试前请先调用读取类工具核对当前状态（Internal server error; execution outcome is unknown, read current state before retrying）。";
    default: {
      const _exhaustive: never = code;
      return _exhaustive;
    }
  }
}

/**
 * Formats an error into a structured MCP self-recovery payload with machine-readable
 * error code, actionable fix guidance, executionStatus, and optional conflict snapshot.
 */
export function formatMcpErrorPayload(
  error: unknown,
  extra?: McpFailureExtra,
): McpStructuredErrorPayload {
  const code: InkadeErrorCode = isInkadeError(error) ? error.code : "INTERNAL_ERROR";
  const message = isInkadeError(error)
    ? error.message
    : error instanceof Error && error.message
      ? error.message
      : "Unexpected MCP error";
  const executionStatus = extra?.executionStatus ?? defaultExecutionStatusForCode(code);
  const fix = extra?.fix ?? defaultMcpFixForCode(code);

  return {
    error: {
      code,
      message,
      fix,
    },
    executionStatus,
    ...(extra?.current !== undefined ? { current: extra.current } : {}),
  };
}

/**
 * Builds an MCP error tool response carrying structured self-recovery JSON.
 */
export function mcpFailure(error: unknown, extra?: McpFailureExtra) {
  const payload = formatMcpErrorPayload(error, extra);
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
  };
}

export const REGISTERED_MCP_TOOL_NAMES = INKADE_MCP_TOOL_NAMES;

interface PrebuiltMcpToolEntry {
  readonly mcpName: InkadeMcpToolName;
  readonly description: string;
  readonly inputShape: z.ZodRawShape;
  readonly annotations: InkadeToolAnnotations;
  readonly mutating: boolean;
}

const PREBUILT_MCP_TOOLS: readonly PrebuiltMcpToolEntry[] = INKADE_TOOL_DEFINITIONS.map((def) => ({
  mcpName: def.mcpName,
  description: def.description,
  inputShape: def.inputShape,
  annotations: def.annotations,
  mutating: def.mutating,
}));

export interface InkadeMcpServerDeps {
  readonly dispatcher: UseCaseDispatcher;
  readonly sseHub?: SseHub | undefined;
  readonly spaceRepo?: SpaceRepo | undefined;
  readonly documentRepo?: DocumentRepo | undefined;
  readonly batchId?: AuditBatchId | undefined;
  readonly bridgeContext?: BridgeRequestContext | undefined;
  readonly embedTickets?: EmbedTicketManager | undefined;
  readonly clientCapabilities?: unknown;
  readonly requestOrigin?: string | undefined;
  readonly mcpAppCardStore?: McpAppsCardStore | undefined;
}

export function createInkadeMcpServer(
  principal: Principal,
  services: InkadeServices,
  deps: InkadeMcpServerDeps,
): McpServer {
  const server = new McpServer({
    name: "inkade",
    version: "0.1.0",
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
    const spacesSource = deps?.spaceRepo;
    if (!spacesSource || !deps?.documentRepo || (!documentId && !spaceId)) {
      return { spaceId: null };
    }
    try {
      const allSpaces = await getAllWorkspaceSpaces(spacesSource, principal.workspaceId);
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
      // Never fail tool execution on metadata lookup
    }
    return { spaceId: null };
  }

  async function runTool(toolName: InkadeMcpToolName, args: Record<string, unknown>) {
    const { spaceId: argSpaceId, documentId: argDocumentId } = extractDispatchTargetIds(args);
    const mutating = resolveOperationMutating(toolName, args);
    const invocationId = `inv_${crypto.randomUUID().slice(0, 12)}`;
    const tokenId = principal.kind === "token" ? principal.tokenId : null;
    const tokenName = principal.kind === "token" ? principal.tokenName : null;
    const startedAt = performance.now();

    const startMeta = await resolveToolScopeTarget(argDocumentId, argSpaceId);
    if (deps.sseHub) {
      const startPayload: AgentToolActivityPayload = {
        invocationId,
        transport: "mcp",
        toolName,
        tokenId,
        tokenName,
        mutating,
      };
      deps.sseHub.publish(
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

    const capture: AuditSink = {};
    const execCtx = createExecutionContext({
      transport: "mcp",
      ...(deps.batchId !== undefined ? { batchId: deps.batchId } : {}),
      ...(deps.bridgeContext ? { bridgeContext: deps.bridgeContext } : {}),
      auditSink: capture,
    });
    try {
      const result = await deps.dispatcher.dispatch({
        op: toolName,
        principal,
        input: args,
        ctx: execCtx,
      });
      if (deps.sseHub) {
        const finalMeta = await resolveToolScopeTarget(
          capture.documentId ?? argDocumentId,
          capture.spaceId ?? argSpaceId,
        );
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
        deps.sseHub.publish(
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
      return mcpSuccess(result);
    } catch (error) {
      const denied =
        isInkadeError(error) &&
        (error.code === "FORBIDDEN" || error.code === "HARD_DELETE_BLOCKED");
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
      const conflictCtx = await resolveConflictErrorContext(services, principal, error, args);
      return mcpFailure(error, conflictCtx);
    }
  }

  for (const tool of PREBUILT_MCP_TOOLS) {
    server.registerTool(
      tool.mcpName,
      {
        description: tool.description,
        inputSchema: tool.inputShape,
        annotations: tool.annotations,
      },
      async (rawArgs: Record<string, unknown>) => runTool(tool.mcpName, rawArgs),
    );
  }

  // --- Resources (3) ---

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
            text: JSON.stringify(scopeInfo, null, 2),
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
            text: JSON.stringify(daily, null, 2),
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
      if (!docId) {
        throw new Error("Missing document id");
      }
      const document = await services.document.getDocument(principal, asDocumentId(docId));
      const nodes =
        document.kind === "outline"
          ? await services.outline.listNodes(principal, document.id)
          : undefined;
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(nodes ? { document, nodes } : { document }, null, 2),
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
        throw new Error("Missing context pack slug");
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

  // Conditionally expose `show_inkade_view` and `ui://inkade/view/{cardId}` strictly to
  // MCP Apps-capable clients advertising `io.modelcontextprotocol/ui`.
  if (deps?.embedTickets) {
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
