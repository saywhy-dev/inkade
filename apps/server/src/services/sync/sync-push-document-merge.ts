import {
  ACTOR_TYPES,
  AUDIT_PRINCIPAL_KINDS,
  COMMENT_ANCHOR_KINDS,
  COMMENT_STATUSES,
  createNormalizedTextIndex,
  DOCUMENT_KINDS,
  ENTITY_LINK_REANCHOR_STATUSES,
  InkadeError,
  MARKDOWN_MERGE3_STATUSES,
  matchHighlightAnchorContextualWithIndex,
  mergeMarkdownSafely,
  parseDocumentOnceCached,
  sha256Hex,
  type DocumentRecord,
  type EntityCommentId,
  type HumanAgentActorType,
  type SyncMutationOp,
  type WorkspaceId,
  CORE_ENTITY_TYPES,
  SYNC_MUTATION_STATUSES,
} from "@inkade/core";
import { assertDocumentFinalStateLimits } from "@inkade/core/validators";
import type { InkadeDbKernel } from "@inkade/db";
import { deriveDocumentTrustTier, pickLeastTrustedTier } from "../../lib/trust.ts";
import type { Principal } from "../../types.ts";
import {
  assertNewInlineTagsAllowed,
  resolveEffectiveDocumentTags,
} from "../document/write-validation.ts";
import {
  assertTrustTierAllowedForWrite,
  isWorkspaceOwnerPrincipal,
} from "../scope-guard.ts";
import type { SyncOpHandledResult, SyncPushServiceDeps } from "./sync-push-entity-types.ts";
import {
  assertDocumentScopeAccess,
  assertSyncDocumentNotTrashed,
  bindReferencedAttachments,
  consumePreparedOrInlineMarkdown,
  resolveSyncActorMeta,
  type PreparedStagedBody,
} from "./sync-push-document-helpers.ts";

export type DocumentUpdateContentOp = Extract<
  SyncMutationOp,
  { readonly op: "prose.patch" }
>;

async function reconcileOpenCommentsAfterMerge(
  kernel: Pick<InkadeDbKernel, "object">,
  workspaceId: WorkspaceId,
  updatedDoc: DocumentRecord,
): Promise<EntityCommentId[]> {
  const comments = await kernel.object.listCommentsByTarget(workspaceId, {
    entityType: CORE_ENTITY_TYPES.byKey.Document,
    entityId: updatedDoc.id,
  });
  const openTextComments = comments.filter(
    (c) =>
      c.deletedAt === null &&
      c.status === COMMENT_STATUSES.byKey.Open &&
      c.anchorKind === COMMENT_ANCHOR_KINDS.byKey.TextQuote &&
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
      await kernel.object.updateComment(workspaceId, comment.id, {
        anchor: { ...anchor, anchorStatus: nextAnchorStatus },
        expectedVersion: comment.version,
      });
    }
    if (nextAnchorStatus === ENTITY_LINK_REANCHOR_STATUSES.byKey.Orphaned) {
      orphanedCommentIds.push(comment.id);
    }
  }

  return orphanedCommentIds;
}

