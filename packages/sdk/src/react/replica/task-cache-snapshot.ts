import type { QueryClient } from "@tanstack/react-query";
import type {
  CreateTaskInput,
  PaginatedTaskListResponse,
  Space,
  TaskId,
  TaskRecord,
  WorkflowStateCategory,
  WorkflowStateId,
  WorkflowStateRecord,
  WorkspaceId,
} from "@inkade/core";
import {
  asUserId,
  asWorkspaceId,
  deduplicateTags,
  isPlainRecord,
  isTaskScheduleSpanValid,
  stripMarkdownToPlainText,
  resolveTaskScheduleSpan,
  CONTENT_TRUST_TIERS,
} from "@inkade/core/pure";
import { inkadeQueryKeys } from "../../query-keys.ts";

const FALLBACK_WORKSPACE_ID = asWorkspaceId("ws_default");
const FALLBACK_STATUS_ID = "wst_unstarted" as WorkflowStateId;

export interface QuerySnapshotEntry {
  readonly queryKey: readonly unknown[];
  readonly existed: boolean;
  readonly data: unknown;
}

export interface TaskCacheSnapshot {
  readonly entries: readonly QuerySnapshotEntry[];
  readonly affectedTaskIds?: readonly TaskId[] | undefined;
}

interface TaskOptimismConcurrencyState {
  inFlightCount: number;
  mutationSeq: number;
  lastSuccessSeq: number;
}

export interface OptimisticMutationToken {
  readonly seq: number;
  readonly successSeqAtStart: number;
  readonly hadConcurrentInFlight: boolean;
  settled: boolean;
}

const taskOptimismConcurrencyByClient = new WeakMap<QueryClient, TaskOptimismConcurrencyState>();

function getTaskOptimismConcurrencyState(queryClient: QueryClient): TaskOptimismConcurrencyState {
  let state = taskOptimismConcurrencyByClient.get(queryClient);
  if (!state) {
    state = { inFlightCount: 0, mutationSeq: 0, lastSuccessSeq: 0 };
    taskOptimismConcurrencyByClient.set(queryClient, state);
  }
  return state;
}

export function beginOptimisticMutation(queryClient: QueryClient): OptimisticMutationToken {
  const state = getTaskOptimismConcurrencyState(queryClient);
  const hadConcurrentInFlight = state.inFlightCount > 0;
  state.inFlightCount += 1;
  state.mutationSeq += 1;
  return {
    seq: state.mutationSeq,
    successSeqAtStart: state.lastSuccessSeq,
    hadConcurrentInFlight,
    settled: false,
  };
}

export function finishOptimisticMutationAndCheckOverlap(
  queryClient: QueryClient,
  token: OptimisticMutationToken | undefined,
  succeeded = false,
): boolean {
  if (!token || token.settled) return false;
  const state = getTaskOptimismConcurrencyState(queryClient);
  token.settled = true;
  state.inFlightCount = Math.max(0, state.inFlightCount - 1);
  if (succeeded) {
    state.lastSuccessSeq += 1;
  }
  return (
    token.hadConcurrentInFlight ||
    state.inFlightCount > 0 ||
    state.mutationSeq !== token.seq ||
    state.lastSuccessSeq !== token.successSeqAtStart
  );
}

export function isPaginatedTaskData(data: unknown): data is PaginatedTaskListResponse {
  return isPlainRecord(data) && Array.isArray(data.tasks);
}

export function isInfiniteTaskData(data: unknown): data is {
  readonly pages: readonly PaginatedTaskListResponse[];
  readonly pageParams: readonly unknown[];
} {
  return (
    isPlainRecord(data) &&
    Array.isArray(data.pages) &&
    Array.isArray(data.pageParams)
  );
}

function readCachedWorkflowStates(queryClient: QueryClient): WorkflowStateRecord[] {
  const out: WorkflowStateRecord[] = [];
  const seen = new Set<string>();
  for (const [, data] of queryClient.getQueriesData({
    queryKey: inkadeQueryKeys.workflowStatesPrefix(),
  })) {
    if (!Array.isArray(data)) continue;
    for (const item of data) {
      if (isPlainRecord(item) && typeof item.id === "string" && !seen.has(item.id)) {
        seen.add(item.id);
        out.push(item as unknown as WorkflowStateRecord);
      }
    }
  }
  return out;
}

export function resolveWorkflowStateCategorySync(
  queryClient: QueryClient,
  statusId: WorkflowStateId | null | undefined,
): WorkflowStateCategory | null {
  if (!statusId) return null;
  const states = readCachedWorkflowStates(queryClient);
  return states.find((s) => s.id === statusId)?.category ?? null;
}

export function resolveTaskStatusIdForCategorySync(
  queryClient: QueryClient,
  categories: readonly WorkflowStateCategory[],
): WorkflowStateId | null {
  const candidates = readCachedWorkflowStates(queryClient);
  for (const category of categories) {
    const defaultMatch = candidates.find((s) => s.category === category && s.isDefault);
    if (defaultMatch) return defaultMatch.id;
    const anyMatch = candidates.find((s) => s.category === category);
    if (anyMatch) return anyMatch.id;
  }
  return null;
}

