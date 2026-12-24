import {
  asDocumentId,
  CORE_ENTITY_TYPES,
  InkadeError,
  type AuditBatchId,
  type AuditLogRecord,
  type BatchRollbackConflict,
  type DocumentId,
  type EntityRef,
  type RevisionId,
  type Space,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import {
  assertScope,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  hasUnrestrictedEntityReadScope,
} from "../scope-guard.ts";
import { loadWriteAuthorizedDocument } from "./access.ts";
import {
  isCreatedEntityAction,
  isReversibleEntityRollbackEntry,
  isReversibleSpaceCreationEntry,
  resolveAuditEntryTarget,
  type AuditRollbackServiceDeps,
  type BatchDocRollbackContext,
  type BatchEntityRollbackContext,
  type BatchEntityRollbackItem,
  type BatchRollbackPlan,
} from "./contracts.ts";
import { assertHistoricalAuditEntrySpaceAccess } from "./entity-inspect.ts";
import { inspectAndAuthorizeEntityUndo } from "./entity-restore.ts";
import { computeTargetEntityCascade } from "./ledger.ts";
import {
  authorizeSpaceRollbackEntries,
  hasExternalSpaceBlockers,
  resolveSpaceIdForAuditEntry,
} from "./space-entries.ts";

export type BatchRollbackPlanResult =
  | { readonly kind: "already-reversed"; readonly skippedAlreadyReversedCount: number }
  | {
      readonly kind: "conflicts";
      readonly skippedAlreadyReversedCount: number;
      readonly conflicts: readonly BatchRollbackConflict[];
    }
  | { readonly kind: "ready"; readonly plan: BatchRollbackPlan };

function isCreatedDocBatchEntry(entry: AuditLogRecord): boolean {
  return isCreatedEntityAction(entry.action) && entry.beforeRevisionId == null;
}

function buildVersionConflictReason(params: {
  readonly externalCount: number;
  readonly targetTitle: string;
  readonly batchId: AuditBatchId;
  readonly expectedVersionAfter: number | null;
  readonly currentVersion: number | null;
}): string {
  if (params.externalCount > 0) {
    return `${params.externalCount} subsequent edit(s) occurred on "${params.targetTitle}" after batch ${params.batchId}`;
  }
  return `Version mismatch on "${params.targetTitle}": expected v${params.expectedVersionAfter ?? "?"}, actual v${params.currentVersion ?? "?"}`;
}

async function resolveDocRollbackContext(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  batchId: AuditBatchId,
  docId: DocumentId,
  docBatchEntries: readonly AuditLogRecord[],
  allSpaces: readonly Space[],
  force: boolean,
  purgeCreated: boolean,
  createdSpaceIds: ReadonlySet<string>,
): Promise<{ context?: BatchDocRollbackContext; conflict?: BatchRollbackConflict } | null> {
  const ordered = [...docBatchEntries].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const earliestEntry = ordered[0];
  const latestEntry = ordered[ordered.length - 1];
  if (!earliestEntry || !latestEntry) return null;

  const isCreatedImport = isCreatedDocBatchEntry(earliestEntry);
  const rawDoc = await deps.kernel.proseTree.getDocumentById(principal.workspaceId, docId);
  if (!rawDoc) {
    if (isCreatedImport) {
      if (earliestEntry.spaceId) {
        if (
          !hasScopeAccess(
            principal.scope,
            "read",
            { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: earliestEntry.spaceId },
            allSpaces,
          )
        ) {
          throw new InkadeError("NOT_FOUND", `Document "${docId}" not found`);
        }
      } else if (!hasUnrestrictedEntityReadScope(principal)) {
        throw new InkadeError("NOT_FOUND", `Document "${docId}" not found`);
      }
      return null;
    }
    throw new InkadeError("NOT_FOUND", `Document "${docId}" not found`);
  }
  const scopeTarget = {
    entityType: "document" as const,
    spaceId: rawDoc.spaceId,
    tags: rawDoc.tags,
    ...(rawDoc.trustTier !== undefined ? { trustTier: rawDoc.trustTier } : {}),
  };
  if (!hasScopeAccess(principal.scope, "read", scopeTarget, allSpaces)) {
    throw new InkadeError("NOT_FOUND", `Document "${docId}" not found`);
  }
  // Authorize every historical space the document passed through in this batch (aligns with single-rollback).
  assertHistoricalAuditEntrySpaceAccess(
    principal,
    ordered,
    rawDoc.spaceId,
    allSpaces,
    `Document "${docId}" not found`,
  );
  const effectivePurgeCreated =
    purgeCreated || (isCreatedImport && createdSpaceIds.has(rawDoc.spaceId));
  if (isCreatedImport && effectivePurgeCreated) {
    assertScope(principal.scope, "hard_delete", scopeTarget, allSpaces);
  }
  const doc = await loadWriteAuthorizedDocument(deps.kernel, principal, docId, allSpaces);
  if (doc.trashedAt !== null) {
    throw new InkadeError(
      "CONFLICT",
      `Document "${doc.id}" is trashed; restore it before rolling back batch "${batchId}"`,
    );
  }
  if (!isCreatedImport) {
    if (!earliestEntry.beforeRevisionId) {
      throw new InkadeError(
        "NOT_FOUND",
        `Revision "${earliestEntry.beforeRevisionId}" not found for document "${doc.id}"`,
      );
    }
    const targetRev = await deps.kernel.proseTree.getRevisionById(earliestEntry.beforeRevisionId);
    if (!targetRev || targetRev.documentId !== doc.id) {
      throw new InkadeError(
        "NOT_FOUND",
        `Revision "${earliestEntry.beforeRevisionId}" not found for document "${doc.id}"`,
      );
    }
  }

  const target: EntityRef = { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: doc.id };
  const latestRev = await deps.kernel.proseTree.getLatestRevision(doc.id);
  const cascade = await computeTargetEntityCascade(
    deps.kernel.syncAudit,
    principal.workspaceId,
    target,
    earliestEntry,
    {
      excludeBatchId: batchId,
      extraBatchEntries: ordered,
      missingMessage: `Audit entry "${earliestEntry.id}" for batch "${batchId}" was not found in entity ledger; refusing rollback`,
    },
  );
  const externalLater = cascade.affectedEntries.filter(
    (entry) => entry.batchId !== batchId && entry.reversedByAuditId == null,
  );
  const latestVersionAfter = latestEntry.entityVersionAfter ?? null;
  const versionMismatch =
    latestVersionAfter !== null && doc.version !== latestVersionAfter;
  const revisionMismatch =
    latestEntry.afterRevisionId != null &&
    latestRev != null &&
    latestRev.id !== latestEntry.afterRevisionId;

  if (!force && (externalLater.length > 0 || versionMismatch || revisionMismatch)) {
    return {
      conflict: {
        target,
        targetTitle: doc.title,
        conflictReason: buildVersionConflictReason({
          externalCount: externalLater.length,
          targetTitle: doc.title,
          batchId,
          expectedVersionAfter: latestVersionAfter,
          currentVersion: doc.version,
        }),
        conflictingAuditIds: externalLater.map((e) => e.id),
        latestHumanEditAt: externalLater[externalLater.length - 1]?.createdAt ?? null,
      },
    };
  }

  return {
    context: {
      doc,
      earliestEntry,
      latestVersionAfter,
      docBatchAuditIds: ordered.map((e) => e.id),
      docBatchAfterRevIds: ordered
        .map((e) => e.afterRevisionId)
        .filter((id): id is RevisionId => id != null),
      isCreatedImport,
      purgeCreated: effectivePurgeCreated,
    },
  };
}

async function resolveEntityRollbackContext(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  batchId: AuditBatchId,
  target: EntityRef,
  entries: readonly AuditLogRecord[],
  allSpaces: readonly Space[],
  force: boolean,
): Promise<{ context?: BatchEntityRollbackContext; conflict?: BatchRollbackConflict } | null> {
  const ordered = [...entries].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const earliestEntry = ordered[0];
  const latestEntry = ordered[ordered.length - 1];
  if (!earliestEntry || !latestEntry) return null;

  const inspectedItems: BatchEntityRollbackItem[] = [];
  let title = target.entityId;
  let currentVersion: number | null = null;
  for (const entry of [...ordered].reverse()) {
    const inspected = await inspectAndAuthorizeEntityUndo(deps, principal, entry, allSpaces);
    title = inspected.title;
    currentVersion = inspected.currentVersion;
    inspectedItems.push({
      entry,
      target: inspected.target,
      spaceId: inspected.spaceId,
      title: inspected.title,
      undoPayload: inspected.undoPayload,
    });
  }

  const cascade = await computeTargetEntityCascade(
    deps.kernel.syncAudit,
    principal.workspaceId,
    target,
    earliestEntry,
    {
      excludeBatchId: batchId,
      extraBatchEntries: ordered,
      missingMessage: `Audit entry "${earliestEntry.id}" for batch "${batchId}" was not found in entity ledger; refusing rollback`,
    },
  );
  const externalLater = cascade.affectedEntries.filter(
    (entry) => entry.batchId !== batchId && entry.reversedByAuditId == null,
  );
  const expectedVersionAfter = latestEntry.entityVersionAfter ?? null;
  const versionMismatch =
    currentVersion !== null && expectedVersionAfter !== null && currentVersion !== expectedVersionAfter;

  if (!force && (externalLater.length > 0 || versionMismatch)) {
    return {
      conflict: {
        target,
        targetTitle: title,
        conflictReason: buildVersionConflictReason({
          externalCount: externalLater.length,
          targetTitle: title,
          batchId,
          expectedVersionAfter,
          currentVersion,
        }),
        conflictingAuditIds: externalLater.map((e) => e.id),
        latestHumanEditAt: externalLater[externalLater.length - 1]?.createdAt ?? null,
      },
    };
  }

  return {
    context: {
      target,
      title,
      items: inspectedItems,
      batchAuditIds: ordered.map((e) => e.id),
    },
  };
}

export async function planBatchRollback(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  batchId: AuditBatchId,
  force: boolean,
  purgeCreated = false,
): Promise<BatchRollbackPlanResult> {
  const batchEntries = await deps.kernel.syncAudit.listAuditLogsByBatch(principal.workspaceId, batchId);
  if (batchEntries.length === 0) {
    throw new InkadeError("NOT_FOUND", `Audit batch "${batchId}" not found`);
  }

  const reversibleEntries = batchEntries.filter(isReversibleEntityRollbackEntry);
  const skippedAlreadyReversedCount = batchEntries.filter((e) => e.reversedByAuditId != null).length;

  if (reversibleEntries.length === 0) {
    if (skippedAlreadyReversedCount > 0) {
      return { kind: "already-reversed", skippedAlreadyReversedCount };
    }
    throw new InkadeError("CONFLICT", `Audit batch "${batchId}" has no reversible entity mutations`);
  }

  const docEntriesById = new Map<DocumentId, AuditLogRecord[]>();
  const entityEntriesByKey = new Map<string, { readonly target: EntityRef; readonly list: AuditLogRecord[] }>();
  const reversibleSpaceEntries: AuditLogRecord[] = [];

  for (const entry of reversibleEntries) {
    if (isReversibleSpaceCreationEntry(entry)) {
      reversibleSpaceEntries.push(entry);
      continue;
    }
    const target = resolveAuditEntryTarget(entry);
    if (!target) continue;
    if (target.entityType === CORE_ENTITY_TYPES.byKey.Document && !entry.undoPayload) {
      const docId = entry.documentId ?? asDocumentId(target.entityId);
      const list = docEntriesById.get(docId);
      if (list) list.push(entry);
      else docEntriesById.set(docId, [entry]);
      continue;
    }
    if (!entry.undoPayload) continue;
    const key = `${target.entityType}:${target.entityId}`;
    const existingGroup = entityEntriesByKey.get(key);
    if (existingGroup) existingGroup.list.push(entry);
    else entityEntriesByKey.set(key, { target, list: [entry] });
  }

  const batchCreatedDocIds = new Set<string>();
  for (const [docId, entries] of docEntriesById) {
    const earliest = [...entries].sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
    if (earliest && isCreatedDocBatchEntry(earliest)) batchCreatedDocIds.add(docId);
  }
  const createdSpaceIds = new Set<string>();
  for (const spaceEntry of reversibleSpaceEntries) {
    const spaceId = resolveSpaceIdForAuditEntry(spaceEntry);
    if (spaceId) createdSpaceIds.add(spaceId);
  }

  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  authorizeSpaceRollbackEntries(principal, reversibleSpaceEntries, allSpaces);
  // Pre-flight empty-space check aligned with previewBatchRollback (`NON_EMPTY_SPACE`).
  // Batch-created documents in created Spaces are purged inside the tx first; any external blocker fails closed.
  if (reversibleSpaceEntries.length > 0) {
    for (const spaceEntry of reversibleSpaceEntries) {
      const spaceId = resolveSpaceIdForAuditEntry(spaceEntry);
      if (!spaceId) continue;
      const existing = await deps.kernel.workspaceAuth.getSpaceById(principal.workspaceId, spaceId);
      if (!existing) continue;
      const blockers = await deps.kernel.workspaceAuth.listSpaceBlockers(
        principal.workspaceId,
        spaceId,
      );
      if (hasExternalSpaceBlockers(blockers, batchCreatedDocIds, createdSpaceIds)) {
        throw new InkadeError(
          "CONFLICT",
          `Space "${existing.name}" is not empty and cannot be deleted on rollback`,
        );
      }
    }
  }

  const contexts: BatchDocRollbackContext[] = [];
  const entityContexts: BatchEntityRollbackContext[] = [];
  const conflicts: BatchRollbackConflict[] = [];

  for (const [docId, docBatchEntries] of docEntriesById.entries()) {
    const resolved = await resolveDocRollbackContext(
      deps,
      principal,
      batchId,
      docId,
      docBatchEntries,
      allSpaces,
      force,
      purgeCreated,
      createdSpaceIds,
    );
    if (!resolved) continue;
    if (resolved.conflict) conflicts.push(resolved.conflict);
    else if (resolved.context) contexts.push(resolved.context);
  }

  for (const group of entityEntriesByKey.values()) {
    const resolved = await resolveEntityRollbackContext(
      deps,
      principal,
      batchId,
      group.target,
      group.list,
      allSpaces,
      force,
    );
    if (!resolved) continue;
    if (resolved.conflict) conflicts.push(resolved.conflict);
    else if (resolved.context) entityContexts.push(resolved.context);
  }

  if (conflicts.length > 0 && !force) {
    return { kind: "conflicts", skippedAlreadyReversedCount, conflicts };
  }

  return {
    kind: "ready",
    plan: {
      batchId,
      contexts,
      entityContexts,
      reversibleSpaceEntries,
      conflicts,
      skippedAlreadyReversedCount,
    },
  };
}
