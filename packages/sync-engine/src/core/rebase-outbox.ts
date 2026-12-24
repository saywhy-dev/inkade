import type {
  OpenEntityType,
  SyncMutationOp,
  SyncPushMutationResult,
} from "@inkade/core";
import {
  CORE_ENTITY_TYPES,
  isPermanentSyncRejectionCode,
  isPlainRecord,
  sha256Hex,
  SYNC_OP_NAMES,
  SYNC_PUSH_ERROR_CODES,
} from "@inkade/core/pure";
import type { OutboxMutationRecord, OutboxTxContext } from "../types/index.ts";
import { inferSyncEntityTypeFromOp, rewriteOpWithAliases } from "./alias-rewriter.ts";
import { canCoalesceProsePatch } from "./compactor.ts";
import { derivePartitionKey } from "./partitioner.ts";

export interface RedirectAliasOutcome {
  readonly entityType: OpenEntityType;
  readonly oldId: string;
  readonly canonicalId: string;
}

function resolveNextBaseContentSha256(
  settledOp: SyncMutationOp,
  result: SyncPushMutationResult,
): string | undefined {
  if (isPlainRecord(result.entity)) {
    if (typeof result.entity.contentSha256 === "string" && result.entity.contentSha256.length > 0) {
      return result.entity.contentSha256;
    }
    if (typeof result.entity.contentMarkdown === "string") {
      return sha256Hex(result.entity.contentMarkdown);
    }
  }
  if (settledOp.op === SYNC_OP_NAMES.byKey.ProsePatch) {
    if (typeof settledOp.contentSha256 === "string" && settledOp.contentSha256.length > 0) {
      return settledOp.contentSha256;
    }
    if (settledOp.contentMarkdown !== undefined) {
      return sha256Hex(settledOp.contentMarkdown);
    }
    return settledOp.contentBlobSha256;
  }
  if (settledOp.op === SYNC_OP_NAMES.byKey.ObjectUpsert && settledOp.entityType === CORE_ENTITY_TYPES.byKey.Document) {
    if (settledOp.payload.contentMarkdown !== undefined) {
      return sha256Hex(settledOp.payload.contentMarkdown);
    }
    return settledOp.payload.contentBlobSha256;
  }
  return undefined;
}

export function getDocumentMutationTargetId(op: SyncMutationOp): string | null {
  if (op.op === SYNC_OP_NAMES.byKey.ProsePatch) return op.documentId;
  if (
    op.op === SYNC_OP_NAMES.byKey.OutlineBatch ||
    ((op.op === SYNC_OP_NAMES.byKey.ObjectPatch ||
      op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle ||
      op.op === SYNC_OP_NAMES.byKey.ObjectUpsert) &&
      op.entityType === CORE_ENTITY_TYPES.byKey.Document)
  ) {
    return op.entityId;
  }
  return null;
}

export function shouldRebaseDocumentPatchVersion(
  upstream: OutboxMutationRecord,
  pending: OutboxMutationRecord,
  pendingExpectedVersion: number,
  newVersion: number,
): boolean {
  if (pendingExpectedVersion === newVersion - 1) return true;
  if (
    pending.derivedFromMutationId === upstream.mutationId &&
    upstream.op.op === SYNC_OP_NAMES.byKey.ObjectPatch &&
    upstream.op.entityType === CORE_ENTITY_TYPES.byKey.Document &&
    upstream.op.expectedVersion !== undefined &&
    pendingExpectedVersion === upstream.op.expectedVersion
  ) {
    return true;
  }
  return false;
}

function shouldRebaseNonDocExpectedVersion(
  upstream: OutboxMutationRecord,
  pending: OutboxMutationRecord,
  isDerivedFromSettled: boolean,
  newVersion: number,
): boolean {
  const op = pending.op;
  const isNonDocPatch = op.op === SYNC_OP_NAMES.byKey.ObjectPatch && op.entityType !== CORE_ENTITY_TYPES.byKey.Document;
  const isLockedLifecycle = op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle && op.expectedVersion !== undefined;
  if (!isNonDocPatch && !isLockedLifecycle) return false;
  if (isDerivedFromSettled) return true;
  if (
    upstream.op.op !== SYNC_OP_NAMES.byKey.ObjectPatch &&
    upstream.op.op !== SYNC_OP_NAMES.byKey.ObjectUpsert &&
    upstream.op.op !== SYNC_OP_NAMES.byKey.ObjectLifecycle
  ) {
    return false;
  }
  return (
    upstream.op.entityType === op.entityType &&
    upstream.op.entityId === op.entityId &&
    pending.clientSeq > upstream.clientSeq &&
    op.expectedVersion === newVersion - 1
  );
}

