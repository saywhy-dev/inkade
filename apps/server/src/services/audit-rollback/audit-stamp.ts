import type { AuditLogId, AuditLogRecord, RevisionId } from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import type { AuditRollbackServiceDeps, CapturedAuditEvent } from "./contracts.ts";

/**
 * Writes the rollback audit entry, then marks the batch originals and their produced revisions as
 * reversed by that entry. Shared by single-log rollback, batch document rollback, and the space /
 * schema rollback entries, which all need exactly this three-step sequence.
 */
export async function recordRollbackAuditAndMarkReversed(
  deps: Pick<AuditRollbackServiceDeps, "auditRepo" | "revisionLinkRepo" | "auditService">,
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
    await deps.revisionLinkRepo.markRevisionsReversed(
      input.reversedRevisionIds,
      rollbackAuditLog.id,
    );
  }
  return rollbackAuditLog;
}
