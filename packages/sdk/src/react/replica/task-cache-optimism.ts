import type {
  QueryClient,
  UseMutationOptions,
} from "@tanstack/react-query";
import type {
  CalendarScheduledTaskItem,
  CreateTaskInput,
  TaskId,
  TaskQuerySpec,
  TaskRecord,
  UpdateTaskInput,
  WorkflowStateCategory,
} from "@inkade/core";
import {
  buildTaskQuerySpec,
  isPlainRecord,
  isTaskScheduleSpanValid,
  matchesTaskQuerySpec,
  WORKFLOW_STATE_CATEGORIES,
} from "@inkade/core/pure";
import type { ListTasksParams } from "../../client.ts";
import {
  inkadeInvalidations,
  invalidateQueryKeyPreservingActiveFetchMore,
} from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { applyOptimisticTaskPatch } from "../sync/local-first-task-helpers.ts";
import {
  resolveCalendarOverviewTarget,
  sortCalendarScheduledTaskItems,
  taskMatchesCalendarWindow,
  toCalendarScheduledTaskItem,
  toCalendarYmd,
} from "./calendar-projection-helpers.ts";
import {
  beginOptimisticMutation,
  buildOptimisticTaskRecordSync,
  captureTaskCacheSnapshot,
  findTaskInQueryClient,
  finishOptimisticMutationAndCheckOverlap,
  isInfiniteTaskData,
  isPaginatedTaskData,
  resolveTaskStatusIdForCategorySync,
  resolveWorkflowStateCategorySync,
  restoreTaskCacheSnapshot,
  searchTaskInCollection,
  type OptimisticMutationToken,
  type QuerySnapshotEntry,
  type TaskCacheSnapshot,
} from "./task-cache-snapshot.ts";

export type { TaskCacheSnapshot } from "./task-cache-snapshot.ts";

interface OptimisticTaskMutationContext {
  readonly snapshot: TaskCacheSnapshot;
  readonly tempId?: TaskId | undefined;
  readonly callerContext: unknown;
  readonly concurrencyToken?: OptimisticMutationToken | undefined;
}

function restoreSingleTaskKeyEntry(
  queryClient: QueryClient,
  entry: QuerySnapshotEntry,
  tempId: TaskId | undefined,
): void {
  const keyTaskId = entry.queryKey[2];
  if (!entry.existed || (tempId !== undefined && keyTaskId === tempId)) {
    queryClient.removeQueries({ queryKey: entry.queryKey, exact: true });
    return;
  }
  queryClient.setQueryData(entry.queryKey, entry.data);
}

function restoreCalendarOverviewEntryForTasks(
  queryClient: QueryClient,
  entry: QuerySnapshotEntry,
  taskIds: ReadonlySet<TaskId>,
): void {
  const currentOverview = resolveCalendarOverviewTarget(
    queryClient.getQueryData(entry.queryKey),
  );
  const snapshotOverview = resolveCalendarOverviewTarget(entry.data);
  if (!currentOverview || !snapshotOverview) return;
  const snapshotItemsById = new Map<TaskId, CalendarScheduledTaskItem>();
  for (const item of snapshotOverview.tasks) {
    if (taskIds.has(item.taskId)) {
      snapshotItemsById.set(item.taskId, item);
    }
  }
  const nextTasks = currentOverview.tasks.filter((item) => !taskIds.has(item.taskId));
  for (const taskId of taskIds) {
    const prevItem = snapshotItemsById.get(taskId);
    if (prevItem) nextTasks.push(prevItem);
  }
  queryClient.setQueryData(entry.queryKey, {
    ...currentOverview,
    tasks: sortCalendarScheduledTaskItems(nextTasks),
  });
}

