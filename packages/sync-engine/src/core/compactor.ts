import {
  createClientDeterministicId,
  ID_PREFIXES,
  isPlainRecord,
  type AttachmentId,
  type SyncMutationOp,
} from "@inkade/core";
import type { LocalOutboxStore, OutboxMutationRecord } from "../types.ts";
import { deriveMutationDependencies, derivePartitionKey } from "./partitioner.ts";
import { buildAliasMap, rewriteOpWithAliases } from "./rebase.ts";

export interface EnqueueWithCompactionInput {
  readonly clientId: string;
  readonly op: SyncMutationOp;
  readonly nowIso: string;
  readonly nowMs: number;
}

/**
 * Generates a client-unique mutation ID backed by monotonic ULID entropy.
 */
export function createDeterministicMutationId(): string {
  return `mut_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`;
}

function unionAttachmentIds(
  a: readonly AttachmentId[] | undefined,
  b: readonly AttachmentId[] | undefined,
): readonly AttachmentId[] | undefined {
  const merged = [...new Set([...(a ?? []), ...(b ?? [])])];
  return merged.length > 0 ? merged : undefined;
}

function mergePatchMetaOp(
  existing: Extract<SyncMutationOp, { kind: "document.patch_meta" }>,
  incoming: Extract<SyncMutationOp, { kind: "document.patch_meta" }>,
): Extract<SyncMutationOp, { kind: "document.patch_meta" }> {
  const p1 = existing.patch;
  const p2 = incoming.patch;

  const addSet = new Set(p1.addTags ?? []);
  const removeSet = new Set(p1.removeTags ?? []);
  for (const tag of p2.removeTags ?? []) {
    addSet.delete(tag);
    removeSet.add(tag);
  }
  for (const tag of p2.addTags ?? []) {
    removeSet.delete(tag);
    addSet.add(tag);
  }

  const nextProperties =
    p1.propertiesPatch !== undefined || p2.propertiesPatch !== undefined
      ? { ...(p1.propertiesPatch ?? {}), ...(p2.propertiesPatch ?? {}) }
      : undefined;

  const nextTriage =
    p1.triagePatch !== undefined || p2.triagePatch !== undefined
      ? { ...(p1.triagePatch ?? {}), ...(p2.triagePatch ?? {}) }
      : undefined;

  const nextTitle = p2.title ?? p1.title;
  const nextSpaceId = p2.spaceId ?? p1.spaceId;
  const nextPinned = p2.pinned ?? p1.pinned;
  const nextSyncBacklinks = p2.syncBacklinks ?? p1.syncBacklinks;

  return {
    kind: "document.patch_meta",
    entityId: existing.entityId,
    patch: {
      ...(nextTitle !== undefined ? { title: nextTitle } : {}),
      ...(nextSpaceId !== undefined ? { spaceId: nextSpaceId } : {}),
      ...(nextPinned !== undefined ? { pinned: nextPinned } : {}),
      ...(addSet.size > 0 ? { addTags: [...addSet] } : {}),
      ...(removeSet.size > 0 ? { removeTags: [...removeSet] } : {}),
      ...(nextProperties !== undefined ? { propertiesPatch: nextProperties } : {}),
      ...(nextTriage !== undefined ? { triagePatch: nextTriage } : {}),
      ...(nextSyncBacklinks !== undefined ? { syncBacklinks: nextSyncBacklinks } : {}),
    },
  };
}

function mergePlainPatchObjects(
  base: Record<string, unknown>,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined) continue;
    const prev = result[key];
    if (isPlainRecord(value) && isPlainRecord(prev)) {
      result[key] = mergePlainPatchObjects(prev, value);
    } else {
      result[key] = value;
    }
  }
  return result;
}

function mergeDependsOn(
  existingDeps: readonly string[],
  derivedDeps: readonly string[],
): readonly string[] {
  return [...new Set([...existingDeps, ...derivedDeps])];
}

/**
 * Atomically enqueues a mutation into the outbox while enforcing cross-operation compaction:
 * at most one `pending` `document.update_content` per partition across interleaved ops,
 * folding into pending `document.create`, coalescing `patch_meta` (without crossing trash/restore),
 * coalescing `preferences.patch`, and capturing `derivedFromMutationId` on `in_flight` overlap.
 */
