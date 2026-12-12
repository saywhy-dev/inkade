import {
  asDocumentId,
  asOutlineNodeId,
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
  deps: Pick<DocumentServiceDeps, "repos">,
  principal: Principal,
  srcDoc: DocumentRecord,
  latestVersion: number,
  oldTitle: string,
  oldSlug: string,
  newTitle: string,
  changeSummary: string,
  now: string,
): Promise<boolean> {
  const srcNodes = await deps.repos.outlineRepo.listOutlineNodes(srcDoc.id);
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
      await deps.repos.revisionRepo.ensureOutlineBaselineRevision(
        { id: srcDoc.id, version: latestVersion, createdAt: srcDoc.createdAt },
        now,
      );
      outlineChanged = true;
    }
    await deps.repos.outlineRepo.updateOutlineNode(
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
    await deps.repos.revisionRepo.recordOutlinePostMutationRevision({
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
  deps: Pick<DocumentServiceDeps, "repos">,
  principal: Principal,
  documentId: DocumentId,
  current: DocumentRecord,
  newTitle: string,
  allSpaces: readonly Space[],
): Promise<DocumentRecord[]> {
  const [resolvedLinks, unresolvedLinks] = await Promise.all([
    deps.repos.entityLinkRepo.listBacklinks(principal.workspaceId, "document", documentId),
    deps.repos.entityLinkRepo.listLinks(principal.workspaceId, {
      dstType: "document",
      includeUnresolved: true,
      limit: 500,
    }),
  ]);
  const titleKey = current.title.trim().toLowerCase();
  const slugKey = slugifyTitle(current.slug);
  const sourceDocIdSet = new Set<DocumentId>();
  const outlineNodeIdSet = new Set<OutlineNodeId>();
  for (const link of resolvedLinks) {
    if (link.srcType === "document") sourceDocIdSet.add(asDocumentId(link.srcId));
    else if (link.srcType === "outline_node") outlineNodeIdSet.add(asOutlineNodeId(link.srcId));
  }
  for (const link of unresolvedLinks) {
    if (link.dstId !== null || !link.dstUnresolvedKey) continue;
    const key = link.dstUnresolvedKey.trim().toLowerCase();
    if (key !== titleKey && key !== slugKey) continue;
    if (link.srcType === "document") sourceDocIdSet.add(asDocumentId(link.srcId));
    else if (link.srcType === "outline_node") outlineNodeIdSet.add(asOutlineNodeId(link.srcId));
  }
  if (outlineNodeIdSet.size > 0) {
    const nodeDocIds = await Promise.all(
      [...outlineNodeIdSet].map((nodeId) =>
        deps.repos.outlineRepo.findDocumentIdByNodeId(principal.workspaceId, nodeId),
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
    const srcDoc = await deps.repos.documentRepo.getDocumentById(principal.workspaceId, srcId);
    if (!srcDoc || srcDoc.trashedAt !== null || srcDoc.visibility === "system_hidden") continue;
    if (
      !isUnrestrictedAdmin &&
      !evaluateScopeAccess(
        principal.scope,
        "write",
        { entityType: "document", spaceId: srcDoc.spaceId, tags: srcDoc.tags, trustTier: srcDoc.trustTier },
        allSpaces,
      ).allowed
    ) {
      continue;
    }

    let srcModified = false;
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
        const updatedSrc = await deps.repos.documentRepo.updateDocument(
          principal.workspaceId,
          srcDoc.id,
          {
            contentMarkdown: rewriteRes.markdown,
            changeSummary,
            unreadAgentUpdate: srcDoc.unreadAgentUpdate,
          },
          { actorType: principal.actorType, actorId: principal.actorId },
        );
        latestVersion = updatedSrc.version;
        srcModified = true;
      }
    }

    if (srcDoc.kind === "outline") {
      const outlineChanged = await syncOutlineBacklinkNodes(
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
      if (outlineChanged) srcModified = true;
    }

    if (srcModified) {
      const refreshedSrc = await deps.repos.documentRepo.getDocumentById(
        principal.workspaceId,
        srcDoc.id,
      );
      if (refreshedSrc) touchedSources.push(refreshedSrc);
    }
  }
  return touchedSources;
}
