import {
  asDocumentId,
  createClientDeterministicId,
  ID_PREFIXES,
  isPlainRecord,
  mergeMarkdownSafely,
  sha256Hex,
  type SyncMutationOp,
  type SyncPushMutationResult,
} from "@inkade/core";
import type {
  ActiveEditorRebaseEvent,
  AutoMergeReviewRecord,
  OutboxMutationRecord,
  OutboxTxContext,
} from "../types/index.ts";

function createAutoMergeReviewId(): string {
  return `mrev_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`;
}

function buildUpdateOpWithContent(
  baseOp: Extract<SyncMutationOp, { kind: "document.update_content" }>,
  contentMarkdown: string,
  baseVersion: number,
): Extract<SyncMutationOp, { kind: "document.update_content" }> {
  return {
    kind: "document.update_content",
    entityId: baseOp.entityId,
    baseVersion,
    contentMarkdown,
    contentSha256: sha256Hex(contentMarkdown),
    ...(baseOp.referencedAttachmentIds !== undefined
      ? { referencedAttachmentIds: baseOp.referencedAttachmentIds }
      : {}),
  };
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
    mutation.op.kind === "document.update_content" ? mutation.op.baseVersion : 1;
  const mergedVersion =
    result.newVersion ??
    (typeof entityRecord?.version === "number" ? entityRecord.version : baseVersion + 1);
  const rawDocId =
    result.mergeReview?.documentId ??
    result.canonicalEntityId ??
    (mutation.op.kind === "document.update_content" ? mutation.op.entityId : result.entityId);
  const documentId = asDocumentId(rawDocId ?? mutation.op.entityId);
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

  for (const m of all) {
    if (m.mutationId === mutation.mutationId) continue;
    const nextDependsOn = m.dependsOn.filter((id) => id !== mutation.mutationId);

    if (
      m.status === "pending" &&
      m.derivedFromMutationId === mutation.mutationId &&
      m.op.kind === "document.update_content"
    ) {
      const localB = m.op.contentMarkdown ?? "";
      const mergeRes = mergeMarkdownSafely(baseContentSnapshot, localB, mergedContentMarkdown);
      if (mergeRes.status === "merged") {
        await tx.putMutation({
          ...m,
          dependsOn: nextDependsOn,
          derivedFromMutationId: null,
          op: buildUpdateOpWithContent(m.op, mergeRes.mergedMarkdown, mergedVersion),
          updatedAt: nowIso,
        });
      } else {
        await tx.putMutation({
          ...m,
          status: "conflict",
          dependsOn: nextDependsOn,
          derivedFromMutationId: null,
          conflictDetail: {
            entityId: m.op.entityId,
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

    if (m.dependsOn.includes(mutation.mutationId)) {
      await tx.putMutation({
        ...m,
        dependsOn: nextDependsOn,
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
  const outlineConflict = mutation.op.kind === "outline.batch" ? conflictInfo?.outline : undefined;
  const targetEntityId =
    mutation.op.kind === "document.update_content"
      ? mutation.op.entityId
      : asDocumentId(result.canonicalEntityId ?? mutation.op.entityId);

  const queuedFollowup = all.find(
    (m): m is OutboxMutationRecord & {
      readonly op: Extract<SyncMutationOp, { kind: "document.update_content" }>;
    } =>
      m.mutationId !== mutation.mutationId &&
      m.status === "pending" &&
      m.op.kind === "document.update_content" &&
      m.op.entityId === targetEntityId,
  );

  let localContentMarkdown =
    outlineConflict?.localContentMarkdown ??
    conflictInfo?.localMarkdown ??
    (mutation.op.kind === "document.update_content"
      ? (mutation.op.contentMarkdown ?? mutation.sentContentSnapshot ?? "")
      : (mutation.sentContentSnapshot ?? ""));

  let nextOp = mutation.op;
  if (nextOp.kind === "document.update_content") {
    localContentMarkdown = queuedFollowup?.op.contentMarkdown ?? localContentMarkdown;
    const mergedRefs = queuedFollowup
      ? [
          ...new Set([
            ...(nextOp.referencedAttachmentIds ?? []),
            ...(queuedFollowup.op.referencedAttachmentIds ?? []),
          ]),
        ]
      : nextOp.referencedAttachmentIds;
    nextOp = {
      kind: "document.update_content",
      entityId: nextOp.entityId,
      baseVersion: nextOp.baseVersion,
      contentMarkdown: localContentMarkdown,
      contentSha256:
        queuedFollowup && queuedFollowup.op.contentMarkdown !== undefined
          ? queuedFollowup.op.contentSha256
          : sha256Hex(localContentMarkdown),
      ...(mergedRefs && mergedRefs.length > 0 ? { referencedAttachmentIds: mergedRefs } : {}),
    };
  }

  if (queuedFollowup) {
    await tx.deleteMutation(queuedFollowup.mutationId);
  }

  const baseVersion =
    conflictInfo?.baseVersion ??
    (mutation.op.kind === "document.update_content" ? mutation.op.baseVersion : 0);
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
    },
    updatedAt: nowIso,
  });
}
