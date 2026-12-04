import type {
  AuditLogId,
  AuditLogRecord,
  DocumentRecord,
  RevisionId,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import type { PurgedDocumentResources } from "../document-service.ts";
import type { AuditRollbackServiceDeps, PendingSseEvent } from "./contracts.ts";
import { recordRollbackAuditAndMarkReversed } from "./audit-stamp.ts";
import { documentChangedEvent } from "./events.ts";

/**
 * Undoes the creation of an imported document: deletes it (and its blobs) inside the caller's
 * transaction, records the irreversible `audit.batch_rollback` entry, marks the batch originals
 * reversed, and hands back the blob cleanup work and the SSE event to emit after commit.
 */
export async function purgeImportedDocumentInTx(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  execCtx: ExecutionContext | undefined,
  input: {
    readonly batchId: string;
    readonly doc: DocumentRecord;
    readonly docBatchAuditIds: readonly AuditLogId[];
    readonly docBatchAfterRevIds: readonly RevisionId[];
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
      action: "audit.batch_rollback",
      resource: `audit-batch:${input.batchId}`,
      spaceId: input.doc.spaceId,
      documentId: input.doc.id,
      summary: `Batch-undid imported document "${input.doc.title}" (removed)`,
      beforeRevisionId: null,
      afterRevisionId: null,
      reversible: false,
      irreversibleReason: "Imported document creation was undone cleanly",
      batchId: null,
      executionMode: "autonomous",
    },
    reversedAuditIds: input.docBatchAuditIds,
    reversedRevisionIds: input.docBatchAfterRevIds,
  });
  return {
    purged,
    rollbackAuditLog,
    event: documentChangedEvent(input.doc, principal, "deleted"),
  };
}
