import type { AuditLogId, AuditLogRecord, RevisionId } from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import type { AuditRollbackServiceDeps, CapturedAuditEvent } from "./contracts.ts";

/**
 * Writes the rollback audit entry, then marks the batch originals and their produced revisions as
 * reversed by that entry. Shared across document, multi-entity, and space rollback operations.
 */
export async function recordRollbackAuditAndMarkReversed(
  deps: Pick<AuditRollbackServiceDeps, "auditRepo" | "revisionRepo" | "auditService">,
  principal: Principal,
  execCtx: ExecutionContext | undefined,
  input: {
    readonly event: CapturedAuditEvent;
    readonly reversedAuditIds: readonly AuditLogId[];
    readonly reversedRevisionIds: readonly RevisionId[];
  },
): Promise<AuditLogRecord> {
  const rollbackAuditLog = await deps.auditService.recordCapturedEvent(
    principal,
    input.event,
    execCtx,
  );
  await deps.auditRepo.markAuditLogsReversed(
    principal.workspaceId,
    input.reversedAuditIds,
    rollbackAuditLog.id,
  );
  if (input.reversedRevisionIds.length > 0) {
    await deps.revisionRepo.markRevisionsReversed(
      input.reversedRevisionIds,
      rollbackAuditLog.id,
    );
  }
  return rollbackAuditLog;
}
