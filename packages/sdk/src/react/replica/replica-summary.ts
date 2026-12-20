import {
  deduplicateTags,
  DOCUMENT_KINDS,
  DOCUMENT_VISIBILITIES,
  WORKFLOW_STATE_CATEGORIES,
  type DocumentId,
  type DocumentRecord,
  type SpaceId,
  type WorkflowStateId,
  type WorkflowStateRecord,
  type WorkspaceSummary,
} from "@inkade/core";
import type { LocalReplicaStore, StoredSyncEntity } from "@inkade/sync-engine";
import {
  compareLexicalAsc,
  compareLexicalDesc,
  hasBootstrappedReplica,
  isStoredDocumentRecord,
  isStoredEntityTagRecord,
  isStoredOutlineNode,
  isStoredTaskRecord,
  isStoredWorkflowStateRecord,
} from "./replica-reader-primitives.ts";
import { readReplicaSpaces } from "./replica-readers.ts";

interface DailyStatsBucket {
  nodeCount: number;
  openTaskCount: number;
  completedTaskCount: number;
}

function collectReplicaTagCounts(entityTagEntities: readonly StoredSyncEntity[]): {
  readonly tagCounts: Map<string, number>;
  readonly seenTagEntities: Set<string>;
} {
  const tagCounts = new Map<string, number>();
  const seenTagEntities = new Set<string>();
  for (const entity of entityTagEntities) {
    if (!isStoredEntityTagRecord(entity.data) || entity.data.deletedAt !== null) continue;
    const key = `${entity.data.entityType}:${entity.data.entityId}:${entity.data.tagKey}`;
    if (seenTagEntities.has(key)) continue;
    seenTagEntities.add(key);
    tagCounts.set(entity.data.tagKey, (tagCounts.get(entity.data.tagKey) ?? 0) + 1);
  }
  return { tagCounts, seenTagEntities };
}

function accumulateDocumentStats(
  docEntities: readonly StoredSyncEntity[],
  seenTagEntities: Set<string>,
  tagCounts: Map<string, number>,
): {
  readonly countBySpace: Map<SpaceId, number>;
  readonly unreadDigestDocsCount: number;
  readonly dailyDocByDate: Map<string, DocumentId>;
  readonly dailyDateByDocId: Map<DocumentId, string>;
  readonly pinnedDocuments: readonly NonNullable<WorkspaceSummary["pinnedDocuments"]>[number][];
} {
  const countBySpace = new Map<SpaceId, number>();
  const dailyDocByDate = new Map<string, DocumentId>();
  const dailyDateByDocId = new Map<DocumentId, string>();
  const pinnedCandidates: Array<{
    readonly id: DocumentId;
    readonly spaceId: SpaceId;
    readonly kind: DocumentRecord["kind"];
    readonly title: string;
    readonly updatedAt: string;
  }> = [];
  let unreadDigestDocsCount = 0;

  for (const entity of docEntities) {
    if (!isStoredDocumentRecord(entity.data)) continue;
    const doc = entity.data;
    if ((typeof doc.trashedAt === "string" && doc.trashedAt.length > 0) || doc.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden) {
      continue;
    }
    countBySpace.set(doc.spaceId, (countBySpace.get(doc.spaceId) ?? 0) + 1);
    if (doc.pinned) {
      pinnedCandidates.push({
        id: doc.id,
        spaceId: doc.spaceId,
        kind: doc.kind,
        title: doc.title,
        updatedAt: typeof doc.updatedAt === "string" ? doc.updatedAt : "",
      });
    }
    if (doc.unreadAgentUpdate) unreadDigestDocsCount += 1;
    const inlineTags: readonly string[] = doc.tags ?? [];
    for (const tagKey of deduplicateTags(inlineTags)) {
      const key = `document:${doc.id}:${tagKey}`;
      if (!seenTagEntities.has(key)) {
        seenTagEntities.add(key);
        tagCounts.set(tagKey, (tagCounts.get(tagKey) ?? 0) + 1);
      }
    }
    if (doc.kind === DOCUMENT_KINDS.byKey.Outline && typeof doc.dailyDate === "string" && doc.dailyDate.length > 0) {
      dailyDocByDate.set(doc.dailyDate, doc.id);
      dailyDateByDocId.set(doc.id, doc.dailyDate);
    }
  }
  const pinnedDocuments = pinnedCandidates
    .sort((a, b) => compareLexicalDesc(a.updatedAt, b.updatedAt) || compareLexicalAsc(a.id, b.id))
    .map(({ id, spaceId, kind, title }) => ({ id, spaceId, kind, title }));
  return { countBySpace, unreadDigestDocsCount, dailyDocByDate, dailyDateByDocId, pinnedDocuments };
}

