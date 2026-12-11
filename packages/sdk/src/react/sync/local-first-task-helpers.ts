import type { QueryClient } from "@tanstack/react-query";
import {
  asUserId,
  deduplicateTags,
  markdownToPlainText,
  type CreateTaskInput,
  type TaskId,
  type TaskRecord,
  type UpdateTaskInput,
} from "@inkade/core";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { readReplicaTask, readReplicaTasks } from "../replica/replica-tasks.ts";
import {
  resolveDefaultTaskStatusId,
  resolveWorkspaceId,
} from "./sync-hook-helpers.ts";

export function resolveTaskScopeRoot(task: Pick<TaskRecord, "spaceId" | "projectId">): {
  readonly scopeRootType: "space" | "project";
  readonly scopeRootId: string;
} {
  return task.projectId
    ? { scopeRootType: "project", scopeRootId: task.projectId }
    : { scopeRootType: "space", scopeRootId: task.spaceId };
}

export async function syncTaskListCaches(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore | null,
): Promise<void> {
  if (!replicaStore) return;
  const tasks = await readReplicaTasks(replicaStore);
  if (tasks !== null) {
    queryClient.setQueryData(inkadeQueryKeys.tasks({}), tasks);
  }
}

export async function buildOptimisticTaskRecord(
  replicaStore: LocalReplicaStore | null,
  queryClient: QueryClient,
  taskId: TaskId,
  input: CreateTaskInput,
  nowIso: string,
): Promise<TaskRecord> {
  const workspaceId = await resolveWorkspaceId(replicaStore, queryClient);
  const statusId = input.statusId ?? (await resolveDefaultTaskStatusId(replicaStore, queryClient));
  const descriptionMarkdown = input.descriptionMarkdown ?? "";
  return {
    id: taskId,
    workspaceId,
    spaceId: input.spaceId,
    projectId: input.projectId ?? null,
    milestoneId: input.milestoneId ?? null,
    parentTaskId: input.parentTaskId ?? null,
    treeDepth: 0,
    sequenceNumber: null,
    taskKey: null,
    orderKey: input.orderKey ?? "a0",
    title: input.title,
    descriptionMarkdown,
    descriptionText: markdownToPlainText(descriptionMarkdown),
    statusId,
    cancelRevertStatusId: null,
    priority: input.priority ?? "none",
    assigneeId: input.assigneeId ? asUserId(input.assigneeId) : null,
    delegatedBindingId: null,
    reporterId: null,
    estimate: input.estimate ?? null,
    scheduledDate: input.scheduledDate ?? null,
    scheduledSlot: input.scheduledSlot ?? null,
    scheduledStartMin: input.scheduledStartMin ?? null,
    durationMin: input.durationMin ?? null,
    dueDate: input.dueDate ?? null,
    dueTimeMin: input.dueTimeMin ?? null,
    timezone: input.timezone ?? "UTC",
    recurrenceRule: input.recurrenceRule ?? null,
    recurrenceMode: input.recurrenceMode ?? "schedule",
    spawnedNextTaskId: null,
    sourceKind: input.sourceKind ?? "native",
    trustTier: "owner_authored",
    properties: input.properties ?? null,
    tags: deduplicateTags(input.tags ?? []),
    version: 1,
    completedAt: null,
    canceledAt: null,
    trashedAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

export function applyOptimisticTaskPatch(
  existing: TaskRecord,
  patch: UpdateTaskInput,
  nowIso: string,
): TaskRecord {
  const descriptionMarkdown = patch.descriptionMarkdown ?? existing.descriptionMarkdown;
  let completedAt = existing.completedAt;
  if (patch.completed === true) completedAt = existing.completedAt ?? nowIso;
  else if (patch.completed === false) completedAt = null;
  let canceledAt = existing.canceledAt;
  if (patch.canceled === true) canceledAt = existing.canceledAt ?? nowIso;
  else if (patch.canceled === false) canceledAt = null;
  let trashedAt = existing.trashedAt;
  if (patch.trashed === true) trashedAt = existing.trashedAt ?? nowIso;
  else if (patch.trashed === false) trashedAt = null;
  return {
    ...existing,
    ...(patch.spaceId !== undefined ? { spaceId: patch.spaceId } : {}),
    ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
    ...(patch.milestoneId !== undefined ? { milestoneId: patch.milestoneId } : {}),
    ...(patch.parentTaskId !== undefined ? { parentTaskId: patch.parentTaskId } : {}),
    ...(patch.orderKey !== undefined ? { orderKey: patch.orderKey } : {}),
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.descriptionMarkdown !== undefined
      ? { descriptionMarkdown, descriptionText: markdownToPlainText(descriptionMarkdown) }
      : {}),
    ...(patch.statusId !== undefined ? { statusId: patch.statusId } : {}),
    ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
    ...(patch.assigneeId !== undefined
      ? { assigneeId: patch.assigneeId ? asUserId(patch.assigneeId) : null }
      : {}),
    ...(patch.estimate !== undefined ? { estimate: patch.estimate } : {}),
    ...(patch.scheduledDate !== undefined ? { scheduledDate: patch.scheduledDate } : {}),
    ...(patch.scheduledSlot !== undefined ? { scheduledSlot: patch.scheduledSlot } : {}),
    ...(patch.scheduledStartMin !== undefined ? { scheduledStartMin: patch.scheduledStartMin } : {}),
    ...(patch.durationMin !== undefined ? { durationMin: patch.durationMin } : {}),
    ...(patch.dueDate !== undefined ? { dueDate: patch.dueDate } : {}),
    ...(patch.dueTimeMin !== undefined ? { dueTimeMin: patch.dueTimeMin } : {}),
    ...(patch.timezone !== undefined ? { timezone: patch.timezone } : {}),
    ...(patch.recurrenceRule !== undefined ? { recurrenceRule: patch.recurrenceRule } : {}),
    ...(patch.recurrenceMode !== undefined ? { recurrenceMode: patch.recurrenceMode } : {}),
    ...(patch.properties !== undefined ? { properties: patch.properties } : {}),
    ...(patch.tags !== undefined ? { tags: deduplicateTags(patch.tags) } : {}),
    completedAt,
    canceledAt,
    trashedAt,
    updatedAt: nowIso,
  };
}

export async function loadExistingTask(
  replicaStore: LocalReplicaStore | null,
  queryClient: QueryClient,
  taskId: TaskId,
): Promise<TaskRecord | null> {
  if (replicaStore) {
    const fromReplica = await readReplicaTask(replicaStore, taskId);
    if (fromReplica) return fromReplica;
  }
  return queryClient.getQueryData<TaskRecord>(inkadeQueryKeys.task(taskId)) ?? null;
}
