import {
  asDocumentId,
  computeEntityCascade,
  InkadeError,
  type AuditBatchId,
  type AuditLogRecord,
  type EntityCascadePreview,
  type EntityRef,
  type RevisionId,
  type WorkspaceId,
} from "@inkade/core";
import type { AuditRepo } from "@inkade/db";
import { normalizeAuditEntryForCascade } from "./contracts.ts";

/**
 * Reads every external edit to an entity after `afterCreatedAt` (excluding the batch being
 * rolled back) by paging `listLaterExternalAuditLogs`, so conflict detection is not capped by
 * the 500-row `listAuditLogs` window.
 */
async function listAllLaterAuditLogs(
  auditRepo: AuditRepo,
  workspaceId: WorkspaceId,
  target: EntityRef,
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
      target,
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
 * Computes the entity ledger cascade for one anchor entry and checks optimistic version parity,
 * refusing rollback when the anchor is missing from the entity ledger.
 */
export async function computeTargetEntityCascade(
  auditRepo: AuditRepo,
  workspaceId: WorkspaceId,
  target: EntityRef,
  anchor: AuditLogRecord,
  options: {
    readonly excludeBatchId?: AuditBatchId | null | undefined;
    readonly currentEntityVersion?: number | null | undefined;
    readonly currentDocumentRevisionId?: RevisionId | null | undefined;
    readonly extraBatchEntries?: readonly AuditLogRecord[] | undefined;
    readonly missingMessage: string;
  },
): Promise<EntityCascadePreview> {
  const laterLogs = await listAllLaterAuditLogs(
    auditRepo,
    workspaceId,
    target,
    anchor.createdAt,
    options.excludeBatchId ?? null,
  );
  const rawSource =
    laterLogs !== null
      ? [anchor, ...laterLogs.filter((e) => e.id !== anchor.id), ...(options.extraBatchEntries ?? [])]
      : await auditRepo.listAuditLogs(workspaceId, {
          entityType: target.entityType,
          entityId: target.entityId,
          ...(target.entityType === "document" ? { documentId: asDocumentId(target.entityId) } : {}),
          limit: 500,
        });

  const deduped = new Map<string, AuditLogRecord>();
  for (const item of rawSource) {
    if (!deduped.has(item.id)) {
      deduped.set(item.id, normalizeAuditEntryForCascade(item));
    }
  }

  const cascade = computeEntityCascade([...deduped.values()], anchor.id, {
    currentEntityVersion: options.currentEntityVersion,
    currentDocumentRevisionId: options.currentDocumentRevisionId,
  });
  if (!cascade.targetFound) {
    throw new InkadeError("CONFLICT", options.missingMessage);
  }
  return cascade;
}
