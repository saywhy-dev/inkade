import {
  buildCompactDiffPreview,
  formatInkadeArtifactFence,
  InkadeError,
  WAKE_SENDER_KINDS,
  type ArtifactCapabilities,
  type DocumentArtifactId,
  type DocumentId,
  type DocumentRecord,
  type ParsedCreateDocumentArtifactInput,
  type ParsedUpdateDocumentArtifactInput,
  type SubmitArtifactCommentInput,
  COMMENT_ANCHOR_KINDS,
  COMMENT_AUTHOR_TYPES,
  COMMENT_COLORS,
  CORE_ENTITY_TYPES,
  WAKE_REASONS,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import { sha256Hex } from "../../auth/tokens.ts";
import {
  publishDocumentEntityChanged,
  type EntityChange,
  type EntityChangedPublisher,
  type EntityDocumentRef,
} from "../../realtime/entity-events.ts";
import type { Principal } from "../../types.ts";
import type { DispatchCommentResult } from "../entity-comment-service.ts";
import { loadAuthorizedArtifactDocument, loadAuthorizedArtifactRecord } from "./auth.ts";
import { validateArtifactWithRuntimeConfig } from "./sandbox-config.ts";
import { assertArtifactSourcesAccessible } from "./source-handlers.ts";
import type {
  ArtifactCreationResult,
  ArtifactServiceDeps,
  ArtifactServiceKernel,
  ArtifactUpdateResult,
} from "./types.ts";

/**
 * Emits one artifact entity-change frame for the document that owns it.
 *
 * Inside a `CommandPipeline` (`ctx.postCommit` present) the frame is queued and only fires after
 * the outermost transaction commits, so a rolled-back artifact write emits zero SSE frames.
 * Direct service calls outside the pipeline keep the original synchronous behaviour.
 */
function publishArtifactChangeAfterCommit(
  sseHub: EntityChangedPublisher,
  principal: Principal,
  doc: EntityDocumentRef,
  change: EntityChange,
  ctx?: ExecutionContext,
): void {
  if (ctx?.suppressSse) return;
  const publish = () => publishDocumentEntityChanged(sseHub, principal, doc, change);
  const postCommit = ctx?.postCommit;
  if (postCommit !== undefined) {
    postCommit.enqueueSse(publish);
    return;
  }
  publish();
}

export async function createDocumentArtifactOp(
  kernel: ArtifactServiceKernel,
  deps: ArtifactServiceDeps,
  principal: Principal,
  documentId: DocumentId,
  input: ParsedCreateDocumentArtifactInput,
  ctx?: ExecutionContext,
): Promise<ArtifactCreationResult> {
  const doc = await loadAuthorizedArtifactDocument(kernel, principal, documentId, "write");
  const validation = validateArtifactWithRuntimeConfig(deps.runtimeConfig, {
    htmlSource: input.htmlSource,
    capabilities: input.capabilities,
  });
  if (!validation.valid) {
    throw new InkadeError("VALIDATION_ERROR", validation.errors.join("; "), {
      errors: validation.errors,
      warnings: validation.warnings,
    });
  }

  await assertArtifactSourcesAccessible({ kernel, deps, principal }, input.sources);

  const sha256 = await sha256Hex(input.htmlSource);
  const artifact = await kernel.blob.createDocumentArtifact(principal.workspaceId, {
    documentId: doc.id,
    title: input.title,
    htmlSource: input.htmlSource,
    capabilities: input.capabilities,
    sources: input.sources,
    fallbackMarkdown: input.fallbackMarkdown,
    heightPx: input.heightPx,
    sha256,
  });

  const fenceMarkdown = formatInkadeArtifactFence({
    id: artifact.id,
    title: artifact.title,
    height: artifact.heightPx,
  });

  let updatedDoc: DocumentRecord | undefined;
  if (input.appendFenceToDocument === true && deps.documentService) {
    const base = doc.contentMarkdown.trimEnd();
    const nextMarkdown = base ? `${base}\n\n${fenceMarkdown}\n` : `${fenceMarkdown}\n`;
    updatedDoc = await deps.documentService.updateDocument(
      principal,
      doc.id,
      {
        contentMarkdown: nextMarkdown,
        expectedVersion: doc.version,
        changeSummary: `Embedded interactive artifact "${artifact.title}" (${artifact.id})`,
      },
      ctx,
    );
  }

  await deps.auditService?.captureOrRecord(
    principal,
    {
      spaceId: doc.spaceId,
      documentId: doc.id,
      diffPreview: buildCompactDiffPreview("", artifact.fallbackMarkdown),
      reversible: false,
      irreversibleReason: "Interactive artifact record created",
      summary: `Created artifact "${artifact.title}" (${artifact.id})`,
      fallbackAction: "artifact.create",
      fallbackResource: `artifact:${artifact.id}`,
    },
    ctx,
  );

  publishArtifactChangeAfterCommit(
    deps.sseHub,
    principal,
    doc,
    {
      entity: "document_artifact",
      action: "created",
      entityId: artifact.id,
      relatedDocumentId: doc.id,
    },
    ctx,
  );

  return {
    artifact,
    validation,
    fenceMarkdown,
    ...(updatedDoc ? { document: updatedDoc } : {}),
  };
}

export async function updateDocumentArtifactOp(
  kernel: ArtifactServiceKernel,
  deps: ArtifactServiceDeps,
  principal: Principal,
  artifactId: DocumentArtifactId,
  input: ParsedUpdateDocumentArtifactInput,
  options?: {
    readonly requireIfMatch?: boolean | undefined;
    readonly ctx?: ExecutionContext | undefined;
  },
): Promise<ArtifactUpdateResult> {
  const { artifact: existing, doc } = await loadAuthorizedArtifactRecord(
    kernel,
    principal,
    artifactId,
    "write",
  );

  if (options?.requireIfMatch && !input.ifMatchSha256) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "ifMatchSha256 is required when updating a document artifact",
    );
  }

  if (input.ifMatchSha256 !== undefined && input.ifMatchSha256 !== existing.sha256) {
    throw new InkadeError(
      "VERSION_CONFLICT",
      `Artifact "${artifactId}" sha256 conflict: expected ${input.ifMatchSha256}, current is ${existing.sha256}`,
      {
        artifactId,
        documentId: existing.documentId,
        expectedSha256: input.ifMatchSha256,
        currentSha256: existing.sha256,
        currentVersion: existing.version,
      },
    );
  }

  const nextHtmlSource = input.htmlSource ?? existing.htmlSource;
  const nextCapabilities: ArtifactCapabilities = input.capabilities ?? existing.capabilities;
  const validation = validateArtifactWithRuntimeConfig(deps.runtimeConfig, {
    htmlSource: nextHtmlSource,
    capabilities: nextCapabilities,
  });
  if (!validation.valid) {
    throw new InkadeError("VALIDATION_ERROR", validation.errors.join("; "), {
      errors: validation.errors,
      warnings: validation.warnings,
    });
  }

  if (input.sources !== undefined) {
    await assertArtifactSourcesAccessible({ kernel, deps, principal }, input.sources);
  }

  const nextSha256 =
    input.htmlSource !== undefined ? await sha256Hex(nextHtmlSource) : existing.sha256;

  const updated = await kernel.blob.updateDocumentArtifact(
    principal.workspaceId,
    artifactId,
    {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.htmlSource !== undefined ? { htmlSource: input.htmlSource } : {}),
      ...(input.capabilities !== undefined ? { capabilities: input.capabilities } : {}),
      ...(input.sources !== undefined ? { sources: input.sources } : {}),
      ...(input.fallbackMarkdown !== undefined
        ? { fallbackMarkdown: input.fallbackMarkdown }
        : {}),
      ...(input.heightPx !== undefined ? { heightPx: input.heightPx } : {}),
      sha256: nextSha256,
    },
  );

  await deps.auditService?.captureOrRecord(
    principal,
    {
      spaceId: doc.spaceId,
      documentId: doc.id,
      diffPreview: buildCompactDiffPreview(existing.fallbackMarkdown, updated.fallbackMarkdown),
      reversible: false,
      irreversibleReason: "Interactive artifact revision updated",
      summary: `Updated artifact "${updated.title}" (${updated.id} v${updated.version})`,
      fallbackAction: "artifact.update",
      fallbackResource: `artifact:${updated.id}`,
    },
    options?.ctx,
  );

  publishArtifactChangeAfterCommit(
    deps.sseHub,
    principal,
    doc,
    {
      entity: "document_artifact",
      action: "updated",
      entityId: updated.id,
      relatedDocumentId: doc.id,
    },
    options?.ctx,
  );

  return { artifact: updated, validation };
}