function restoreTaskSnapshotForAffectedTasks(
  queryClient: QueryClient,
  snapshot: TaskCacheSnapshot | undefined,
  tempId: TaskId | undefined,
): void {
  if (!snapshot) return;
  const taskIds = new Set<TaskId>([
    ...(snapshot.affectedTaskIds ?? []),
    ...(tempId ? [tempId] : []),
  ]);
  if (taskIds.size === 0) return;

  for (const entry of snapshot.entries) {
    if (
      entry.queryKey.length === 3 &&
      entry.queryKey[0] === "inkade" &&
      entry.queryKey[1] === "task"
    ) {
      restoreSingleTaskKeyEntry(queryClient, entry, tempId);
      continue;
    }
    if (entry.queryKey[0] === "inkade" && entry.queryKey[1] === "calendar-events") {
      restoreCalendarOverviewEntryForTasks(queryClient, entry, taskIds);
      continue;
    }
    const currentData = queryClient.getQueryData(entry.queryKey);
    if (currentData === undefined) continue;
    const updates = new Map<TaskId, TaskRecord | null>();
    for (const taskId of taskIds) {
      updates.set(
        taskId,
        taskId === tempId ? null : searchTaskInCollection(entry.data, taskId),
      );
    }
    queryClient.setQueryData(entry.queryKey, updateTaskListCacheData(currentData, updates));
  }
}

function taskMatchesOptimisticListSpec(
  task: TaskRecord,
  spec: TaskQuerySpec,
  statusCategory: WorkflowStateCategory | null,
  alreadyInList: boolean,
): boolean {
  // Queries with ADE bindings cannot verify thread-binding existence solely from TaskRecord.
  const hasUnverifiableAdeRule =
    spec.rules.some((rule) => rule.dimId === "ade") && !task.delegatedBindingId;
  const effectiveSpec: TaskQuerySpec = hasUnverifiableAdeRule
    ? { ...spec, rules: spec.rules.filter((rule) => rule.dimId !== "ade") }
    : spec;
  if (hasUnverifiableAdeRule && !alreadyInList) return false;
  return matchesTaskQuerySpec(task, effectiveSpec, {
    statusCategory,
    today: spec.today,
  });
}

function upsertTasksInArray(
  list: readonly TaskRecord[],
  updates: ReadonlyMap<TaskId, TaskRecord | null>,
): TaskRecord[] {
  const seen = new Set<TaskId>();
  const next: TaskRecord[] = [];
  for (const item of list) {
    const replacement = updates.get(item.id);
    if (replacement === null) {
      seen.add(item.id);
      continue;
    }
    if (replacement !== undefined) {
      next.push(replacement);
      seen.add(item.id);
      continue;
    }
    next.push(item);
  }
  for (const [taskId, replacement] of updates) {
    if (replacement !== null && !seen.has(taskId)) {
      next.push(replacement);
    }
  }
  return next;
}

function updateTaskListCacheData(
  data: unknown,
  updates: ReadonlyMap<TaskId, TaskRecord | null>,
): unknown {
  if (Array.isArray(data)) {
    return upsertTasksInArray(data as readonly TaskRecord[], updates);
  }
  if (isInfiniteTaskData(data)) {
    const presentBefore = new Set<TaskId>();
    for (const page of data.pages) {
      if (!isPlainRecord(page) || !Array.isArray(page.tasks)) continue;
      for (const task of page.tasks) {
        if (isPlainRecord(task) && typeof task.id === "string") {
          presentBefore.add(task.id as TaskId);
        }
      }
    }
    let delta = 0;
    const additions: TaskRecord[] = [];
    for (const [taskId, replacement] of updates) {
      if (replacement === null && presentBefore.has(taskId)) {
        delta -= 1;
      } else if (replacement !== null && !presentBefore.has(taskId)) {
        delta += 1;
        additions.push(replacement);
      }
    }
    const pages = data.pages.map((page, index) => {
      if (!isPlainRecord(page) || !Array.isArray(page.tasks)) return page;
      const pageUpdates = new Map<TaskId, TaskRecord | null>();
      for (const item of page.tasks) {
        if (!isPlainRecord(item) || typeof item.id !== "string") continue;
        const rep = updates.get(item.id as TaskId);
        if (rep !== undefined) pageUpdates.set(item.id as TaskId, rep);
      }
      if (index === 0) {
        for (const added of additions) pageUpdates.set(added.id, added);
      }
      const nextTasks = upsertTasksInArray(page.tasks as readonly TaskRecord[], pageUpdates);
      const nextTotal = Math.max(0, (typeof page.total === "number" ? page.total : nextTasks.length) + delta);
      return { ...page, tasks: nextTasks, total: nextTotal };
    });
    return { ...data, pages };
  }
  if (isPaginatedTaskData(data)) {
    const presentBefore = new Set(data.tasks.map((t) => t.id));
    let delta = 0;
    for (const [taskId, replacement] of updates) {
      if (replacement === null && presentBefore.has(taskId)) delta -= 1;
      else if (replacement !== null && !presentBefore.has(taskId)) delta += 1;
    }
    const nextTasks = upsertTasksInArray(data.tasks, updates);
    return { ...data, tasks: nextTasks, total: Math.max(0, data.total + delta) };
  }
  return data;
}

