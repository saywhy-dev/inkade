import type { QueryClient } from "@tanstack/react-query";
import type {
  CreateTaskInput,
  TaskId,
  TaskRecord,
  UpdateTaskInput,
  WorkflowStateCategory,
  WorkflowStateId,
  WorkflowStateRecord,
} from "@inkade/core";
import {
  asUserId,
  deduplicateTags,
  isPlainRecord,
  stripMarkdownToPlainText,
  resolveTaskScheduleSpan,
  WORKFLOW_STATE_CATEGORIES,
} from "@inkade/core/pure";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { syncTaskCachesFromReplica } from "../replica/replica-cache-sync.ts";
import { readReplicaTask } from "../replica/replica-tasks.ts";
import {
  resolveDefaultTaskStatusId,
  resolveWorkspaceId,
} from "./sync-hook-helpers.ts";

export function resolveTaskScopeRoot(task: Pick<TaskRecord, "id">): {
  readonly scopeRootType: "task";
  readonly scopeRootId: string;
} {
  return { scopeRootType: "task", scopeRootId: task.id };
}

export async function syncTaskListCaches(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore | null,
): Promise<void> {
  await syncTaskCachesFromReplica(queryClient, replicaStore);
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
  const scheduleSpan = resolveTaskScheduleSpan({
    scheduledDate: input.scheduledDate ?? null,
    scheduledEndDate: input.scheduledEndDate,
  });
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

/** Projects a schedule patch, clearing a dangling end date and rejecting inverted spans locally. */
function buildScheduledSpanPatch(
  existing: TaskRecord,
  patch: UpdateTaskInput,
): Partial<TaskRecord> {
  if (patch.scheduledDate === undefined && patch.scheduledEndDate === undefined) return {};
  const span = resolveTaskScheduleSpan({
    scheduledDate: patch.scheduledDate !== undefined ? patch.scheduledDate : existing.scheduledDate,
    scheduledEndDate:
      patch.scheduledEndDate !== undefined
        ? patch.scheduledEndDate
        : (existing.scheduledEndDate ?? null),
  });
  return {
    ...(patch.scheduledDate !== undefined ? { scheduledDate: span.scheduledDate } : {}),
    scheduledEndDate: span.scheduledEndDate,
  };
}

export async function resolveStatusCategoryForPatch(
  replicaStore: LocalReplicaStore | null,
  queryClient: QueryClient,
  statusId?: WorkflowStateId | null,
): Promise<WorkflowStateCategory | null> {
  if (!statusId) return null;
  if (replicaStore) {
    const entity = await replicaStore.getEntity<WorkflowStateRecord>("workflow_state", statusId);
    if (entity && isPlainRecord(entity.data) && typeof entity.data.category === "string") {
      return entity.data.category;
    }
  }
  const cached = queryClient.getQueryData<readonly WorkflowStateRecord[]>(
    inkadeQueryKeys.workflowStates({}),
  );
  return cached?.find((s) => s.id === statusId)?.category ?? null;
}

function resolveOptimisticStatusTimestamps(
  existing: TaskRecord,
  patch: UpdateTaskInput,
  nowIso: string,
  statusCategory?: WorkflowStateCategory | null,
): Pick<TaskRecord, "completedAt" | "canceledAt" | "trashedAt"> {
  let completedAt = existing.completedAt;
  let canceledAt = existing.canceledAt;
  if (patch.completed !== undefined) {
    completedAt = patch.completed ? (existing.completedAt ?? nowIso) : null;
    if (patch.completed && patch.canceled === undefined) canceledAt = null;
  } else if (statusCategory !== undefined && statusCategory !== null) {
    completedAt = statusCategory === WORKFLOW_STATE_CATEGORIES.byKey.Completed ? (existing.completedAt ?? nowIso) : null;
  }
  if (patch.canceled !== undefined) {
    canceledAt = patch.canceled ? (existing.canceledAt ?? nowIso) : null;
    if (patch.canceled && patch.completed === undefined) completedAt = null;
  } else if (statusCategory !== undefined && statusCategory !== null) {
    canceledAt = statusCategory === WORKFLOW_STATE_CATEGORIES.byKey.Canceled ? (existing.canceledAt ?? nowIso) : null;
  }
  let trashedAt = existing.trashedAt;
  if (patch.trashed === true) trashedAt = existing.trashedAt ?? nowIso;
  else if (patch.trashed === false) trashedAt = null;
  return { completedAt, canceledAt, trashedAt };
}

function buildOptimisticTaskFields(
  existing: TaskRecord,
  patch: UpdateTaskInput,
): Partial<TaskRecord> {
  const fields: Record<string, unknown> = {
    ...buildScheduledSpanPatch(existing, patch),
  };
  const passthroughKeys = [
    "spaceId",
    "projectId",
    "milestoneId",
    "parentTaskId",
    "orderKey",
    "title",
    "statusId",
    "priority",
    "estimate",
    "scheduledSlot",
    "scheduledStartMin",
    "durationMin",
    "dueDate",
    "dueTimeMin",
    "timezone",
    "recurrenceRule",
    "recurrenceMode",
    "properties",
  ] as const;
  for (const key of passthroughKeys) {
    if (patch[key] !== undefined) {
      fields[key] = patch[key];
    }
  }
  if (patch.descriptionMarkdown !== undefined) {
    fields.descriptionMarkdown = patch.descriptionMarkdown;
    fields.descriptionText = stripMarkdownToPlainText(patch.descriptionMarkdown);
  }
  if (patch.assigneeId !== undefined) {
    fields.assigneeId = patch.assigneeId ? asUserId(patch.assigneeId) : null;
  }
  if (patch.tags !== undefined) {
    fields.tags = deduplicateTags(patch.tags);
  }
  return fields;
}

export function applyOptimisticTaskPatch(
  existing: TaskRecord,
  patch: UpdateTaskInput,
  nowIso: string,
  statusCategory?: WorkflowStateCategory | null,
): TaskRecord {
  return {
    ...existing,
    ...buildOptimisticTaskFields(existing, patch),
    ...resolveOptimisticStatusTimestamps(existing, patch, nowIso, statusCategory),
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
