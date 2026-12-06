import {
  buildCompactDiffPreview,
  formatInkadeArtifactFence,
  InkadeError,
  type ArtifactCapabilities,
  type DocumentArtifactId,
  type DocumentId,
  type DocumentRecord,
  type ParsedCreateDocumentArtifactInput,
  type ParsedUpdateDocumentArtifactInput,
  type SendHighlightToAgentResult,
  type SubmitArtifactCommentInput,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import { sha256Hex } from "../../auth/tokens.ts";
import { publishDocumentEntityChanged } from "../../realtime/entity-events.ts";
import type { Principal } from "../../types.ts";
import { loadAuthorizedArtifactDocument, loadAuthorizedArtifactRecord } from "./auth.ts";
import { validateArtifactWithRuntimeConfig } from "./sandbox-config.ts";
import { assertArtifactSourcesAccessible } from "./source-handlers.ts";
import type {
  ArtifactCreationResult,
  ArtifactServiceDeps,
  ArtifactServiceRepos,
  ArtifactUpdateResult,
} from "./types.ts";

export async function createDocumentArtifactOp(
  repos: ArtifactServiceRepos,
  deps: ArtifactServiceDeps,
  principal: Principal,
  documentId: DocumentId,
  input: ParsedCreateDocumentArtifactInput,
  ctx?: ExecutionContext,
): Promise<ArtifactCreationResult> {
  const doc = await loadAuthorizedArtifactDocument(repos, principal, documentId, "write");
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

  await assertArtifactSourcesAccessible({ repos, deps, principal }, input.sources);

  const sha256 = await sha256Hex(input.htmlSource);
  const artifact = await repos.attachmentRepo.createDocumentArtifact(principal.workspaceId, {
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

  publishDocumentEntityChanged(deps.sseHub, principal, doc, {
    entity: "document_artifact",
    action: "created",
    entityId: artifact.id,
    relatedDocumentId: doc.id,
  });

  return {
    artifact,
    validation,
    fenceMarkdown,
    ...(updatedDoc ? { document: updatedDoc } : {}),
  };
}

export async function updateDocumentArtifactOp(
  repos: ArtifactServiceRepos,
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
    repos,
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
    await assertArtifactSourcesAccessible({ repos, deps, principal }, input.sources);
  }

  const nextSha256 =
    input.htmlSource !== undefined ? await sha256Hex(nextHtmlSource) : existing.sha256;

  const updated = await repos.attachmentRepo.updateDocumentArtifact(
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

  publishDocumentEntityChanged(deps.sseHub, principal, doc, {
    entity: "document_artifact",
    action: "updated",
    entityId: updated.id,
    relatedDocumentId: doc.id,
  });

  return { artifact: updated, validation };
}

export async function deleteDocumentArtifactOp(
  repos: ArtifactServiceRepos,
  deps: ArtifactServiceDeps,
  principal: Principal,
  artifactId: DocumentArtifactId,
  ctx?: ExecutionContext,
): Promise<{ readonly deleted: boolean; readonly id: DocumentArtifactId }> {
  const { doc } = await loadAuthorizedArtifactRecord(
    repos,
    principal,
    artifactId,
    "soft_delete",
  );
  const deleted = await repos.attachmentRepo.softDeleteDocumentArtifact(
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

  publishDocumentEntityChanged(deps.sseHub, principal, doc, {
    entity: "document_artifact",
    action: "deleted",
    entityId: deleted.id,
    relatedDocumentId: doc.id,
  });

  return { deleted: true, id: artifactId };
}

export async function submitArtifactCommentOp(
  repos: ArtifactServiceRepos,
  deps: ArtifactServiceDeps,
  principal: Principal,
  artifactId: DocumentArtifactId,
  input: SubmitArtifactCommentInput,
  ctx?: ExecutionContext,
): Promise<SendHighlightToAgentResult> {
  if (!deps.highlightService) {
    throw new InkadeError("INTERNAL_ERROR", "HighlightService is unavailable");
  }

  const { artifact, doc } = await loadAuthorizedArtifactRecord(
    repos,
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
  const existingHighlights = await deps.highlightService.listHighlights(principal, doc.id);
  let targetHighlight = existingHighlights.find((hl) => hl.prefixContext === anchorPrefix);

  if (!targetHighlight) {
    targetHighlight = await deps.highlightService.createHighlight(principal, doc.id, {
      quote: artifact.title.slice(0, 4000) || artifact.id,
      prefixContext: anchorPrefix,
      suffixContext: `version:${artifact.version}`,
      color: "blue",
      noteMarkdown: "",
    });
  }

  const authorName = input.authorName?.trim() || "Artifact Collaborator";
  const result = await deps.highlightService.sendHighlightToAgent(
    principal,
    targetHighlight.id,
    {
      bodyMarkdown: input.handoffNote,
      senderType: "collaborator",
      senderName: authorName,
    },
  );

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

  return result;
}
