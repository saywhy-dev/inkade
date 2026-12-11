import type {
  AuditLogId,
  AuditLogRecord,
  DocumentRecord,
  RevisionId,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import type { PurgedDocumentResources } from "../document-service.ts";
import { recordRollbackAuditAndMarkReversed } from "./audit-stamp.ts";
import type { AuditRollbackServiceDeps, PendingSseEvent } from "./contracts.ts";
import { documentChangedEvent } from "./events.ts";

/**
 * Undoes the creation of an imported or newly created document inside the caller's transaction,
 * stamps the rollback audit entry, marks original logs/revisions reversed, and returns cleanup work.
 */
export async function purgeCreatedDocumentInTx(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  execCtx: ExecutionContext | undefined,
  input: {
    readonly action?: "audit.rollback" | "audit.batch_rollback" | undefined;
    readonly resource: string;
    readonly summary: string;
    readonly doc: DocumentRecord;
    readonly reversedAuditIds: readonly AuditLogId[];
    readonly reversedRevisionIds: readonly RevisionId[];
  },
): Promise<{
  readonly purged: PurgedDocumentResources;
  readonly rollbackAuditLog: AuditLogRecord;
  readonly event: PendingSseEvent;
}> {
  const purged = await deps.documentService.purgeDocumentWithinTx(
    principal.workspaceId,
    input.doc.id,
  );
  const rollbackAuditLog = await recordRollbackAuditAndMarkReversed(deps, principal, execCtx, {
    event: {
      action: input.action ?? "audit.batch_rollback",
      resource: input.resource,
      spaceId: input.doc.spaceId,
      documentId: input.doc.id,
      entityType: "document",
      entityId: input.doc.id,
      summary: input.summary,
      beforeRevisionId: null,
      afterRevisionId: null,
      reversible: false,
      irreversibleReason: "Created document was purged cleanly on rollback",
      batchId: null,
      executionMode: "autonomous",
    },
    reversedAuditIds: input.reversedAuditIds,
    reversedRevisionIds: input.reversedRevisionIds,
  });
  return {
    purged,
    rollbackAuditLog,
    event: documentChangedEvent(input.doc, principal, "deleted"),
  };
}
