import {
  asWorkspaceId,
  createClientDeterministicId,
  extractExcerpt,
  ID_PREFIXES,
  isPlainRecord,
  markdownToPlainText,
  sha256Hex,
  slugifyTitle,
  type DocumentId,
  type SyncMutationOp,
} from "@inkade/core";
import type {
  OutboxMutationRecord,
  OutboxTxContext,
  SyncConflictDetail,
} from "../types/index.ts";
import { extractReferencedAttachmentIds } from "./attachment-refs.ts";
import {
  buildSearchDocInputFromRecord,
  createResolutionMutationId,
} from "./engine-helpers.ts";
import type {
  EngineRuntimeContext,
  ResolveConflictDuplicateInput,
} from "./engine-types.ts";
import { blockTransitiveDependentsInTx } from "./rebase-outbox.ts";

function findPendingFollowupUpdate(
  all: readonly OutboxMutationRecord[],
  excludeMutationId: string,
  entityId: DocumentId,
): OutboxMutationRecord | undefined {
  return all.find(
    (m) =>
      m.mutationId !== excludeMutationId &&
      m.status === "pending" &&
      m.op.kind === "document.update_content" &&
      m.op.entityId === entityId,
  );
}

async function replaceConflictWithPendingMutation(
  tx: OutboxTxContext,
  all: readonly OutboxMutationRecord[],
  target: OutboxMutationRecord,
  followup: OutboxMutationRecord | undefined,
  nextOp: SyncMutationOp,
  nowIso: string,
): Promise<void> {
  if (followup) {
    await tx.deleteMutation(followup.mutationId);
  }
  const freshMutationId = createResolutionMutationId();
  await tx.deleteMutation(target.mutationId);
  await tx.putMutation({
    ...target,
    mutationId: freshMutationId,
    status: "pending",
    op: nextOp,
    retryCount: 0,
    nextRetryAt: 0,
    derivedFromMutationId: target.mutationId,
    conflictDetail: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    updatedAt: nowIso,
  });
  for (const other of all) {
    if (
      other.mutationId === target.mutationId ||
      other.mutationId === followup?.mutationId ||
      !other.dependsOn.includes(target.mutationId)
    ) {
      continue;
    }
    await tx.putMutation({
      ...other,
      dependsOn: other.dependsOn.map((dep) =>
        dep === target.mutationId ? freshMutationId : dep,
      ),
      updatedAt: nowIso,
    });
  }
}

async function applyConflictDocumentToReplicaAndSearch(
  ctx: EngineRuntimeContext,
  detail: SyncConflictDetail,
  contentMarkdown: string,
  includeExcerpt: boolean,
  nowIso: string,
): Promise<void> {
  const existing = await ctx.replicaStore.getEntity<Record<string, unknown>>(
    "document",
    detail.entityId,
  );
  const baseData = isPlainRecord(existing?.data)
    ? existing.data
    : { id: detail.entityId, kind: "article", title: "", tags: [] };
  const nextData: Record<string, unknown> = {
    ...baseData,
    contentMarkdown,
    contentText: markdownToPlainText(contentMarkdown),
    ...(includeExcerpt ? { excerpt: extractExcerpt(contentMarkdown) } : {}),
    version: detail.serverVersion,
    updatedAt: nowIso,
  };
  await ctx.replicaStore.applyEntriesMonotonic([
    {
      key: `document:${detail.entityId}`,
      entityType: "document",
      entityId: detail.entityId,
      spaceId: existing?.spaceId ?? null,
      scopeRootType: "document",
      scopeRootId: detail.entityId,
      syncSeq: existing?.syncSeq ?? 0,
      version: detail.serverVersion,
      updatedAt: nowIso,
      data: nextData,
    },
  ]);
  const searchDoc = buildSearchDocInputFromRecord(nextData);
  if (searchDoc && ctx.searchIndex) {
    await ctx.searchIndex.upsertDocuments([searchDoc]);
  }
}

