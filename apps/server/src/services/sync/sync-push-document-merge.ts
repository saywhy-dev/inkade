import {
  createNormalizedTextIndex,
  InkadeError,
  matchHighlightAnchorContextualWithIndex,
  mergeMarkdownSafely,
  sha256Hex,
  type DocumentRecord,
  type EntityCommentId,
  type SyncMutationOp,
  type WorkspaceId,
} from "@inkade/core";
import type { EntityCommentRepo } from "@inkade/db";
import { deriveDocumentTrustTier, pickLeastTrustedTier } from "../../lib/trust.ts";
import type { Principal } from "../../types.ts";
import { isWorkspaceOwnerPrincipal } from "../scope-guard.ts";
import type { SyncOpHandledResult, SyncPushServiceDeps } from "./sync-push-entity-types.ts";
import {
  assertDocumentScopeAccess,
  assertSyncDocumentNotTrashed,
  bindReferencedAttachments,
  resolveBlobOrInlineMarkdown,
  resolveSyncActorMeta,
} from "./sync-push-document-helpers.ts";

export type DocumentUpdateContentOp = Extract<
  SyncMutationOp,
  { readonly kind: "document.update_content" }
>;

export async function reconcileOpenCommentsAfterMerge(
  entityCommentRepo: EntityCommentRepo,
  workspaceId: WorkspaceId,
  updatedDoc: DocumentRecord,
): Promise<EntityCommentId[]> {
  const comments = await entityCommentRepo.listCommentsByTarget(workspaceId, {
    entityType: "document",
    entityId: updatedDoc.id,
  });
  const openTextComments = comments.filter(
    (c) =>
      c.deletedAt === null &&
      c.status === "open" &&
      c.anchorKind === "text_quote" &&
      Boolean(c.anchor?.quote),
  );
  if (openTextComments.length === 0) {
    return [];
  }

  const textIndex = createNormalizedTextIndex(updatedDoc.contentText);
  const orphanedCommentIds: EntityCommentId[] = [];

  for (const comment of openTextComments) {
    const anchor = comment.anchor;
    if (!anchor?.quote) continue;
    const matched = matchHighlightAnchorContextualWithIndex(textIndex, {
      quote: anchor.quote,
      prefixContext: anchor.prefixContext ?? "",
      suffixContext: anchor.suffixContext ?? "",
    });
    const nextAnchorStatus = matched !== null ? "anchored" : "orphaned";
    if (anchor.anchorStatus !== nextAnchorStatus) {
      await entityCommentRepo.updateComment(workspaceId, comment.id, {
        anchor: { ...anchor, anchorStatus: nextAnchorStatus },
        expectedVersion: comment.version,
      });
    }
    if (nextAnchorStatus === "orphaned") {
      orphanedCommentIds.push(comment.id);
    }
  }

  return orphanedCommentIds;
}

