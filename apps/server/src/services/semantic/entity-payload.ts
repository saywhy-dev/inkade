import {
  asDocumentId,
  asEntityCommentId,
  asProjectId,
  asTaskId,
  chunkDocumentContent,
  chunkEntityContent,
  isSystemInternalDocument,
  type ContentTrustTier,
  type DocumentKind,
  type DocumentRecord,
  type EntityChunkDraft,
  type EntityRef,
  type OutlineNode,
  type ProjectId,
  type SpaceId,
  type WorkspaceId,
} from "@inkade/core";
import { deriveDocumentTrustTier } from "../../lib/trust.ts";
import type { SemanticSearchRepos } from "./types.ts";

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

export function buildEntityChunkDrafts(payload: EntityHydrationPayload): readonly EntityChunkDraft[] {
  const { target } = payload;
  if (target.entityType === "document") {
    return chunkDocumentContent({
      entityType: "document",
      entityId: target.entityId,
      scopeRootType: payload.scopeRoot.entityType,
      scopeRootId: payload.scopeRoot.entityId,
      trustTier: payload.trustTier,
      title: payload.title,
      kind: payload.kind ?? "article",
      contentMarkdown: payload.contentMarkdown,
      contentText: payload.contentText,
      tags: payload.tags,
      outlineNodes: payload.outlineNodes,
      pdfPages: payload.pdfPages,
    });
  }
  return chunkEntityContent({
    entityType: target.entityType,
    entityId: target.entityId,
    scopeRootType: payload.scopeRoot.entityType,
    scopeRootId: payload.scopeRoot.entityId,
    trustTier: payload.trustTier,
    title: payload.title,
    contentMarkdown: payload.contentMarkdown,
    contentText: payload.contentText,
    tags: payload.tags,
  });
}

export async function buildDocumentHydrationPayload(
  repos: SemanticSearchRepos,
  doc: DocumentRecord,
  outlineNodes?: readonly OutlineNode[],
): Promise<EntityHydrationPayload> {
  const hidden = doc.trashedAt !== null || isSystemInternalDocument(doc);
  if (hidden) {
    return {
      spaceId: doc.spaceId,
      target: { entityType: "document", entityId: doc.id },
      scopeRoot: { entityType: "document", entityId: doc.id },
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
    (doc.kind === "outline" ? await repos.outlineRepo.listOutlineNodes(doc.id) : undefined);
  const pdfAsset = repos.attachmentRepo
    ? await repos.attachmentRepo.getDocumentAssetByDocumentId(doc.workspaceId, doc.id)
    : null;

  return {
    spaceId: doc.spaceId,
    target: { entityType: "document", entityId: doc.id },
    scopeRoot: { entityType: "document", entityId: doc.id },
    title: doc.title,
    kind: doc.kind,
    trustTier: doc.trustTier ?? deriveDocumentTrustTier(doc),
    trashedAt: null,
    tags: doc.tags,
    updatedAt: doc.updatedAt,
    contentMarkdown: doc.contentMarkdown,
    contentText: doc.contentText,
    outlineNodes: nodes,
    pdfPages: pdfAsset?.assetKind === "pdf" ? pdfAsset.extractedPages : undefined,
  };
}

export async function loadEntityHydrationPayload(
  repos: SemanticSearchRepos,
  workspaceId: WorkspaceId,
  target: EntityRef,
): Promise<EntityHydrationPayload | null> {
  if (target.entityType === "document") {
    const doc = await repos.documentRepo.getDocumentById(workspaceId, asDocumentId(target.entityId));
    return doc ? buildDocumentHydrationPayload(repos, doc) : null;
  }
  if (target.entityType === "task" && repos.taskRepo) {
    const task = await repos.taskRepo.getTaskById(workspaceId, asTaskId(target.entityId));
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
  if (target.entityType === "project" && repos.projectRepo) {
    const project = await repos.projectRepo.getProjectById(workspaceId, asProjectId(target.entityId));
    if (!project || project.archivedAt !== null) return null;
    const tags = repos.entityTagRepo
      ? await repos.entityTagRepo.listTagsForEntity(workspaceId, "project", project.id)
      : [];
    return {
      spaceId: project.spaceId,
      target,
      scopeRoot: target,
      title: `${project.keyPrefix}: ${project.name}`,
      projectId: project.id,
      trustTier: "owner_authored",
      trashedAt: null,
      tags,
      updatedAt: project.updatedAt,
      contentMarkdown: project.summary,
    };
  }
  if (target.entityType === "entity_comment" && repos.entityCommentRepo) {
    const comment = await repos.entityCommentRepo.getCommentById(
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