function rebasePendingOpOnApplied(
  mutation: OutboxMutationRecord,
  pending: OutboxMutationRecord,
  isDerivedFromSettled: boolean,
  settledDocId: string | null,
  newVersion: number,
  nextBaseSha: string | undefined,
): SyncMutationOp | null {
  const op = pending.op;
  if (isDerivedFromSettled && op.op === SYNC_OP_NAMES.byKey.ProsePatch) {
    return {
      ...op,
      baseVersion: newVersion,
      baseContentSha256: nextBaseSha ?? op.baseContentSha256,
    };
  }
  if (shouldRebaseNonDocExpectedVersion(mutation, pending, isDerivedFromSettled, newVersion)) {
    return { ...op, expectedVersion: newVersion } as SyncMutationOp;
  }
  const isFollowUpDocPatch =
    settledDocId !== null &&
    op.op === SYNC_OP_NAMES.byKey.ObjectPatch &&
    op.entityType === CORE_ENTITY_TYPES.byKey.Document &&
    op.entityId === settledDocId &&
    op.expectedVersion !== undefined &&
    (isDerivedFromSettled || pending.clientSeq > mutation.clientSeq);
  if (
    isFollowUpDocPatch &&
    op.op === SYNC_OP_NAMES.byKey.ObjectPatch &&
    op.expectedVersion !== undefined &&
    shouldRebaseDocumentPatchVersion(mutation, pending, op.expectedVersion, newVersion)
  ) {
    return { ...op, expectedVersion: newVersion };
  }
  return null;
}

export async function settleAppliedInTx(
  tx: OutboxTxContext,
  all: readonly OutboxMutationRecord[],
  mutation: OutboxMutationRecord,
  result: SyncPushMutationResult,
  nowIso: string,
): Promise<void> {
  await tx.deleteMutation(mutation.mutationId);
  const nextBaseSha = resolveNextBaseContentSha256(mutation.op, result);
  const settledDocId = getDocumentMutationTargetId(mutation.op);
  for (const m of all) {
    if (m.mutationId === mutation.mutationId) continue;
    let changed = false;
    let nextDependsOn = m.dependsOn;
    if (m.dependsOn.includes(mutation.mutationId)) {
      nextDependsOn = m.dependsOn.filter((id) => id !== mutation.mutationId);
      changed = true;
    }
    let nextOp = m.op;
    let nextDerived = m.derivedFromMutationId;
    const isDerivedFromSettled = m.derivedFromMutationId === mutation.mutationId;

    if (m.status === "pending" && isDerivedFromSettled) {
      nextDerived = null;
      changed = true;
    }

    if (m.status === "pending" && result.newVersion !== undefined) {
      const rebasedOp = rebasePendingOpOnApplied(
        mutation,
        m,
        isDerivedFromSettled,
        settledDocId,
        result.newVersion,
        nextBaseSha,
      );
      if (rebasedOp !== null) {
        nextOp = rebasedOp;
        changed = true;
      }
    }
    if (changed) {
      await tx.putMutation({
        ...m,
        dependsOn: nextDependsOn,
        derivedFromMutationId: nextDerived,
        op: nextOp,
        updatedAt: nowIso,
      });
    }
  }
}

type ProsePatchOpRecord = OutboxMutationRecord & {
  readonly op: Extract<SyncMutationOp, { op: "prose.patch" }>;
};