function collectPresentTaskIds(data: unknown): Set<TaskId> {
  const ids = new Set<TaskId>();
  if (Array.isArray(data)) {
    for (const item of data) {
      if (isPlainRecord(item) && typeof item.id === "string") ids.add(item.id as TaskId);
    }
    return ids;
  }
  if (isInfiniteTaskData(data)) {
    for (const page of data.pages) {
      if (!isPlainRecord(page) || !Array.isArray(page.tasks)) continue;
      for (const item of page.tasks) {
        if (isPlainRecord(item) && typeof item.id === "string") ids.add(item.id as TaskId);
      }
    }
    return ids;
  }
  if (isPaginatedTaskData(data)) {
    for (const item of data.tasks) ids.add(item.id);
  }
  return ids;
}

function resolveClearedOrPatched<T>(
  clearingSchedule: boolean,
  patchValue: T | undefined,
  currentValue: T,
): T | null {
  if (clearingSchedule) return null;
  return patchValue !== undefined ? patchValue : currentValue;
}

function patchCalendarOverviewItem(
  item: CalendarScheduledTaskItem,
  patch: UpdateTaskInput,
  nowIso: string,
  statusCategory: WorkflowStateCategory | null,
): CalendarScheduledTaskItem {
  let completedAt = item.completedAt;
  let canceledAt = item.canceledAt;
  if (patch.completed !== undefined) {
    completedAt = patch.completed ? (item.completedAt ?? nowIso) : null;
    if (patch.completed && patch.canceled === undefined) canceledAt = null;
  } else if (statusCategory !== null) {
    completedAt = statusCategory === WORKFLOW_STATE_CATEGORIES.byKey.Completed ? (item.completedAt ?? nowIso) : null;
  }
  if (patch.canceled !== undefined) {
    canceledAt = patch.canceled ? (item.canceledAt ?? nowIso) : null;
    if (patch.canceled && patch.completed === undefined) completedAt = null;
  } else if (statusCategory !== null) {
    canceledAt = statusCategory === WORKFLOW_STATE_CATEGORIES.byKey.Canceled ? (item.canceledAt ?? nowIso) : null;
  }

  const clearingSchedule = patch.scheduledDate === null;
  const nextScheduledDate = resolveClearedOrPatched(
    clearingSchedule,
    patch.scheduledDate,
    item.scheduledDate,
  );
  const nextScheduledEndDate = resolveClearedOrPatched(
    clearingSchedule || nextScheduledDate === null,
    patch.scheduledEndDate,
    item.scheduledEndDate ?? null,
  );
  const nextScheduledSlot = resolveClearedOrPatched(
    clearingSchedule,
    patch.scheduledSlot,
    item.scheduledSlot,
  );
  const nextScheduledStartMin = resolveClearedOrPatched(
    clearingSchedule,
    patch.scheduledStartMin,
    item.scheduledStartMin,
  );
  const nextDurationMin = resolveClearedOrPatched(
    clearingSchedule,
    patch.durationMin,
    item.durationMin,
  );

  return {
    ...item,
    ...(patch.spaceId !== undefined ? { spaceId: patch.spaceId } : {}),
    ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
    ...(patch.statusId !== undefined ? { statusId: patch.statusId } : {}),
    ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    scheduledDate: nextScheduledDate,
    scheduledEndDate: nextScheduledEndDate,
    scheduledSlot: nextScheduledSlot,
    scheduledStartMin: nextScheduledStartMin,
    durationMin: nextDurationMin,
    ...(patch.dueDate !== undefined ? { dueDate: patch.dueDate } : {}),
    ...(patch.dueTimeMin !== undefined ? { dueTimeMin: patch.dueTimeMin } : {}),
    ...(patch.recurrenceRule !== undefined ? { recurrenceRule: patch.recurrenceRule } : {}),
    completedAt,
    canceledAt,
  };
}

