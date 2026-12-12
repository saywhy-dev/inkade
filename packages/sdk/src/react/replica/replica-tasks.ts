import {
  buildTaskQuerySpec,
  matchesTaskQuerySpec,
  normalizeTagKey,
  type PaginatedTaskListResponse,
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
  isStoredProjectRecord,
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

interface ReplicaTaskRead {
  readonly matched: readonly TaskRecord[];
  readonly complete: boolean;
}

function isTaskThreadBinding(data: unknown): data is {
  readonly target: { readonly entityType: string; readonly entityId: string };
} {
  if (typeof data !== "object" || data === null || !("target" in data)) return false;
  const target = (data as { target?: unknown }).target;
  return (
    typeof target === "object" &&
    target !== null &&
    "entityType" in target &&
    "entityId" in target &&
    typeof (target as { entityType?: unknown }).entityType === "string" &&
    typeof (target as { entityId?: unknown }).entityId === "string"
  );
}

function buildTaskReadContext(
  stateEntities: readonly { readonly data: unknown }[],
  tagEntities: readonly { readonly data: unknown }[],
  projectEntities: readonly { readonly data: unknown }[],
  bindingEntities: readonly { readonly data: unknown }[],
) {
  const statesById = new Map<WorkflowStateId, WorkflowStateRecord>();
  for (const entity of stateEntities) {
    if (isStoredWorkflowStateRecord(entity.data)) statesById.set(entity.data.id, entity.data);
  }
  const tagsById = new Map<string, Set<string>>();
  for (const entity of tagEntities) {
    if (!isStoredEntityTagRecord(entity.data) || entity.data.deletedAt !== null) continue;
    if (entity.data.entityType !== "task") continue;
    const set = tagsById.get(entity.data.entityId) ?? new Set<string>();
    set.add(normalizeTagKey(entity.data.tagKey));
    tagsById.set(entity.data.entityId, set);
  }
  const projectNameById = new Map<string, string>();
  for (const entity of projectEntities) {
    if (isStoredProjectRecord(entity.data)) projectNameById.set(entity.data.id, entity.data.name);
  }
  const boundTaskIds = new Set<string>();
  for (const entity of bindingEntities) {
    if (!isTaskThreadBinding(entity.data)) continue;
    if (entity.data.target.entityType === "task") boundTaskIds.add(entity.data.target.entityId);
  }
  return { statesById, tagsById, projectNameById, boundTaskIds };
}

async function readReplicaTaskMatches(
  replicaStore: LocalReplicaStore,
  params: ListTasksParams = {},
): Promise<ReplicaTaskRead | null> {
  const listFilter = params.spaceId !== undefined ? { spaceId: params.spaceId } : undefined;
  const [meta, taskEntities, stateEntities, tagEntities, projectEntities, bindingEntities] =
    await Promise.all([
      replicaStore.getMeta(),
      replicaStore.listEntities("task", listFilter),
      replicaStore.listEntities("workflow_state"),
      replicaStore.listEntities("entity_tag", { scopeRootType: "task" }),
      replicaStore.listEntities("project"),
      replicaStore.listEntities("thread_binding"),
    ]);

  if (!hasBootstrappedReplica(meta) && taskEntities.length === 0) {
    return null;
  }

  const { statesById, tagsById, projectNameById, boundTaskIds } = buildTaskReadContext(
    stateEntities,
    tagEntities,
    projectEntities,
    bindingEntities,
  );
  const spec = buildTaskQuerySpec(params);
  const matched: TaskRecord[] = [];
  for (const entity of taskEntities) {
    if (!isStoredTaskRecord(entity.data)) continue;
    const task = entity.data;
    const context = {
      tags: [...(tagsById.get(task.id) ?? [])],
      statusCategory: statesById.get(task.statusId)?.category ?? null,
      projectName: task.projectId ? (projectNameById.get(task.projectId) ?? null) : null,
      hasAdeBinding: boundTaskIds.has(task.id),
      today: params.today ?? null,
    };
    if (matchesTaskQuerySpec(task, spec, context)) matched.push(task);
  }
  return { matched: sortReplicaTasks(matched), complete: hasBootstrappedReplica(meta) };
}

function sliceReplicaPage(
  matched: readonly TaskRecord[],
  params: ListTasksParams,
): { readonly tasks: TaskRecord[]; readonly total: number; readonly hasMore: boolean } {
  const offset = params.offset !== undefined && params.offset > 0 ? params.offset : 0;
  const limit = params.limit !== undefined && params.limit >= 0 ? params.limit : undefined;
  const end = limit === undefined ? undefined : offset + limit;
  const tasks = [...matched.slice(offset, end)];
  return { tasks, total: matched.length, hasMore: offset + tasks.length < matched.length };
}

/** Reads and filters first-class `TaskRecord` entities purely from `replicaStore.listEntities("task", ...)`. */
export async function readReplicaTasks(
  replicaStore: LocalReplicaStore,
  params: ListTasksParams = {},
): Promise<TaskRecord[] | null> {
  const read = await readReplicaTaskMatches(replicaStore, params);
  return read === null ? null : sliceReplicaPage(read.matched, params).tasks;
}

export interface ReplicaTaskPage extends PaginatedTaskListResponse {
  /** `false` when the local replica has not finished its full bootstrap scan. */
  readonly complete: boolean;
}

/** Paginates a local replica with the same filter-first/count-second spec as the server. */
export async function readReplicaTaskPage(
  replicaStore: LocalReplicaStore,
  params: ListTasksParams = {},
): Promise<ReplicaTaskPage | null> {
  const read = await readReplicaTaskMatches(replicaStore, params);
  if (read === null) return null;
  const page = sliceReplicaPage(read.matched, params);
  return { ...page, nextCursor: null, complete: read.complete };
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
