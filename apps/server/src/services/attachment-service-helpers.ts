import {
  createEntityChangedPayload,
  type AttachmentRecord,
  type bindEntityAttachmentInputSchema,
  type EntityRef,
  type Space,
  type SpaceId,
  AUDIT_DECISIONS,
} from "@inkade/core";
import type { ExecutionContext } from "../application/execution-context.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import type { AuditService } from "./audit-service.ts";

export type ParsedBindEntityAttachmentInput = ReturnType<typeof bindEntityAttachmentInputSchema.parse>;

export interface UploadBindTargetAuth {
  readonly parsedTarget: ParsedBindEntityAttachmentInput;
  readonly spaceId: SpaceId;
  readonly tags: readonly string[];
  readonly allSpaces: readonly Space[];
}

export function enqueueBindingChangedEvent(
  sseHub: SseHub | undefined,
  principal: Principal,
  spaceId: SpaceId,
  target: EntityRef,
  ctx?: ExecutionContext,
): void {
  if (ctx?.suppressSse) return;
  const publish = (): void => {
    sseHub?.publish({
      type: "entity.changed",
      workspaceId: principal.workspaceId,
      spaceId,
      entityType: target.entityType,
      entityId: target.entityId,
      actorType: principal.actorType,
      payload: createEntityChangedPayload({
        entity: target.entityType,
        action: "updated",
        entityId: target.entityId,
        target,
      }),
    });
  };
  const postCommit = ctx?.postCommit;
  if (postCommit !== undefined) {
    postCommit.enqueueSse(publish);
  } else {
    publish();
  }
}

/**
 * Persists the upload audit row directly inside the caller's active short DB transaction so
 * post-commit failures (extractedText/OCR/SSE) never lose the audit row, and a transaction rollback
 * rolls back both the attachment and the audit row together. Returns `true` when an audit row was
 * persisted so the caller can mark `ctx.auditSink.recorded = true` only after commit succeeds.
 */
export async function recordUploadAuditInTx(
  auditService: AuditService | undefined,
  principal: Principal,
  attachment: AttachmentRecord,
  spaceId: SpaceId | null,
  ctx?: ExecutionContext,
): Promise<boolean> {
  if (!auditService || ctx?.suppressAudit) return false;
  const auditResource = `attachment:${attachment.id}`;
  const auditSummary = `Upload attachment ${attachment.filename}`;
  const { batchId, executionMode } = auditService.ensureActiveBatchContext(principal, ctx);
  await auditService.recordPrincipalEvent(
    principal,
    {
      transport: ctx?.transport ?? "system",
      action: "attachment.upload",
      resource: auditResource,
      spaceId,
      documentId: null,
      entityType: null,
      entityId: null,
      entityVersionBefore: null,
      entityVersionAfter: null,
      decision: AUDIT_DECISIONS.byKey.Allowed,
      summary: auditSummary,
      beforeRevisionId: null,
      afterRevisionId: null,
      diffPreview: null,
      reversible: true,
      irreversibleReason: null,
      undoPayload: null,
      batchId,
      executionMode,
    },
    ctx,
  );
  return true;
}