function calendarItemMatchesFilter(
  item: CalendarScheduledTaskItem,
  filter: {
    readonly start?: unknown;
    readonly end?: unknown;
    readonly spaceId?: unknown;
    readonly projectId?: unknown;
    readonly includeCompleted?: unknown;
  },
): boolean {
  if (typeof filter.spaceId === "string" && item.spaceId !== filter.spaceId) return false;
  if (typeof filter.projectId === "string" && item.projectId !== filter.projectId) return false;
  if (filter.includeCompleted === false && (item.completedAt !== null || item.canceledAt !== null)) {
    return false;
  }
  return taskMatchesCalendarWindow(item, toCalendarYmd(filter.start), toCalendarYmd(filter.end));
}

function updateCalendarQueriesWithTasks(
  queryClient: QueryClient,
  params: {
    readonly upserts?: ReadonlyMap<TaskId, TaskRecord> | undefined;
    readonly removals?: ReadonlySet<TaskId> | undefined;
    readonly fallbackPatches?: ReadonlyMap<
      TaskId,
      {
        readonly patch: UpdateTaskInput;
        readonly nowIso: string;
        readonly statusCategory: WorkflowStateCategory | null;
      }
    > | undefined;
  },
): void {
  const { upserts, removals, fallbackPatches } = params;
  for (const q of queryClient
    .getQueryCache()
    .findAll({ queryKey: inkadeQueryKeys.calendarEventsPrefix() })) {
    const overview = resolveCalendarOverviewTarget(q.state.data);
    if (!overview) continue;
    const filter = (isPlainRecord(q.queryKey[2]) ? q.queryKey[2] : {}) as {
      readonly start?: unknown;
      readonly end?: unknown;
      readonly spaceId?: unknown;
      readonly projectId?: unknown;
      readonly includeCompleted?: unknown;
    };

    const handledIds = new Set<TaskId>();
    const nextTasks: CalendarScheduledTaskItem[] = [];

    for (const existingItem of overview.tasks) {
      if (removals?.has(existingItem.taskId)) {
        handledIds.add(existingItem.taskId);
        continue;
      }
      const replacementTask = upserts?.get(existingItem.taskId);
      if (replacementTask) {
        handledIds.add(existingItem.taskId);
        if (!replacementTask.trashedAt) {
          const projected = toCalendarScheduledTaskItem(replacementTask);
          if (calendarItemMatchesFilter(projected, filter)) {
            nextTasks.push(projected);
          }
        }
        continue;
      }
      const fallback = fallbackPatches?.get(existingItem.taskId);
      if (fallback) {
        handledIds.add(existingItem.taskId);
        if (fallback.patch.trashed === true) continue;
        const patchedItem = patchCalendarOverviewItem(
          existingItem,
          fallback.patch,
          fallback.nowIso,
          fallback.statusCategory,
        );
        if (calendarItemMatchesFilter(patchedItem, filter)) {
          nextTasks.push(patchedItem);
        }
        continue;
      }
      nextTasks.push(existingItem);
    }

    if (upserts) {
      for (const [taskId, task] of upserts) {
        if (handledIds.has(taskId) || task.trashedAt) continue;
        const projected = toCalendarScheduledTaskItem(task);
        if (calendarItemMatchesFilter(projected, filter)) {
          nextTasks.push(projected);
        }
      }
    }

    queryClient.setQueryData(q.queryKey, {
      ...overview,
      tasks: sortCalendarScheduledTaskItems(nextTasks),
    });
  }
}

