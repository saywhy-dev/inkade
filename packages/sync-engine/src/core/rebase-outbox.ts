import type { SyncEntityType, SyncMutationOp, SyncPushMutationResult } from "@inkade/core";
import type { OutboxMutationRecord, OutboxTxContext } from "../types/index.ts";
import { inferSyncEntityTypeFromOp, rewriteOpWithAliases } from "./alias-rewriter.ts";
import { derivePartitionKey } from "./partitioner.ts";

/**
 * Server rejection codes that will never succeed on retry (bad payload, gone entity,
 * missing permission, dead session). Everything else is treated as transient.
 * Kept aligned with `ERROR_HTTP_STATUS` in `@inkade/core`.
 */
const PERMANENT_REJECTION_ERROR_CODES: ReadonlySet<string> = new Set([
  "UNAUTHORIZED",
  "SESSION_EXPIRED",
  "TOKEN_REVOKED",
  "FORBIDDEN",
  "NOT_FOUND",
  "VALIDATION_ERROR",
  "CONFLICT",
  "VERSION_CONFLICT",
  "INVALID_PARENT_CYCLE",
  "SECTION_NOT_FOUND",
  "HARD_DELETE_BLOCKED",
]);

export interface RedirectAliasOutcome {
  readonly entityType: SyncEntityType;
  readonly oldId: string;
  readonly canonicalId: string;
}

export async function settleAppliedInTx(
  tx: OutboxTxContext,
  all: readonly OutboxMutationRecord[],
  mutation: OutboxMutationRecord,
  result: SyncPushMutationResult,
  nowIso: string,
): Promise<void> {
  await tx.deleteMutation(mutation.mutationId);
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
    if (
      m.status === "pending" &&
      m.derivedFromMutationId === mutation.mutationId &&
      m.op.kind === "document.update_content" &&
      result.newVersion !== undefined
    ) {
      nextOp = {
        ...m.op,
        baseVersion: result.newVersion,
      };
      nextDerived = null;
      changed = true;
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

export async function settleRedirectedInTx(
  tx: OutboxTxContext,
  all: readonly OutboxMutationRecord[],
  mutation: OutboxMutationRecord,
  result: SyncPushMutationResult,
  nowIso: string,
): Promise<RedirectAliasOutcome | undefined> {
  await tx.deleteMutation(mutation.mutationId);
  const entityType = result.entityType ?? inferSyncEntityTypeFromOp(mutation.op);
  const oldId = mutation.op.entityId;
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
    (m): m is OutboxMutationRecord & {
      readonly op: Extract<SyncMutationOp, { kind: "document.update_content" }>;
    } =>
      m.mutationId !== mutation.mutationId &&
      m.status === "pending" &&
      m.op.kind === "document.update_content" &&
      m.op.entityId === canonicalId,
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
      rewrittenOp.kind === "document.update_content" &&
      rewrittenOp.entityId === canonicalId
    ) {
      const mergedRefs = [
        ...new Set([
          ...(existingPendingUpdateInCanonical.op.referencedAttachmentIds ?? []),
          ...(rewrittenOp.referencedAttachmentIds ?? []),
        ]),
      ];
      const mergedTarget: OutboxMutationRecord & {
        readonly op: Extract<SyncMutationOp, { kind: "document.update_content" }>;
      } = {
        ...existingPendingUpdateInCanonical,
        op: {
          ...existingPendingUpdateInCanonical.op,
          ...(rewrittenOp.contentMarkdown !== undefined
            ? { contentMarkdown: rewrittenOp.contentMarkdown }
            : {}),
          contentSha256: rewrittenOp.contentSha256,
          ...(mergedRefs.length > 0 ? { referencedAttachmentIds: mergedRefs } : {}),
        },
        updatedAt: nowIso,
      };
      existingPendingUpdateInCanonical = mergedTarget;
      await tx.putMutation(mergedTarget);
      await tx.deleteMutation(m.mutationId);
      continue;
    }

    await tx.putMutation({
      ...m,
      partitionKey: nextPartitionKey,
      dependsOn: nextDependsOn,
      derivedFromMutationId: nextDerived,
      op: rewrittenOp,
      updatedAt: nowIso,
    });
  }

  return { entityType, oldId, canonicalId };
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
  const seedGroupToMutationId = new Map<string, string>();
  for (const seed of options.seeds) {
    if (seed.groupId) {
      blockedGroupIds.add(seed.groupId);
      if (!seedGroupToMutationId.has(seed.groupId)) {
        seedGroupToMutationId.set(seed.groupId, seed.mutationId);
      }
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

    let nextDependsOn = m.dependsOn;
    const groupSeedId = m.groupId ? seedGroupToMutationId.get(m.groupId) : undefined;
    if (groupSeedId && !nextDependsOn.includes(groupSeedId)) {
      nextDependsOn = [...nextDependsOn, groupSeedId];
    }
    if (
      m.derivedFromMutationId &&
      seedIds.has(m.derivedFromMutationId) &&
      !nextDependsOn.includes(m.derivedFromMutationId)
    ) {
      nextDependsOn = [...nextDependsOn, m.derivedFromMutationId];
    }

    await tx.putMutation({
      ...m,
      dependsOn: nextDependsOn,
      status: "blocked_by_dependency",
      lastErrorCode: options.errorCode,
      lastErrorMessage: options.errorMessage,
      updatedAt: options.nowIso,
    });
  }

  return [...blockedIds];
}

export async function settleRejectedInTx(
  tx: OutboxTxContext,
  all: readonly OutboxMutationRecord[],
  mutation: OutboxMutationRecord,
  result: SyncPushMutationResult,
  nowIso: string,
): Promise<string[]> {
  const errorCode = result.errorCode ?? "INTERNAL_ERROR";
  const errorMessage = result.errorMessage ?? "Sync mutation rejected by server";
  const retryable = !PERMANENT_REJECTION_ERROR_CODES.has(errorCode);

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

  return blockTransitiveDependentsInTx(tx, all, {
    seeds: [mutation],
    nowIso,
    errorCode: "DEPENDENCY_DEAD_LETTERED",
    errorMessage: `Blocked by dead-lettered dependency ${mutation.mutationId}`,
  });
}
