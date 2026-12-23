import {
  asDocumentId,
  asOutlineNodeId,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  DOCUMENT_VISIBILITIES,
  evaluateScopeAccess,
  rewriteWikilinksTitle,
  slugifyTitle,
  type DocumentId,
  type DocumentRecord,
  type OutlineNodeId,
  type Space,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import { isUnrestrictedAdmin as checkUnrestrictedAdmin } from "../scope-guard.ts";
import type { DocumentServiceDeps } from "./types.ts";

async function syncOutlineBacklinkNodes(
  deps: Pick<DocumentServiceDeps, "kernel">,
  principal: Principal,
  srcDoc: DocumentRecord,
  latestVersion: number,
  oldTitle: string,
  oldSlug: string,
  newTitle: string,
  changeSummary: string,
  now: string,
): Promise<boolean> {
  const srcNodes = await deps.kernel.proseTree.listOutlineNodes(srcDoc.id);
  let outlineChanged = false;
  for (const node of srcNodes) {
    const contentRewrite = rewriteWikilinksTitle(node.contentMarkdown, oldTitle, oldSlug, newTitle);
    const prevNoteMd = node.noteMarkdown ?? "";
    const noteRewrite = prevNoteMd
      ? rewriteWikilinksTitle(prevNoteMd, oldTitle, oldSlug, newTitle)
      : { markdown: "", changed: false };
    if (!contentRewrite.changed && !noteRewrite.changed) {
      continue;
    }
    if (!outlineChanged) {
      await deps.kernel.proseTree.ensureOutlineBaselineRevision(
        { id: srcDoc.id, version: latestVersion, createdAt: srcDoc.createdAt },
        now,
      );
      outlineChanged = true;
    }
    await deps.kernel.proseTree.updateOutlineNode(
      principal.workspaceId,
      srcDoc.id,
      node.id,
      {
        ...(contentRewrite.changed ? { contentMarkdown: contentRewrite.markdown } : {}),
        ...(noteRewrite.changed ? { noteMarkdown: noteRewrite.markdown } : {}),
      },
      { recordRevision: false, timestamp: now },
    );
  }

  if (outlineChanged) {
    await deps.kernel.proseTree.recordOutlinePostMutationRevision({
      documentId: srcDoc.id,
      currentVersion: latestVersion,
      actorType: principal.actorType,
      actorId: principal.actorId,
      changeSummary,
      ts: now,
    });
  }
  return outlineChanged;
}

export async function syncRenamedDocumentBacklinks(
  deps: Pick<DocumentServiceDeps, "kernel">,
  principal: Principal,
  documentId: DocumentId,
  current: DocumentRecord,
  newTitle: string,
  allSpaces: readonly Space[],
): Promise<DocumentRecord[]> {
  const [resolvedLinks, unresolvedLinks] = await Promise.all([
    deps.kernel.object.listBacklinks(principal.workspaceId, "document", documentId),
    deps.kernel.object.listLinks(principal.workspaceId, {
      dstType: CORE_ENTITY_TYPES.byKey.Document,
      includeUnresolved: true,
      limit: 500,
    }),
  ]);
  const titleKey = current.title.trim().toLowerCase();
  const slugKey = slugifyTitle(current.slug);
  const sourceDocIdSet = new Set<DocumentId>();
  const outlineNodeIdSet = new Set<OutlineNodeId>();
  for (const link of resolvedLinks) {
    if (link.srcType === CORE_ENTITY_TYPES.byKey.Document) sourceDocIdSet.add(asDocumentId(link.srcId));
    else if (link.srcType === CORE_ENTITY_TYPES.byKey.OutlineNode) outlineNodeIdSet.add(asOutlineNodeId(link.srcId));
  }
  for (const link of unresolvedLinks) {
    if (link.dstId !== null || !link.dstUnresolvedKey) continue;
    const key = link.dstUnresolvedKey.trim().toLowerCase();
    if (key !== titleKey && key !== slugKey) continue;
    if (link.srcType === CORE_ENTITY_TYPES.byKey.Document) sourceDocIdSet.add(asDocumentId(link.srcId));
    else if (link.srcType === CORE_ENTITY_TYPES.byKey.OutlineNode) outlineNodeIdSet.add(asOutlineNodeId(link.srcId));
  }
  if (outlineNodeIdSet.size > 0) {
    const nodeDocIds = await Promise.all(
      [...outlineNodeIdSet].map((nodeId) =>
        deps.kernel.proseTree.findDocumentIdByNodeId(principal.workspaceId, nodeId),
      ),
    );
    for (const nodeDocId of nodeDocIds) {
      if (nodeDocId) sourceDocIdSet.add(nodeDocId);
    }
  }

  const now = new Date().toISOString();
  const isUnrestrictedAdmin = checkUnrestrictedAdmin(principal);

  const touchedSources: DocumentRecord[] = [];
  for (const srcId of sourceDocIdSet) {
    if (srcId === documentId) continue;
    const srcDoc = await deps.kernel.proseTree.getDocumentById(principal.workspaceId, srcId);
    if (!srcDoc || srcDoc.trashedAt !== null || srcDoc.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden) continue;
    if (
      !isUnrestrictedAdmin &&
      !evaluateScopeAccess(
        principal.scope,
        "write",
        { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: srcDoc.spaceId, tags: srcDoc.tags, trustTier: srcDoc.trustTier },
        allSpaces,
      ).allowed
    ) {
      continue;
    }

    let updatedDoc: DocumentRecord | null = null;
    let outlineChanged = false;
    let latestVersion = srcDoc.version;
    const changeSummary = `Synced wikilink title "${current.title}" -> "${newTitle}"`;

    if (srcDoc.contentMarkdown) {
      const rewriteRes = rewriteWikilinksTitle(
        srcDoc.contentMarkdown,
        current.title,
        current.slug,
        newTitle,
      );
      if (rewriteRes.changed && rewriteRes.markdown !== srcDoc.contentMarkdown) {
        updatedDoc = await deps.kernel.proseTree.updateDocument(
          principal.workspaceId,
          srcDoc.id,
          {
            contentMarkdown: rewriteRes.markdown,
            changeSummary,
            unreadAgentUpdate: srcDoc.unreadAgentUpdate,
          },
          { actorType: principal.actorType, actorId: principal.actorId },
        );
        latestVersion = updatedDoc.version;
      }
    }

    if (srcDoc.kind === DOCUMENT_KINDS.byKey.Outline) {
      outlineChanged = await syncOutlineBacklinkNodes(
        deps,
        principal,
        srcDoc,
        latestVersion,
        current.title,
        current.slug,
        newTitle,
        changeSummary,
        now,
      );
    }

    if (outlineChanged) {
      const refreshedSrc = await deps.kernel.proseTree.getDocumentById(
        principal.workspaceId,
        srcDoc.id,
      );
      if (refreshedSrc) touchedSources.push(refreshedSrc);
    } else if (updatedDoc !== null) {
      touchedSources.push(updatedDoc);
    }
  }
  return touchedSources;
}
