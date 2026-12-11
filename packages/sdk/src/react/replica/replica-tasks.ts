import {
  normalizeTagKey,
  type TaskId,
  type TaskRecord,
  type WorkflowStateId,
  type WorkflowStateRecord,
} from "@inkade/core";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import type { ListTasksParams } from "../../client.ts";
import {
  compareLexicalAsc,
  hasBootstrappedReplica,
  isStoredEntityTagRecord,
  isStoredTaskRecord,
  isStoredWorkflowStateRecord,
} from "./replica-reader-primitives.ts";

const REPLICA_TASK_PRIORITY_RANK: Readonly<Record<string, number>> = {
  p1: 1,
  p2: 2,
  p3: 3,
  p4: 4,
  none: 5,
};

function sortReplicaTasks(tasks: readonly TaskRecord[]): TaskRecord[] {
  return [...tasks].sort((a, b) => {
    const schedA = a.scheduledDate ?? "9999-12-31";
    const schedB = b.scheduledDate ?? "9999-12-31";
    if (schedA !== schedB) return compareLexicalAsc(schedA, schedB);
    const startA = a.scheduledStartMin ?? 9999;
    const startB = b.scheduledStartMin ?? 9999;
    if (startA !== startB) return startA - startB;
    const rankA = REPLICA_TASK_PRIORITY_RANK[a.priority] ?? 5;
    const rankB = REPLICA_TASK_PRIORITY_RANK[b.priority] ?? 5;
    if (rankA !== rankB) return rankA - rankB;
    const orderCmp = compareLexicalAsc(a.orderKey, b.orderKey);
    return orderCmp !== 0 ? orderCmp : compareLexicalAsc(a.id, b.id);
  });
}

function isTaskCompleted(
  task: TaskRecord,
  statesById: ReadonlyMap<WorkflowStateId, WorkflowStateRecord>,
): boolean {
  if (task.completedAt !== null) return true;
  return statesById.get(task.statusId)?.category === "completed";
}

function matchesTaskScalarFields(task: TaskRecord, params: ListTasksParams): boolean {
  const checks: ReadonlyArray<readonly [unknown, unknown]> = [
    [params.spaceId, task.spaceId],
    [params.projectId, task.projectId],
    [params.milestoneId, task.milestoneId],
    [params.parentTaskId, task.parentTaskId],
    [params.statusId, task.statusId],
    [params.priority, task.priority],
    [params.assigneeId, task.assigneeId],
    [params.delegatedBindingId, task.delegatedBindingId],
    [params.scheduledDate, task.scheduledDate],
    [params.dueDate, task.dueDate],
  ];
  for (const [expected, actual] of checks) {
    if (expected !== undefined && actual !== expected) return false;
  }
  return true;
}

function matchesTaskTag(
  task: TaskRecord,
  taskTagsById: ReadonlyMap<string, ReadonlySet<string>>,
  normalizedTag: string,
): boolean {
  if (taskTagsById.get(task.id)?.has(normalizedTag)) return true;
  const inlineTags: readonly string[] = task.tags ?? [];
  return inlineTags.some((tag) => typeof tag === "string" && normalizeTagKey(tag) === normalizedTag);
}

function matchesTaskText(task: TaskRecord, normalizedQuery: string): boolean {
  const haystacks = [task.title, task.descriptionText, task.taskKey ?? ""];
  return haystacks.some((value) => value.toLowerCase().includes(normalizedQuery));
}

function matchesTaskFilter(
  task: TaskRecord,
  params: ListTasksParams,
  statesById: ReadonlyMap<WorkflowStateId, WorkflowStateRecord>,
  taskTagsById: ReadonlyMap<string, ReadonlySet<string>>,
  normalizedTag: string | null,
  normalizedQuery: string | null,
): boolean {
  if (!params.includeTrashed && task.trashedAt !== null) return false;
  if (!params.includeCompleted && isTaskCompleted(task, statesById)) return false;
  if (!matchesTaskScalarFields(task, params)) return false;
  if (params.statusCategory !== undefined) {
    const state = statesById.get(task.statusId);
    if (!state || state.category !== params.statusCategory) return false;
  }
  if (normalizedTag !== null && !matchesTaskTag(task, taskTagsById, normalizedTag)) return false;
  if (normalizedQuery && !matchesTaskText(task, normalizedQuery)) return false;
  return true;
}

/** Reads and filters first-class `TaskRecord` entities purely from `replicaStore.listEntities("task", ...)`. */
export async function readReplicaTasks(
  replicaStore: LocalReplicaStore,
  params: ListTasksParams = {},
): Promise<TaskRecord[] | null> {
  const listFilter = {
    ...(params.spaceId !== undefined ? { spaceId: params.spaceId } : {}),
    ...(params.projectId !== undefined
      ? { scopeRootType: "project" as const, scopeRootId: params.projectId }
      : {}),
  };
  const [meta, taskEntities, stateEntities, entityTagEntities] = await Promise.all([
    replicaStore.getMeta(),
    replicaStore.listEntities("task", Object.keys(listFilter).length > 0 ? listFilter : undefined),
    replicaStore.listEntities("workflow_state"),
    replicaStore.listEntities("entity_tag", { scopeRootType: "task" }),
  ]);

  if (!hasBootstrappedReplica(meta) && taskEntities.length === 0) {
    return null;
  }

  const statesById = new Map<WorkflowStateId, WorkflowStateRecord>();
  for (const entity of stateEntities) {
    if (isStoredWorkflowStateRecord(entity.data)) {
      statesById.set(entity.data.id, entity.data);
    }
  }

  const taskTagsById = new Map<string, Set<string>>();
  for (const entity of entityTagEntities) {
    if (!isStoredEntityTagRecord(entity.data) || entity.data.deletedAt !== null) continue;
    if (entity.data.entityType !== "task") continue;
    let set = taskTagsById.get(entity.data.entityId);
    if (!set) {
      set = new Set<string>();
      taskTagsById.set(entity.data.entityId, set);
    }
    set.add(normalizeTagKey(entity.data.tagKey));
  }

  const normalizedTag = params.tag !== undefined ? normalizeTagKey(params.tag) : null;
  const normalizedQuery = params.q?.trim().toLowerCase() || null;

  const matched: TaskRecord[] = [];
  for (const entity of taskEntities) {
    if (!isStoredTaskRecord(entity.data)) continue;
    if (
      matchesTaskFilter(
        entity.data,
        params,
        statesById,
        taskTagsById,
        normalizedTag,
        normalizedQuery,
      )
    ) {
      matched.push(entity.data);
    }
  }

  const sorted = sortReplicaTasks(matched);
  const offset = params.offset !== undefined && params.offset > 0 ? params.offset : 0;
  const end = params.limit !== undefined && params.limit >= 0 ? offset + params.limit : undefined;
  return sorted.slice(offset, end);
}

export async function readReplicaTask(
  replicaStore: LocalReplicaStore,
  taskId: TaskId,
): Promise<TaskRecord | null> {
  const entity = await replicaStore.getEntity("task", taskId);
  return entity && isStoredTaskRecord(entity.data) ? entity.data : null;
}

export async function readReplicaTaskSubtasks(
  replicaStore: LocalReplicaStore,
  parentTaskId: TaskId,
): Promise<TaskRecord[]> {
  return (await readReplicaTasks(replicaStore, { parentTaskId, includeCompleted: true })) ?? [];
}