function applySafeOptimisticTaskPatch(
  existing: TaskRecord,
  patch: UpdateTaskInput,
  nowIso: string,
  statusCategory: WorkflowStateCategory | null,
): TaskRecord {
  const hasInvalidSpan =
    (patch.scheduledDate !== undefined || patch.scheduledEndDate !== undefined) &&
    !isTaskScheduleSpanValid({
      scheduledDate: patch.scheduledDate !== undefined ? patch.scheduledDate : existing.scheduledDate,
      scheduledEndDate:
        patch.scheduledEndDate !== undefined
          ? patch.scheduledEndDate
          : (existing.scheduledEndDate ?? null),
    });
  if (!hasInvalidSpan) {
    return applyOptimisticTaskPatch(existing, patch, nowIso, statusCategory);
  }
  const { scheduledEndDate: _ignoredEnd, ...rest } = patch;
  return {
    ...applyOptimisticTaskPatch(existing, rest, nowIso, statusCategory),
    scheduledEndDate: patch.scheduledEndDate ?? existing.scheduledEndDate ?? null,
  };
}

function isTaskListQueryKey(key: readonly unknown[]): boolean {
  const hasFilterSlot = isPlainRecord(key[2]) || key[2] === undefined;
  if (!hasFilterSlot) return false;
  if (key.length === 3) return true;
  return (
    (key.length === 4 || (key.length === 5 && typeof key[4] === "number")) &&
    key[3] === "infinite"
  );
}

function collectTaskListUpdates(
  queryClient: QueryClient,
  data: unknown,
  filter: ListTasksParams,
  tasksById: ReadonlyMap<TaskId, TaskRecord>,
  removals: ReadonlySet<TaskId>,
): Map<TaskId, TaskRecord | null> {
  const spec = buildTaskQuerySpec(filter);
  const presentIds = collectPresentTaskIds(data);
  const updates = new Map<TaskId, TaskRecord | null>();
  for (const taskId of removals) {
    if (presentIds.has(taskId)) updates.set(taskId, null);
  }
  for (const [taskId, task] of tasksById) {
    const alreadyInList = presentIds.has(taskId);
    const statusCategory = resolveWorkflowStateCategorySync(queryClient, task.statusId);
    const matches = taskMatchesOptimisticListSpec(task, spec, statusCategory, alreadyInList);
    if (matches) {
      if (alreadyInList || !spec.q) updates.set(taskId, task);
    } else if (alreadyInList) {
      updates.set(taskId, null);
    }
  }
  return updates;
}

function collectTaskSubtaskUpdates(
  data: unknown,
  parentId: TaskId,
  tasksById: ReadonlyMap<TaskId, TaskRecord>,
  removals: ReadonlySet<TaskId>,
): Map<TaskId, TaskRecord | null> {
  const presentIds = collectPresentTaskIds(data);
  const updates = new Map<TaskId, TaskRecord | null>();
  for (const taskId of removals) {
    if (presentIds.has(taskId)) updates.set(taskId, null);
  }
  for (const [taskId, task] of tasksById) {
    if (task.parentTaskId === parentId && !task.trashedAt) {
      updates.set(taskId, task);
    } else if (presentIds.has(taskId)) {
      updates.set(taskId, null);
    }
  }
  return updates;
}