export async function enqueueWithCompaction(
  outbox: LocalOutboxStore,
  input: EnqueueWithCompactionInput,
): Promise<OutboxMutationRecord> {
  const [aliases, allocatedSeq] = await Promise.all([
    outbox.listAliases(),
    outbox.nextClientSeq(),
  ]);
  const aliasMap = buildAliasMap(aliases);
  const rewrittenOp = rewriteOpWithAliases(input.op, aliasMap);
  const partitionKey = derivePartitionKey(rewrittenOp);

  return outbox.runAtomicOutboxTx(async (tx) => {
    const existing = (await tx.getAllMutations()).sort((a, b) => a.clientSeq - b.clientSeq);

    if (rewrittenOp.kind === "document.update_content") {
      // 1. Fold into pending document.create (including daily/tasks_inbox partitions).
      const pendingCreate = existing.find(
        (m): m is OutboxMutationRecord & {
          readonly op: Extract<SyncMutationOp, { kind: "document.create" }>;
        } =>
          m.status === "pending" &&
          m.op.kind === "document.create" &&
          m.op.entityId === rewrittenOp.entityId,
      );
      if (pendingCreate) {
        const mergedRefs = unionAttachmentIds(
          pendingCreate.op.referencedAttachmentIds,
          rewrittenOp.referencedAttachmentIds,
        );
        const nextCreateOp: Extract<SyncMutationOp, { kind: "document.create" }> = {
          kind: "document.create",
          entityId: pendingCreate.op.entityId,
          ...(pendingCreate.op.dailyDate !== undefined
            ? { dailyDate: pendingCreate.op.dailyDate }
            : {}),
          ...(pendingCreate.op.singletonKind !== undefined
            ? { singletonKind: pendingCreate.op.singletonKind }
            : {}),
          ...(mergedRefs !== undefined ? { referencedAttachmentIds: mergedRefs } : {}),
          ...(rewrittenOp.contentMarkdown === undefined &&
          rewrittenOp.contentBlobSha256 !== undefined
            ? { contentBlobSha256: rewrittenOp.contentBlobSha256 }
            : {}),
          input: {
            ...pendingCreate.op.input,
            ...(rewrittenOp.contentMarkdown !== undefined
              ? { contentMarkdown: rewrittenOp.contentMarkdown }
              : {}),
          },
        };
        const updatedCreate: OutboxMutationRecord = {
          ...pendingCreate,
          op: nextCreateOp,
          updatedAt: input.nowIso,
        };
        await tx.putMutation(updatedCreate);
        return updatedCreate;
      }

      // 2. Coalesce into existing pending document.update_content (even across interleaved patch_meta/highlight.*).
      const pendingUpdate = existing.find(
        (m): m is OutboxMutationRecord & {
          readonly op: Extract<SyncMutationOp, { kind: "document.update_content" }>;
        } =>
          m.status === "pending" &&
          m.op.kind === "document.update_content" &&
          m.op.entityId === rewrittenOp.entityId,
      );
      if (pendingUpdate) {
        const mergedRefs = unionAttachmentIds(
          pendingUpdate.op.referencedAttachmentIds,
          rewrittenOp.referencedAttachmentIds,
        );
        const nextUpdateOp: Extract<SyncMutationOp, { kind: "document.update_content" }> = {
          kind: "document.update_content",
          entityId: pendingUpdate.op.entityId,
          baseVersion: pendingUpdate.op.baseVersion,
          ...(rewrittenOp.contentMarkdown !== undefined
            ? { contentMarkdown: rewrittenOp.contentMarkdown }
            : {}),
          ...(rewrittenOp.contentBlobSha256 !== undefined
            ? { contentBlobSha256: rewrittenOp.contentBlobSha256 }
            : {}),
          contentSha256: rewrittenOp.contentSha256,
          ...(mergedRefs !== undefined ? { referencedAttachmentIds: mergedRefs } : {}),
        };
        const derivedDeps = deriveMutationDependencies(nextUpdateOp, existing, {
          excludeMutationId: pendingUpdate.mutationId,
          maxClientSeq: pendingUpdate.clientSeq,
        });
        const updatedRecord: OutboxMutationRecord = {
          ...pendingUpdate,
          dependsOn: mergeDependsOn(pendingUpdate.dependsOn, derivedDeps),
          op: nextUpdateOp,
          updatedAt: input.nowIso,
        };
        await tx.putMutation(updatedRecord);
        return updatedRecord;
      }

      // 3. If an in_flight update_content (or create) exists, chain B via derivedFromMutationId.
      const inFlightUpdate = existing.find(
        (m): m is OutboxMutationRecord & {
          readonly op: Extract<SyncMutationOp, { kind: "document.update_content" }>;
        } =>
          m.status === "in_flight" &&
          m.op.kind === "document.update_content" &&
          m.op.entityId === rewrittenOp.entityId,
      );
      if (inFlightUpdate) {
        const mutationId = createDeterministicMutationId();
        const chainedOp: Extract<SyncMutationOp, { kind: "document.update_content" }> = {
          ...rewrittenOp,
          baseVersion: inFlightUpdate.op.baseVersion,
        };
        const derivedDeps = deriveMutationDependencies(chainedOp, existing);
        const newRecord: OutboxMutationRecord = {
          mutationId,
          clientId: input.clientId,
          clientSeq: allocatedSeq,
          partitionKey,
          dependsOn: mergeDependsOn([inFlightUpdate.mutationId], derivedDeps),
          op: chainedOp,
          status: "pending",
          retryCount: 0,
          nextRetryAt: 0,
          createdAt: input.nowIso,
          updatedAt: input.nowIso,
          derivedFromMutationId: inFlightUpdate.mutationId,
        };
        await tx.putMutation(newRecord);
        return newRecord;
      }

      const inFlightCreate = existing.find(
        (m) =>
          m.status === "in_flight" &&
          m.op.kind === "document.create" &&
          m.op.entityId === rewrittenOp.entityId,
      );
      if (inFlightCreate) {
        const mutationId = createDeterministicMutationId();
        const derivedDeps = deriveMutationDependencies(rewrittenOp, existing);
        const newRecord: OutboxMutationRecord = {
          mutationId,
          clientId: input.clientId,
          clientSeq: allocatedSeq,
          partitionKey,
          dependsOn: mergeDependsOn([inFlightCreate.mutationId], derivedDeps),
          op: rewrittenOp,
          status: "pending",
          retryCount: 0,
          nextRetryAt: 0,
          createdAt: input.nowIso,
          updatedAt: input.nowIso,
          derivedFromMutationId: inFlightCreate.mutationId,
        };
        await tx.putMutation(newRecord);
        return newRecord;
      }
    }

    if (rewrittenOp.kind === "document.patch_meta") {
      const sameDocMutations = existing.filter(
        (m) => m.partitionKey === partitionKey && "entityId" in m.op && m.op.entityId === rewrittenOp.entityId,
      );
      let lastPendingPatch:
        | (OutboxMutationRecord & {
            readonly op: Extract<SyncMutationOp, { kind: "document.patch_meta" }>;
          })
        | undefined;
      for (let i = sameDocMutations.length - 1; i >= 0; i -= 1) {
        const candidate = sameDocMutations[i];
        if (
          candidate &&
          candidate.status === "pending" &&
          candidate.op.kind === "document.patch_meta"
        ) {
          lastPendingPatch = candidate as OutboxMutationRecord & {
            readonly op: Extract<SyncMutationOp, { kind: "document.patch_meta" }>;
          };
          break;
        }
      }

      if (lastPendingPatch) {
        const hasInterveningLifecycle = sameDocMutations.some(
          (m) =>
            m.clientSeq > lastPendingPatch.clientSeq &&
            (m.op.kind === "document.trash" || m.op.kind === "document.restore"),
        );
        if (!hasInterveningLifecycle) {
          const mergedOp = mergePatchMetaOp(lastPendingPatch.op, rewrittenOp);
          const derivedDeps = deriveMutationDependencies(mergedOp, existing, {
            excludeMutationId: lastPendingPatch.mutationId,
            maxClientSeq: lastPendingPatch.clientSeq,
          });
          const updatedRecord: OutboxMutationRecord = {
            ...lastPendingPatch,
            dependsOn: mergeDependsOn(lastPendingPatch.dependsOn, derivedDeps),
            op: mergedOp,
            updatedAt: input.nowIso,
          };
          await tx.putMutation(updatedRecord);
          return updatedRecord;
        }
      }
    }

    if (rewrittenOp.kind === "preferences.patch") {
      const pendingPref = existing.find(
        (m): m is OutboxMutationRecord & {
          readonly op: Extract<SyncMutationOp, { kind: "preferences.patch" }>;
        } =>
          m.status === "pending" &&
          m.op.kind === "preferences.patch" &&
          m.op.entityId === rewrittenOp.entityId,
      );
      if (pendingPref) {
        const mergedPatch = mergePlainPatchObjects(
          pendingPref.op.patch,
          rewrittenOp.patch,
        );
        const updatedRecord: OutboxMutationRecord = {
          ...pendingPref,
          op: {
            kind: "preferences.patch",
            entityId: pendingPref.op.entityId,
            patch: mergedPatch,
          },
          updatedAt: input.nowIso,
        };
        await tx.putMutation(updatedRecord);
        return updatedRecord;
      }
    }

    const mutationId = createDeterministicMutationId();
    const dependsOn = deriveMutationDependencies(rewrittenOp, existing);
    const record: OutboxMutationRecord = {
      mutationId,
      clientId: input.clientId,
      clientSeq: allocatedSeq,
      partitionKey,
      dependsOn,
      op: rewrittenOp,
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: input.nowIso,
      updatedAt: input.nowIso,
    };
    await tx.putMutation(record);
    return record;
  });
}