function mergeProsePatchBodies(
  existingOp: Extract<SyncMutationOp, { op: "prose.patch" }>,
  incomingOp: Extract<SyncMutationOp, { op: "prose.patch" }>,
  mergedRefs: readonly Extract<SyncMutationOp, { op: "prose.patch" }>["referencedAttachmentIds"][number][],
): Extract<SyncMutationOp, { op: "prose.patch" }> {
  if (incomingOp.contentMarkdown !== undefined) {
    return {
      op: "prose.patch",
      documentId: existingOp.documentId,
      baseVersion: existingOp.baseVersion,
      baseContentSha256: existingOp.baseContentSha256,
      contentMarkdown: incomingOp.contentMarkdown,
      ...(incomingOp.contentSha256 !== undefined ? { contentSha256: incomingOp.contentSha256 } : {}),
      referencedAttachmentIds: [...mergedRefs],
    };
  }
  return {
    op: "prose.patch",
    documentId: existingOp.documentId,
    baseVersion: existingOp.baseVersion,
    baseContentSha256: existingOp.baseContentSha256,
    contentBlobSha256: incomingOp.contentBlobSha256 ?? "",
    ...(incomingOp.contentSha256 !== undefined ? { contentSha256: incomingOp.contentSha256 } : {}),
    referencedAttachmentIds: [...mergedRefs],
  };
}

export async function settleRedirectedInTx(
  tx: OutboxTxContext,
  all: readonly OutboxMutationRecord[],
  mutation: OutboxMutationRecord,
  result: SyncPushMutationResult,
  nowIso: string,
): Promise<RedirectAliasOutcome | undefined> {
  await tx.deleteMutation(mutation.mutationId);
  const entityType = result.entityType ?? inferSyncEntityTypeFromOp(mutation.op);
  const oldId = mutation.op.op === SYNC_OP_NAMES.byKey.ProsePatch ? mutation.op.documentId : mutation.op.entityId;
  const canonicalId = result.canonicalEntityId;

  if (!canonicalId || canonicalId === oldId) {
    for (const m of all) {
      if (m.mutationId === mutation.mutationId) continue;
      if (
        m.dependsOn.includes(mutation.mutationId) ||
        m.derivedFromMutationId === mutation.mutationId
      ) {
        await tx.putMutation({
          ...m,
          dependsOn: m.dependsOn.filter((id) => id !== mutation.mutationId),
          derivedFromMutationId:
            m.derivedFromMutationId === mutation.mutationId ? null : m.derivedFromMutationId,
          updatedAt: nowIso,
        });
      }
    }
    return undefined;
  }

  await tx.putAlias(entityType, oldId, canonicalId);
  const aliasMap = new Map<string, string>([[oldId, canonicalId]]);

  let existingPendingUpdateInCanonical = all.find(
    (m): m is ProsePatchOpRecord =>
      m.mutationId !== mutation.mutationId &&
      m.status === "pending" &&
      m.op.op === SYNC_OP_NAMES.byKey.ProsePatch &&
      m.op.documentId === canonicalId,
  );

  for (const m of all) {
    if (m.mutationId === mutation.mutationId) continue;
    const rewrittenOp = rewriteOpWithAliases(m.op, aliasMap);
    const nextPartitionKey = derivePartitionKey(rewrittenOp);
    const nextDependsOn = m.dependsOn.filter((id) => id !== mutation.mutationId);
    const nextDerived =
      m.derivedFromMutationId === mutation.mutationId ? null : m.derivedFromMutationId;

    if (
      existingPendingUpdateInCanonical &&
      m.mutationId !== existingPendingUpdateInCanonical.mutationId &&
      m.status === "pending" &&
      rewrittenOp.op === SYNC_OP_NAMES.byKey.ProsePatch &&
      rewrittenOp.documentId === canonicalId &&
      canCoalesceProsePatch(existingPendingUpdateInCanonical, {
        clientId: m.clientId,
        op: rewrittenOp,
      })
    ) {
      const mergedRefs = [
        ...new Set([
          ...existingPendingUpdateInCanonical.op.referencedAttachmentIds,
          ...rewrittenOp.referencedAttachmentIds,
        ]),
      ];
      const mergedTarget: ProsePatchOpRecord = {
        ...existingPendingUpdateInCanonical,
        op: mergeProsePatchBodies(existingPendingUpdateInCanonical.op, rewrittenOp, mergedRefs),
        updatedAt: nowIso,
      };
      existingPendingUpdateInCanonical = mergedTarget;
      await tx.putMutation(mergedTarget);
      await tx.deleteMutation(m.mutationId);
      continue;
    }

    const nonCoalescablePendingDeps =
      existingPendingUpdateInCanonical &&
      m.mutationId !== existingPendingUpdateInCanonical.mutationId &&
      m.status === "pending" &&
      rewrittenOp.op === SYNC_OP_NAMES.byKey.ProsePatch &&
      rewrittenOp.documentId === canonicalId
        ? [...new Set([...nextDependsOn, existingPendingUpdateInCanonical.mutationId])]
        : nextDependsOn;

    await tx.putMutation({
      ...m,
      partitionKey: nextPartitionKey,
      dependsOn: nonCoalescablePendingDeps,
      derivedFromMutationId: nextDerived,
      op: rewrittenOp,
      updatedAt: nowIso,
    });
  }

  return { entityType, oldId, canonicalId };
}