function syncListQueriesWithTasks(
  queryClient: QueryClient,
  tasksById: ReadonlyMap<TaskId, TaskRecord>,
  removals: ReadonlySet<TaskId>,
): void {
  for (const q of queryClient.getQueryCache().findAll({ queryKey: inkadeQueryKeys.tasksPrefix() })) {
    if (q.state.data === undefined || !isTaskListQueryKey(q.queryKey)) continue;
    const filter = (isPlainRecord(q.queryKey[2]) ? q.queryKey[2] : {}) as ListTasksParams;
    const updates = collectTaskListUpdates(queryClient, q.state.data, filter, tasksById, removals);
    if (updates.size > 0) {
      queryClient.setQueryData(q.queryKey, updateTaskListCacheData(q.state.data, updates));
    }
  }

  for (const q of queryClient
    .getQueryCache()
    .findAll({ queryKey: inkadeQueryKeys.taskSubtasksPrefix() })) {
    const key = q.queryKey;
    if (key.length !== 3 || typeof key[2] !== "string" || !Array.isArray(q.state.data)) continue;
    const updates = collectTaskSubtaskUpdates(q.state.data, key[2] as TaskId, tasksById, removals);
    if (updates.size > 0) {
      queryClient.setQueryData(key, updateTaskListCacheData(q.state.data, updates));
    }
  }
}

/** Captures snapshot and synchronously inserts an optimistic newly-created task across all caches. */
export function applyOptimisticCreateToTaskCaches(
  queryClient: QueryClient,
  taskId: TaskId,
  input: CreateTaskInput,
  nowIso: string,
): TaskCacheSnapshot {
  const snapshot = captureTaskCacheSnapshot(queryClient, [taskId]);
  const task = buildOptimisticTaskRecordSync(queryClient, taskId, input, nowIso);
  queryClient.setQueryData(inkadeQueryKeys.task(taskId), task);
  const upserts = new Map<TaskId, TaskRecord>([[taskId, task]]);
  syncListQueriesWithTasks(queryClient, upserts, new Set());
  updateCalendarQueriesWithTasks(queryClient, { upserts });
  return snapshot;
}

/** Captures snapshot and synchronously patches one or many tasks across all task & calendar caches. */
export function applyOptimisticPatchToTaskCaches(
  queryClient: QueryClient,
  items: ReadonlyArray<{ readonly taskId: TaskId; readonly patch: UpdateTaskInput }>,
  nowIso: string,
): TaskCacheSnapshot {
  const snapshot = captureTaskCacheSnapshot(
    queryClient,
    items.map((item) => item.taskId),
  );
  const upserts = new Map<TaskId, TaskRecord>();
  const fallbackPatches = new Map<
    TaskId,
    {
      readonly patch: UpdateTaskInput;
      readonly nowIso: string;
      readonly statusCategory: WorkflowStateCategory | null;
    }
  >();

  for (const { taskId, patch } of items) {
    const resolvedStatusId =
      patch.completed !== undefined && patch.statusId === undefined
        ? resolveTaskStatusIdForCategorySync(
            queryClient,
            patch.completed ? ["completed"] : ["unstarted", "backlog", "triage"],
          )
        : undefined;
    const effectivePatch: UpdateTaskInput = {
      ...patch,
      ...(resolvedStatusId ? { statusId: resolvedStatusId } : {}),
    };
    const statusCategory = resolveWorkflowStateCategorySync(queryClient, effectivePatch.statusId);
    const existing = findTaskInQueryClient(queryClient, taskId);
    if (existing) {
      const patched = applySafeOptimisticTaskPatch(existing, effectivePatch, nowIso, statusCategory);
      upserts.set(taskId, patched);
      queryClient.setQueryData(inkadeQueryKeys.task(taskId), patched);
    } else {
      fallbackPatches.set(taskId, { patch: effectivePatch, nowIso, statusCategory });
    }
  }

  syncListQueriesWithTasks(queryClient, upserts, new Set());
  updateCalendarQueriesWithTasks(queryClient, { upserts, fallbackPatches });
  return snapshot;
}

