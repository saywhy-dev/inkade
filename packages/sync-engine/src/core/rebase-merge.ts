import {
  mergeMarkdownSafely,
  type SyncMutationOp,
  type SyncPushMutationResult,
} from "@inkade/core";
import {
  asDocumentId,
  CORE_ENTITY_TYPES,
  createClientDeterministicId,
  ID_PREFIXES,
  isPlainRecord,
  MARKDOWN_MERGE3_STATUSES,
  sha256Hex,
  SYNC_OP_NAMES,
} from "@inkade/core/pure";
import type {
  ActiveEditorRebaseEvent,
  AutoMergeReviewRecord,
  OutboxMutationRecord,
  OutboxTxContext,
} from "../types/index.ts";
import {
  getDocumentMutationTargetId,
  shouldRebaseDocumentPatchVersion,
} from "./rebase-outbox.ts";

type ProsePatchVariant = Extract<SyncMutationOp, { op: "prose.patch" }>;

function createAutoMergeReviewId(): string {
  return `mrev_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`;
}

function buildUpdateOpWithContent(
  baseOp: ProsePatchVariant,
  contentMarkdown: string,
  baseVersion: number,
  baseContentSha256: string,
): ProsePatchVariant {
  return {
    op: "prose.patch",
    documentId: baseOp.documentId,
    baseVersion,
    baseContentSha256,
    contentMarkdown,
    contentSha256: sha256Hex(contentMarkdown),
    referencedAttachmentIds: baseOp.referencedAttachmentIds,
  };
}

function getOpTargetId(op: SyncMutationOp): string {
  return op.op === SYNC_OP_NAMES.byKey.ProsePatch ? op.documentId : op.entityId;
}

function rebasePendingDocumentPatchAfterMerge(params: {
  readonly mutation: OutboxMutationRecord;
  readonly pending: OutboxMutationRecord;
  readonly settledDocId: string | null;
  readonly mergedVersion: number;
}): SyncMutationOp | null {
  const { mutation, pending, settledDocId, mergedVersion } = params;
  if (pending.status !== "pending" || settledDocId === null) return null;
  if (pending.op.op !== SYNC_OP_NAMES.byKey.ObjectPatch || pending.op.entityType !== CORE_ENTITY_TYPES.byKey.Document) return null;
  if (pending.op.entityId !== settledDocId || pending.op.expectedVersion === undefined) {
    return null;
  }
  const isDerived = pending.derivedFromMutationId === mutation.mutationId;
  if (!isDerived && pending.clientSeq <= mutation.clientSeq) return null;
  if (
    !shouldRebaseDocumentPatchVersion(
      mutation,
      pending,
      pending.op.expectedVersion,
      mergedVersion,
    )
  ) {
    return null;
  }
  return { ...pending.op, expectedVersion: mergedVersion };
}

export async function settleMergedInTx(
  tx: OutboxTxContext,
  all: readonly OutboxMutationRecord[],
  mutation: OutboxMutationRecord,
  result: SyncPushMutationResult,
  nowIso: string,
): Promise<ActiveEditorRebaseEvent> {
  await tx.deleteMutation(mutation.mutationId);
  const entityRecord = isPlainRecord(result.entity) ? result.entity : null;
  const mergedContentMarkdown =
    typeof entityRecord?.contentMarkdown === "string" ? entityRecord.contentMarkdown : "";
  const baseContentSnapshot = mutation.sentContentSnapshot ?? "";
  const baseVersion =
    mutation.op.op === SYNC_OP_NAMES.byKey.ProsePatch ? mutation.op.baseVersion : 1;
  const mergedVersion =
    result.newVersion ??
    (typeof entityRecord?.version === "number" ? entityRecord.version : baseVersion + 1);
  const mergedContentSha256 =
    typeof entityRecord?.contentSha256 === "string" && entityRecord.contentSha256.length > 0
      ? entityRecord.contentSha256
      : sha256Hex(mergedContentMarkdown);
  const fallbackEntityId = getOpTargetId(mutation.op);
  const rawDocId =
    result.mergeReview?.documentId ??
    result.canonicalEntityId ??
    (mutation.op.op === SYNC_OP_NAMES.byKey.ProsePatch ? mutation.op.documentId : result.entityId);
  const documentId = asDocumentId(rawDocId ?? fallbackEntityId);
  const orphanedCommentIds = result.mergeReview?.orphanedCommentIds ?? [];

  const review: AutoMergeReviewRecord = {
    id: createAutoMergeReviewId(),
    documentId,
    baseVersion,
    mergedVersion,
    baseContentMarkdown: baseContentSnapshot,
    mergedContentMarkdown,
    orphanedCommentIds,
    mergedAt: result.mergeReview?.mergedAt ?? nowIso,
    dismissed: false,
  };
  await tx.putMergeReview(review);

  const editorRebase: ActiveEditorRebaseEvent = {
    documentId,
    expectedBaseSha256: sha256Hex(baseContentSnapshot),
    mergedContentMarkdown,
    mergedVersion,
    orphanedCommentIds,
  };

  const settledDocId = getDocumentMutationTargetId(mutation.op);
  for (const m of all) {
    if (m.mutationId === mutation.mutationId) continue;
    const hadDependency = m.dependsOn.includes(mutation.mutationId);
    const nextDependsOn = hadDependency
      ? m.dependsOn.filter((id) => id !== mutation.mutationId)
      : m.dependsOn;
    const isDerivedFromSettled = m.derivedFromMutationId === mutation.mutationId;

    if (m.status === "pending" && isDerivedFromSettled && m.op.op === SYNC_OP_NAMES.byKey.ProsePatch) {
      const localB = m.op.contentMarkdown ?? "";
      const mergeRes = mergeMarkdownSafely(baseContentSnapshot, localB, mergedContentMarkdown);
      if (mergeRes.status === MARKDOWN_MERGE3_STATUSES.byKey.Merged) {
        await tx.putMutation({
          ...m,
          dependsOn: nextDependsOn,
          derivedFromMutationId: null,
          op: buildUpdateOpWithContent(
            m.op,
            mergeRes.mergedMarkdown,
            mergedVersion,
            mergedContentSha256,
          ),
          updatedAt: nowIso,
        });
      } else {
        await tx.putMutation({
          ...m,
          status: "conflict",
          dependsOn: nextDependsOn,
          derivedFromMutationId: null,
          conflictDetail: {
            entityId: m.op.documentId,
            serverVersion: mergedVersion,
            serverContentMarkdown: mergedContentMarkdown,
            localContentMarkdown: localB,
            baseVersion: m.op.baseVersion,
            reason: mergeRes.reason,
            detectedAt: nowIso,
          },
          updatedAt: nowIso,
        });
      }
      continue;
    }

    const rebasedDocPatch = rebasePendingDocumentPatchAfterMerge({
      mutation,
      pending: m,
      settledDocId,
      mergedVersion,
    });
    const nextOp = rebasedDocPatch ?? m.op;
    const changed = hadDependency || isDerivedFromSettled || rebasedDocPatch !== null;

    if (changed) {
      await tx.putMutation({
        ...m,
        dependsOn: nextDependsOn,
        derivedFromMutationId: isDerivedFromSettled ? null : m.derivedFromMutationId,
        op: nextOp,
        updatedAt: nowIso,
      });
    }
  }

  return editorRebase;
}