function resolveWorkspaceIdSync(queryClient: QueryClient): WorkspaceId {
  const whoami = queryClient.getQueryData<{ readonly workspaceId?: WorkspaceId }>(
    inkadeQueryKeys.whoami(),
  );
  if (whoami?.workspaceId) return whoami.workspaceId;
  const spaces = queryClient.getQueryData<readonly Space[]>(inkadeQueryKeys.spaces(false));
  if (spaces?.[0]?.workspaceId) return spaces[0].workspaceId;
  return FALLBACK_WORKSPACE_ID;
}

export function buildOptimisticTaskRecordSync(
  queryClient: QueryClient,
  taskId: TaskId,
  input: CreateTaskInput,
  nowIso: string,
): TaskRecord {
  const workspaceId = resolveWorkspaceIdSync(queryClient);
  const statusId =
    input.statusId ??
    resolveTaskStatusIdForCategorySync(queryClient, ["unstarted", "backlog", "triage"]) ??
    FALLBACK_STATUS_ID;
  const descriptionMarkdown = input.descriptionMarkdown ?? "";
  const rawDate = input.scheduledDate ?? null;
  const rawEndDate = input.scheduledEndDate;
  const scheduleSpan = isTaskScheduleSpanValid({
    scheduledDate: rawDate,
    scheduledEndDate: rawEndDate,
  })
    ? resolveTaskScheduleSpan({ scheduledDate: rawDate, scheduledEndDate: rawEndDate })
    : { scheduledDate: rawDate, scheduledEndDate: rawDate === null ? null : (rawEndDate ?? null) };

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
    descriptionText: stripMarkdownToPlainText(descriptionMarkdown),
    statusId,
    cancelRevertStatusId: null,
    priority: input.priority ?? "none",
    assigneeId: input.assigneeId ? asUserId(input.assigneeId) : null,
    delegatedBindingId: null,
    reporterId: null,
    estimate: input.estimate ?? null,
    scheduledDate: scheduleSpan.scheduledDate,
    scheduledEndDate: scheduleSpan.scheduledEndDate,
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
    trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored,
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

export function searchTaskInCollection(data: unknown, taskId: TaskId): TaskRecord | null {
  if (Array.isArray(data)) {
    for (const item of data) {
      if (isPlainRecord(item) && item.id === taskId) {
        return item as unknown as TaskRecord;
      }
    }
    return null;
  }
  if (isInfiniteTaskData(data)) {
    for (const page of data.pages) {
      if (!isPlainRecord(page) || !Array.isArray(page.tasks)) continue;
      for (const item of page.tasks) {
        if (isPlainRecord(item) && item.id === taskId) return item as unknown as TaskRecord;
      }
    }
    return null;
  }
  if (isPaginatedTaskData(data)) {
    for (const item of data.tasks) {
      if (isPlainRecord(item) && item.id === taskId) return item;
    }
  }
  return null;
}

export function findTaskInQueryClient(queryClient: QueryClient, taskId: TaskId): TaskRecord | null {
  const direct = queryClient.getQueryData<TaskRecord>(inkadeQueryKeys.task(taskId));
  if (direct) return direct;
  for (const prefix of [inkadeQueryKeys.tasksPrefix(), inkadeQueryKeys.taskSubtasksPrefix()]) {
    for (const [, data] of queryClient.getQueriesData({ queryKey: prefix })) {
      const found = searchTaskInCollection(data, taskId);
      if (found) return found;
    }
  }
  return null;
}

function recordSnapshotEntry(
  byKey: Map<string, QuerySnapshotEntry>,
  queryKey: readonly unknown[],
  existed: boolean,
  data: unknown,
): void {
  const serialized = JSON.stringify(queryKey);
  if (!byKey.has(serialized)) {
    byKey.set(serialized, { queryKey, existed, data });
  }
}

export function captureTaskCacheSnapshot(
  queryClient: QueryClient,
  taskIds: readonly TaskId[],
): TaskCacheSnapshot {
  void queryClient.cancelQueries({ queryKey: inkadeQueryKeys.tasksPrefix() });
  void queryClient.cancelQueries({ queryKey: inkadeQueryKeys.taskSubtasksPrefix() });
  void queryClient.cancelQueries({ queryKey: inkadeQueryKeys.calendarEventsPrefix() });
  for (const taskId of taskIds) {
    void queryClient.cancelQueries({ queryKey: inkadeQueryKeys.task(taskId) });
  }

  const byKey = new Map<string, QuerySnapshotEntry>();
  const cache = queryClient.getQueryCache();
  for (const taskId of taskIds) {
    const key = inkadeQueryKeys.task(taskId);
    const existing = cache.find({ queryKey: key, exact: true });
    recordSnapshotEntry(byKey, key, existing !== undefined, existing?.state.data);
  }
  for (const prefix of [
    inkadeQueryKeys.tasksPrefix(),
    inkadeQueryKeys.taskSubtasksPrefix(),
    inkadeQueryKeys.calendarEventsPrefix(),
  ]) {
    for (const [queryKey, data] of queryClient.getQueriesData({ queryKey: prefix })) {
      recordSnapshotEntry(byKey, queryKey, true, data);
    }
  }
  return { entries: [...byKey.values()], affectedTaskIds: [...taskIds] };
}

export function restoreTaskCacheSnapshot(
  queryClient: QueryClient,
  snapshot: TaskCacheSnapshot | undefined,
): void {
  if (!snapshot) return;
  for (const entry of snapshot.entries) {
    if (!entry.existed) {
      queryClient.removeQueries({ queryKey: entry.queryKey, exact: true });
    } else {
      queryClient.setQueryData(entry.queryKey, entry.data);
    }
  }
}