function accumulateDailyActivity(
  nodeEntities: readonly StoredSyncEntity[],
  taskEntities: readonly StoredSyncEntity[],
  statesById: ReadonlyMap<WorkflowStateId, WorkflowStateRecord>,
  dailyDocByDate: ReadonlyMap<string, DocumentId>,
  dailyDateByDocId: ReadonlyMap<DocumentId, string>,
): {
  readonly openTaskCount: number;
  readonly dailyStats: Map<string, DailyStatsBucket>;
} {
  let openTaskCount = 0;
  const dailyStats = new Map<string, DailyStatsBucket>();
  for (const date of dailyDocByDate.keys()) {
    dailyStats.set(date, { nodeCount: 0, openTaskCount: 0, completedTaskCount: 0 });
  }
  for (const entity of nodeEntities) {
    if (!isStoredOutlineNode(entity.data) || entity.data.deletedAt !== null) continue;
    const date = dailyDateByDocId.get(entity.data.documentId);
    const stats = date ? dailyStats.get(date) : undefined;
    if (stats) stats.nodeCount += 1;
  }
  for (const entity of taskEntities) {
    if (!isStoredTaskRecord(entity.data) || entity.data.trashedAt !== null) continue;
    const task = entity.data;
    const isCompleted =
      task.completedAt !== null || statesById.get(task.statusId)?.category === WORKFLOW_STATE_CATEGORIES.byKey.Completed;
    if (!isCompleted) openTaskCount += 1;
    const stats = task.scheduledDate ? dailyStats.get(task.scheduledDate) : undefined;
    if (!stats) continue;
    if (isCompleted) stats.completedTaskCount += 1;
    else stats.openTaskCount += 1;
  }
  return { openTaskCount, dailyStats };
}

/** Derives V2 `WorkspaceSummary` counts purely from `LocalReplicaStore` entity collections. */
export async function readReplicaWorkspaceSummary(
  replicaStore: LocalReplicaStore,
): Promise<WorkspaceSummary | null> {
  const [meta, spaces, docEntities, nodeEntities, taskEntities, stateEntities, entityTagEntities] =
    await Promise.all([
      replicaStore.getMeta(),
      readReplicaSpaces(replicaStore, { includeArchived: false }),
      replicaStore.listEntities("document"),
      replicaStore.listEntities("outline_node"),
      replicaStore.listEntities("task"),
      replicaStore.listEntities("workflow_state"),
      replicaStore.listEntities("entity_tag"),
    ]);

  if (
    !hasBootstrappedReplica(meta) &&
    spaces.length === 0 &&
    docEntities.length === 0 &&
    taskEntities.length === 0
  ) {
    return null;
  }

  const statesById = new Map<WorkflowStateId, WorkflowStateRecord>();
  for (const entity of stateEntities) {
    if (isStoredWorkflowStateRecord(entity.data)) statesById.set(entity.data.id, entity.data);
  }

  const { tagCounts, seenTagEntities } = collectReplicaTagCounts(entityTagEntities);
  const { countBySpace, unreadDigestDocsCount, dailyDocByDate, dailyDateByDocId, pinnedDocuments } =
    accumulateDocumentStats(docEntities, seenTagEntities, tagCounts);
  const { openTaskCount, dailyStats } = accumulateDailyActivity(
    nodeEntities,
    taskEntities,
    statesById,
    dailyDocByDate,
    dailyDateByDocId,
  );

  const inboxSpace = spaces.find((s) => s.slug === "inbox");
  return {
    spaces: spaces.map((s) => ({
      spaceId: s.id,
      slug: s.slug,
      name: s.name,
      activeCount: countBySpace.get(s.id) ?? 0,
    })),
    pinnedDocuments,
    inboxCount: inboxSpace ? (countBySpace.get(inboxSpace.id) ?? 0) : 0,
    openTaskCount,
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
