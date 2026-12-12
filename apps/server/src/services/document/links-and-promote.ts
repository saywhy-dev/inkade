import {
  asDocumentId,
  evaluateScopeAccess,
  formatDocumentWikilinkTarget,
  InkadeError,
  isSystemInternalDocument,
  type DocumentId,
  type DocumentRecord,
  type EntityLinkRecord,
  type OutlineNode,
  type OutlineNodeId,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import { publishDocumentEntityChanged } from "../../realtime/entity-events.ts";
import type { Principal } from "../../types.ts";
import { buildSubtreeMarkdown } from "../document-promote.ts";
import {
  assertScope,
  getAllWorkspaceSpaces,
  rethrowAsResourceNotFound,
  resolveOutlineNodeDocumentId,
} from "../scope-guard.ts";
import { createDocumentInternalOp } from "./create.ts";
import { getDocumentOp } from "./trust-and-props.ts";
import type {
  DocumentServiceDeps,
  PromoteOutlineSubtreeInput,
  PromoteOutlineSubtreeResult,
} from "./types.ts";
import { updateDocumentOp } from "./update.ts";

export async function listBacklinksOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  documentId: DocumentId,
): Promise<readonly EntityLinkRecord[]> {
  await getDocumentOp(deps, principal, documentId);
  const allSpaces = await getAllWorkspaceSpaces(deps.repos.spaceRepo, principal.workspaceId);
  const links = await deps.repos.entityLinkRepo.listBacklinks(
    principal.workspaceId,
    "document",
    documentId,
  );
  if (links.length === 0) return [];

  const sourceDocs = new Map<DocumentId, DocumentRecord | null>();
  const uniqueDocIds = [
    ...new Set(
      links
        .filter((link) => link.srcType === "document")
        .map((link) => asDocumentId(link.srcId)),
    ),
  ];
  await Promise.all(
    uniqueDocIds.map(async (srcId) => {
      const doc = await deps.repos.documentRepo.getDocumentById(principal.workspaceId, srcId);
      sourceDocs.set(srcId, doc);
    }),
  );

  return links.filter((link) => {
    if (link.srcType === "document") {
      const src = sourceDocs.get(asDocumentId(link.srcId));
      if (!src || src.trashedAt !== null) return false;
      return evaluateScopeAccess(
        principal.scope,
        "read",
        { entityType: "document", spaceId: src.spaceId, tags: src.tags, trustTier: src.trustTier },
        allSpaces,
      ).allowed;
    }
    return evaluateScopeAccess(
      principal.scope,
      "read",
      { entityType: link.srcType, spaceId: link.srcSpaceId },
      allSpaces,
    ).allowed;
  });
}

export async function promoteOutlineSubtreeToArticleOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  nodeId: OutlineNodeId,
  input: PromoteOutlineSubtreeInput,
  ctx?: ExecutionContext,
): Promise<PromoteOutlineSubtreeResult> {
  const sourceDocumentId =
    input.documentId ??
    (await resolveOutlineNodeDocumentId(deps.repos.outlineRepo, principal.workspaceId, nodeId));

  const sourceDoc = await getDocumentOp(deps, principal, sourceDocumentId);
  if (sourceDoc.trashedAt !== null) {
    throw new InkadeError("NOT_FOUND", `Document "${sourceDocumentId}" not found`);
  }

  const allSpaces = await getAllWorkspaceSpaces(deps.repos.spaceRepo, principal.workspaceId);
  const tags = input.tags ? [...input.tags] : [...sourceDoc.tags];
  assertScope(
    principal.scope,
    "write",
    { entityType: "document", spaceId: input.targetSpaceId, tags },
    allSpaces,
  );

  const keepLink = input.keepLinkInNode ?? true;
  if (keepLink) {
    assertScope(
      principal.scope,
      "write",
      { entityType: "document", spaceId: sourceDoc.spaceId, tags: sourceDoc.tags },
      allSpaces,
    );
  }

  const nodes = await deps.repos.outlineRepo.listOutlineNodes(sourceDocumentId);
  const rootNode = nodes.find((n) => n.id === nodeId);
  if (!rootNode) {
    throw new InkadeError("NOT_FOUND", `Outline node "${nodeId}" not found`);
  }

  const { title, markdown } = buildSubtreeMarkdown(rootNode, nodes, input.title);
  const article = await createDocumentInternalOp(
    deps,
    principal,
    {
      spaceId: input.targetSpaceId,
      kind: "article",
      title,
      contentMarkdown: markdown,
      tags,
      pinned: false,
    },
    undefined,
    ctx,
  );

  let updatedNode: OutlineNode | null = null;
  if (keepLink) {
    const wikilink = formatDocumentWikilinkTarget(article);
    const nextNodeMarkdown = rootNode.contentMarkdown.includes(wikilink)
      ? rootNode.contentMarkdown
      : rootNode.contentMarkdown.trim().length > 0
        ? `${rootNode.contentMarkdown.trim()} — ${wikilink}`
        : wikilink;

    updatedNode = await deps.repos.outlineRepo.updateOutlineNode(
      principal.workspaceId,
      sourceDocumentId,
      nodeId,
      { contentMarkdown: nextNodeMarkdown },
    );

    publishDocumentEntityChanged(deps.sseHub, principal, sourceDoc, {
      entity: "outline_node",
      action: "updated",
      entityId: updatedNode.id,
      relatedDocumentId: sourceDoc.id,
    });
  }

  return { article, updatedNode };
}

