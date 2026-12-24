import type { SqliteRepoContext } from "../helpers/common.ts";
import { DocumentOps } from "./prose-tree/document-ops.ts";
import { OutlineOps } from "./prose-tree/outline-ops.ts";
import { PublicSiteOps } from "./prose-tree/public-site-ops.ts";
import { RevisionOps } from "./prose-tree/revision-ops.ts";
import { ShareOps } from "./prose-tree/share-ops.ts";

/**
 * Concrete prose-tree store: every method of the former `document`, `outline`, `revision`,
 * `share`, and `publicSite` repositories (55 methods, zero name collisions) composed into one
 * deep module.
 *
 * `createDocument` / `updateDocument` accept a caller-parsed `parsedDocument` so CommandPipeline
 * `prepare` results are never re-parsed while the SQLite write lock is held.
 */
/**
 * Public method surface of one store part. Class `private readonly ctx` fields are
 * declaration-branded and therefore never part of `keyof`, which keeps the intersection from
 * collapsing to `never`.
 */
type PublicSurface<T> = Pick<T, keyof T>;

export type ProseTreeStore = PublicSurface<DocumentOps> &
  PublicSurface<OutlineOps> &
  PublicSurface<RevisionOps> &
  PublicSurface<ShareOps> &
  PublicSurface<PublicSiteOps>;

