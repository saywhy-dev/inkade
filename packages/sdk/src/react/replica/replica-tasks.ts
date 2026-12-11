import {
  asDocumentTaskId,
  asOutlineNodeId,
  classifyTaskBucket,
  extractMarkdownTasks,
  normalizeTagKey,
  slotForScheduledStartMin,
  todayLocalDateString,
  type DocumentId,
  type DocumentRecord,
  type OutlineNode,
  type OutlineNodeId,
  type WorkspaceTaskItem,
  type WorkspaceTaskSubtask,
} from "@inkade/core";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import type { ListTasksParams } from "../../client.ts";
import {
  compareLexicalAsc,
  hasBootstrappedReplica,
  isStoredDocumentRecord,
  isStoredOutlineNode,
} from "./replica-readers.ts";

const REPLICA_TASK_PRIORITY_RANK: Readonly<Record<string, number>> = {
  p1: 1,
  p2: 2,
  p3: 3,
  p4: 4,
  none: 5,
};

interface ReplicaTaskFilterPredicates {
  readonly docMatches: (doc: DocumentRecord) => boolean;
  readonly taskMatches: (task: {
    readonly completed: boolean;
    readonly priority: OutlineNode["priority"];
    readonly scheduledDate: string | null;
    readonly dueDate: string | null;
  }) => boolean;
}

function sortReplicaTaskItems(items: WorkspaceTaskItem[]): WorkspaceTaskItem[] {
  return [...items].sort((a, b) => {
    const schedA = a.node.scheduledDate ?? "9999-12-31";
    const schedB = b.node.scheduledDate ?? "9999-12-31";
    if (schedA !== schedB) return compareLexicalAsc(schedA, schedB);
    const startA = a.node.scheduledStartMin ?? 9999;
    const startB = b.node.scheduledStartMin ?? 9999;
    if (startA !== startB) return startA - startB;
    const rankA = REPLICA_TASK_PRIORITY_RANK[a.node.priority ?? "none"] ?? 5;
    const rankB = REPLICA_TASK_PRIORITY_RANK[b.node.priority ?? "none"] ?? 5;
    if (rankA !== rankB) return rankA - rankB;
    return compareLexicalAsc(a.node.orderKey, b.node.orderKey);
  });
}

function buildTaskFilterPredicates(params: ListTasksParams): ReplicaTaskFilterPredicates {
  const normalizedTag = params.tag !== undefined ? normalizeTagKey(params.tag) : null;
  const todayIso = todayLocalDateString();
  const statusFilter = params.status ?? "all";
  const includeAnytime = params.includeAnytime !== false;

  return {
    docMatches(doc) {
      if (params.spaceId !== undefined && doc.spaceId !== params.spaceId) return false;
      if (normalizedTag !== null) {
        const tags = Array.isArray(doc.tags) ? doc.tags : [];
        if (!tags.some((t) => typeof t === "string" && normalizeTagKey(t) === normalizedTag)) {
          return false;
        }
      }
      return true;
    },
    taskMatches(task) {
      if (statusFilter === "open" && task.completed) return false;
      if (statusFilter === "completed" && !task.completed) return false;
      if (params.priority !== undefined && (task.priority ?? null) !== params.priority) return false;
      if (params.scheduledDate !== undefined && task.scheduledDate !== params.scheduledDate) {
        return false;
      }
      if (params.dueDate !== undefined && task.dueDate !== params.dueDate) return false;
      if (!includeAnytime && task.scheduledDate === null && task.dueDate === null) return false;
      if (params.bucket !== undefined) {
        const itemBucket = classifyTaskBucket(
          {
            checked: task.completed,
            scheduledDate: task.scheduledDate,
            dueDate: task.dueDate,
          },
          todayIso,
        );
        if (itemBucket !== params.bucket) return false;
      }
      return true;
    },
  };
}

function toTaskDocumentSummary(doc: DocumentRecord): WorkspaceTaskItem["document"] {
  return {
    id: doc.id,
    title: doc.title,
    kind: doc.kind,
    spaceId: doc.spaceId,
    dailyDate: doc.dailyDate,
    tags: Array.isArray(doc.tags) ? doc.tags : [],
  };
}

function collectOutlineReplicaTasks(
  outlineNodes: readonly OutlineNode[],
  subtasksByParent: ReadonlyMap<OutlineNodeId, readonly WorkspaceTaskSubtask[]>,
  activeDocs: ReadonlyMap<DocumentId, DocumentRecord>,
  predicates: ReplicaTaskFilterPredicates,
  docIdFilter?: DocumentId,
): WorkspaceTaskItem[] {
  const items: WorkspaceTaskItem[] = [];
  for (const node of outlineNodes) {
    if (node.checked === null) continue;
    if (docIdFilter !== undefined && node.documentId !== docIdFilter && node.sourceDocId !== docIdFilter) {
      continue;
    }
    const doc = activeDocs.get(node.documentId);
    if (!doc || !predicates.docMatches(doc)) continue;
    const effectiveScheduledDate = node.scheduledDate ?? doc.dailyDate ?? null;
    if (
      !predicates.taskMatches({
        completed: node.checked === true,
        priority: node.priority ?? null,
        scheduledDate: effectiveScheduledDate,
        dueDate: node.dueDate ?? null,
      })
    ) {
      continue;
    }
    const subtasks = subtasksByParent.get(node.id);
    items.push({
      taskId: node.id,
      sourceEngine: "outline",
      blockKey: node.id,
      lineIndex: null,
      node:
        effectiveScheduledDate !== node.scheduledDate
          ? { ...node, scheduledDate: effectiveScheduledDate }
          : node,
      document: toTaskDocumentSummary(doc),
      bindings: [],
      ...(subtasks && subtasks.length > 0 ? { subtasks } : {}),
    });
  }
  return items;
}