export async function resolveConflictKeepLocal(
  ctx: EngineRuntimeContext,
  mutationId: string,
): Promise<void> {
  await ctx.serializeOutboxOp(async () => {
    const nowIso = ctx.nowIso();
    await ctx.outboxStore.runAtomicOutboxTx(async (tx) => {
      const all = await tx.getAllMutations();
      const target = all.find((m) => m.mutationId === mutationId);
      if (!target || target.status !== "conflict" || !target.conflictDetail) {
        throw new Error(`Conflict mutation ${mutationId} not found`);
      }
      const detail = target.conflictDetail;
      const followup = findPendingFollowupUpdate(all, target.mutationId, detail.entityId);
      const localMarkdown =
        followup && followup.op.kind === "document.update_content"
          ? (followup.op.contentMarkdown ?? detail.localContentMarkdown)
          : detail.localContentMarkdown;

      let nextOp = target.op;
      if (nextOp.kind === "document.update_content") {
        const mergedRefs =
          followup && followup.op.kind === "document.update_content"
            ? [
                ...new Set([
                  ...(nextOp.referencedAttachmentIds ?? []),
                  ...(followup.op.referencedAttachmentIds ?? []),
                ]),
              ]
            : nextOp.referencedAttachmentIds;
        nextOp = {
          kind: "document.update_content",
          entityId: nextOp.entityId,
          baseVersion: detail.serverVersion,
          contentMarkdown: localMarkdown,
          contentSha256: sha256Hex(localMarkdown),
          ...(mergedRefs && mergedRefs.length > 0 ? { referencedAttachmentIds: mergedRefs } : {}),
        };
      }

      await replaceConflictWithPendingMutation(tx, all, target, followup, nextOp, nowIso);
    });
  });
  await ctx.refreshState();
  ctx.schedulePushOrPoke();
}

export async function resolveConflictAcceptServer(
  ctx: EngineRuntimeContext,
  mutationId: string,
): Promise<void> {
  const appliedDoc = await ctx.serializeOutboxOp(async () => {
    const nowIso = ctx.nowIso();
    const res = await ctx.outboxStore.runAtomicOutboxTx(async (tx) => {
      const all = await tx.getAllMutations();
      const target = all.find((m) => m.mutationId === mutationId);
      if (!target || target.status !== "conflict" || !target.conflictDetail) {
        throw new Error(`Conflict mutation ${mutationId} not found`);
      }
      const detailSnapshot = target.conflictDetail;
      await tx.deleteMutation(mutationId);
      const followup = findPendingFollowupUpdate(all, mutationId, detailSnapshot.entityId);
      if (followup) {
        await tx.deleteMutation(followup.mutationId);
      }
      const removedSeeds = followup ? [target, followup] : [target];
      const removedIds = new Set(removedSeeds.map((s) => s.mutationId));
      const remainingAll = all.filter((m) => !removedIds.has(m.mutationId));
      const blockedIds = await blockTransitiveDependentsInTx(tx, remainingAll, {
        seeds: removedSeeds,
        nowIso,
        errorCode: "CONFLICT_DISCARDED_DEPENDENCY",
        errorMessage: `Blocked because upstream conflict mutation ${mutationId} was discarded in favor of server version`,
        includeInFlight: true,
      });
      return { detail: detailSnapshot, blockedIds };
    });
    return { detail: res.detail, blockedIds: res.blockedIds, nowIso };
  });

  if (appliedDoc.blockedIds.length > 0) {
    await ctx.recordDiagnostic(
      "warn",
      "push",
      `Blocked ${appliedDoc.blockedIds.length} downstream/group mutation(s) after discarding conflict ${mutationId}`,
      { blockedMutationIds: appliedDoc.blockedIds },
    );
  }

  if (appliedDoc.detail) {
    await applyConflictDocumentToReplicaAndSearch(
      ctx,
      appliedDoc.detail,
      appliedDoc.detail.serverContentMarkdown,
      false,
      appliedDoc.nowIso,
    );
  }

  await ctx.refreshState();
}

