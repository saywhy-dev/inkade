import {
  computeEntityCascade,
  InkadeError,
  type AuditBatchId,
  type AuditLogId,
  type AuditLogRecord,
  type EntityCascadePreview,
  type EntityRef,
  type RevisionId,
  type WorkspaceId,
} from "@inkade/core";
import type { SyncAuditStore } from "@inkade/db";
import { normalizeAuditEntryForCascade } from "./contracts.ts";

/** Paged external-edit ledger reads used by reverse-cascade conflict detection. */
type AuditLedger = Pick<SyncAuditStore, "listLaterExternalAuditLogs">;

/**
 * Reads every external edit to an entity after `afterCreatedAt` (excluding the batch being
 * rolled back) by paging the SQL-side `listLaterExternalAuditLogs` query, so conflict detection
 * is never capped by a fixed audit-log page window.
 */
async function listAllLaterAuditLogs(
  syncAudit: AuditLedger,
  workspaceId: WorkspaceId,
  target: EntityRef,
  afterCreatedAt: string,
  excludeBatchId: AuditBatchId | null,
): Promise<readonly AuditLogRecord[]> {
  const collected: AuditLogRecord[] = [];
  let cursor = afterCreatedAt;
  const pageLimit = 1000;
  for (let pageIndex = 0; pageIndex < 25; pageIndex += 1) {
    const page = await syncAudit.listLaterExternalAuditLogs(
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
  syncAudit: AuditLedger,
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
    syncAudit,
    workspaceId,
    target,
    anchor.createdAt,
    options.excludeBatchId ?? null,
  );
  const rawSource = [
    anchor,
    ...laterLogs.filter((e) => e.id !== anchor.id),
    ...(options.extraBatchEntries ?? []),
  ];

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

function hasDocumentCascadeConflict(
  anchor: AuditLogRecord,
  affectedEntries: readonly AuditLogRecord[],
  currentEntityVersion: number | null | undefined,
  currentDocumentRevisionId: RevisionId | null | undefined,
): boolean {
  const chain = [anchor, ...affectedEntries];
  for (let i = 0; i < chain.length - 1; i += 1) {
    const prev = chain[i];
    const next = chain[i + 1];
    if (!prev || !next) continue;
    if (
      prev.entityVersionAfter != null &&
      next.entityVersionBefore != null &&
      prev.entityVersionAfter !== next.entityVersionBefore
    ) {
      return true;
    }
    if (
      prev.afterRevisionId != null &&
      next.beforeRevisionId != null &&
      prev.afterRevisionId !== next.beforeRevisionId
    ) {
      return true;
    }
  }
  const tail = chain[chain.length - 1] ?? anchor;
  const versionMismatch =
    currentEntityVersion != null &&
    tail.entityVersionAfter != null &&
    currentEntityVersion !== tail.entityVersionAfter;
  const revisionMismatch =
    currentDocumentRevisionId != null &&
    tail.afterRevisionId != null &&
    currentDocumentRevisionId !== tail.afterRevisionId;
  return versionMismatch || revisionMismatch;
}

export function collectCascadeReversedIds(
  record: AuditLogRecord,
  cascade: EntityCascadePreview,
): { readonly reversedAuditIds: readonly AuditLogId[]; readonly reversedRevisionIds: readonly RevisionId[] } {
  const chain = [record, ...cascade.affectedEntries];
  return {
    reversedAuditIds: chain.map((e) => e.id),
    reversedRevisionIds: chain
      .map((e) => e.afterRevisionId)
      .filter((id): id is RevisionId => id != null),
  };
}

export async function computeAndVerifyCascade(
  syncAudit: AuditLedger,
  workspaceId: WorkspaceId,
  target: EntityRef,
  record: AuditLogRecord,
  force: boolean,
  options?: {
    readonly allowAuditedCascade?: boolean | undefined;
    readonly currentEntityVersion?: number | null | undefined;
    readonly currentDocumentRevisionId?: RevisionId | null | undefined;
  },
): Promise<EntityCascadePreview> {
  const cascade = await computeTargetEntityCascade(syncAudit, workspaceId, target, record, {
    currentEntityVersion: options?.currentEntityVersion,
    currentDocumentRevisionId: options?.currentDocumentRevisionId,
    missingMessage: `Audit log "${record.id}" could not be verified in entity ledger; refusing rollback`,
  });
  if (force || !cascade.versionConflict) return cascade;
  if (
    options?.allowAuditedCascade &&
    cascade.affectedEntries.length > 0 &&
    !hasDocumentCascadeConflict(
      record,
      cascade.affectedEntries,
      options.currentEntityVersion,
      options.currentDocumentRevisionId,
    )
  ) {
    return cascade;
  }
  throw new InkadeError(
    "VERSION_CONFLICT",
    `Entity ${target.entityType} "${target.entityId}" has newer changes or a version mismatch (${cascade.currentEntityVersion ?? "unknown"} vs expected ${cascade.expectedVersionAfter ?? "unknown"})`,
    {
      target,
      expectedVersionAfter: cascade.expectedVersionAfter,
      currentEntityVersion: cascade.currentEntityVersion,
      expectedRevisionAfter: cascade.expectedRevisionAfter,
      currentDocumentRevisionId: cascade.currentDocumentRevisionId,
      conflictingAuditIds: cascade.affectedAuditIds,
    },
  );
}
