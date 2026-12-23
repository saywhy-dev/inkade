import {
  asDocumentArtifactId,
  asDocumentId,
  asSpaceId,
  ID_PREFIXES,
  INKADE_ERROR_CODES,
  isInkadeError,
  isPrefixedId,
  type AuditBatchId,
  type AuditTransport,
  type DocumentArtifactId,
  type DocumentId,
  type ExecutionMode,
  type SpaceId,
  AUDIT_DECISIONS,
} from "@inkade/core";
import type { ServerLogger } from "../logger.ts";
import type { AuditService } from "../services/audit-service.ts";
import type { Principal } from "../types.ts";
import {
  createExecutionContext,
  type AuditSink,
  type ExecutionContext,
} from "./execution-context.ts";

export interface AuditTargetIds {
  readonly spaceId: SpaceId | null;
  readonly documentId: DocumentId | null;
  readonly artifactId: DocumentArtifactId | null;
}

export function extractAuditTargetIds(
  args: Record<string, unknown>,
  options?: { readonly requirePrefixed?: boolean | undefined },
): AuditTargetIds {
  const requirePrefixed = options?.requirePrefixed ?? false;
  const rawSpace =
    typeof args.spaceId === "string" && args.spaceId.length > 0
      ? args.spaceId
      : typeof args.parentId === "string" && args.parentId.length > 0
        ? args.parentId
        : null;
  const rawDoc = typeof args.documentId === "string" && args.documentId.length > 0 ? args.documentId : null;
  const rawArt = typeof args.artifactId === "string" && args.artifactId.length > 0 ? args.artifactId : null;

  return {
    spaceId:
      rawSpace && (!requirePrefixed || isPrefixedId(ID_PREFIXES.space, rawSpace))
        ? asSpaceId(rawSpace)
        : null,
    documentId:
      rawDoc && (!requirePrefixed || isPrefixedId(ID_PREFIXES.document, rawDoc))
        ? asDocumentId(rawDoc)
        : null,
    artifactId:
      rawArt && (!requirePrefixed || isPrefixedId(ID_PREFIXES.documentArtifact, rawArt))
        ? asDocumentArtifactId(rawArt)
        : null,
  };
}

export function resolveDynamicMutatingOp(
  op: string,
  args: Record<string, unknown>,
  baseMutating: boolean,
): boolean {
  if (op === "get_thread_binding") {
    return Boolean(args.consumeSteering);
  }
  if (op === "poll_wake_events") {
    return args.markDelivered !== false;
  }
  if (op === "manage_object_type" || op === "manage_object") {
    return args.action !== "list" && args.action !== "get";
  }
  return baseMutating;
}

/**
 * Default `audit_logs.resource` for an action whose command declared no explicit resource.
 * Exported so `CommandPipeline` can record a `prepare`-phase failure with exactly the row shape
 * `runAuditedUseCase` would have written.
 */
export function resolveDefaultAuditResource(op: string, targetIds: AuditTargetIds): string {
  if (targetIds.documentId) {
    return `document:${targetIds.documentId}`;
  }
  if (targetIds.artifactId) {
    return `artifact:${targetIds.artifactId}`;
  }
  if (targetIds.spaceId) {
    return `space:${targetIds.spaceId}`;
  }
  return `op:${op}`;
}

export function isAccessDeniedError(error: unknown): boolean {
  return (
    isInkadeError(error) &&
    (error.code === INKADE_ERROR_CODES.byKey.Forbidden ||
      error.code === INKADE_ERROR_CODES.byKey.HardDeleteBlocked)
  );
}

export type PrincipalAuditEventInput = Parameters<AuditService["recordPrincipalEvent"]>[1];

export interface DeferredFailureAudit {
  readonly event: PrincipalAuditEventInput;
  readonly ctx: ExecutionContext;
  readonly sink: AuditSink;
}

export async function recordAuditOutcomeSafe(
  auditService: AuditService,
  principal: Principal,
  event: PrincipalAuditEventInput,
  ctx: ExecutionContext,
  logger?: ServerLogger,
): Promise<boolean> {
  try {
    await auditService.recordPrincipalEvent(principal, event, ctx);
    return true;
  } catch (err) {
    logger?.error(
      {
        err,
        alert: "audit_persistence_failed",
        workspaceId: principal.workspaceId,
        action: event.action,
        transport: event.transport,
        decision: event.decision,
        resource: event.resource,
      },
      "Failed to persist audit event",
    );
    return false;
  }
}

export function buildSinkAuditFields(input: {
  readonly transport: AuditTransport;
  readonly action: string;
  readonly defaultResource: string;
  readonly targetIds: AuditTargetIds;
  readonly sink: AuditSink;
  readonly batchMeta: { readonly batchId: AuditBatchId | null; readonly executionMode: ExecutionMode };
}): Pick<
  PrincipalAuditEventInput,
  "transport" | "action" | "resource" | "spaceId" | "documentId" | "batchId" | "executionMode"