export async function resolveConflictManualMerge(
  ctx: EngineRuntimeContext,
  mutationId: string,
  mergedMarkdown: string,
): Promise<void> {
  const resolved = await ctx.serializeOutboxOp(async () => {
    const nowIso = ctx.nowIso();
    const detail = await ctx.outboxStore.runAtomicOutboxTx(async (tx) => {
      const all = await tx.getAllMutations();
      const target = all.find((m) => m.mutationId === mutationId);
      if (!target || target.status !== "conflict" || !target.conflictDetail) {
        throw new Error(`Conflict mutation ${mutationId} not found`);
      }
      const conflictDetail = target.conflictDetail;
      const followup = findPendingFollowupUpdate(all, target.mutationId, conflictDetail.entityId);

      const refs = extractReferencedAttachmentIds(mergedMarkdown);
      const nextOp: SyncMutationOp =
        target.op.kind === "document.update_content"
          ? {
              kind: "document.update_content",
              entityId: target.op.entityId,
              baseVersion: conflictDetail.serverVersion,
              contentMarkdown: mergedMarkdown,
              contentSha256: sha256Hex(mergedMarkdown),
              ...(refs.length > 0 ? { referencedAttachmentIds: refs } : {}),
            }
          : target.op;

      await replaceConflictWithPendingMutation(tx, all, target, followup, nextOp, nowIso);
      return conflictDetail;
    });
    return { detail, nowIso };
  });

  if (resolved.detail) {
    await applyConflictDocumentToReplicaAndSearch(
      ctx,
      resolved.detail,
      mergedMarkdown,
      true,
      resolved.nowIso,
    );
  }

  await ctx.refreshState();
  ctx.schedulePushOrPoke();
}

export async function resolveConflictDuplicateAsNew(
  ctx: EngineRuntimeContext,
  mutationId: string,
  input: ResolveConflictDuplicateInput,
): Promise<OutboxMutationRecord> {
  const conflict = await ctx.outboxStore.getMutation(mutationId);
  if (!conflict || conflict.status !== "conflict" || !conflict.conflictDetail) {
    throw new Error(`Conflict mutation ${mutationId} not found`);
  }

  const originalId = conflict.conflictDetail.entityId;
  const allBefore = await ctx.outboxStore.listMutations();
  const followup = findPendingFollowupUpdate(allBefore, mutationId, originalId);
  const localContent =
    followup && followup.op.kind === "document.update_content"
      ? (followup.op.contentMarkdown ?? conflict.conflictDetail.localContentMarkdown)
      : conflict.conflictDetail.localContentMarkdown;

  const existingOriginal = await ctx.replicaStore.getEntity<Record<string, unknown>>(
    "document",
    originalId,
  );
  const originalData = isPlainRecord(existingOriginal?.data) ? existingOriginal.data : null;
  const workspaceId =
    originalData && typeof originalData.workspaceId === "string"
      ? asWorkspaceId(originalData.workspaceId)
      : asWorkspaceId("ws_local");

  await resolveConflictAcceptServer(ctx, mutationId);

  const newDocId = createClientDeterministicId(ID_PREFIXES.document);
  const referencedAttachmentIds = extractReferencedAttachmentIds(localContent);
  const nowIso = ctx.nowIso();
  const record = await ctx.enqueueMutation({
    kind: "document.create",
    entityId: newDocId,
    ...(referencedAttachmentIds.length > 0 ? { referencedAttachmentIds } : {}),
    input: {
      spaceId: input.spaceId,
      kind: input.kind,
      title: input.title,
      contentMarkdown: localContent,
      sourceMeta: {
        duplicateOf: originalId,
      },
    },
  });

  const optimisticDoc: Record<string, unknown> = {
    id: newDocId,
    workspaceId,
    spaceId: input.spaceId,
    kind: input.kind,
    title: input.title,
    slug: slugifyTitle(input.title) || newDocId,
    dailyDate: null,
    contentMarkdown: localContent,
    contentText: markdownToPlainText(localContent),
    excerpt: extractExcerpt(localContent),
    tags: [],
    sourceMeta: {
      duplicateOf: originalId,
    },
    properties: null,
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  await ctx.replicaStore.applyEntriesMonotonic([
    {
      key: `document:${newDocId}`,
      entityType: "document",
      entityId: newDocId,
      spaceId: input.spaceId,
      scopeRootType: "document",
      scopeRootId: newDocId,
      syncSeq: 0,
      version: 1,
      updatedAt: nowIso,
      data: optimisticDoc,
    },
  ]);
  const searchDoc = buildSearchDocInputFromRecord(optimisticDoc);
  if (searchDoc && ctx.searchIndex) {
    await ctx.searchIndex.upsertDocuments([searchDoc]);
  }
  return record;
}