/**
 * A field-scoped task `object.patch` carries an optimistic-lock token copied from the local replica
 * snapshot. That snapshot can legitimately lag the server: a previous session may have pushed the
 * same task and died before acknowledging (or before the pull landed), leaving the replica one
 * version behind. Dead-lettering on `VERSION_CONFLICT` would then leave the local-first UI showing
 * the edit forever while the server never applied it. Dropping the stale token and re-queueing the
 * same field patch lets the LWW field patch land; the rebased op carries no token so it cannot hit
 * this path twice.
 */
function stripNestedExpectedVersion<T extends object>(
  patch: T,
): { readonly next: T; readonly stripped: boolean } {
  if (!("expectedVersion" in patch) || patch.expectedVersion === undefined) {
    return { next: patch, stripped: false };
  }
  const { expectedVersion: _omit, ...rest } = patch;
  void _omit;
  return { next: rest as T, stripped: true };
}

function stripExpectedVersionFromLwwPatch(
  op: Extract<SyncMutationOp, { readonly op: "object.patch" }>,
): SyncMutationOp | null {
  if (op.entityType === CORE_ENTITY_TYPES.byKey.Document) return null;
  const hasTopLevel = op.expectedVersion !== undefined;
  if (op.entityType === CORE_ENTITY_TYPES.byKey.Task) {
    const nested = stripNestedExpectedVersion(op.patch);
    if (!hasTopLevel && !nested.stripped) return null;
    return { op: "object.patch", entityType: "task", entityId: op.entityId, patch: nested.next };
  }
  if (op.entityType === CORE_ENTITY_TYPES.byKey.Project) {
    const nested = stripNestedExpectedVersion(op.patch);
    if (!hasTopLevel && !nested.stripped) return null;
    return { op: "object.patch", entityType: "project", entityId: op.entityId, patch: nested.next };
  }
  if (op.entityType === CORE_ENTITY_TYPES.byKey.ObjectType) {
    const nested = stripNestedExpectedVersion(op.patch);
    if (!hasTopLevel && !nested.stripped) return null;
    return {
      op: "object.patch",
      entityType: "object_type",
      entityId: op.entityId,
      patch: nested.next,
    };
  }
  if (op.entityType === CORE_ENTITY_TYPES.byKey.UserPreferences) {
    const nested = stripNestedExpectedVersion(op.patch);
    if (!hasTopLevel && !nested.stripped) return null;
    return {
      op: "object.patch",
      entityType: "user_preferences",
      entityId: op.entityId,
      patch: nested.next,
    };
  }
  const nested = stripNestedExpectedVersion(op.patch);
  if (!hasTopLevel && !nested.stripped) return null;
  return { op: "object.patch", entityType: op.entityType, entityId: op.entityId, patch: nested.next };
}

async function tryRebaseStaleLwwPatchInTx(
  tx: OutboxTxContext,
  mutation: OutboxMutationRecord,
  errorCode: string,
  nowIso: string,
): Promise<boolean> {
  if (errorCode !== SYNC_PUSH_ERROR_CODES.byKey.VersionConflict || mutation.op.op !== SYNC_OP_NAMES.byKey.ObjectPatch) {
    return false;
  }
  const rebasedOp = stripExpectedVersionFromLwwPatch(mutation.op);
  if (!rebasedOp) {
    return false;
  }
  await tx.putMutation({
    mutationId: mutation.mutationId,
    clientId: mutation.clientId,
    clientSeq: mutation.clientSeq,
    partitionKey: mutation.partitionKey,
    groupId: mutation.groupId ?? null,
    dependsOn: mutation.dependsOn,
    op: rebasedOp,
    status: "pending",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: mutation.createdAt,
    updatedAt: nowIso,
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    conflictDetail: null,
  });
  return true;
}