export async function handleDocumentUpdateContent(
  deps: SyncPushServiceDeps,
  principal: Principal,
  op: DocumentUpdateContentOp,
  stagedBody: PreparedStagedBody,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const serverDoc = await deps.kernel.proseTree.getDocumentById(workspaceId, op.documentId);
  if (!serverDoc) {
    throw new InkadeError("NOT_FOUND", `Document not found: ${op.documentId}`);
  }
  const allSpaces = await assertDocumentScopeAccess(
    deps.kernel,
    workspaceId,
    principal,
    serverDoc,
    "write",
  );
  assertSyncDocumentNotTrashed(serverDoc);

  const localMarkdown = consumePreparedOrInlineMarkdown(
    stagedBody,
    op.contentBlobSha256,
    op.contentMarkdown,
  );
  const incomingSha256 = (op.contentSha256 ?? sha256Hex(localMarkdown)).toLowerCase();
  if (sha256Hex(localMarkdown).toLowerCase() !== incomingSha256) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Content SHA-256 mismatch for document ${serverDoc.id}`,
    );
  }

  // Dual-engine integrity guard: outline content is authoritative in `outline_nodes`.
  if (serverDoc.kind === DOCUMENT_KINDS.byKey.Outline && localMarkdown !== serverDoc.contentMarkdown) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "Outline documents must be mutated via outline node operations",
    );
  }

  const parsedLocal =
    deps.preparedParsedMarkdown?.markdown === localMarkdown
      ? deps.preparedParsedMarkdown.parsed
      : parseDocumentOnceCached(localMarkdown);

  assertNewInlineTagsAllowed(
    principal,
    serverDoc.spaceId,
    serverDoc.tags,
    localMarkdown,
    allSpaces,
    { trustTier: serverDoc.trustTier, parsedInlineTags: parsedLocal.inlineTags },
  );

  const normalizedServerHash = sha256Hex(serverDoc.contentMarkdown).toLowerCase();
  if (normalizedServerHash === incomingSha256) {
    await bindReferencedAttachments(
      deps,
      principal,
      serverDoc,
      op.referencedAttachmentIds,
      localMarkdown,
      serverDoc.contentMarkdown,
    );
    return {
      status: SYNC_MUTATION_STATUSES.byKey.Applied,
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
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        kind: serverDoc.kind,
        sourceUrl: serverDoc.sourceUrl,
        sourceMeta: serverDoc.sourceMeta,
        properties: serverDoc.properties,
        lastEditedByType: actorType,
      },
      { isWorkspaceOwner: isWorkspaceOwnerPrincipal(principal) },
    ),
  ]);
  if (nextTrustTier) {
    assertTrustTierAllowedForWrite(principal.scope, "document", nextTrustTier);
  }
  const serverLastEditedByType: HumanAgentActorType =
    serverDoc.lastEditedByType === ACTOR_TYPES.byKey.Agent ? "agent" : "human";

  if (serverDoc.version === op.baseVersion) {
    if (normalizedServerHash !== op.baseContentSha256.toLowerCase()) {
      return {
        status: SYNC_MUTATION_STATUSES.byKey.Conflict,
        canonicalEntityId: serverDoc.id,
        canonicalDocumentId: serverDoc.id,
        conflict: {
          reason: "base_content_sha256_mismatch",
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
    assertDocumentFinalStateLimits(
      {
        contentMarkdown: localMarkdown,
        tags: resolveEffectiveDocumentTags(serverDoc.tags, localMarkdown, parsedLocal.inlineTags),
      },
      "Document contentMarkdown",
    );
    const updated = await deps.kernel.proseTree.updateDocument(
      workspaceId,
      serverDoc.id,
      {
        contentMarkdown: localMarkdown,
        expectedVersion: serverDoc.version,
        changeSummary: "offline_update",
        unreadAgentUpdate: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token ? true : undefined,
      },
      {
        actorType,
        actorId,
        parsedDocument: parsedLocal,
        ...(nextTrustTier ? { trustTier: nextTrustTier } : {}),
      },
    );
    await bindReferencedAttachments(
      deps,
      principal,
      updated,
      op.referencedAttachmentIds,
      updated.contentMarkdown,
      serverDoc.contentMarkdown,
    );
    return {
      status: SYNC_MUTATION_STATUSES.byKey.Applied,
      canonicalEntityId: updated.id,
      canonicalDocumentId: updated.id,
      newVersion: updated.version,
      entity: updated,
      mutated: true,
    };
  }

  const ancestor = await deps.kernel.proseTree.getRevision(serverDoc.id, op.baseVersion);
  if (!ancestor || serverDoc.version < op.baseVersion) {
    return {
      status: SYNC_MUTATION_STATUSES.byKey.Conflict,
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
  const normalizedBaseSha = op.baseContentSha256.toLowerCase();
  if (sha256Hex(ancestor.contentMarkdown).toLowerCase() !== normalizedBaseSha) {
    return {
      status: SYNC_MUTATION_STATUSES.byKey.Conflict,
      canonicalEntityId: serverDoc.id,
      canonicalDocumentId: serverDoc.id,
      conflict: {
        reason: "base_content_sha256_mismatch",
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

  const preparedMerge = deps.preparedParsedMarkdown?.mergePreview;
  const canReusePreparedMerge =
    preparedMerge !== undefined &&
    deps.preparedParsedMarkdown?.markdown === localMarkdown &&
    preparedMerge.documentId === serverDoc.id &&
    preparedMerge.baseVersion === op.baseVersion &&
    preparedMerge.baseContentSha256 === normalizedBaseSha &&
    preparedMerge.serverVersion === serverDoc.version &&
    preparedMerge.serverContentSha256 === normalizedServerHash;

  const mergeRes = canReusePreparedMerge
    ? preparedMerge.mergeRes
    : mergeMarkdownSafely(
        ancestor.contentMarkdown,
        localMarkdown,
        serverDoc.contentMarkdown,
      );
  if (mergeRes.status === MARKDOWN_MERGE3_STATUSES.byKey.Conflict) {
    return {
      status: SYNC_MUTATION_STATUSES.byKey.Conflict,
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

  const parsedMerged =
    mergeRes.mergedMarkdown === localMarkdown
      ? parsedLocal
      : canReusePreparedMerge && preparedMerge.parsedMerged
        ? preparedMerge.parsedMerged
        : parseDocumentOnceCached(mergeRes.mergedMarkdown);
  assertDocumentFinalStateLimits(
    {
      contentMarkdown: mergeRes.mergedMarkdown,
      tags: resolveEffectiveDocumentTags(
        serverDoc.tags,
        mergeRes.mergedMarkdown,
        parsedMerged.inlineTags,
      ),
    },
    "Merged document contentMarkdown",
  );
  const preMergeServerRevision = await deps.kernel.proseTree.getLatestRevision(serverDoc.id);
  assertNewInlineTagsAllowed(
    principal,
    serverDoc.spaceId,
    serverDoc.tags,
    mergeRes.mergedMarkdown,
    allSpaces,
    { trustTier: serverDoc.trustTier, parsedInlineTags: parsedMerged.inlineTags },
  );
  const updated = await deps.kernel.proseTree.updateDocument(
    workspaceId,
    serverDoc.id,
    {
      contentMarkdown: mergeRes.mergedMarkdown,
      expectedVersion: serverDoc.version,
      changeSummary: "offline_auto_merge",
      unreadAgentUpdate: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token ? true : undefined,
    },
    {
      actorType,
      actorId,
      parsedDocument: parsedMerged,
      ...(nextTrustTier ? { trustTier: nextTrustTier } : {}),
    },
  );
  const mergedRevision = await deps.kernel.proseTree.getLatestRevision(serverDoc.id);
  await bindReferencedAttachments(
    deps,
    principal,
    updated,
    op.referencedAttachmentIds,
    updated.contentMarkdown,
    serverDoc.contentMarkdown,
  );
  const orphanedCommentIds = await reconcileOpenCommentsAfterMerge(
    deps.kernel,
    workspaceId,
    updated,
  );

  return {
    status: SYNC_MUTATION_STATUSES.byKey.Merged,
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
        serverLastEditedByType === ACTOR_TYPES.byKey.Agent || mergeRes.autoMergedSections > 1,
      autoMergedSections: mergeRes.autoMergedSections,
      orphanedCommentIds,
      serverLastEditedByType,
      mergedAt: updated.updatedAt,
    },
    mutated: true,
  };
}
