import type { DocumentId, SpaceId, WorkspaceSummary } from "@inkade/core";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import {
  compareLexicalAsc,
  compareLexicalDesc,
  hasBootstrappedReplica,
  isStoredDocumentRecord,
  isStoredOutlineNode,
  readReplicaSpaces,
} from "./replica-readers.ts";

/** Derives `WorkspaceSummary` counts from `LocalReplicaStore` for offline sidebar/Library badges. */
export async function readReplicaWorkspaceSummary(
  replicaStore: LocalReplicaStore,
): Promise<WorkspaceSummary | null> {
  const [meta, spaces, docEntities, nodeEntities] = await Promise.all([
    replicaStore.getMeta(),
    readReplicaSpaces(replicaStore, { includeArchived: false }),
    replicaStore.listEntities("document"),
    replicaStore.listEntities("outline_node"),
  ]);
  if (!hasBootstrappedReplica(meta) && spaces.length === 0 && docEntities.length === 0) return null;

  const countBySpace = new Map<SpaceId, number>();
  const tagCounts = new Map<string, number>();
  const dailyDocByDate = new Map<string, DocumentId>();
  const dailyDateByDocId = new Map<DocumentId, string>();
  let unreadDigestDocsCount = 0;

  for (const entity of docEntities) {
    if (!isStoredDocumentRecord(entity.data)) continue;
    const doc = entity.data;
    if (typeof doc.trashedAt === "string" && doc.trashedAt.length > 0) continue;
    if (doc.visibility === "system_hidden" || doc.visibility === "tasks_inbox") continue;
    countBySpace.set(doc.spaceId, (countBySpace.get(doc.spaceId) ?? 0) + 1);
    if (doc.unreadAgentUpdate) unreadDigestDocsCount += 1;
    if (Array.isArray(doc.tags)) {
      for (const rawTag of doc.tags) {
        if (typeof rawTag !== "string") continue;
        const trimmed = rawTag.trim();
        if (trimmed) tagCounts.set(trimmed, (tagCounts.get(trimmed) ?? 0) + 1);
      }
    }
    if (doc.kind === "outline" && typeof doc.dailyDate === "string" && doc.dailyDate.length > 0) {
      dailyDocByDate.set(doc.dailyDate, doc.id);
      dailyDateByDocId.set(doc.id, doc.dailyDate);
    }
  }

  const dailyStats = new Map<
    string,
    { nodeCount: number; openTaskCount: number; completedTaskCount: number }
  >();
  for (const date of dailyDocByDate.keys()) {
    dailyStats.set(date, { nodeCount: 0, openTaskCount: 0, completedTaskCount: 0 });
  }
  for (const entity of nodeEntities) {
    if (!isStoredOutlineNode(entity.data) || entity.data.deletedAt !== null) continue;
    const date = dailyDateByDocId.get(entity.data.documentId);
    const stats = date ? dailyStats.get(date) : undefined;
    if (!stats) continue;
    stats.nodeCount += 1;
    if (entity.data.checked === false) stats.openTaskCount += 1;
    else if (entity.data.checked === true) stats.completedTaskCount += 1;
  }

  const inboxSpace = spaces.find((s) => s.slug === "inbox");
  return {
    spaces: spaces.map((s) => ({
      spaceId: s.id,
      slug: s.slug,
      name: s.name,
      activeCount: countBySpace.get(s.id) ?? 0,
    })),
    inboxCount: inboxSpace ? (countBySpace.get(inboxSpace.id) ?? 0) : 0,
    attentionThreadsCount: 0,
    runningThreadsCount: 0,
    failedThreadsCount: 0,
    waitingThreadsCount: 0,
    unreadDigestDocsCount,
    failedBriefingsCount: 0,
    tags: [...tagCounts.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => (b.count !== a.count ? b.count - a.count : compareLexicalAsc(a.tag, b.tag))),
    dailyActivity: [...dailyDocByDate.entries()]
      .sort(([a], [b]) => compareLexicalDesc(a, b))
      .map(([date, documentId]) => ({
        date,
        documentId,
        ...(dailyStats.get(date) ?? { nodeCount: 0, openTaskCount: 0, completedTaskCount: 0 }),
      })),
  };
}
