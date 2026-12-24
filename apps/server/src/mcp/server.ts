import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  AUDIT_PRINCIPAL_KINDS,
  INKADE_MCP_INSTRUCTIONS,
  INKADE_MCP_TOOL_NAMES,
  INKADE_TOOL_DEFINITIONS,
  INKADE_TOOL_DEFINITIONS_BY_NAME,
  INKADE_VERSION,
  InkadeError,
  parseMcpToolsets,
  selectVisibleMcpTools,
  type AgentToolActivityPayload,
  type AuditBatchId,
  type InkadeMcpToolName,
  type InkadeToolArgsMap,
  type InkadeToolStrictArgsMap,
  type McpToolset,
  type PollWakeEventsInput,
  type WakeEnvelope,
  AUDIT_TRANSPORTS,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { EmbedTicketManager } from "../auth/embed-ticket.ts";
import {
  extractAuditTargetIds,
  isAccessDeniedError,
  runAuditedUseCase,
  type AuditTargetIds,
} from "../application/audit-runner.ts";
import {
  createExecutionContext,
  withSuppressedAudit,
  type AuditSink,
  type BridgeRequestContext,
  type ExecutionContext,
} from "../application/execution-context.ts";
import { defineCommand } from "../application/command-contract.ts";
import type { ServerLogger } from "../logger.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { InkadeServices } from "../services/index.ts";
import type { Principal } from "../types.ts";
import {
  mcpFailure,
  resolveMcpConflictContext,
  type McpExecutionStatus,
  type McpFailureExtra,
  type McpStructuredErrorPayload,
} from "./errors.ts";
import { createMcpToolHandlers } from "./handlers.ts";
import {
  createManageTaskSplitHandler,
  type PreparedMcpManageTask,
} from "./handlers/work-items.ts";
import {
  createPollWakeEventsSplitHandler,
  type PreparedMcpPollWakeEvents,
} from "./handlers/ade-wake.ts";
import {
  createClipUrlSplitHandler,
  createPatchDocumentSectionSplitHandler,
  createUpsertDocumentSplitHandler,
  type PreparedMcpClipUrl,
  type PreparedMcpPatchDocumentSection,
  type PreparedMcpUpsertDocument,
} from "./handlers/docs-packs.ts";
import {
  createMcpToolCommand,
  resolveMcpToolWritePlan,
  type McpToolCommandSplit,
} from "./handlers/tool-command.ts";
import {
  McpAppsCardStore,
  registerMcpAppsExtension,
  supportsMcpAppsUi,
} from "./mcp-apps.ts";
import { mcpSuccess } from "./projections.ts";
import { registerInkadeMcpPrompts } from "./prompts.ts";
import { registerInkadeMcpResources } from "./resources.ts";
import {
  extractTaskAndProjectArgIds,
  resolveMcpToolScopeTarget,
  type ResolvedMcpSseTarget,
} from "./sse-target.ts";