/** Captures snapshot and synchronously removes a task from all task and calendar caches. */
export function applyOptimisticDeleteToTaskCaches(
  queryClient: QueryClient,
  taskId: TaskId,
): TaskCacheSnapshot {
  const snapshot = captureTaskCacheSnapshot(queryClient, [taskId]);
  queryClient.removeQueries({ queryKey: inkadeQueryKeys.task(taskId), exact: true });
  const removals = new Set<TaskId>([taskId]);
  syncListQueriesWithTasks(queryClient, new Map(), removals);
  updateCalendarQueriesWithTasks(queryClient, { removals });
  return snapshot;
}

/** Replaces a temporary optimistic `tempId` with the canonical server `TaskRecord`. */
export function reconcileCreatedTaskInCaches(
  queryClient: QueryClient,
  tempId: TaskId | undefined,
  created: TaskRecord,
): void {
  if (tempId && tempId !== created.id) {
    queryClient.removeQueries({ queryKey: inkadeQueryKeys.task(tempId), exact: true });
    syncListQueriesWithTasks(queryClient, new Map([[created.id, created]]), new Set([tempId]));
    updateCalendarQueriesWithTasks(queryClient, {
      upserts: new Map([[created.id, created]]),
      removals: new Set([tempId]),
    });
  }
  queryClient.setQueryData(inkadeQueryKeys.task(created.id), created);
}

/** Reconciles canonical server-updated `TaskRecord`s across single-task, list, and calendar caches. */
export function reconcileUpdatedTasksInCaches(
  queryClient: QueryClient,
  tasks: readonly TaskRecord[],
): void {
  if (tasks.length === 0) return;
  const upserts = new Map<TaskId, TaskRecord>();
  for (const task of tasks) {
    queryClient.setQueryData(inkadeQueryKeys.task(task.id), task);
    upserts.set(task.id, task);
  }
  syncListQueriesWithTasks(queryClient, upserts, new Set());
  updateCalendarQueriesWithTasks(queryClient, { upserts });
}

/** Invalidates `calendarEvents` queries safely alongside `inkadeInvalidations.taskChanged`. */
export function invalidateCalendarEventsCaches(queryClient: QueryClient): unknown {
  return invalidateQueryKeyPreservingActiveFetchMore(
    queryClient,
    inkadeQueryKeys.calendarEventsPrefix(),
  );
}

function isPromiseLike<T>(value: unknown): value is PromiseLike<T> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    "then" in value &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

export interface ConcurrentTaskRollbackRefreshArgs<TVariables> {
  readonly queryClient: QueryClient;
  readonly variables: TVariables;
  readonly affectedTaskIds: readonly TaskId[];
  readonly tempId?: TaskId | undefined;
}

/**
 * Composes synchronous SDK optimistic `onMutate` + deterministic `onError` snapshot rollback with
 * caller-supplied `options` (`onMutate`, `onSuccess`, `onError`, `onSettled`), preserving the caller's
 * own `onMutate` context value across callbacks.
 */
export function buildOptimisticTaskMutationCallbacks<TData, TVariables>(params: {
  readonly queryClient: QueryClient;
  readonly applyOptimistic: (variables: TVariables) => {
    readonly snapshot: TaskCacheSnapshot;
    readonly tempId?: TaskId | undefined;
  };
  readonly onSuccessInternal?: (args: {
    readonly data: TData;
    readonly variables: TVariables;
    readonly tempId?: TaskId | undefined;
  }) => Promise<void> | void;
  readonly onErrorInternal?: (variables: TVariables) => void;
  readonly onConcurrentRollbackRefresh?: (
    args: ConcurrentTaskRollbackRefreshArgs<TVariables>,
  ) => Promise<void> | void;
  readonly options?: Omit<UseMutationOptions<TData, Error, TVariables>, "mutationFn"> | undefined;
}): Omit<
  UseMutationOptions<TData, Error, TVariables, OptimisticTaskMutationContext>,
  "mutationFn"