> {
  const { sink, targetIds, batchMeta } = input;
  return {
    transport: input.transport,
    action: sink.action ?? input.action,
    resource: sink.resource ?? input.defaultResource,
    spaceId: sink.spaceId ?? targetIds.spaceId,
    documentId: sink.documentId ?? targetIds.documentId,
    batchId: sink.batchId ?? batchMeta.batchId,
    executionMode: sink.executionMode ?? batchMeta.executionMode,
  };
}

export function buildAllowedPrincipalAuditEvent(input: {
  readonly transport: AuditTransport;
  readonly action: string;
  readonly defaultResource: string;
  readonly targetIds: AuditTargetIds;
  readonly sink: AuditSink;
  readonly batchMeta: { readonly batchId: AuditBatchId | null; readonly executionMode: ExecutionMode };
}): PrincipalAuditEventInput {
  const { sink } = input;
  return {
    ...buildSinkAuditFields(input),
    decision: AUDIT_DECISIONS.byKey.Allowed,
    summary: sink.summary ?? `${input.action} succeeded`,
    beforeRevisionId: sink.beforeRevisionId ?? null,
    afterRevisionId: sink.afterRevisionId ?? null,
    diffPreview: sink.diffPreview ?? null,
    reversible: sink.reversible ?? false,
    irreversibleReason: sink.irreversibleReason ?? null,
  };
}

export function buildFailurePrincipalAuditEvent(input: {
  readonly transport: AuditTransport;
  readonly action: string;
  readonly defaultResource: string;
  readonly targetIds: AuditTargetIds;
  readonly sink: AuditSink;
  readonly batchMeta: { readonly batchId: AuditBatchId | null; readonly executionMode: ExecutionMode };
  readonly denied: boolean;
  readonly error: unknown;
}): PrincipalAuditEventInput {
  return {
    ...buildSinkAuditFields(input),
    decision: input.denied ? "denied" : "failed",
    reason: input.error instanceof Error ? input.error.message : String(input.error),
    summary: `${input.action} failed`,
    reversible: false,
    irreversibleReason: input.denied ? "Access denied" : "Operation failed",
  };
}

export interface RunAuditedUseCaseOptions {
  readonly auditService: AuditService;
  readonly principal: Principal;
  readonly action: string;
  readonly transport: AuditTransport;
  readonly mutating: boolean;
  readonly targetIds: AuditTargetIds;
  readonly execCtx?: ExecutionContext | undefined;
  readonly logger?: ServerLogger | undefined;
  /**
   * When running inside a caller-owned transaction that is about to roll back, captures failure
   * metadata instead of writing into the doomed transaction so the caller can persist it outside.
   */
  readonly deferFailureAudit?: ((entry: DeferredFailureAudit) => void) | undefined;
}

export async function runAuditedUseCase<T>(
  options: RunAuditedUseCaseOptions,
  execute: (effectiveCtx: ExecutionContext, sink: AuditSink) => Promise<T>,
): Promise<T> {
  const sink: AuditSink = options.execCtx?.auditSink ?? {};
  const effectiveCtx = options.execCtx?.auditSink
    ? options.execCtx
    : options.execCtx
      ? { ...options.execCtx, auditSink: sink }
      : createExecutionContext({ transport: options.transport, auditSink: sink });
  const batchMeta = options.auditService.ensureActiveBatchContext(options.principal, effectiveCtx);
  const defaultResource = resolveDefaultAuditResource(options.action, options.targetIds);

  // `suppressAudit` callers (sync push, template application, piggyback wake delivery) own their
  // own audit story: the runner must never add a generic outcome row on top of it.
  const suppressed = effectiveCtx.suppressAudit === true;

  try {
    const result = await execute(effectiveCtx, sink);
    if (!suppressed && options.mutating && !sink.recorded) {
      sink.recorded = true;
      await recordAuditOutcomeSafe(
        options.auditService,
        options.principal,
        buildAllowedPrincipalAuditEvent({
          transport: effectiveCtx.transport,
          action: options.action,
          defaultResource,
          targetIds: options.targetIds,
          sink,
          batchMeta,
        }),
        effectiveCtx,
        options.logger,
      );
    }
    return result;
  } catch (error) {
    const denied = isAccessDeniedError(error);
    if (!suppressed && (denied || options.mutating) && !sink.recorded) {
      const failureEvent = buildFailurePrincipalAuditEvent({
        transport: effectiveCtx.transport,
        action: options.action,
        defaultResource,
        targetIds: options.targetIds,
        sink,
        batchMeta,
        denied,
        error,
      });
      if (options.deferFailureAudit) {
        options.deferFailureAudit({ event: failureEvent, ctx: effectiveCtx, sink });
      } else {
        sink.recorded = true;
        await recordAuditOutcomeSafe(
          options.auditService,
          options.principal,
          failureEvent,
          effectiveCtx,
          options.logger,
        );
      }
    }
    throw error;
  }
}
