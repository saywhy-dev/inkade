import {
  computeLedgerCascade,
  InkadeError,
  type AuditBatchId,
  type AuditLogRecord,
  type DocumentId,
  type LedgerCascadePreview,
  type WorkspaceId,
} from "@inkade/core";
import type { AuditRepo } from "@inkade/db";

/**
 * Reads every external edit to a document after `afterCreatedAt` (excluding the batch being
 * rolled back) by paging `listLaterExternalAuditLogs`, so the conflict radar is not capped by
 * the 500-row `listAuditLogs` window. Returns `null` when the repository lacks the port method.
 */
export async function listAllLaterAuditLogs(
  auditRepo: AuditRepo,
  workspaceId: WorkspaceId,
  documentId: DocumentId,
  afterCreatedAt: string,
  excludeBatchId: AuditBatchId | null,
): Promise<readonly AuditLogRecord[] | null> {
  if (typeof auditRepo.listLaterExternalAuditLogs !== "function") {
    return null;
  }
  const collected: AuditLogRecord[] = [];
  let cursor = afterCreatedAt;
  const pageLimit = 1000;
  for (let pageIndex = 0; pageIndex < 25; pageIndex += 1) {
    const page = await auditRepo.listLaterExternalAuditLogs(
      workspaceId,
      documentId,
      cursor,
      excludeBatchId,
      pageLimit,
    );
    collected.push(...page);
    if (page.length < pageLimit) {
      break;
    }
    const lastCreatedAt = page[page.length - 1]?.createdAt;
    if (!lastCreatedAt || lastCreatedAt <= cursor) {
      break;
    }
    cursor = lastCreatedAt;
  }
  return collected;
}

/**
 * Computes the ledger cascade for one anchor entry, refusing the rollback when the anchor is
 * missing from the document ledger (a pruned/truncated ledger can never rewind unverified edits).
 */
export async function computeDocumentCascade(
  auditRepo: AuditRepo,
  workspaceId: WorkspaceId,
  documentId: DocumentId,
  anchor: AuditLogRecord,
  excludeBatchId: AuditBatchId | null,
  missingMessage: string,
): Promise<LedgerCascadePreview> {
  const laterLogs = await listAllLaterAuditLogs(
    auditRepo,
    workspaceId,
    documentId,
    anchor.createdAt,
    excludeBatchId,
  );
  const source =
    laterLogs !== null
      ? [anchor, ...laterLogs.filter((e) => e.id !== anchor.id)]
      : await auditRepo.listAuditLogs(workspaceId, { documentId, limit: 500 });
  const cascade = computeLedgerCascade(source, anchor.id);
  if (!cascade.targetFound) {
    throw new InkadeError("CONFLICT", missingMessage);
  }
  return cascade;
}