async function linkWikilinkToOutline(
  deps: DocumentServiceDeps,
  principal: Principal,
  sourceDoc: DocumentRecord,
  wikilink: string,
  ctx?: ExecutionContext,
): Promise<{
  readonly document: DocumentRecord;
  readonly linked: boolean;
  readonly alreadyLinked: boolean;
  readonly createdNodeId: OutlineNodeId | null;
}> {
  const batchCtx = deps.auditService?.ensureActiveBatchContext(principal, ctx);
  const createdNode = await deps.repos.outlineRepo.createOutlineNode(
    principal.workspaceId,
    {
      documentId: sourceDoc.id,
      parentNodeId: null,
      contentMarkdown: wikilink,
      authorType: principal.kind === "token" ? "agent" : "human",
      authorId: principal.actorId,
    },
    { batchId: batchCtx?.batchId, executionMode: batchCtx?.executionMode },
  );

  publishDocumentEntityChanged(deps.sseHub, principal, sourceDoc, {
    entity: "outline_node",
    action: "created",
    entityId: createdNode.id,
    relatedDocumentId: sourceDoc.id,
  });
  deps.onDocumentChanged?.(principal.workspaceId, sourceDoc.id);

  const refreshed =
    (await deps.repos.documentRepo.getDocumentById(principal.workspaceId, sourceDoc.id)) ??
    sourceDoc;
  return {
    document: refreshed,
    linked: true,
    alreadyLinked: false,
    createdNodeId: createdNode.id,
  };
}

export async function linkDocumentTargetOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  sourceDocumentId: DocumentId,
  targetDocumentId: DocumentId,
  ctx?: ExecutionContext,
): Promise<{
  readonly document: DocumentRecord;
  readonly linked: boolean;
  readonly alreadyLinked: boolean;
  readonly createdNodeId: OutlineNodeId | null;
}> {
  if (sourceDocumentId === targetDocumentId) {
    throw new InkadeError("VALIDATION_ERROR", "Cannot link a document to itself");
  }

  const [sourceDoc, targetDoc, allSpaces] = await Promise.all([
    deps.repos.documentRepo.getDocumentById(principal.workspaceId, sourceDocumentId),
    deps.repos.documentRepo.getDocumentById(principal.workspaceId, targetDocumentId),
    getAllWorkspaceSpaces(deps.repos.spaceRepo, principal.workspaceId),
  ]);

  if (!sourceDoc || sourceDoc.trashedAt !== null || isSystemInternalDocument(sourceDoc)) {
    throw new InkadeError("NOT_FOUND", `Document "${sourceDocumentId}" not found`);
  }
  if (!targetDoc || targetDoc.trashedAt !== null || isSystemInternalDocument(targetDoc)) {
    throw new InkadeError("NOT_FOUND", `Target document "${targetDocumentId}" not found`);
  }

  try {
    assertScope(
      principal.scope,
      "write",
      { entityType: "document", spaceId: sourceDoc.spaceId, tags: sourceDoc.tags },
      allSpaces,
    );
  } catch (err) {
    rethrowAsResourceNotFound(err, `Document "${sourceDocumentId}" not found`);
  }
  // A hidden target must look exactly like an absent target document.
  try {
    assertScope(
      principal.scope,
      "read",
      { entityType: "document", spaceId: targetDoc.spaceId, tags: targetDoc.tags },
      allSpaces,
    );
  } catch (err) {
    rethrowAsResourceNotFound(err, `Target document "${targetDocumentId}" not found`);
  }

  const outgoing = await deps.repos.entityLinkRepo.listOutgoingLinks(
    principal.workspaceId,
    "document",
    sourceDoc.id,
  );
  if (outgoing.some((link) => link.dstType === "document" && link.dstId === targetDoc.id)) {
    return { document: sourceDoc, linked: true, alreadyLinked: true, createdNodeId: null };
  }

  const wikilink = formatDocumentWikilinkTarget(targetDoc);
  if (sourceDoc.kind === "outline") {
    return linkWikilinkToOutline(deps, principal, sourceDoc, wikilink, ctx);
  }

  const trimmed = sourceDoc.contentMarkdown.trimEnd();
  const nextMarkdown = trimmed.length > 0 ? `${trimmed}\n\n${wikilink}\n` : `${wikilink}\n`;
  const updated = await updateDocumentOp(
    deps,
    principal,
    sourceDoc.id,
    {
      contentMarkdown: nextMarkdown,
      expectedVersion: sourceDoc.version,
      changeSummary: `Link ${wikilink}`,
    },
    ctx,
  );

  return { document: updated, linked: true, alreadyLinked: false, createdNodeId: null };
}
