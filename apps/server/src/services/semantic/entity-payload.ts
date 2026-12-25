import {
  asDocumentId,
  asEntityCommentId,
  asProjectId,
  ASSET_KINDS,
  asTaskId,
  chunkDocumentContent,
  chunkEntityContent,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  isSystemInternalDocument,
  type ChunkEntityInput,
  type ContentTrustTier,
  type DocumentKind,
  type DocumentRecord,
  type EntityChunkDraft,
  type EntityRef,
  type OutlineNode,
  type ProjectId,
  type SpaceId,
  type WorkspaceId,
  CONTENT_TRUST_TIERS,
} from "@inkade/core";
import { deriveDocumentTrustTier } from "../../lib/trust.ts";
import type { SemanticSearchKernel } from "./types.ts";

export interface EntityHydrationPayload {
  readonly spaceId: SpaceId;
  readonly target: EntityRef;
  readonly scopeRoot: EntityRef;
  readonly title: string;
  readonly kind?: DocumentKind | null | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly trustTier: ContentTrustTier;
  readonly trashedAt: string | null;
  readonly tags: readonly string[];
  readonly updatedAt: string;
  readonly contentMarkdown: string;
  readonly contentText?: string | undefined;
  readonly outlineNodes?: readonly OutlineNode[] | undefined;
  readonly pdfPages?: readonly { readonly page: number; readonly text: string }[] | undefined;
}

export function toChunkEntityInput(payload: EntityHydrationPayload): ChunkEntityInput {
  return {
    entityType: payload.target.entityType,
    entityId: payload.target.entityId,
    scopeRootType: payload.scopeRoot.entityType,
    scopeRootId: payload.scopeRoot.entityId,
    trustTier: payload.trustTier,
    title: payload.title,
    ...(payload.target.entityType === CORE_ENTITY_TYPES.byKey.Document ? { kind: payload.kind ?? "article" } : {}),
    contentMarkdown: payload.contentMarkdown,
    contentText: payload.contentText,
    tags: payload.tags,
    ...(payload.target.entityType === CORE_ENTITY_TYPES.byKey.Document
      ? { outlineNodes: payload.outlineNodes, pdfPages: payload.pdfPages }
      : {}),
  };
}

export function buildEntityChunkDrafts(payload: EntityHydrationPayload): readonly EntityChunkDraft[] {
  const { target } = payload;
  // Vector chunking is an approximate windowing step and always uses `estimate`: it keeps
  // short-lived compute workers tokenizer-free and deterministic even when the server runs
  // context assembly with `INKADE_TOKEN_COUNTING_MODE=bpe`.
  if (target.entityType === CORE_ENTITY_TYPES.byKey.Document) {
    return chunkDocumentContent(
      {
        ...toChunkEntityInput(payload),
        kind: payload.kind ?? "article",
      },
      { tokenCounter: "estimate" },
    );
  }
  return chunkEntityContent(toChunkEntityInput(payload), { tokenCounter: "estimate" });
}

export async function buildDocumentHydrationPayload(
  kernel: SemanticSearchKernel,
  doc: DocumentRecord,
  outlineNodes?: readonly OutlineNode[],
): Promise<EntityHydrationPayload> {
  const hidden = doc.trashedAt !== null || isSystemInternalDocument(doc);
  if (hidden) {
    return {
      spaceId: doc.spaceId,
      target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: doc.id },
      scopeRoot: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: doc.id },
      title: doc.title,
      kind: doc.kind,
      trustTier: doc.trustTier ?? deriveDocumentTrustTier(doc),
      trashedAt: doc.trashedAt ?? new Date().toISOString(),
      tags: doc.tags,
      updatedAt: doc.updatedAt,
      contentMarkdown: "",
    };
  }

  const nodes =
    outlineNodes ??
    (doc.kind === DOCUMENT_KINDS.byKey.Outline ? await kernel.proseTree.listOutlineNodes(doc.id) : undefined);
  const pdfAsset = kernel.blob
    ? await kernel.blob.getDocumentAssetByDocumentId(doc.workspaceId, doc.id)
    : null;

  return {
    spaceId: doc.spaceId,
    target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: doc.id },
    scopeRoot: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: doc.id },
    title: doc.title,
    kind: doc.kind,
    trustTier: doc.trustTier ?? deriveDocumentTrustTier(doc),
    trashedAt: null,
    tags: doc.tags,
    updatedAt: doc.updatedAt,
    contentMarkdown: doc.contentMarkdown,
    contentText: doc.contentText,
    outlineNodes: nodes,
    pdfPages: pdfAsset?.assetKind === ASSET_KINDS.byKey.Pdf ? pdfAsset.extractedPages : undefined,
  };
}

export async function loadEntityHydrationPayload(
  kernel: SemanticSearchKernel,
  workspaceId: WorkspaceId,
  target: EntityRef,
): Promise<EntityHydrationPayload | null> {
  if (target.entityType === CORE_ENTITY_TYPES.byKey.Document) {
    const doc = await kernel.proseTree.getDocumentById(workspaceId, asDocumentId(target.entityId));
    return doc ? buildDocumentHydrationPayload(kernel, doc) : null;
  }
  if (target.entityType === CORE_ENTITY_TYPES.byKey.Task && kernel.work) {
    const task = await kernel.work.getTaskById(workspaceId, asTaskId(target.entityId));
    if (!task) return null;
    return {
      spaceId: task.spaceId,
      target,
      scopeRoot: target,
      title: task.taskKey ? `${task.taskKey} ${task.title}` : task.title,
      projectId: task.projectId,
      trustTier: task.trustTier ?? "owner_authored",
      trashedAt: task.trashedAt,
      tags: task.tags,
      updatedAt: task.updatedAt,
      contentMarkdown: task.descriptionMarkdown,
    };
  }
  if (target.entityType === CORE_ENTITY_TYPES.byKey.Project && kernel.work) {
    const project = await kernel.work.getProjectById(workspaceId, asProjectId(target.entityId));
    if (!project || project.archivedAt !== null) return null;
    const tags = kernel.object
      ? await kernel.object.listTagsForEntity(workspaceId, "project", project.id)
      : [];
    return {
      spaceId: project.spaceId,
      target,
      scopeRoot: target,
      title: `${project.keyPrefix}: ${project.name}`,
      projectId: project.id,
      trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored,
      trashedAt: null,
      tags,
      updatedAt: project.updatedAt,
      contentMarkdown: project.summary,
    };
  }
  if (target.entityType === CORE_ENTITY_TYPES.byKey.EntityComment && kernel.object) {
    const comment = await kernel.object.getCommentById(
      workspaceId,
      asEntityCommentId(target.entityId),
    );
    if (!comment || comment.deletedAt !== null) return null;
    return {
      spaceId: comment.spaceId,
      target,
      scopeRoot: { entityType: comment.targetType, entityId: comment.targetId },
      title: `Comment by ${comment.authorName}`,
      trustTier: comment.trustTier ?? "collaborator_input",
      trashedAt: comment.deletedAt,
      tags: [],
      updatedAt: comment.updatedAt,
      contentMarkdown: comment.bodyMarkdown,
    };
  }
  return null;
}
