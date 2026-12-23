import type { QueryClient } from "@tanstack/react-query";
import type {
  CreateTaskInput,
  DocumentId,
  DocumentRecord,
  EntityLinkAnchor,
  EntityLinkRelationKind,
  LinkId,
  OutlineNodeId,
  SpaceId,
  TaskId,
  TaskRecord,
  UpdateTaskInput,
  WorkflowStateCategory,
  WorkflowStateId,
  WorkflowStateRecord,
} from "@inkade/core";
import {
  asUserId,
  buildClearTaskSchedulePatch,
  deduplicateTags,
  isPlainRecord,
  normalizeTaskScheduleUpdate,
  resolveSafeTaskSourceExcerpt,
  stripMarkdownToPlainText,
  resolveTaskScheduleSpan,
  WORKFLOW_STATE_CATEGORIES,
  CONTENT_TRUST_TIERS,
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

/**
 * Projects a schedule patch via K05 single-source normalization: clearing `scheduledDate`
 * cascades to `scheduledEndDate`, `scheduledSlot`, `scheduledStartMin`, and `durationMin`
 * without ever mutating `dueDate` / `dueTimeMin`; inverted spans throw locally.
 */
function buildScheduledSpanPatch(
  existing: TaskRecord,
  patch: UpdateTaskInput,
): Partial<TaskRecord> {
  const normalized = normalizeTaskScheduleUpdate(existing, patch);
  return {
    ...(normalized.scheduledDate !== undefined ? { scheduledDate: normalized.scheduledDate } : {}),
    ...(normalized.scheduledEndDate !== undefined ? { scheduledEndDate: normalized.scheduledEndDate } : {}),
    ...(normalized.scheduledSlot !== undefined ? { scheduledSlot: normalized.scheduledSlot } : {}),
    ...(normalized.scheduledStartMin !== undefined ? { scheduledStartMin: normalized.scheduledStartMin } : {}),
    ...(normalized.durationMin !== undefined ? { durationMin: normalized.durationMin } : {}),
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

export function normalizeUpdateTaskPatch(
  existing: TaskRecord | null | undefined,
  patch: UpdateTaskInput,
): UpdateTaskInput {
  if (!existing) {
    // Without the persisted task we cannot validate partial span edits locally; only an explicit
    // unschedule is safe to normalize here, while every other partial patch is forwarded intact
    // for the server to normalize against the authoritative record.
    if (patch.scheduledDate === null) {
      return { ...patch, ...buildClearTaskSchedulePatch() };
    }
    return patch;
  }
  const normalizedSchedule = normalizeTaskScheduleUpdate(
    {
      scheduledDate: existing.scheduledDate ?? null,
      scheduledEndDate: existing.scheduledEndDate ?? null,
      scheduledSlot: existing.scheduledSlot ?? null,
      scheduledStartMin: existing.scheduledStartMin ?? null,
      durationMin: existing.durationMin ?? null,
    },
    patch,
  );
  return {
    ...patch,
    ...normalizedSchedule,
  };
}

export interface PromoteIntentLike {
  readonly requestId?: string | undefined;
  readonly sourceDocumentId: DocumentId;
  readonly sourceSpaceId?: SpaceId | null | undefined;
  readonly sourceRef?: string | null | undefined;
  readonly allowCrossSpaceExcerpt?: boolean | undefined;
  readonly fallbackTitle?: string | undefined;
  readonly existingTask?: TaskRecord | undefined;
  readonly existingTaskId?: TaskId | undefined;
  readonly outlineNodeId?: OutlineNodeId | undefined;
  readonly relationKind?: EntityLinkRelationKind | undefined;
  readonly anchor?: EntityLinkAnchor | null | undefined;
  readonly input: CreateTaskInput;
}

const PROMOTE_INTENT_TTL_MS = 5 * 60_000;
const MAX_PENDING_PROMOTE_INTENTS = 64;
const CROSS_SPACE_FALLBACK_TASK_TITLE = "Task from linked document";

interface PendingPromoteIntentRecord {
  readonly taskId: TaskId;
  readonly linkId: LinkId;
  readonly requestId: string;
  readonly createdTask?: TaskRecord | undefined;
  readonly createdAtMs: number;
}

const pendingPromoteIntentsByQueryClient = new WeakMap<
  QueryClient,
  Map<string, PendingPromoteIntentRecord>
>();

function getPendingPromoteIntentMap(queryClient: QueryClient): Map<string, PendingPromoteIntentRecord> {
  let map = pendingPromoteIntentsByQueryClient.get(queryClient);
  if (!map) {
    map = new Map();
    pendingPromoteIntentsByQueryClient.set(queryClient, map);
  }
  return map;
}

function resolvePromoteAnchorKey(vars: PromoteIntentLike): string | null {
  if (vars.outlineNodeId) return vars.outlineNodeId;
  if (vars.anchor?.nodeId) return vars.anchor.nodeId;
  if (vars.anchor?.blockKey) return vars.anchor.blockKey;
  return null;
}

export function hasExplicitPromoteIntentIdentity(vars: PromoteIntentLike): boolean {
  const requestId = vars.requestId?.trim();
  return Boolean(requestId) || resolvePromoteAnchorKey(vars) !== null;
}

function derivePromoteIntentKey(vars: PromoteIntentLike): string {
  const requestId = vars.requestId?.trim();
  if (requestId) return `request::${requestId}`;
  const rel = vars.relationKind !== undefined ? vars.relationKind : "derived_from";
  const anchorKey = resolvePromoteAnchorKey(vars);
  if (anchorKey !== null) {
    return ["anchor", vars.sourceDocumentId, rel, anchorKey, vars.input.spaceId, vars.input.title.trim()].join("::");
  }
  return ["title", vars.sourceDocumentId, rel, vars.input.spaceId, vars.input.title.trim()].join("::");
}

export function readPendingPromoteIntent(
  queryClient: QueryClient,
  vars: PromoteIntentLike,
  nowMs: number = Date.now(),
): PendingPromoteIntentRecord | undefined {
  if (vars.existingTask || vars.existingTaskId) return undefined;
  const map = pendingPromoteIntentsByQueryClient.get(queryClient);
  if (!map) return undefined;
  const key = derivePromoteIntentKey(vars);
  const hit = map.get(key);
  if (!hit) return undefined;
  if (nowMs - hit.createdAtMs > PROMOTE_INTENT_TTL_MS) {
    map.delete(key);
    return undefined;
  }
  return hit;
}

export function recordPendingPromoteIntent(
  queryClient: QueryClient,
  vars: PromoteIntentLike,
  record: Omit<PendingPromoteIntentRecord, "createdAtMs">,
): void {
  const map = getPendingPromoteIntentMap(queryClient);
  const key = derivePromoteIntentKey(vars);
  if (map.size >= MAX_PENDING_PROMOTE_INTENTS && !map.has(key)) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
  map.set(key, { ...record, createdAtMs: Date.now() });
}

export function clearPendingPromoteIntentByKey(
  queryClient: QueryClient,
  vars: PromoteIntentLike,
): void {
  pendingPromoteIntentsByQueryClient.get(queryClient)?.delete(derivePromoteIntentKey(vars));
}

export class PartialTaskLinkError extends Error {
  readonly task: TaskRecord;
  readonly taskId: TaskId;
  readonly sourceDocumentId: DocumentId;
  readonly linkStatus = "partial_link_failed" as const;
  readonly linkError: unknown;

  constructor(task: TaskRecord, sourceDocumentId: DocumentId, linkError: unknown) {
    const detail = linkError instanceof Error ? linkError.message : String(linkError);
    super(`Task ${task.id} was created, but linking to document ${sourceDocumentId} failed: ${detail}`, {
      cause: linkError,
    });
    this.name = "PartialTaskLinkError";
    this.task = task;
    this.taskId = task.id;
    this.sourceDocumentId = sourceDocumentId;
    this.linkError = linkError;
  }
}

export async function resolveKnownSourceSpaceId(
  replicaStore: LocalReplicaStore | null | undefined,
  queryClient: QueryClient,
  vars: Pick<PromoteIntentLike, "sourceSpaceId" | "sourceDocumentId">,
): Promise<SpaceId | null | undefined> {
  if (vars.sourceSpaceId !== undefined) return vars.sourceSpaceId;
  if (replicaStore) {
    const docEntity = await replicaStore.getEntity<DocumentRecord>("document", vars.sourceDocumentId);
    if (docEntity?.spaceId) return docEntity.spaceId;
  }
  const cachedDoc = queryClient.getQueryData<DocumentRecord>(
    inkadeQueryKeys.document(vars.sourceDocumentId),
  );
  return cachedDoc?.spaceId;
}

export function sanitizePromoteTaskInput(
  input: CreateTaskInput,
  knownSourceSpaceId: SpaceId | null | undefined,
  vars: Pick<PromoteIntentLike, "sourceRef" | "sourceDocumentId" | "allowCrossSpaceExcerpt" | "fallbackTitle">,
): CreateTaskInput {
  const sourceSpaceForGuard = knownSourceSpaceId ?? null;
  const probeText = input.descriptionMarkdown?.trim() || input.title.trim();
  const decision = resolveSafeTaskSourceExcerpt({
    sourceSpaceId: sourceSpaceForGuard,
    targetSpaceId: input.spaceId,
    excerpt: probeText,
    sourceRef: vars.sourceRef ?? vars.sourceDocumentId,
    allowCrossSpaceExcerpt: vars.allowCrossSpaceExcerpt,
  });
  if (decision.allowed) return input;
  const safeTitle = vars.fallbackTitle?.trim() || CROSS_SPACE_FALLBACK_TASK_TITLE;
  return {
    ...input,
    title: safeTitle,
    descriptionMarkdown: "",
  };
}