export async function deleteDocumentArtifactOp(
  kernel: ArtifactServiceKernel,
  deps: ArtifactServiceDeps,
  principal: Principal,
  artifactId: DocumentArtifactId,
  ctx?: ExecutionContext,
): Promise<{ readonly deleted: boolean; readonly id: DocumentArtifactId }> {
  const { doc } = await loadAuthorizedArtifactRecord(
    kernel,
    principal,
    artifactId,
    "soft_delete",
  );
  const deleted = await kernel.blob.softDeleteDocumentArtifact(
    principal.workspaceId,
    artifactId,
  );

  await deps.auditService?.captureOrRecord(
    principal,
    {
      spaceId: doc.spaceId,
      documentId: doc.id,
      reversible: false,
      irreversibleReason: "Soft-deleted interactive artifact",
      summary: `Deleted artifact "${deleted.title}" (${deleted.id})`,
      fallbackAction: "artifact.delete",
      fallbackResource: `artifact:${deleted.id}`,
    },
    ctx,
  );

  publishArtifactChangeAfterCommit(
    deps.sseHub,
    principal,
    doc,
    {
      entity: "document_artifact",
      action: "deleted",
      entityId: deleted.id,
      relatedDocumentId: doc.id,
    },
    ctx,
  );

  return { deleted: true, id: artifactId };
}