export async function handleDocumentUpdateContent(
  deps: SyncPushServiceDeps,
  principal: Principal,
  op: DocumentUpdateContentOp,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const serverDoc = await deps.documentRepo.getDocumentById(workspaceId, op.entityId);
  if (!serverDoc) {
    throw new InkadeError("NOT_FOUND", `Document not found: ${op.entityId}`);
  }
  await assertDocumentScopeAccess(deps.spaceRepo, workspaceId, principal, serverDoc, "write");
  assertSyncDocumentNotTrashed(serverDoc);

  const localMarkdown = await resolveBlobOrInlineMarkdown(
    deps.blobReader,
    workspaceId,
    op.contentBlobSha256,
    op.contentMarkdown,
  );
  if (sha256Hex(localMarkdown).toLowerCase() !== op.contentSha256.toLowerCase()) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Content SHA-256 mismatch for document ${serverDoc.id}`,
    );
  }

  // Dual-engine integrity guard: outline content is authoritative in `outline_nodes`.
  if (serverDoc.kind === "outline" && localMarkdown !== serverDoc.contentMarkdown) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "Outline documents must be mutated via outline node operations",
    );
  }

  if (sha256Hex(serverDoc.contentMarkdown).toLowerCase() === op.contentSha256.toLowerCase()) {
    await bindReferencedAttachments(
      deps.attachmentRepo,
      deps.entityAttachmentRepo,
      workspaceId,
      serverDoc.spaceId,
      op.referencedAttachmentIds,
      serverDoc.id,
    );
    return {
      status: "applied",
      canonicalEntityId: serverDoc.id,
      canonicalDocumentId: serverDoc.id,
      newVersion: serverDoc.version,
      entity: serverDoc,
      mutated: false,
    };
  }

  const { actorType, actorId } = resolveSyncActorMeta(principal);
  const nextTrustTier = pickLeastTrustedTier([
    ...(serverDoc.trustTier ? [serverDoc.trustTier] : []),
    deriveDocumentTrustTier(
      {
        entityType: "document",
        kind: serverDoc.kind,
        sourceUrl: serverDoc.sourceUrl,
        sourceMeta: serverDoc.sourceMeta,
        properties: serverDoc.properties,
        lastEditedByType: actorType,
      },
      { isWorkspaceOwner: isWorkspaceOwnerPrincipal(principal) },
    ),
  ]);
  const serverLastEditedByType: "human" | "agent" =
    serverDoc.lastEditedByType === "agent" ? "agent" : "human";

  if (serverDoc.version === op.baseVersion) {
    const updated = await deps.documentRepo.updateDocument(
      workspaceId,
      serverDoc.id,
      {
        contentMarkdown: localMarkdown,
        expectedVersion: serverDoc.version,
        changeSummary: "offline_update",
        unreadAgentUpdate: principal.kind === "token" ? true : undefined,
      },
      {
        actorType,
        actorId,
        ...(nextTrustTier ? { trustTier: nextTrustTier } : {}),
      },
    );
    await bindReferencedAttachments(
      deps.attachmentRepo,
      deps.entityAttachmentRepo,
      workspaceId,
      updated.spaceId,
      op.referencedAttachmentIds,
      updated.id,
    );
    return {
      status: "applied",
      canonicalEntityId: updated.id,
      canonicalDocumentId: updated.id,
      newVersion: updated.version,
      entity: updated,
      mutated: true,
    };
  }

  const ancestor = await deps.revisionRepo.getRevision(serverDoc.id, op.baseVersion);
  if (!ancestor || serverDoc.version < op.baseVersion) {
    return {
      status: "conflict",
      canonicalEntityId: serverDoc.id,
      canonicalDocumentId: serverDoc.id,
      conflict: {
        reason: "ancestor_missing",
        baseVersion: op.baseVersion,
        serverVersion: serverDoc.version,
        ancestorMarkdown: null,
        serverMarkdown: serverDoc.contentMarkdown,
        localMarkdown,
        serverUpdatedAt: serverDoc.updatedAt,
        serverLastEditedByType,
      },
      mutated: false,
    };
  }

  const mergeRes = mergeMarkdownSafely(
    ancestor.contentMarkdown,
    localMarkdown,
    serverDoc.contentMarkdown,
  );
  if (mergeRes.status === "conflict") {
    return {
      status: "conflict",
      canonicalEntityId: serverDoc.id,
      canonicalDocumentId: serverDoc.id,
      conflict: {
        reason: mergeRes.reason,
        baseVersion: op.baseVersion,
        serverVersion: serverDoc.version,
        ancestorMarkdown: ancestor.contentMarkdown,
        serverMarkdown: serverDoc.contentMarkdown,
        localMarkdown,
        serverUpdatedAt: serverDoc.updatedAt,
        serverLastEditedByType,
      },
      mutated: false,
    };
  }

  const preMergeServerRevision = await deps.revisionRepo.getLatestRevision(serverDoc.id);
  const updated = await deps.documentRepo.updateDocument(
    workspaceId,
    serverDoc.id,
    {
      contentMarkdown: mergeRes.mergedMarkdown,
      expectedVersion: serverDoc.version,
      changeSummary: "offline_auto_merge",
      unreadAgentUpdate: principal.kind === "token" ? true : undefined,
    },
    {
      actorType,
      actorId,
      ...(nextTrustTier ? { trustTier: nextTrustTier } : {}),
    },
  );
  const mergedRevision = await deps.revisionRepo.getLatestRevision(serverDoc.id);
  await bindReferencedAttachments(
    deps.attachmentRepo,
    deps.entityAttachmentRepo,
    workspaceId,
    updated.spaceId,
    op.referencedAttachmentIds,
    updated.id,
  );
  const orphanedCommentIds = await reconcileOpenCommentsAfterMerge(
    deps.entityCommentRepo,
    workspaceId,
    updated,
  );

  return {
    status: "merged",
    canonicalEntityId: updated.id,
    canonicalDocumentId: updated.id,
    newVersion: updated.version,
    entity: updated,
    mergeReview: {
      documentId: updated.id,
      baseVersion: op.baseVersion,
      mergedVersion: updated.version,
      ...(preMergeServerRevision?.id ? { preMergeServerRevisionId: preMergeServerRevision.id } : {}),
      ...(mergedRevision?.id ? { mergedRevisionId: mergedRevision.id } : {}),
      mergedByAgentOrMultiSection:
        serverLastEditedByType === "agent" || mergeRes.autoMergedSections > 1,
      autoMergedSections: mergeRes.autoMergedSections,
      orphanedCommentIds,
      serverLastEditedByType,
      mergedAt: updated.updatedAt,
    },
    mutated: true,
  };
}
