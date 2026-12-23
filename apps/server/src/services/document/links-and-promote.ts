import {
  asDocumentId,
  AUDIT_PRINCIPAL_KINDS,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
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
import { prepareDocumentUpdateWrite } from "../../application/pre-write-guards.ts";
import { deriveDocumentTrustTier } from "../../lib/trust.ts";
import type { Principal } from "../../types.ts";
import { buildSubtreeMarkdown } from "../document-promote.ts";
import {
  assertScope,
  getAllWorkspaceSpaces,
  isWorkspaceOwnerPrincipal,
  rethrowAsResourceNotFound,
  resolveOutlineNodeDocumentId,
} from "../scope-guard.ts";
import { createDocumentInternalOp } from "./create.ts";
import { getDocumentOp } from "./trust-and-props.ts";
import {
  publishDocumentChangeAfterCommit,
  type DocumentServiceDeps,
  type PromoteOutlineSubtreeInput,
  type PromoteOutlineSubtreeResult,
} from "./types.ts";
import { updateDocumentOp } from "./update.ts";

export async function listBacklinksOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  documentId: DocumentId,
): Promise<readonly EntityLinkRecord[]> {
  await getDocumentOp(deps, principal, documentId);
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  const links = await deps.kernel.object.listBacklinks(
    principal.workspaceId,
    "document",
    documentId,
  );
  if (links.length === 0) return [];

  const sourceDocs = new Map<DocumentId, DocumentRecord | null>();
  const uniqueDocIds = [
    ...new Set(
      links
        .filter((link) => link.srcType === CORE_ENTITY_TYPES.byKey.Document)
        .map((link) => asDocumentId(link.srcId)),
    ),
  ];
  await Promise.all(
    uniqueDocIds.map(async (srcId) => {
      const doc = await deps.kernel.proseTree.getDocumentById(principal.workspaceId, srcId);
      sourceDocs.set(srcId, doc);
    }),
  );

  return links.filter((link) => {
    if (link.srcType === CORE_ENTITY_TYPES.byKey.Document) {
      const src = sourceDocs.get(asDocumentId(link.srcId));
      if (!src || src.trashedAt !== null) return false;
      return evaluateScopeAccess(
        principal.scope,
        "read",
        { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: src.spaceId, tags: src.tags, trustTier: src.trustTier },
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
    (await resolveOutlineNodeDocumentId(deps.kernel, principal.workspaceId, nodeId));

  const sourceDoc = await getDocumentOp(deps, principal, sourceDocumentId);
  if (sourceDoc.trashedAt !== null) {
    throw new InkadeError("NOT_FOUND", `Document "${sourceDocumentId}" not found`);
  }

  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  const tags = input.tags ? [...input.tags] : [...sourceDoc.tags];
  const promotedTrustTier = deriveDocumentTrustTier(
    {
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      kind: "article",
      sourceUrl: null,
      sourceMeta: null,
      properties: null,
      lastEditedByType: principal.actorType,
    },
    { isWorkspaceOwner: isWorkspaceOwnerPrincipal(principal) },
  );
  assertScope(
    principal.scope,
    "write",
    { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: input.targetSpaceId, tags, trustTier: promotedTrustTier },
    allSpaces,
  );

  const keepLink = input.keepLinkInNode ?? true;
  if (keepLink) {
    assertScope(
      principal.scope,
      "write",
      {
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        spaceId: sourceDoc.spaceId,
        tags: sourceDoc.tags,
        trustTier: sourceDoc.trustTier,
      },
      allSpaces,
    );
  }

  const nodes = await deps.kernel.proseTree.listOutlineNodes(sourceDocumentId);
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
      kind: DOCUMENT_KINDS.byKey.Article,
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

    updatedNode = await deps.kernel.proseTree.updateOutlineNode(
      principal.workspaceId,
      sourceDocumentId,
      nodeId,
      { contentMarkdown: nextNodeMarkdown },
    );

    publishDocumentChangeAfterCommit(
      deps,
      principal,
      sourceDoc,
      {
        entity: "outline_node",
        action: "updated",
        entityId: updatedNode.id,
        relatedDocumentId: sourceDoc.id,
      },
      ctx,
      { notifyDocumentChanged: false },
    );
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
  const createdNode = await deps.kernel.proseTree.createOutlineNode(
    principal.workspaceId,
    {
      documentId: sourceDoc.id,
      parentNodeId: null,
      contentMarkdown: wikilink,
      authorType: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token ? "agent" : "human",
      authorId: principal.actorId,
    },
    { batchId: batchCtx?.batchId, executionMode: batchCtx?.executionMode },
  );

  publishDocumentChangeAfterCommit(
    deps,
    principal,
    sourceDoc,
    {
      entity: "outline_node",
      action: "created",
      entityId: createdNode.id,
      relatedDocumentId: sourceDoc.id,
    },
    ctx,
  );

  const refreshed =
    (await deps.kernel.proseTree.getDocumentById(principal.workspaceId, sourceDoc.id)) ??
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
    deps.kernel.proseTree.getDocumentById(principal.workspaceId, sourceDocumentId),
    deps.kernel.proseTree.getDocumentById(principal.workspaceId, targetDocumentId),
    getAllWorkspaceSpaces(deps.kernel, principal.workspaceId),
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
      {
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        spaceId: sourceDoc.spaceId,
        tags: sourceDoc.tags,
        trustTier: sourceDoc.trustTier,
      },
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
      {
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        spaceId: targetDoc.spaceId,
        tags: targetDoc.tags,
        trustTier: targetDoc.trustTier,
      },
      allSpaces,
    );
  } catch (err) {
    rethrowAsResourceNotFound(err, `Target document "${targetDocumentId}" not found`);
  }

  const outgoing = await deps.kernel.object.listOutgoingLinks(
    principal.workspaceId,
    "document",
    sourceDoc.id,
  );
  if (outgoing.some((link) => link.dstType === CORE_ENTITY_TYPES.byKey.Document && link.dstId === targetDoc.id)) {
    return { document: sourceDoc, linked: true, alreadyLinked: true, createdNodeId: null };
  }

  const wikilink = formatDocumentWikilinkTarget(targetDoc);
  if (sourceDoc.kind === DOCUMENT_KINDS.byKey.Outline) {
    return linkWikilinkToOutline(deps, principal, sourceDoc, wikilink, ctx);
  }

  const trimmed = sourceDoc.contentMarkdown.trimEnd();
  const nextMarkdown = trimmed.length > 0 ? `${trimmed}\n\n${wikilink}\n` : `${wikilink}\n`;
  const patch = {
    contentMarkdown: nextMarkdown,
    expectedVersion: sourceDoc.version,
    changeSummary: `Link ${wikilink}`,
  };
  const preparedUpdate = await prepareDocumentUpdateWrite(
    deps.kernel,
    principal,
    sourceDoc,
    patch,
    allSpaces,
  );
  const updated = await updateDocumentOp(
    deps,
    principal,
    sourceDoc.id,
    patch,
    preparedUpdate,
    ctx,
  );

  return { document: updated, linked: true, alreadyLinked: false, createdNodeId: null };
}
