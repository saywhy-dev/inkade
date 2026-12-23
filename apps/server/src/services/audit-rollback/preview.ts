import {
  asDocumentId,
  BATCH_ROLLBACK_COMPENSATION_MODES,
  BATCH_ROLLBACK_IRREVERSIBLE_REASONS,
  BATCH_ROLLBACK_OPERATION_TYPES,
  BATCH_ROLLBACK_PREVIEW_BUCKETS,
  CORE_ENTITY_TYPES,
  INKADE_ERROR_CODES,
  InkadeError,
  type AuditBatchId,
  type AuditLogRecord,
  type BatchRollbackIrreversibleReason,
  type BatchRollbackOperationType,
  type BatchRollbackPreviewItem,
  type BatchRollbackPreviewResult,
  type DocumentId,
  type EntityRef,
  type Space,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import {
  getAllWorkspaceSpaces,
  hasScopeAccess,
  hasUnrestrictedEntityReadScope,
} from "../scope-guard.ts";
import {
  isCreatedEntityAction,
  isReversibleEntityRollbackEntry,
  isReversibleSpaceCreationEntry,
  resolveAuditEntryTarget,
  type AuditRollbackServiceDeps,
} from "./contracts.ts";
import {
  hasHistoricalAuditEntrySpaceAccess,
  inspectAndAuthorizeEntityUndo,
} from "./entity-inspect.ts";
import { computeTargetEntityCascade } from "./ledger.ts";
import { resolveSpaceIdForAuditEntry } from "./space-entries.ts";

function classifyOperationType(action: string): BatchRollbackOperationType {
  const normalized = action.trim().toLowerCase();
  if (isCreatedEntityAction(normalized) || normalized.endsWith(".create") || normalized.includes("create_")) {
    return BATCH_ROLLBACK_OPERATION_TYPES.byKey.Create;
  }
  if (normalized.includes("trash") || normalized.includes("soft_delete") || normalized.includes("archive")) {
    return BATCH_ROLLBACK_OPERATION_TYPES.byKey.SoftDelete;
  }
  if (normalized.includes("move") || normalized.includes("reschedule") || normalized.includes("reorder")) {
    return BATCH_ROLLBACK_OPERATION_TYPES.byKey.Move;
  }
  if (
    normalized.includes("update") ||
    normalized.includes("patch") ||
    normalized.includes("upsert") ||
    normalized.includes("append") ||
    normalized.includes("restore") ||
    normalized.includes("batch")
  ) {
    return BATCH_ROLLBACK_OPERATION_TYPES.byKey.Update;
  }
  return BATCH_ROLLBACK_OPERATION_TYPES.byKey.Other;
}

function buildBasePreviewItem(entry: AuditLogRecord): Omit<
  BatchRollbackPreviewItem,
  "bucket" | "compensation" | "reasonCode" | "conflictReason" | "latestHumanEditAt" | "revisionEvidenceComplete" | "target" | "targetTitle"
> {
  return {
    auditLogId: entry.id,
    objectType: entry.entityType,
    action: entry.action,
    operationType: classifyOperationType(entry.action),
    actorKind: entry.principalKind,
    actorName: entry.tokenName,
    alreadyReversed: entry.reversedByAuditId != null,
    createdAt: entry.createdAt,
  };
}

function buildIrreversibleItem(
  entry: AuditLogRecord,
  options: {
    readonly target: EntityRef | null;
    readonly targetTitle: string | null;
    readonly reasonCode: BatchRollbackIrreversibleReason;
    readonly revisionEvidenceComplete: boolean;
  },
): BatchRollbackPreviewItem {
  const isRedacted = options.reasonCode === BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.PermissionNarrowed;
  const base = buildBasePreviewItem(entry);
  return {
    ...base,
    objectType: isRedacted ? null : base.objectType,
    action: isRedacted ? "redacted" : base.action,
    actorName: isRedacted ? null : base.actorName,
    target: isRedacted ? null : options.target,
    targetTitle: isRedacted ? null : options.targetTitle,
    bucket: BATCH_ROLLBACK_PREVIEW_BUCKETS.byKey.Irreversible,
    compensation: null,
    reasonCode: options.reasonCode,
    conflictReason: null,
    latestHumanEditAt: null,
    revisionEvidenceComplete: options.revisionEvidenceComplete,
  };
}

function buildRedactedPermissionItem(entry: AuditLogRecord): BatchRollbackPreviewItem {
  return buildIrreversibleItem(entry, {
    target: null,
    targetTitle: null,
    reasonCode: BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.PermissionNarrowed,
    revisionEvidenceComplete: false,
  });
}

function hasEmptyDenyAllConstraint(principal: Principal): boolean {
  const { tagAllowlist, allowedEntityTypes, allowedTrustTiers } = principal.scope;
  if (tagAllowlist !== undefined && tagAllowlist.length === 0) return true;
  if (allowedEntityTypes !== undefined && allowedEntityTypes.length === 0) return true;
  if (allowedTrustTiers !== undefined && allowedTrustTiers.length === 0) return true;
  return false;
}

function canReadEntrySpace(
  principal: Principal,
  entry: AuditLogRecord,
  allSpaces: readonly Space[],
): boolean {
  if (hasEmptyDenyAllConstraint(principal)) {
    return false;
  }
  const { tagAllowlist, allowedTrustTiers } = principal.scope;
  // When an entity record is missing/unsupported and cannot have its tags or trustTier inspected,
  // fail closed for callers constrained by tagAllowlist or allowedTrustTiers.
  if (tagAllowlist !== undefined || allowedTrustTiers !== undefined) {
    return false;
  }
  if (entry.spaceId) {
    const spaceAllowed = hasScopeAccess(
      principal.scope,
      "read",
      { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: entry.spaceId },
      allSpaces,
    );
    if (!spaceAllowed) return false;
    if (entry.entityType && entry.entityType !== CORE_ENTITY_TYPES.byKey.Space) {
      return hasScopeAccess(
        principal.scope,
        "read",
        { entityType: entry.entityType, spaceId: entry.spaceId },
        allSpaces,
      );
    }
    return true;
  }
  return hasUnrestrictedEntityReadScope(principal);
}

function buildVersionConflictMessage(
  externalCount: number,
  expectedVersionAfter: number | null,
  currentVersion: number | null,
): string {
  if (externalCount > 0) {
    return `${externalCount} subsequent edit(s) detected after this batch`;
  }
  return `Version mismatch: expected v${expectedVersionAfter ?? "?"}, actual v${currentVersion ?? "?"}`;
}

async function previewDocumentEntry(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  batchId: AuditBatchId,
  entry: AuditLogRecord,
  docId: DocumentId,
  batchDocEntries: readonly AuditLogRecord[],
  allSpaces: readonly Space[],
): Promise<BatchRollbackPreviewItem> {
  const ordered = [...batchDocEntries].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const earliestEntry = ordered[0] ?? entry;
  const latestEntry = ordered[ordered.length - 1] ?? entry;
  const isCreatedImport = isCreatedEntityAction(earliestEntry.action) && earliestEntry.beforeRevisionId == null;
  const target: EntityRef = { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: docId };

  const rawDoc = await deps.kernel.proseTree.getDocumentById(principal.workspaceId, docId);
  if (!rawDoc) {
    if (!canReadEntrySpace(principal, earliestEntry, allSpaces)) {
      return buildRedactedPermissionItem(entry);
    }
    return buildIrreversibleItem(entry, {
      target,
      targetTitle: null,
      reasonCode: BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.EntityNotFound,
      revisionEvidenceComplete: false,
    });
  }

  const scopeTarget = {
    entityType: "document" as const,
    spaceId: rawDoc.spaceId,
    tags: rawDoc.tags,
    ...(rawDoc.trustTier !== undefined ? { trustTier: rawDoc.trustTier } : {}),
  };
  if (!hasScopeAccess(principal.scope, "read", scopeTarget, allSpaces)) {
    return buildRedactedPermissionItem(entry);
  }
  // Align with batch-plan & single-rollback: authorize every historical space the doc passed through.
  if (!hasHistoricalAuditEntrySpaceAccess(principal, ordered, rawDoc.spaceId, allSpaces)) {
    return buildRedactedPermissionItem(entry);
  }
  if (!hasScopeAccess(principal.scope, "write", scopeTarget, allSpaces)) {
    return buildRedactedPermissionItem(entry);
  }
  if (rawDoc.trashedAt !== null) {
    return buildIrreversibleItem(entry, {
      target,
      targetTitle: rawDoc.title,
      reasonCode: BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.EntityTrashed,
      revisionEvidenceComplete: isCreatedImport || Boolean(earliestEntry.beforeRevisionId),
    });
  }

  let revisionEvidenceComplete = isCreatedImport;
  if (!isCreatedImport) {
    if (!earliestEntry.beforeRevisionId) {
      return buildIrreversibleItem(entry, {
        target,
        targetTitle: rawDoc.title,
        reasonCode: BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.RevisionMissing,
        revisionEvidenceComplete: false,
      });
    }
    const targetRev = await deps.kernel.proseTree.getRevisionById(earliestEntry.beforeRevisionId);
    if (!targetRev || targetRev.documentId !== rawDoc.id) {
      return buildIrreversibleItem(entry, {
        target,
        targetTitle: rawDoc.title,
        reasonCode: BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.RevisionMissing,
        revisionEvidenceComplete: false,
      });
    }
    revisionEvidenceComplete = true;
  }

  const latestRev = await deps.kernel.proseTree.getLatestRevision(rawDoc.id);
  const cascade = await computeTargetEntityCascade(
    deps.kernel.syncAudit,
    principal.workspaceId,
    target,
    earliestEntry,
    {
      excludeBatchId: batchId,
      extraBatchEntries: ordered,
      missingMessage: `Audit entry "${earliestEntry.id}" for batch "${batchId}" was not found in entity ledger`,
    },
  );
  const externalLater = cascade.affectedEntries.filter(
    (item) => item.batchId !== batchId && item.reversedByAuditId == null,
  );
  const latestVersionAfter = latestEntry.entityVersionAfter ?? null;
  const versionMismatch = latestVersionAfter !== null && rawDoc.version !== latestVersionAfter;
  const revisionMismatch =
    latestEntry.afterRevisionId != null &&
    latestRev != null &&
    latestRev.id !== latestEntry.afterRevisionId;
  const compensation = isCreatedImport ? "move_to_trash" : "restore_revision";

  if (externalLater.length > 0 || versionMismatch || revisionMismatch) {
    return {
      ...buildBasePreviewItem(entry),
      target,
      targetTitle: rawDoc.title,
      bucket: BATCH_ROLLBACK_PREVIEW_BUCKETS.byKey.NeedsComparison,
      compensation,
      reasonCode: null,
      conflictReason: buildVersionConflictMessage(externalLater.length, latestVersionAfter, rawDoc.version),
      latestHumanEditAt: externalLater[externalLater.length - 1]?.createdAt ?? null,
      revisionEvidenceComplete,
    };
  }

  return {
    ...buildBasePreviewItem(entry),
    target,
    targetTitle: rawDoc.title,
    bucket: BATCH_ROLLBACK_PREVIEW_BUCKETS.byKey.Reversible,
    compensation,
    reasonCode: null,
    conflictReason: null,
    latestHumanEditAt: null,
    revisionEvidenceComplete,
  };
}

async function previewSpaceEntry(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  entry: AuditLogRecord,
  allSpaces: readonly Space[],
): Promise<BatchRollbackPreviewItem> {
  const spaceId = resolveSpaceIdForAuditEntry(entry);
  if (!spaceId) {
    return buildIrreversibleItem(entry, {
      target: null,
      targetTitle: null,
      reasonCode: BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.UnsupportedAction,
      revisionEvidenceComplete: false,
    });
  }
  const spaceTarget = { entityType: "space" as const, spaceId };
  if (!hasScopeAccess(principal.scope, "read", spaceTarget, allSpaces)) {
    return buildRedactedPermissionItem(entry);
  }
  const space = await deps.kernel.workspaceAuth.getSpaceById(principal.workspaceId, spaceId);
  if (!space) {
    return buildIrreversibleItem(entry, {
      target: { entityType: CORE_ENTITY_TYPES.byKey.Space, entityId: spaceId },
      targetTitle: null,
      reasonCode: BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.EntityNotFound,
      revisionEvidenceComplete: false,
    });
  }
  if (!hasScopeAccess(principal.scope, "hard_delete", spaceTarget, allSpaces)) {
    return buildRedactedPermissionItem(entry);
  }
  const isEmpty = await deps.kernel.workspaceAuth.isSpaceEmpty(principal.workspaceId, spaceId);
  if (!isEmpty) {
    return buildIrreversibleItem(entry, {
      target: { entityType: CORE_ENTITY_TYPES.byKey.Space, entityId: spaceId },
      targetTitle: space.name,
      reasonCode: BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.NonEmptySpace,
      revisionEvidenceComplete: true,
    });
  }
  return {
    ...buildBasePreviewItem(entry),
    target: { entityType: CORE_ENTITY_TYPES.byKey.Space, entityId: spaceId },
    targetTitle: space.name,
    bucket: BATCH_ROLLBACK_PREVIEW_BUCKETS.byKey.Reversible,
    compensation: BATCH_ROLLBACK_COMPENSATION_MODES.byKey.DeleteEmptySpace,
    reasonCode: null,
    conflictReason: null,
    latestHumanEditAt: null,
    revisionEvidenceComplete: true,
  };
}

async function previewEntityEntry(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  batchId: AuditBatchId,
  entry: AuditLogRecord,
  target: EntityRef,
  groupEntries: readonly AuditLogRecord[],
  allSpaces: readonly Space[],
): Promise<BatchRollbackPreviewItem> {
  try {
    const inspected = await inspectAndAuthorizeEntityUndo(deps, principal, entry, allSpaces);
    if (!hasHistoricalAuditEntrySpaceAccess(principal, groupEntries, inspected.spaceId, allSpaces)) {
      return buildRedactedPermissionItem(entry);
    }
    const ordered = [...groupEntries].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const earliestEntry = ordered[0] ?? entry;
    const latestEntry = ordered[ordered.length - 1] ?? entry;
    const cascade = await computeTargetEntityCascade(
      deps.kernel.syncAudit,
      principal.workspaceId,
      target,
      earliestEntry,
      {
        excludeBatchId: batchId,
        extraBatchEntries: ordered,
        missingMessage: `Audit entry "${earliestEntry.id}" for batch "${batchId}" was not found in entity ledger`,
      },
    );
    const externalLater = cascade.affectedEntries.filter(
      (item) => item.batchId !== batchId && item.reversedByAuditId == null,
    );
    const expectedVersionAfter = latestEntry.entityVersionAfter ?? null;
    const versionMismatch =
      inspected.currentVersion !== null &&
      expectedVersionAfter !== null &&
      inspected.currentVersion !== expectedVersionAfter;

    if (externalLater.length > 0 || versionMismatch) {
      return {
        ...buildBasePreviewItem(entry),
        target: inspected.target,
        targetTitle: inspected.title,
        bucket: BATCH_ROLLBACK_PREVIEW_BUCKETS.byKey.NeedsComparison,
        compensation: BATCH_ROLLBACK_COMPENSATION_MODES.byKey.UndoEntity,
        reasonCode: null,
        conflictReason: buildVersionConflictMessage(
          externalLater.length,
          expectedVersionAfter,
          inspected.currentVersion,
        ),
        latestHumanEditAt: externalLater[externalLater.length - 1]?.createdAt ?? null,
        revisionEvidenceComplete: true,
      };
    }

    return {
      ...buildBasePreviewItem(entry),
      target: inspected.target,
      targetTitle: inspected.title,
      bucket: BATCH_ROLLBACK_PREVIEW_BUCKETS.byKey.Reversible,
      compensation: BATCH_ROLLBACK_COMPENSATION_MODES.byKey.UndoEntity,
      reasonCode: null,
      conflictReason: null,
      latestHumanEditAt: null,
      revisionEvidenceComplete: true,
    };
  } catch (err) {
    if (err instanceof InkadeError) {
      if (
        err.code === INKADE_ERROR_CODES.byKey.Forbidden ||
        err.code === INKADE_ERROR_CODES.byKey.HardDeleteBlocked
      ) {
        return buildRedactedPermissionItem(entry);
      }
      if (err.code === INKADE_ERROR_CODES.byKey.NotFound) {
        // Only mark ENTITY_NOT_FOUND when caller actually has read access to the entry's space.
        if (canReadEntrySpace(principal, entry, allSpaces)) {
          return buildIrreversibleItem(entry, {
            target,
            targetTitle: null,
            reasonCode: BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.EntityNotFound,
            revisionEvidenceComplete: false,
          });
        }
        return buildRedactedPermissionItem(entry);
      }
      if (err.code === INKADE_ERROR_CODES.byKey.Conflict) {
        if (!canReadEntrySpace(principal, entry, allSpaces)) {
          return buildRedactedPermissionItem(entry);
        }
        return buildIrreversibleItem(entry, {
          target,
          targetTitle: null,
          reasonCode: BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.EntityTrashed,
          revisionEvidenceComplete: false,
        });
      }
    }
    if (!canReadEntrySpace(principal, entry, allSpaces)) {
      return buildRedactedPermissionItem(entry);
    }
    return buildIrreversibleItem(entry, {
      target: null,
      targetTitle: null,
      reasonCode: BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.UnsupportedAction,
      revisionEvidenceComplete: false,
    });
  }
}

async function resolveUnsupportedPreviewItem(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  entry: AuditLogRecord,
  allSpaces: readonly Space[],
): Promise<BatchRollbackPreviewItem> {
  const target = resolveAuditEntryTarget(entry);
  const isMissingDocRevision =
    entry.reversible === true &&
    entry.beforeRevisionId == null &&
    target?.entityType === CORE_ENTITY_TYPES.byKey.Document &&
    !isCreatedEntityAction(entry.action);

  if (!isMissingDocRevision || !target) {
    if (!canReadEntrySpace(principal, entry, allSpaces)) {
      return buildRedactedPermissionItem(entry);
    }
    return buildIrreversibleItem(entry, {
      target: null,
      targetTitle: null,
      reasonCode: BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.UnsupportedAction,
      revisionEvidenceComplete: false,
    });
  }

  const docId = entry.documentId ?? asDocumentId(target.entityId);
  const rawDoc = await deps.kernel.proseTree.getDocumentById(principal.workspaceId, docId);
  const canRead = rawDoc
    ? hasScopeAccess(
        principal.scope,
        "read",
        {
          entityType: CORE_ENTITY_TYPES.byKey.Document,
          spaceId: rawDoc.spaceId,
          tags: rawDoc.tags,
          ...(rawDoc.trustTier !== undefined ? { trustTier: rawDoc.trustTier } : {}),
        },
        allSpaces,
      )
    : canReadEntrySpace(principal, entry, allSpaces);

  if (!canRead) {
    return buildRedactedPermissionItem(entry);
  }
  return buildIrreversibleItem(entry, {
    target,
    targetTitle: rawDoc?.title ?? null,
    reasonCode: BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.RevisionMissing,
    revisionEvidenceComplete: false,
  });
}

function groupReversibleBatchEntries(batchEntries: readonly AuditLogRecord[]): {
  readonly docEntriesById: Map<DocumentId, AuditLogRecord[]>;
  readonly entityEntriesByKey: Map<string, AuditLogRecord[]>;
} {
  const docEntriesById = new Map<DocumentId, AuditLogRecord[]>();
  const entityEntriesByKey = new Map<string, AuditLogRecord[]>();
  for (const entry of batchEntries) {
    if (!isReversibleEntityRollbackEntry(entry) || isReversibleSpaceCreationEntry(entry)) continue;
    const target = resolveAuditEntryTarget(entry);
    if (!target) continue;
    if (target.entityType === CORE_ENTITY_TYPES.byKey.Document && !entry.undoPayload) {
      const docId = entry.documentId ?? asDocumentId(target.entityId);
      const existing = docEntriesById.get(docId);
      if (existing) existing.push(entry);
      else docEntriesById.set(docId, [entry]);
      continue;
    }
    if (!entry.undoPayload) continue;
    const key = `${target.entityType}:${target.entityId}`;
    const existing = entityEntriesByKey.get(key);
    if (existing) existing.push(entry);
    else entityEntriesByKey.set(key, [entry]);
  }
  return { docEntriesById, entityEntriesByKey };
}

export async function previewBatchRollback(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  batchId: AuditBatchId,
): Promise<BatchRollbackPreviewResult> {
  const batchEntries = await deps.kernel.syncAudit.listAuditLogsByBatch(principal.workspaceId, batchId);
  if (batchEntries.length === 0) {
    throw new InkadeError("NOT_FOUND", `Audit batch "${batchId}" not found`);
  }

  if (hasEmptyDenyAllConstraint(principal)) {
    throw new InkadeError("NOT_FOUND", `Audit batch "${batchId}" not found`);
  }
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  const isUnrestrictedReader = hasUnrestrictedEntityReadScope(principal);
  if (!isUnrestrictedReader) {
    const hasAnyReadableSpace = allSpaces.some((space) =>
      hasScopeAccess(principal.scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: space.id }, allSpaces),
    );
    if (!hasAnyReadableSpace) {
      throw new InkadeError("NOT_FOUND", `Audit batch "${batchId}" not found`);
    }
  }
  const { docEntriesById, entityEntriesByKey } = groupReversibleBatchEntries(batchEntries);

  const reversible: BatchRollbackPreviewItem[] = [];
  const needsComparison: BatchRollbackPreviewItem[] = [];
  const irreversible: BatchRollbackPreviewItem[] = [];
  let redactedCount = 0;
  let skippedAlreadyReversedCount = 0;
  let hasCreatedDocuments = false;

  const pushItem = (item: BatchRollbackPreviewItem): void => {
    if (item.reasonCode === BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.PermissionNarrowed) {
      redactedCount += 1;
    }
    if (
      item.compensation === BATCH_ROLLBACK_COMPENSATION_MODES.byKey.MoveToTrash ||
      item.compensation === BATCH_ROLLBACK_COMPENSATION_MODES.byKey.PurgeCreated
    ) {
      hasCreatedDocuments = true;
    }
    if (item.bucket === BATCH_ROLLBACK_PREVIEW_BUCKETS.byKey.Reversible) reversible.push(item);
    else if (item.bucket === BATCH_ROLLBACK_PREVIEW_BUCKETS.byKey.NeedsComparison) {
      needsComparison.push(item);
    } else {
      irreversible.push(item);
    }
  };

  for (const entry of batchEntries) {
    if (entry.reversedByAuditId != null) {
      skippedAlreadyReversedCount += 1;
      if (!canReadEntrySpace(principal, entry, allSpaces)) {
        pushItem(buildRedactedPermissionItem(entry));
        continue;
      }
      pushItem(
        buildIrreversibleItem(entry, {
          target: null,
          targetTitle: null,
          reasonCode: BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.AlreadyReversed,
          revisionEvidenceComplete: false,
        }),
      );
      continue;
    }
    if (!isReversibleEntityRollbackEntry(entry)) {
      pushItem(await resolveUnsupportedPreviewItem(deps, principal, entry, allSpaces));
      continue;
    }
    if (isReversibleSpaceCreationEntry(entry)) {
      pushItem(await previewSpaceEntry(deps, principal, entry, allSpaces));
      continue;
    }
    const target = resolveAuditEntryTarget(entry);
    if (!target) {
      if (!canReadEntrySpace(principal, entry, allSpaces)) {
        pushItem(buildRedactedPermissionItem(entry));
        continue;
      }
      pushItem(
        buildIrreversibleItem(entry, {
          target: null,
          targetTitle: null,
          reasonCode: BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.UnsupportedAction,
          revisionEvidenceComplete: false,
        }),
      );
      continue;
    }
    if (target.entityType === CORE_ENTITY_TYPES.byKey.Document && !entry.undoPayload) {
      const docId = entry.documentId ?? asDocumentId(target.entityId);
      const group = docEntriesById.get(docId) ?? [entry];
      pushItem(await previewDocumentEntry(deps, principal, batchId, entry, docId, group, allSpaces));
      continue;
    }
    if (!entry.undoPayload) {
      if (!canReadEntrySpace(principal, entry, allSpaces)) {
        pushItem(buildRedactedPermissionItem(entry));
        continue;
      }
      pushItem(
        buildIrreversibleItem(entry, {
          target: null,
          targetTitle: null,
          reasonCode: BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.UnsupportedAction,
          revisionEvidenceComplete: false,
        }),
      );
      continue;
    }
    const key = `${target.entityType}:${target.entityId}`;
    const group = entityEntriesByKey.get(key) ?? [entry];
    pushItem(await previewEntityEntry(deps, principal, batchId, entry, target, group, allSpaces));
  }

  const allItems = [...reversible, ...needsComparison, ...irreversible];
  const visibleItems = allItems.filter(
    (item) => item.reasonCode !== BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.PermissionNarrowed,
  );
  if (visibleItems.length === 0 && redactedCount > 0) {
    throw new InkadeError("NOT_FOUND", `Audit batch "${batchId}" not found`);
  }
  const blockingItem = irreversible.find(
    (item) => item.reasonCode !== BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.AlreadyReversed,
  );
  const blockingReasonCode = blockingItem?.reasonCode ?? null;
  const canExecuteBatch =
    blockingReasonCode === null && (reversible.length > 0 || needsComparison.length > 0);
  const visibleActorKinds = [...new Set(visibleItems.map((item) => item.actorKind))];
  const visibleActorNames = [
    ...new Set(visibleItems.map((item) => item.actorName).filter((n): n is string => Boolean(n))),
  ];

  return {
    batchId,
    actorKinds: visibleActorKinds,
    actorNames: visibleActorNames,
    callerPermission: principal.scope.permission,
    callerDenyHardDelete: principal.scope.denyHardDelete,
    totalEntries: batchEntries.length,
    reversible,
    needsComparison,
    irreversible,
    skippedAlreadyReversedCount,
    hasCreatedDocuments,
    createdDocumentCompensation: hasCreatedDocuments ? "move_to_trash" : null,
    redactedCount,
    canExecuteBatch,
    blockingReasonCode,
    generatedAt: new Date().toISOString(),
  };
}