export async function settleConflictInTx(
  tx: OutboxTxContext,
  all: readonly OutboxMutationRecord[],
  mutation: OutboxMutationRecord,
  result: SyncPushMutationResult,
  nowIso: string,
): Promise<void> {
  const conflictInfo = result.conflict;
  const outlineConflict = mutation.op.op === SYNC_OP_NAMES.byKey.OutlineBatch ? conflictInfo?.outline : undefined;
  const targetEntityId =
    mutation.op.op === SYNC_OP_NAMES.byKey.ProsePatch
      ? mutation.op.documentId
      : asDocumentId(result.canonicalEntityId ?? mutation.op.entityId);

  const queuedFollowup =
    mutation.op.op === SYNC_OP_NAMES.byKey.ProsePatch
      ? all.find(
          (m): m is OutboxMutationRecord & { readonly op: ProsePatchVariant } =>
            m.mutationId !== mutation.mutationId &&
            m.status === "pending" &&
            m.op.op === SYNC_OP_NAMES.byKey.ProsePatch &&
            m.op.documentId === targetEntityId,
        )
      : undefined;

  let localContentMarkdown =
    outlineConflict?.localContentMarkdown ??
    conflictInfo?.localMarkdown ??
    (mutation.op.op === SYNC_OP_NAMES.byKey.ProsePatch
      ? (mutation.op.contentMarkdown ?? mutation.sentContentSnapshot ?? "")
      : (mutation.sentContentSnapshot ?? ""));

  let nextOp = mutation.op;
  if (nextOp.op === SYNC_OP_NAMES.byKey.ProsePatch) {
    localContentMarkdown = queuedFollowup?.op.contentMarkdown ?? localContentMarkdown;
    const mergedRefs = [
      ...new Set([
        ...nextOp.referencedAttachmentIds,
        ...(queuedFollowup?.op.referencedAttachmentIds ?? []),
      ]),
    ];
    nextOp = {
      op: "prose.patch",
      documentId: nextOp.documentId,
      baseVersion: nextOp.baseVersion,
      baseContentSha256: nextOp.baseContentSha256,
      contentMarkdown: localContentMarkdown,
      contentSha256:
        queuedFollowup && queuedFollowup.op.contentMarkdown !== undefined
          ? (queuedFollowup.op.contentSha256 ?? sha256Hex(localContentMarkdown))
          : sha256Hex(localContentMarkdown),
      referencedAttachmentIds: mergedRefs,
    };
  }

  if (queuedFollowup) {
    await tx.deleteMutation(queuedFollowup.mutationId);
  }

  const baseVersion =
    conflictInfo?.baseVersion ??
    (mutation.op.op === SYNC_OP_NAMES.byKey.ProsePatch
      ? mutation.op.baseVersion
      : (mutation.op.op === SYNC_OP_NAMES.byKey.ObjectPatch || mutation.op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle) &&
          mutation.op.expectedVersion !== undefined
        ? mutation.op.expectedVersion
        : 0);
  const serverVersion = conflictInfo?.serverVersion ?? baseVersion;
  const serverContentMarkdown =
    outlineConflict?.serverContentMarkdown ?? conflictInfo?.serverMarkdown ?? "";

  await tx.putMutation({
    ...mutation,
    status: "conflict",
    op: nextOp,
    conflictDetail: {
      entityId: targetEntityId,
      serverVersion,
      serverContentMarkdown,
      localContentMarkdown,
      baseVersion,
      reason: conflictInfo?.reason ?? "conflict",
      detectedAt: nowIso,
      ...(outlineConflict
        ? { nodeId: outlineConflict.nodeId, outline: outlineConflict }
        : {}),
      ...(typeof result.syncSeq === "number" ? { serverSyncSeq: result.syncSeq } : {}),
      ...(isPlainRecord(result.entity) ? { serverEntity: result.entity } : {}),
    },
    updatedAt: nowIso,
  });
}