export {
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

/**
 * Piggyback wake delivery for a bridge session (`x-inkade-session-id`). Marking the delivered wake
 * rows is not a user-visible mutation: the command declares `mutating: false` and always runs under
 * `withSuppressedAudit`, so a read-only tool such as `list_documents` can never leave a spurious
 * `wake` audit row behind while it drains the session's queue.
 */
function createPiggybackWakeCommand(wake: InkadeServices["wake"]) {
  return defineCommand<PollWakeEventsInput, undefined, readonly WakeEnvelope[]>({
    kind: "wake.piggyback_delivery",
    mutating: false,
    mutatesSync: false,
    commit: ({ principal, input, execCtx }) =>
      wake.pollWakeEvents(principal, input, execCtx.bridgeContext),
  });
}

export interface InkadeMcpServerDeps {
  readonly sseHub?: SseHub | undefined;
  readonly kernel: Pick<InkadeDbKernel, "proseTree" | "getCachedWorkspaceSpaces">;
  readonly activeToolsets?: readonly McpToolset[] | undefined;
  readonly visibleToolPartition?: McpVisibleToolPartition | undefined;
  readonly batchId?: AuditBatchId | undefined;
  readonly bridgeContext?: BridgeRequestContext | undefined;
  readonly embedTickets?: EmbedTicketManager | undefined;
  readonly clientCapabilities?: unknown;
  readonly requestOrigin?: string | undefined;
  readonly mcpAppCardStore?: McpAppsCardStore | undefined;
  readonly logger?: ServerLogger | undefined;
}

export function createInkadeMcpServer(
  principal: Principal,
  services: InkadeServices,
  deps: InkadeMcpServerDeps,
): McpServer {
  const activeToolsets = deps.activeToolsets ?? parseMcpToolsets(undefined);
  const server = new McpServer(
    { name: "inkade", version: INKADE_VERSION },
    {
      instructions: INKADE_MCP_INSTRUCTIONS,
      capabilities: { tools: { listChanged: true } },
    },
  );

  const toolDeps = {
    services,
    kernel: deps.kernel,
    activeToolsets,
  };
  const handlers = createMcpToolHandlers(toolDeps);
  const clipUrlSplit = createClipUrlSplitHandler(toolDeps);
  const upsertDocumentSplit = createUpsertDocumentSplitHandler(toolDeps);
  const patchSectionSplit = createPatchDocumentSectionSplitHandler(toolDeps);
  const pollWakeSplit = createPollWakeEventsSplitHandler(toolDeps);
  const manageTaskSplit = createManageTaskSplitHandler(toolDeps);
  const piggybackWakeCommand = createPiggybackWakeCommand(services.wake);

  const sseTargetDeps = {
    kernel: deps.kernel,
    services,
    principal,
    logger: deps.logger,
  };

  function resolveSplitForTool(
    toolName: InkadeMcpToolName,
    signal?: AbortSignal,
  ): McpToolCommandSplit<unknown, unknown> | undefined {
    switch (toolName) {
      case "clip_url":
        return {
          prepare: (input, effectiveCtx) =>
            clipUrlSplit.prepare(principal, input as InkadeToolArgsMap["clip_url"], effectiveCtx),
          commit: (input, prepared, effectiveCtx) =>
            clipUrlSplit.commit(
              principal,
              input as InkadeToolArgsMap["clip_url"],
              prepared as PreparedMcpClipUrl,
              effectiveCtx,
            ),
        };
      case "upsert_document":
        return {
          prepare: (input, effectiveCtx) =>
            upsertDocumentSplit.prepare(
              principal,
              input as InkadeToolArgsMap["upsert_document"],
              effectiveCtx,
            ),
          commit: (input, prepared, effectiveCtx) =>
            upsertDocumentSplit.commit(
              principal,
              input as InkadeToolArgsMap["upsert_document"],
              prepared as PreparedMcpUpsertDocument,
              effectiveCtx,
            ),
        };
      case "patch_document_section":
        return {
          prepare: (input, effectiveCtx) =>
            patchSectionSplit.prepare(
              principal,
              input as InkadeToolArgsMap["patch_document_section"],
              effectiveCtx,
            ),
          commit: (input, prepared, effectiveCtx) =>
            patchSectionSplit.commit(
              principal,
              input as InkadeToolArgsMap["patch_document_section"],
              prepared as PreparedMcpPatchDocumentSection,
              effectiveCtx,
            ),
        };
      case "poll_wake_events":
        return {
          prepare: (input, effectiveCtx) =>
            pollWakeSplit.prepare(
              principal,
              input as InkadeToolArgsMap["poll_wake_events"],
              effectiveCtx,
              signal,
            ),
          commit: (input, prepared, effectiveCtx) =>
            pollWakeSplit.commit(
              principal,
              input as InkadeToolArgsMap["poll_wake_events"],
              prepared as PreparedMcpPollWakeEvents,
              effectiveCtx,
              signal,
            ),
        };
      case "manage_task":
        return {
          prepare: (input) =>
            manageTaskSplit.prepare(
              principal,
              input as InkadeToolStrictArgsMap["manage_task"],
            ),
          commit: (input, prepared, effectiveCtx) =>
            manageTaskSplit.commit(
              principal,
              input as InkadeToolStrictArgsMap["manage_task"],
              prepared as PreparedMcpManageTask,
              effectiveCtx,
            ),
        };
      default:
        return undefined;
    }
  }

  function toParsedRecord(parsedArgs: unknown): Record<string, unknown> {
    const record: Record<string, unknown> = {};
    if (typeof parsedArgs === "object" && parsedArgs !== null) {
      Object.assign(record, parsedArgs);
    }
    return record;
  }

  async function runTool<K extends InkadeMcpToolName>(
    toolName: K,
    rawArgs: Record<string, unknown>,
    signal?: AbortSignal,
  ) {
    const toolDef = INKADE_TOOL_DEFINITIONS_BY_NAME[toolName];
    const invocationId = `inv_${crypto.randomUUID().slice(0, 12)}`;
    const tokenId = principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token ? principal.tokenId : null;
    const tokenName = principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token ? principal.tokenName : null;
    const startedAt = performance.now();
    const sseHub = deps.sseHub;
    const sseActive = sseHub?.hasActiveListeners() ?? false;
    const sink: AuditSink = {};
    const execCtx = createExecutionContext({
      transport: AUDIT_TRANSPORTS.byKey.Mcp,
      ...(deps.batchId !== undefined ? { batchId: deps.batchId } : {}),
      ...(deps.bridgeContext ? { bridgeContext: deps.bridgeContext } : {}),
      auditSink: sink,
    });

    let targetIds: AuditTargetIds = { spaceId: null, documentId: null, artifactId: null };
    let parsedObjectId: string | null = null;
    let mutating = toolDef.mutating;
    let startMeta: ResolvedMcpSseTarget = { spaceId: null };

    try {
      // Single strict validation BEFORE extracting targets, querying the DB, or emitting SSE.
      const parseSchema = toolDef.strictInputSchema ?? toolDef.inputSchema;
      const parseResult = parseSchema.safeParse(rawArgs);
      if (!parseResult.success) {
        throw new InkadeError("VALIDATION_ERROR", `Invalid ${toolName} arguments`, {
          issues: parseResult.error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
            code: issue.code,
          })),
        });
      }
      const parsedArgs = parseResult.data as InkadeToolStrictArgsMap[K];
      const parsedRecord = toParsedRecord(parsedArgs);

      targetIds = extractAuditTargetIds(parsedRecord, { requirePrefixed: true });
      const extraIds = extractTaskAndProjectArgIds(parsedRecord);
      const { spaceId: argSpaceId, documentId: argDocumentId } = targetIds;
      parsedObjectId = typeof parsedRecord.objectId === "string" ? parsedRecord.objectId : null;
      const writePlan = resolveMcpToolWritePlan(toolName, parsedRecord, toolDef.mutating);
      mutating = writePlan.mutating;

      startMeta = sseActive
        ? await resolveMcpToolScopeTarget(sseTargetDeps, argDocumentId, argSpaceId, extraIds)
        : { spaceId: null };
      if (sseHub) {
        const startPayload: AgentToolActivityPayload = {
          invocationId,
          transport: AUDIT_TRANSPORTS.byKey.Mcp,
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
            entityType: startMeta.entityType,
            entityId: startMeta.entityId,
            documentId: startMeta.documentId,
            documentKind: startMeta.documentKind,
            tags: startMeta.tags,
            actorType: principal.actorType,
            payload: startPayload,
          },
          { transient: true },
        );
      }

      const runAudited = <T>(execute: (ctx: ExecutionContext) => Promise<T>): Promise<T> =>
        runAuditedUseCase(
          {
            auditService: services.audit,
            principal,
            action: toolName,
            transport: AUDIT_TRANSPORTS.byKey.Mcp,
            mutating,
            targetIds,
            execCtx,
            logger: deps.logger,
          },
          execute,
        );

      const handler = handlers[toolName] as (
        p: Principal,
        a: unknown,
        c: ExecutionContext,
        s?: AbortSignal,
      ) => Promise<Record<string, unknown>>;
      const invoke = (input: unknown, effectiveCtx: ExecutionContext) =>
        handler(principal, input, effectiveCtx, signal);
      const split = resolveSplitForTool(toolName, signal);

      // Every mutating invocation (including `clip_url`'s lock-free fetch, `poll_wake_events`'
      // read-only long poll, and off-thread Markdown parsing for `upsert_document` /
      // `patch_document_section`) enters the single write pipeline: it owns the transaction,
      // the in-tx principal audit outcome and the post-commit `sync.poke` (`reason: "mcp_write"`,
      // which restricted tokens never receive). Pure reads and read-only subactions stay on `runAudited`.
      const rawResult = writePlan.throughPipeline
        ? await services.commandPipeline.run(
            createMcpToolCommand<unknown, unknown>({
              toolName,
              plan: writePlan,
              auditTarget: targetIds,
              invoke,
              split,
              ...(toolName === "clip_url" ? { openTx: false } : {}),
            }),
            principal,
            parsedArgs,
            execCtx,
            { action: toolName },
          )
        : await runAudited((effectiveCtx) => invoke(parsedArgs, effectiveCtx));

      let finalResult = rawResult;
      if (execCtx.bridgeContext?.sessionId && toolName !== "poll_wake_events") {
        const piggybackWakes = await services.commandPipeline
          .run(
            piggybackWakeCommand,
            principal,
            {
              adeKind: execCtx.bridgeContext.host,
              externalThreadId: execCtx.bridgeContext.sessionId,
              workspacePath: execCtx.bridgeContext.workspacePath,
              markDelivered: true,
            },
            withSuppressedAudit(execCtx),
          )
          .catch((err: unknown) => {
            deps.logger?.warn({ err, toolName }, "Failed to poll piggyback wake events");
            return [] as readonly WakeEnvelope[];
          });
        if (piggybackWakes.length > 0) {
          finalResult = { ...rawResult, _inkadeWakeMessages: piggybackWakes };
        }
      }

      if (sseHub) {
        const effectiveDocId = sink.documentId ?? argDocumentId;
        const effectiveSpaceId = sink.spaceId ?? argSpaceId;
        const finalMeta: ResolvedMcpSseTarget = !sseActive
          ? { spaceId: null }
          : sink.spaceId !== undefined && (!effectiveDocId || sink.documentKind !== undefined)
            ? {
                spaceId: sink.spaceId,
                documentId: sink.documentId ?? undefined,
                documentKind: sink.documentKind,
                tags: sink.tags,
              }
            : effectiveDocId === (startMeta.documentId ?? null) &&
                effectiveSpaceId === startMeta.spaceId
              ? startMeta
              : await resolveMcpToolScopeTarget(
                  sseTargetDeps,
                  effectiveDocId,
                  effectiveSpaceId,
                  extraIds,
                );
        const finishPayload: AgentToolActivityPayload = {
          invocationId,
          transport: AUDIT_TRANSPORTS.byKey.Mcp,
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
            entityType: finalMeta.entityType,
            entityId: finalMeta.entityId,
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
      const denied = isAccessDeniedError(error);

      if (deps.sseHub) {
        const finishPayload: AgentToolActivityPayload = {
          invocationId,
          transport: AUDIT_TRANSPORTS.byKey.Mcp,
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
            entityType: startMeta.entityType,
            entityId: startMeta.entityId,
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
        documentId: sink.documentId ?? targetIds.documentId,
        artifactId: targetIds.artifactId,
        objectId: parsedObjectId,
      });
      return mcpFailure(error, conflictCtx);
    }
  }

  const { visible } =
    deps.visibleToolPartition ??
    selectVisibleMcpTools(principal.scope, activeToolsets, INKADE_TOOL_DEFINITIONS);

  for (const tool of visible) {
    server.registerTool(
      tool.mcpName,
      {
        title: tool.title,
        description: `${tool.description} When to use: ${tool.whenToUse}`,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
        annotations: tool.annotations,
      },
      async (
        rawArgs: Record<string, unknown>,
        extra: { readonly signal?: AbortSignal | undefined },
      ) => runTool(tool.mcpName, rawArgs, extra.signal),
    );
  }

  registerInkadeMcpResources(server, principal, services, activeToolsets);
  registerInkadeMcpPrompts(server);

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
