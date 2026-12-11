import {
  asUserId,
  isPlainRecord,
  type PaginatedTaskListResponse,
  type TaskId,
  type TaskRecord,
  type UpdateTaskInput,
} from "@inkade/core";
import { inkadeInvalidations, inkadeQueryKeys } from "@inkade/sdk";
import type { InfiniteData, QueryClient } from "@tanstack/react-query";

function isInfiniteTaskPagesData(
  value: unknown,
): value is InfiniteData<PaginatedTaskListResponse, number> {
  return (
    isPlainRecord(value) &&
    Array.isArray(value.pages) &&
    value.pages.every((p) => isPlainRecord(p) && Array.isArray(p.tasks))
  );
}

export function applyPatchToTaskRecord(task: TaskRecord, patch: UpdateTaskInput): TaskRecord {
  const nowIso = new Date().toISOString();
  let completedAt = task.completedAt;
  if (patch.completed !== undefined) {
    completedAt = patch.completed ? (task.completedAt ?? nowIso) : null;
  }
  let canceledAt = task.canceledAt;
  if (patch.canceled !== undefined) {
    canceledAt = patch.canceled ? (task.canceledAt ?? nowIso) : null;
  }
  let trashedAt = task.trashedAt;
  if (patch.trashed !== undefined) {
    trashedAt = patch.trashed ? (task.trashedAt ?? nowIso) : null;
  }

  return {
    ...task,
    ...(patch.spaceId !== undefined ? { spaceId: patch.spaceId } : {}),
    ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
    ...(patch.milestoneId !== undefined ? { milestoneId: patch.milestoneId } : {}),
    ...(patch.parentTaskId !== undefined ? { parentTaskId: patch.parentTaskId } : {}),
    ...(patch.orderKey !== undefined ? { orderKey: patch.orderKey } : {}),
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.descriptionMarkdown !== undefined
      ? {
          descriptionMarkdown: patch.descriptionMarkdown,
          descriptionText: patch.descriptionMarkdown,
        }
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
    ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
    completedAt,
    canceledAt,
    trashedAt,
    updatedAt: nowIso,
  };
}

export function findTaskInQueryCache(
  queryClient: QueryClient,
  taskId: TaskId,
): TaskRecord | null {
  const direct = queryClient.getQueryData<TaskRecord>(inkadeQueryKeys.task(taskId));
  if (direct) return direct;

  const entries = queryClient.getQueriesData<unknown>({
    queryKey: inkadeQueryKeys.tasksPrefix(),
  });
  for (const [, data] of entries) {
    const list: readonly TaskRecord[] = Array.isArray(data)
      ? (data as readonly TaskRecord[])
      : isInfiniteTaskPagesData(data)
        ? data.pages.flatMap((page) => page.tasks)
        : [];
    const match = list.find((task) => task.id === taskId);
    if (match) return match;
  }
  return null;
}

function isTaskRecordList(value: unknown): value is readonly TaskRecord[] {
  return Array.isArray(value);
}

export function patchTasksQueryCaches(
  queryClient: QueryClient,
  updater: (task: TaskRecord) => TaskRecord | null,
): void {
  const transformList = (items: readonly TaskRecord[]): TaskRecord[] => {
    const next: TaskRecord[] = [];
    for (const item of items) {
      const updated = updater(item);
      if (updated !== null) next.push(updated);
    }
    return next;
  };

  queryClient.setQueriesData<unknown>(
    { queryKey: inkadeQueryKeys.tasksPrefix() },
    (prev: unknown): unknown => {
      if (isTaskRecordList(prev)) {
        return transformList(prev);
      }
      if (isInfiniteTaskPagesData(prev)) {
        return {
          ...prev,
          pages: prev.pages.map((page) => ({
            ...page,
            tasks: transformList(page.tasks),
          })),
        };
      }
      return prev;
    },
  );
}

export function invalidateAllTaskDomainCaches(
  queryClient: QueryClient,
  taskId?: TaskId,
): readonly unknown[] {
  return [
    ...inkadeInvalidations.taskChanged(queryClient, taskId),
    ...inkadeInvalidations.threadBindingChanged(queryClient),
  ];
}