export function createProseTreeStore(ctx: SqliteRepoContext): ProseTreeStore {
  const document = new DocumentOps(ctx);
  const outline = new OutlineOps(ctx);
  const revision = new RevisionOps(ctx);
  const share = new ShareOps(ctx);
  const publicSite = new PublicSiteOps(ctx);

  return {
    listDocumentSummaries: (workspaceId, options) => document.listDocumentSummaries(workspaceId, options),
    countDocumentSummaries: (workspaceId, options) => document.countDocumentSummaries(workspaceId, options),
    listDocuments: (workspaceId, options) => document.listDocuments(workspaceId, options),
    listInboxCandidateDocuments: (workspaceId, options) => document.listInboxCandidateDocuments(workspaceId, options),
    countInboxCandidateDocuments: (workspaceId, options) => document.countInboxCandidateDocuments(workspaceId, options),
    getDocumentById: (workspaceId, documentId) => document.getDocumentById(workspaceId, documentId),
    getDocumentSummariesByIds: (workspaceId, ids) => document.getDocumentSummariesByIds(workspaceId, ids),
    getDocumentIndexFreshnessMeta: (workspaceId, id) => document.getDocumentIndexFreshnessMeta(workspaceId, id),
    getDocumentBySlug: (workspaceId, slug) => document.getDocumentBySlug(workspaceId, slug),
    findActiveDocumentsBySlug: (workspaceId, slug, options) => document.findActiveDocumentsBySlug(workspaceId, slug, options),
    findDocumentBySourceUrl: (workspaceId, sourceUrl, options) => document.findDocumentBySourceUrl(workspaceId, sourceUrl, options),
    findActiveDailyDocumentId: (workspaceId, dailyDate) => document.findActiveDailyDocumentId(workspaceId, dailyDate),
    getOrCreateDailyOutline: (workspaceId, dailySpaceId, dailyDate, title) => document.getOrCreateDailyOutline(workspaceId, dailySpaceId, dailyDate, title),
    createDocument: (workspaceId, input, options) => document.createDocument(workspaceId, input, options),
    updateDocument: (workspaceId, documentId, input, options) => document.updateDocument(workspaceId, documentId, input, options),
    attestDocumentOwner: (workspaceId, documentId, input) => document.attestDocumentOwner(workspaceId, documentId, input),
    trashDocument: (workspaceId, documentId) => document.trashDocument(workspaceId, documentId),
    restoreDocument: (workspaceId, documentId) => document.restoreDocument(workspaceId, documentId),
    restoreDocumentCreatedAt: (workspaceId, documentId, createdAt) => document.restoreDocumentCreatedAt(workspaceId, documentId, createdAt),
    restoreDocumentUpdatedAt: (workspaceId, documentId, updatedAt) => document.restoreDocumentUpdatedAt(workspaceId, documentId, updatedAt),
    hardDeleteDocument: (workspaceId, documentId) => document.hardDeleteDocument(workspaceId, documentId),
    markDocumentAgentUpdateRead: (workspaceId, documentId) => document.markDocumentAgentUpdateRead(workspaceId, documentId),
    setDocumentUnreadAgentUpdate: (workspaceId, documentId, unread) => document.setDocumentUnreadAgentUpdate(workspaceId, documentId, unread),
    recordDocumentSeedIdentity: (workspaceId, documentId, input) => document.recordDocumentSeedIdentity(workspaceId, documentId, input),
    listDocumentSeedIdentities: (workspaceId) => document.listDocumentSeedIdentities(workspaceId),
    matchesDocumentSeedFingerprint: (workspaceId, documentId) => document.matchesDocumentSeedFingerprint(workspaceId, documentId),
    addDocumentTags: (workspaceId, documentId, extraTags) => document.addDocumentTags(workspaceId, documentId, extraTags),
    listOutlineNodes: (documentId, options) => outline.listOutlineNodes(documentId, options),
    getOutlineNodeById: (documentId, nodeId) => outline.getOutlineNodeById(documentId, nodeId),
    findDocumentIdByNodeId: (workspaceId, nodeId) => outline.findDocumentIdByNodeId(workspaceId, nodeId),
    createOutlineNode: (workspaceId, input, options) => outline.createOutlineNode(workspaceId, input, options),
    restoreOutlineNodeTimestamps: (workspaceId, documentId, nodeId, createdAt, updatedAt) =>
      outline.restoreOutlineNodeTimestamps(workspaceId, documentId, nodeId, createdAt, updatedAt),
    updateOutlineNode: (workspaceId, documentId, nodeId, input, options) => outline.updateOutlineNode(workspaceId, documentId, nodeId, input, options),
    moveOutlineNode: (workspaceId, documentId, nodeId, input, options) => outline.moveOutlineNode(workspaceId, documentId, nodeId, input, options),
    softDeleteOutlineNode: (workspaceId, documentId, nodeId, options) => outline.softDeleteOutlineNode(workspaceId, documentId, nodeId, options),
    markNodesRolledOver: (nodeIds, toDocumentId, updatedAt) => outline.markNodesRolledOver(nodeIds, toDocumentId, updatedAt),
    upsertOutlineNodeFromSnapshot: (documentId, snap, computed) => outline.upsertOutlineNodeFromSnapshot(documentId, snap, computed),
    findOutlineNodeByIdInWorkspace: (workspaceId, nodeId, options) => outline.findOutlineNodeByIdInWorkspace(workspaceId, nodeId, options),
    listMirrorNodesOf: (workspaceId, sourceNodeId) => outline.listMirrorNodesOf(workspaceId, sourceNodeId),
    searchOutlineNodes: (workspaceId, query, options) => outline.searchOutlineNodes(workspaceId, query, options),
    searchOutlineNodesPage: (workspaceId, query, options) => outline.searchOutlineNodesPage(workspaceId, query, options),
    listWorkspaceMirrorNodePairs: (workspaceId) => outline.listWorkspaceMirrorNodePairs(workspaceId),
    listRevisions: (documentId, options) => revision.listRevisions(documentId, options),
    listRevisionsPage: (documentId, options) => revision.listRevisionsPage(documentId, options),
    listRevisionSummariesPage: (documentId, options) => revision.listRevisionSummariesPage(documentId, options),
    getRevision: (documentId, version) => revision.getRevision(documentId, version),
    getRevisionId: (documentId, version) => revision.getRevisionId(documentId, version),
    getRevisionById: (revisionId) => revision.getRevisionById(revisionId),
    getLatestRevision: (documentId) => revision.getLatestRevision(documentId),
    getLatestRevisionId: (documentId) => revision.getLatestRevisionId(documentId),
    createRevision: (input) => revision.createRevision(input),
    markRevisionsReversed: (revisionIds, reversedByAuditId) => revision.markRevisionsReversed(revisionIds, reversedByAuditId),
    ensureOutlineBaselineRevision: (doc, ts) => revision.ensureOutlineBaselineRevision(doc, ts),
    recordOutlinePostMutationRevision: (input) => revision.recordOutlinePostMutationRevision(input),
    listShareLinks: (workspaceId, documentId) => share.listShareLinks(workspaceId, documentId),
    getShareLinkById: (workspaceId, shareLinkId) => share.getShareLinkById(workspaceId, shareLinkId),
    getShareLinkByToken: (token) => share.getShareLinkByToken(token),
    createShareLink: (workspaceId, input, options) => share.createShareLink(workspaceId, input, options),
    revokeShareLink: (workspaceId, shareLinkId) => share.revokeShareLink(workspaceId, shareLinkId),
    listActiveShareLinksByWorkspace: (workspaceId) => share.listActiveShareLinksByWorkspace(workspaceId),
    listPublicSites: (workspaceId) => publicSite.listPublicSites(workspaceId),
    getPublicSiteById: (workspaceId, siteId) => publicSite.getPublicSiteById(workspaceId, siteId),
    getPublicSiteBySlug: (slug) => publicSite.getPublicSiteBySlug(slug),
    createPublicSite: (workspaceId, input, options) => publicSite.createPublicSite(workspaceId, input, options),
    updatePublicSite: (workspaceId, siteId, input) => publicSite.updatePublicSite(workspaceId, siteId, input),
    deletePublicSite: (workspaceId, siteId) => publicSite.deletePublicSite(workspaceId, siteId),
  };
}