> {
  const {
    queryClient,
    applyOptimistic,
    onSuccessInternal,
    onErrorInternal,
    onConcurrentRollbackRefresh,
    options,
  } = params;

  const rollbackWithConcurrencyGuard = (
    token: OptimisticMutationToken | undefined,
    snapshot: TaskCacheSnapshot | undefined,
    tempId: TaskId | undefined,
  ): boolean => {
    const hadOverlap = finishOptimisticMutationAndCheckOverlap(queryClient, token);
    if (hadOverlap) {
      restoreTaskSnapshotForAffectedTasks(queryClient, snapshot, tempId);
    } else {
      restoreTaskCacheSnapshot(queryClient, snapshot);
    }
    return hadOverlap;
  };

  return {
    ...(options as Omit<
      UseMutationOptions<TData, Error, TVariables, OptimisticTaskMutationContext>,
      "mutationFn"
    >),
    onMutate: (variables, mutContext) => {
      const token = beginOptimisticMutation(queryClient);
      let snapshot: TaskCacheSnapshot;
      let tempId: TaskId | undefined;
      try {
        ({ snapshot, tempId } = applyOptimistic(variables));
      } catch (error) {
        finishOptimisticMutationAndCheckOverlap(queryClient, token);
        throw error;
      }
      if (!options?.onMutate) {
        return { snapshot, tempId, callerContext: undefined, concurrencyToken: token };
      }
      let callerResult: unknown;
      try {
        callerResult = options.onMutate(variables, mutContext);
      } catch (error) {
        rollbackWithConcurrencyGuard(token, snapshot, tempId);
        onErrorInternal?.(variables);
        throw error;
      }
      if (isPromiseLike(callerResult)) {
        return Promise.resolve(callerResult).then(
          (callerContext) => ({ snapshot, tempId, callerContext, concurrencyToken: token }),
          (error) => {
            rollbackWithConcurrencyGuard(token, snapshot, tempId);
            onErrorInternal?.(variables);
            throw error;
          },
        );
      }
      return { snapshot, tempId, callerContext: callerResult, concurrencyToken: token };
    },
    onError: async (error, variables, onMutateResult, context) => {
      onErrorInternal?.(variables);
      const hadOverlap = rollbackWithConcurrencyGuard(
        onMutateResult?.concurrencyToken,
        onMutateResult?.snapshot,
        onMutateResult?.tempId,
      );
      if (hadOverlap) {
        const affectedTaskIds = onMutateResult?.snapshot.affectedTaskIds ?? [];
        if (onConcurrentRollbackRefresh) {
          await onConcurrentRollbackRefresh({
            queryClient,
            variables,
            affectedTaskIds,
            tempId: onMutateResult?.tempId,
          });
        } else {
          const singleTaskId =
            affectedTaskIds.length === 1 && affectedTaskIds[0] !== onMutateResult?.tempId
              ? affectedTaskIds[0]
              : undefined;
          await Promise.all([
            ...inkadeInvalidations.taskChanged(queryClient, singleTaskId),
            invalidateCalendarEventsCaches(queryClient),
          ]);
        }
      }
      await options?.onError?.(error, variables, onMutateResult?.callerContext, context);
    },
    onSuccess: async (data, variables, onMutateResult, context) => {
      finishOptimisticMutationAndCheckOverlap(queryClient, onMutateResult?.concurrencyToken, true);
      await onSuccessInternal?.({ data, variables, tempId: onMutateResult?.tempId });
      await options?.onSuccess?.(data, variables, onMutateResult?.callerContext, context);
    },
    onSettled: async (data, error, variables, onMutateResult, context) => {
      finishOptimisticMutationAndCheckOverlap(queryClient, onMutateResult?.concurrencyToken);
      await options?.onSettled?.(data, error, variables, onMutateResult?.callerContext, context);
    },
  };
}