export async function submitArtifactCommentOp(
  kernel: ArtifactServiceKernel,
  deps: ArtifactServiceDeps,
  principal: Principal,
  artifactId: DocumentArtifactId,
  input: SubmitArtifactCommentInput,
  ctx?: ExecutionContext,
): Promise<DispatchCommentResult> {
  if (!deps.entityCommentService) {
    throw new InkadeError("INTERNAL_ERROR", "EntityCommentService is unavailable");
  }

  const { artifact, doc } = await loadAuthorizedArtifactRecord(
    kernel,
    principal,
    artifactId,
    "append",
  );
  if (artifact.capabilities.comment !== true) {
    throw new InkadeError(
      "FORBIDDEN",
      `Artifact "${artifact.id}" does not enable comment capability`,
    );
  }

  const anchorPrefix = `inkade-artifact:${artifact.id}`;
  const existingComments = await deps.entityCommentService.listComments(principal, {
    targetType: CORE_ENTITY_TYPES.byKey.Document,
    targetId: doc.id,
    limit: 200,
  });
  let targetComment = existingComments.comments.find(
    (c) => c.parentId === null && c.anchor?.prefixContext === anchorPrefix,
  );

  const authorName = input.authorName?.trim() || "Artifact Collaborator";
  if (!targetComment) {
    targetComment = await deps.entityCommentService.createComment(
      principal,
      {
        targetType: CORE_ENTITY_TYPES.byKey.Document,
        targetId: doc.id,
        anchorKind: COMMENT_ANCHOR_KINDS.byKey.TextQuote,
        color: COMMENT_COLORS.byKey.Sky,
        anchor: {
          quote: artifact.title.slice(0, 4000) || artifact.id,
          prefixContext: anchorPrefix,
          suffixContext: `version:${artifact.version}`,
        },
        bodyMarkdown: input.handoffNote,
        authorType: COMMENT_AUTHOR_TYPES.byKey.Collaborator,
        authorName,
      },
      ctx,
    );
  } else {
    targetComment = await deps.entityCommentService.replyComment(
      principal,
      targetComment.id,
      {
        bodyMarkdown: input.handoffNote,
        authorType: COMMENT_AUTHOR_TYPES.byKey.Collaborator,
        authorName,
      },
      ctx,
    );
  }

  const result = await deps.entityCommentService.dispatchCommentToAgent(
    principal,
    targetComment.id,
    { bodyMarkdown: input.handoffNote, senderType: WAKE_SENDER_KINDS.byKey.Collaborator, senderName: authorName },
    ctx,
  );
  const wakeEvent =
    result.wakeEvent?.senderKind === WAKE_SENDER_KINDS.byKey.Collaborator
      ? result.wakeEvent
      : deps.wakeService
        ? await deps.wakeService.enqueueWake(
            principal,
            {
              target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: doc.id },
              commentId: targetComment.id,
              reason: WAKE_REASONS.byKey.CommentSent,
              senderKind: WAKE_SENDER_KINDS.byKey.Collaborator,
              senderName: authorName,
              summary: `Collaborator comment on "${artifact.title}"`.slice(0, 120),
              messageText: input.handoffNote,
            },
            ctx,
          )
        : result.wakeEvent;

  await deps.auditService?.captureOrRecord(
    principal,
    {
      spaceId: doc.spaceId,
      documentId: doc.id,
      reversible: false,
      irreversibleReason: "Collaborator artifact comment routed to wake bus",
      summary: `Submitted collaborator comment from artifact "${artifact.title}" (${artifact.id})`,
      fallbackAction: "artifact.comment",
      fallbackResource: `artifact:${artifact.id}`,
    },
    ctx,
  );

  if (wakeEvent) {
    return { dispatched: true, comment: result.comment, binding: result.binding, wakeEvent };
  }
  return { dispatched: false, comment: result.comment, binding: result.binding, wakeEvent: null };
}