function collectMarkdownReplicaTasks(
  activeDocs: ReadonlyMap<DocumentId, DocumentRecord>,
  predicates: ReplicaTaskFilterPredicates,
  docIdFilter?: DocumentId,
): WorkspaceTaskItem[] {
  const items: WorkspaceTaskItem[] = [];
  for (const doc of activeDocs.values()) {
    if (docIdFilter !== undefined && doc.id !== docIdFilter) continue;
    if (doc.kind === "outline" || !predicates.docMatches(doc)) continue;
    const md = typeof doc.contentMarkdown === "string" ? doc.contentMarkdown : "";
    if (!md.includes("[ ]") && !md.includes("[x]") && !md.includes("[X]")) continue;
    for (const task of extractMarkdownTasks(md)) {
      if (
        !predicates.taskMatches({
          completed: task.completed,
          priority: task.priority,
          scheduledDate: task.scheduledDate,
          dueDate: task.dueDate,
        })
      ) {
        continue;
      }
      const syntheticId = asDocumentTaskId(`tsk_${doc.id}_${task.blockKey}`);
      const syntheticNode: OutlineNode = {
        id: asOutlineNodeId(syntheticId),
        documentId: doc.id,
        parentNodeId: null,
        orderKey: String(task.lineIndex).padStart(6, "0"),
        contentMarkdown: task.bodyMarkdown.trim().length > 0 ? task.bodyMarkdown : task.title,
        contentText: task.title,
        noteMarkdown: "",
        noteText: "",
        checked: task.completed,
        collapsed: false,
        authorType: "human",
        authorId: null,
        sourceBindingId: null,
        ...(task.priority ? { priority: task.priority } : {}),
        ...(task.scheduledDate ? { scheduledDate: task.scheduledDate } : {}),
        ...(task.scheduledStartMin !== null
          ? {
              scheduledStartMin: task.scheduledStartMin,
              scheduledSlot: slotForScheduledStartMin(task.scheduledStartMin),
            }
          : {}),
        ...(task.durationMin !== null ? { durationMin: task.durationMin } : {}),
        ...(task.dueDate ? { dueDate: task.dueDate } : {}),
        ...(task.recurrenceRule ? { recurrenceRule: task.recurrenceRule } : {}),
        createdAt: doc.updatedAt,
        updatedAt: doc.updatedAt,
        deletedAt: null,
      };
      items.push({
        taskId: syntheticId,
        sourceEngine: "markdown",
        blockKey: task.blockKey,
        lineIndex: task.lineIndex,
        node: syntheticNode,
        document: toTaskDocumentSummary(doc),
        bindings: [],
      });
    }
  }
  return items;
}

/**
 * Derives workspace tasks (outline checkbox nodes + markdown tasks in article/clip documents)
 * from `LocalReplicaStore`, matching server filter and bucket semantics when offline.
 */
export async function readReplicaTasks(
  replicaStore: LocalReplicaStore,
  params: ListTasksParams = {},
): Promise<WorkspaceTaskItem[] | null> {
  const [meta, docEntities, nodeEntities] = await Promise.all([
    replicaStore.getMeta(),
    replicaStore.listEntities("document"),
    replicaStore.listEntities("outline_node"),
  ]);

  if (!hasBootstrappedReplica(meta) && docEntities.length === 0 && nodeEntities.length === 0) {
    return null;
  }

  const activeDocs = new Map<DocumentId, DocumentRecord>();
  for (const entity of docEntities) {
    if (!isStoredDocumentRecord(entity.data)) continue;
    const doc = entity.data;
    if (typeof doc.trashedAt === "string" && doc.trashedAt.length > 0) continue;
    if (doc.visibility === "system_hidden") continue;
    activeDocs.set(doc.id, doc);
  }

  const subtasksByParent = new Map<OutlineNodeId, WorkspaceTaskSubtask[]>();
  const outlineNodes: OutlineNode[] = [];
  for (const entity of nodeEntities) {
    if (!isStoredOutlineNode(entity.data) || entity.data.deletedAt !== null) continue;
    const node = entity.data;
    outlineNodes.push(node);
    if (node.parentNodeId && node.checked !== null) {
      const list = subtasksByParent.get(node.parentNodeId) ?? [];
      list.push({
        id: node.id,
        contentMarkdown: node.contentMarkdown,
        contentText: node.contentText,
        checked: node.checked === true,
      });
      subtasksByParent.set(node.parentNodeId, list);
    }
  }

  const predicates = buildTaskFilterPredicates(params);
  const items: WorkspaceTaskItem[] = [
    ...(params.sourceEngine === undefined || params.sourceEngine === "outline"
      ? collectOutlineReplicaTasks(outlineNodes, subtasksByParent, activeDocs, predicates, params.docId)
      : []),
    ...(params.sourceEngine === undefined || params.sourceEngine === "markdown"
      ? collectMarkdownReplicaTasks(activeDocs, predicates, params.docId)
      : []),
  ];

  const sorted = sortReplicaTaskItems(items);
  const offset = params.offset !== undefined && params.offset > 0 ? params.offset : 0;
  const end = params.limit !== undefined && params.limit >= 0 ? offset + params.limit : undefined;
  return sorted.slice(offset, end);
}