export interface BlockTransitiveDependentsOptions {
  readonly seeds: readonly OutboxMutationRecord[];
  readonly nowIso: string;
  readonly errorCode: string;
  readonly errorMessage: string;
  readonly includeInFlight?: boolean | undefined;
}

/**
 * Computes transitive dependency + atomic-group closure from failed/dropped seed mutations
 * and pauses all reachable downstream/sibling outbox entries as `blocked_by_dependency`.
 */
export async function blockTransitiveDependentsInTx(
  tx: OutboxTxContext,
  all: readonly OutboxMutationRecord[],
  options: BlockTransitiveDependentsOptions,
): Promise<string[]> {
  if (options.seeds.length === 0) return [];
  const seedIds = new Set(options.seeds.map((s) => s.mutationId));
  const blockedIds = new Set<string>(seedIds);
  const blockedGroupIds = new Set<string>();
  for (const seed of options.seeds) {
    if (seed.groupId) {
      blockedGroupIds.add(seed.groupId);
    }
  }

  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const m of all) {
      if (blockedIds.has(m.mutationId)) continue;
      const inBlockedGroup = Boolean(m.groupId && blockedGroupIds.has(m.groupId));
      const dependsOnBlocked =
        inBlockedGroup ||
        m.dependsOn.some((depId) => blockedIds.has(depId)) ||
        (m.derivedFromMutationId !== undefined &&
          m.derivedFromMutationId !== null &&
          blockedIds.has(m.derivedFromMutationId));
      if (dependsOnBlocked) {
        blockedIds.add(m.mutationId);
        if (m.groupId) blockedGroupIds.add(m.groupId);
        expanded = true;
      }
    }
  }
  for (const id of seedIds) {
    blockedIds.delete(id);
  }

  for (const m of all) {
    if (!blockedIds.has(m.mutationId)) continue;
    const isBlockable =
      m.status === "pending" ||
      m.status === "blocked_by_dependency" ||
      (options.includeInFlight === true && m.status === "in_flight");
    if (!isBlockable) continue;

    await tx.putMutation({
      ...m,
      status: "blocked_by_dependency",
      lastErrorCode: options.errorCode,
      lastErrorMessage: options.errorMessage,
      updatedAt: options.nowIso,
    });
  }

  return [...blockedIds];
}

export interface SettleRejectedResult {
  readonly blockedMutationIds: string[];
  readonly rebased: boolean;
}

export async function settleRejectedInTx(
  tx: OutboxTxContext,
  all: readonly OutboxMutationRecord[],
  mutation: OutboxMutationRecord,
  result: SyncPushMutationResult,
  nowIso: string,
): Promise<SettleRejectedResult> {
  const errorCode = result.errorCode ?? "INTERNAL_ERROR";
  const errorMessage = result.errorMessage ?? "Sync mutation rejected by server";
  if (await tryRebaseStaleLwwPatchInTx(tx, mutation, errorCode, nowIso)) {
    return { blockedMutationIds: [], rebased: true };
  }
  const retryable = !isPermanentSyncRejectionCode(errorCode);

  await tx.deleteMutation(mutation.mutationId);
  await tx.putDeadLetter({
    mutationId: mutation.mutationId,
    clientId: mutation.clientId,
    clientSeq: mutation.clientSeq,
    partitionKey: mutation.partitionKey,
    ...(mutation.groupId !== undefined ? { groupId: mutation.groupId } : {}),
    dependsOn: mutation.dependsOn,
    ...(mutation.derivedFromMutationId !== undefined
      ? { derivedFromMutationId: mutation.derivedFromMutationId }
      : {}),
    op: mutation.op,
    errorCode,
    errorMessage,
    failedAt: nowIso,
    retryable,
  });

  const blockedMutationIds = await blockTransitiveDependentsInTx(tx, all, {
    seeds: [mutation],
    nowIso,
    errorCode: "DEPENDENCY_DEAD_LETTERED",
    errorMessage: `Blocked by dead-lettered dependency ${mutation.mutationId}`,
  });
  return { blockedMutationIds, rebased: false };
}
