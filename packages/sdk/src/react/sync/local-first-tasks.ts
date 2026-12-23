import {
  useMutation,
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import type {
  BatchUpdateTasksInput,
  CreateTaskInput,
  DocumentId,
  DocumentRecord,
  EntityLinkAnchor,
  EntityLinkRecord,
  EntityLinkRelationKind,
  LinkId,
  LocalFirstMutationSettlement,
  OutlineNodeId,
  SpaceId,
  SyncMutationOp,
  TaskId,
  TaskRecord,
  UpdateTaskInput,
} from "@inkade/core";
import {
  assertValidSyncGroupId,
  createClientDeterministicId,
  ID_PREFIXES,
  resolveLocalFirstMutationSettlement,
  SYNC_OP_NAMES,
  CORE_ENTITY_TYPES,
  ENTITY_LINK_REANCHOR_STATUSES,
} from "@inkade/core/pure";
import type { InkadeClient } from "../../client.ts";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import type { InkadeMutationOptions } from "../mutations/mutation-helpers.ts";
import { useOptionalInkadeSdkContext } from "../provider.tsx";
import { syncEntityLinkCachesFromReplica } from "../replica/replica-cache-sync.ts";
import { requireInkadeClient } from "../replica/replica-fallback.ts";
import { buildReplicaEntityRecord } from "../replica/replica-readers.ts";
import { readReplicaTask } from "../replica/replica-tasks.ts";
import {
  applyOptimisticCreateToTaskCaches,
  applyOptimisticDeleteToTaskCaches,
  applyOptimisticPatchToTaskCaches,
  buildOptimisticTaskMutationCallbacks,
  invalidateCalendarEventsCaches,
  reconcileCreatedTaskInCaches,
  reconcileUpdatedTasksInCaches,
  type ConcurrentTaskRollbackRefreshArgs,
  type TaskCacheSnapshot,
} from "../replica/task-cache-optimism.ts";
import { useOptionalSyncEngine, type SyncEngineContextValue } from "../sync-provider.tsx";
import {
  applyOptimisticTaskPatch,
  buildOptimisticTaskRecord,
  clearPendingPromoteIntentByKey,
  hasExplicitPromoteIntentIdentity,
  loadExistingTask,
  normalizeUpdateTaskPatch,
  PartialTaskLinkError,
  readPendingPromoteIntent,
  recordPendingPromoteIntent,
  resolveKnownSourceSpaceId,
  resolveStatusCategoryForPatch,
  resolveTaskScopeRoot,
  sanitizePromoteTaskInput,
  syncTaskListCaches,
} from "./local-first-task-helpers.ts";
import { resolveTaskStatusIdForCategory } from "./sync-hook-helpers.ts";

export interface LocalFirstCreateTaskInput {
  readonly id?: TaskId | undefined;
  readonly requestId?: string | undefined;
  readonly input: CreateTaskInput;
  readonly groupId?: string | undefined;
}

export interface LocalFirstTaskResult {
  readonly task: TaskRecord | null;
  readonly mutationId: string | null;
}

export interface LocalFirstUpdateTaskInput {
  readonly taskId: TaskId;
  readonly patch: UpdateTaskInput;
  readonly baseVersion?: number | undefined;
  readonly groupId?: string | undefined;
}

export interface LocalFirstCompleteTaskInput {
  readonly taskId: TaskId;
  readonly completed?: boolean | undefined;
  readonly baseVersion?: number | undefined;
  readonly groupId?: string | undefined;
}

export interface LocalFirstDeleteTaskInput {
  readonly taskId: TaskId;
  readonly hard?: boolean | undefined;
  readonly groupId?: string | undefined;
}

export interface LocalFirstPromoteChecklistInput {
  readonly taskId?: TaskId | undefined;
  readonly linkId?: LinkId | undefined;
  readonly requestId?: string | undefined;
  readonly sourceDocumentId: DocumentId;
  readonly sourceSpaceId?: SpaceId | null | undefined;
  readonly sourceRef?: string | undefined;
  readonly allowCrossSpaceExcerpt?: boolean | undefined;
  readonly fallbackTitle?: string | undefined;
  /** Pass when repairing a failed source link for an already-created task (skips task creation). */
  readonly existingTask?: TaskRecord | undefined;
  readonly existingTaskId?: TaskId | undefined;
  readonly outlineNodeId?: OutlineNodeId | undefined;
  readonly relationKind?: EntityLinkRelationKind | undefined;
  readonly anchor?: EntityLinkAnchor | null | undefined;
  readonly input: CreateTaskInput;
  readonly groupId?: string | undefined;
}

export interface LocalFirstPromoteChecklistResult {
  readonly task: TaskRecord;
  readonly link: EntityLinkRecord;
  readonly mutationIds: readonly string[];
}

export interface LocalFirstBatchUpdateTasksInput {
  readonly input: BatchUpdateTasksInput;
  readonly groupId?: string | undefined;
}

export interface LocalFirstBatchUpdateTasksResult {
  readonly updated: readonly TaskRecord[];
  readonly mutationIds: readonly string[];
  readonly settlements: readonly LocalFirstMutationSettlement[];
}

export interface UseLocalFirstTaskMutationsResult {
  readonly create: UseMutationResult<LocalFirstTaskResult, Error, LocalFirstCreateTaskInput>;
  readonly update: UseMutationResult<LocalFirstTaskResult, Error, LocalFirstUpdateTaskInput>;
  readonly complete: UseMutationResult<LocalFirstTaskResult, Error, LocalFirstCompleteTaskInput>;
  readonly batchUpdate: UseMutationResult<
    LocalFirstBatchUpdateTasksResult,
    Error,
    LocalFirstBatchUpdateTasksInput
  >;
  readonly remove: UseMutationResult<{ readonly mutationId: string | null }, Error, LocalFirstDeleteTaskInput>;
  readonly promoteChecklistWithLink: UseMutationResult<
    LocalFirstPromoteChecklistResult,
    Error,
    LocalFirstPromoteChecklistInput
  >;
}

interface TaskRunnerDeps {
  readonly syncCtx: SyncEngineContextValue | null;
  readonly client: InkadeClient | null;
  readonly queryClient: QueryClient;
}

const pendingClientTaskIds = new WeakMap<object, TaskId>();
const pendingClientLinkIds = new WeakMap<object, LinkId>();
const pendingClientRequestIds = new WeakMap<object, string>();
const pendingCreatedTasks = new WeakMap<object, TaskRecord>();

function getOrCreatePendingTaskId(vars: object, explicitId?: TaskId): TaskId {
  if (explicitId) return explicitId;
  const existing = pendingClientTaskIds.get(vars);
  if (existing) return existing;
  const next = createClientDeterministicId(ID_PREFIXES.task);
  pendingClientTaskIds.set(vars, next);
  return next;
}

function getOrCreatePendingLinkId(vars: object, explicitId?: LinkId): LinkId {
  if (explicitId) return explicitId;
  const existing = pendingClientLinkIds.get(vars);
  if (existing) return existing;
  const next = createClientDeterministicId(ID_PREFIXES.link);
  pendingClientLinkIds.set(vars, next);
  return next;
}

function getOrCreatePendingRequestId(vars: object, explicitRequestId: string | undefined, fallback: string): string {
  if (explicitRequestId) return explicitRequestId;
  const existing = pendingClientRequestIds.get(vars);
  if (existing) return existing;
  pendingClientRequestIds.set(vars, fallback);
  return fallback;
}

function clearPendingIntentState(vars: object): void {
  pendingClientTaskIds.delete(vars);
  pendingClientLinkIds.delete(vars);
  pendingClientRequestIds.delete(vars);
  pendingCreatedTasks.delete(vars);
}

function clearPendingPromoteIntent(
  queryClient: QueryClient,
  vars: LocalFirstPromoteChecklistInput,
): void {
  clearPendingIntentState(vars);
  clearPendingPromoteIntentByKey(queryClient, vars);
}

async function runOnlinePromoteChecklistWithLink(
  deps: TaskRunnerDeps,
  vars: LocalFirstPromoteChecklistInput,
  safeInput: CreateTaskInput,
  relationKind: EntityLinkRelationKind,
  anchor: EntityLinkAnchor | null,
  requestId: string,
  linkId: LinkId,
): Promise<LocalFirstPromoteChecklistResult> {
  const client = requireInkadeClient(deps.client);
  const stableIntent = readPendingPromoteIntent(deps.queryClient, vars);
  let createdTask =
    vars.existingTask ??
    (vars.existingTaskId ? null : (pendingCreatedTasks.get(vars) ?? stableIntent?.createdTask ?? null));
  if (!createdTask && vars.existingTaskId) {
    createdTask =
      (await loadExistingTask(null, deps.queryClient, vars.existingTaskId)) ??
      (await client.tasks.get(vars.existingTaskId));
  }
  if (!createdTask) {
    createdTask = await client.tasks.create(safeInput, {
      idempotencyKey: requestId,
    });
    pendingCreatedTasks.set(vars, createdTask);
    pendingClientTaskIds.set(vars, createdTask.id);
    if (hasExplicitPromoteIntentIdentity(vars)) {
      recordPendingPromoteIntent(deps.queryClient, vars, {
        taskId: createdTask.id,
        linkId,
        requestId,
        createdTask,
      });
    }
    deps.queryClient.setQueryData(inkadeQueryKeys.task(createdTask.id), createdTask);
  }
  let createdLink: EntityLinkRecord;
  try {
    createdLink = await client.links.create(
      {
        srcType: CORE_ENTITY_TYPES.byKey.Task,
        srcId: createdTask.id,
        dstType: CORE_ENTITY_TYPES.byKey.Document,
        dstId: vars.sourceDocumentId,
        relationKind,
        anchor,
      },
      { idempotencyKey: linkId },
    );
  } catch (linkError) {
    deps.queryClient.setQueryData(inkadeQueryKeys.task(createdTask.id), createdTask);
    if (!vars.existingTask && !vars.existingTaskId) {
      recordPendingPromoteIntent(deps.queryClient, vars, {
        taskId: createdTask.id,
        linkId,
        requestId,
        createdTask,
      });
    }
    throw new PartialTaskLinkError(createdTask, vars.sourceDocumentId, linkError);
  }
  deps.queryClient.setQueryData(inkadeQueryKeys.task(createdTask.id), createdTask);
  await Promise.all([
    ...inkadeInvalidations.taskChanged(deps.queryClient, createdTask.id),
    ...inkadeInvalidations.entityLinkChanged(deps.queryClient, vars.sourceDocumentId),
    invalidateCalendarEventsCaches(deps.queryClient),
  ]);
  return { task: createdTask, link: createdLink, mutationIds: [] };
}

async function runCreateTask(
  deps: TaskRunnerDeps,
  vars: LocalFirstCreateTaskInput,
): Promise<LocalFirstTaskResult> {
  const taskId = getOrCreatePendingTaskId(vars, vars.id);
  const requestId = getOrCreatePendingRequestId(vars, vars.requestId, `req_${taskId}`);
  if (!deps.syncCtx?.engine) {
    const created = await requireInkadeClient(deps.client).tasks.create(vars.input, {
      idempotencyKey: requestId,
    });
    deps.queryClient.setQueryData(inkadeQueryKeys.task(created.id), created);
    await Promise.all([
      ...inkadeInvalidations.taskChanged(deps.queryClient, created.id),
      invalidateCalendarEventsCaches(deps.queryClient),
    ]);
    return { task: created, mutationId: null };
  }

  const replicaStore = deps.syncCtx.replicaStore;
  const nowIso = new Date().toISOString();
  const optimistic = await buildOptimisticTaskRecord(
    replicaStore,
    deps.queryClient,
    taskId,
    vars.input,
    nowIso,
  );
  const { record } = await deps.syncCtx.engine.enqueueMutationWithProjection({
    op: { op: "object.upsert", entityType: "task", entityId: taskId, payload: vars.input },
    requestId,
    ...(vars.groupId ? { groupId: vars.groupId } : {}),
    ...(replicaStore
      ? {
          projection: {
            puts: [
              buildReplicaEntityRecord("task", taskId, optimistic, {
                spaceId: optimistic.spaceId,
                ...resolveTaskScopeRoot(optimistic),
                version: optimistic.version,
                updatedAt: nowIso,
              }),
            ],
          },
        }
      : {}),
  });
  if (replicaStore) {
    await syncTaskListCaches(deps.queryClient, replicaStore);
  }
  deps.queryClient.setQueryData(inkadeQueryKeys.task(taskId), optimistic);
  return { task: optimistic, mutationId: record.mutationId };
}

async function runUpdateTask(
  deps: TaskRunnerDeps,
  vars: LocalFirstUpdateTaskInput,
): Promise<LocalFirstTaskResult> {
  if (!deps.syncCtx?.engine) {
    const cached = deps.queryClient.getQueryData<TaskRecord>(inkadeQueryKeys.task(vars.taskId));
    const normalizedPatch = normalizeUpdateTaskPatch(cached, vars.patch);
    const updated = await requireInkadeClient(deps.client).tasks.update(vars.taskId, normalizedPatch);
    reconcileUpdatedTasksInCaches(deps.queryClient, [updated]);
    await Promise.all([
      ...inkadeInvalidations.taskChanged(deps.queryClient, updated.id),
      invalidateCalendarEventsCaches(deps.queryClient),
    ]);
    return { task: updated, mutationId: null };
  }

  const replicaStore = deps.syncCtx.replicaStore;
  const existingEntity = replicaStore
    ? await replicaStore.getEntity<TaskRecord>("task", vars.taskId)
    : null;
  const existing = await loadExistingTask(replicaStore, deps.queryClient, vars.taskId);
  const normalizedPatch = normalizeUpdateTaskPatch(existing, vars.patch);
  const statusCategory = await resolveStatusCategoryForPatch(
    replicaStore,
    deps.queryClient,
    normalizedPatch.statusId,
  );
  const nowIso = new Date().toISOString();
  const updated = existing
    ? applyOptimisticTaskPatch(existing, normalizedPatch, nowIso, statusCategory)
    : null;
  const knownVersion = existingEntity?.version ?? existing?.version;
  const baseVersion =
    vars.baseVersion !== undefined && knownVersion !== undefined
      ? Math.max(vars.baseVersion, knownVersion)
      : (vars.baseVersion ?? knownVersion);
  const { record } = await deps.syncCtx.engine.enqueueMutationWithProjection({
    op: {
      op: "object.patch",
      entityType: "task",
      entityId: vars.taskId,
      ...(baseVersion !== undefined ? { expectedVersion: baseVersion } : {}),
      patch: normalizedPatch,
    },
    ...(vars.groupId ? { groupId: vars.groupId } : {}),
    ...(updated && replicaStore
      ? {
          projection: {
            puts: [
              buildReplicaEntityRecord("task", vars.taskId, updated, {
                existing: existingEntity,
                spaceId: updated.spaceId,
                ...resolveTaskScopeRoot(updated),
                version: updated.version,
                updatedAt: nowIso,
              }),
            ],
          },
        }
      : {}),
  });

  if (updated && replicaStore) {
    await syncTaskListCaches(deps.queryClient, replicaStore);
  }
  if (updated) deps.queryClient.setQueryData(inkadeQueryKeys.task(vars.taskId), updated);
  return { task: updated, mutationId: record.mutationId };
}

async function runCompleteTask(
  deps: TaskRunnerDeps,
  vars: LocalFirstCompleteTaskInput,
): Promise<LocalFirstTaskResult> {
  const completed = vars.completed ?? true;
  if (!deps.syncCtx?.engine) {
    const updated = await requireInkadeClient(deps.client).tasks.complete(vars.taskId, completed);
    reconcileUpdatedTasksInCaches(deps.queryClient, [updated]);
    await Promise.all([
      ...inkadeInvalidations.taskChanged(deps.queryClient, updated.id),
      invalidateCalendarEventsCaches(deps.queryClient),
    ]);
    return { task: updated, mutationId: null };
  }
  const replicaStore = deps.syncCtx.replicaStore;
  const existing = await loadExistingTask(replicaStore, deps.queryClient, vars.taskId);
  const statusId = await resolveTaskStatusIdForCategory(
    replicaStore,
    deps.queryClient,
    completed ? ["completed"] : ["unstarted", "backlog", "triage"],
  );
  const result = await runUpdateTask(deps, {
    taskId: vars.taskId,
    baseVersion: vars.baseVersion,
    groupId: vars.groupId,
    patch: { completed, ...(statusId ? { statusId } : {}) },
  });
  if ((existing?.recurrenceRule || existing?.spawnedNextTaskId) && deps.syncCtx.engine.getState().online) {
    const syncEngine = deps.syncCtx.engine;
    void syncEngine
      .syncNow()
      .then(async () => {
        const settled = await loadExistingTask(replicaStore, deps.queryClient, vars.taskId);
        if (replicaStore) await syncTaskListCaches(deps.queryClient, replicaStore);
        if (settled) deps.queryClient.setQueryData(inkadeQueryKeys.task(vars.taskId), settled);
      })
      .catch(() => undefined);
  }
  return result;
}

async function runRemoveTask(
  deps: TaskRunnerDeps,
  vars: LocalFirstDeleteTaskInput,
): Promise<{ readonly mutationId: string | null }> {
  if (!deps.syncCtx?.engine) {
    await requireInkadeClient(deps.client).tasks.delete(vars.taskId, { hard: vars.hard });
    deps.queryClient.removeQueries({ queryKey: inkadeQueryKeys.task(vars.taskId), exact: true });
    await Promise.all([
      ...inkadeInvalidations.taskChanged(deps.queryClient, vars.taskId),
      invalidateCalendarEventsCaches(deps.queryClient),
    ]);
    return { mutationId: null };
  }
  const replicaStore = deps.syncCtx.replicaStore;
  const nowIso = new Date().toISOString();
  const existing = replicaStore
    ? await loadExistingTask(replicaStore, deps.queryClient, vars.taskId)
    : null;
  const projection = replicaStore
    ? vars.hard || !existing
      ? { deletes: [{ entityType: "task" as const, entityId: vars.taskId }] }
      : {
          puts: [
            buildReplicaEntityRecord(
              "task",
              vars.taskId,
              { ...existing, trashedAt: nowIso, updatedAt: nowIso },
              {
                spaceId: existing.spaceId,
                ...resolveTaskScopeRoot(existing),
                version: existing.version,
                updatedAt: nowIso,
              },
            ),
          ],
        }
    : undefined;
  const { record } = await deps.syncCtx.engine.enqueueMutationWithProjection({
    op: {
      op: "object.lifecycle",
      entityType: "task",
      entityId: vars.taskId,
      transition: vars.hard ? "hard_delete" : "delete",
    },
    ...(vars.groupId ? { groupId: vars.groupId } : {}),
    ...(projection ? { projection } : {}),
  });
  if (replicaStore) {
    await syncTaskListCaches(deps.queryClient, replicaStore);
  }
  deps.queryClient.removeQueries({ queryKey: inkadeQueryKeys.task(vars.taskId) });
  return { mutationId: record.mutationId };
}

async function runPromoteChecklistWithLink(
  deps: TaskRunnerDeps,
  vars: LocalFirstPromoteChecklistInput,
): Promise<LocalFirstPromoteChecklistResult> {
  const relationKind = vars.relationKind ?? "derived_from";
  const anchor: EntityLinkAnchor | null = vars.anchor ?? (vars.outlineNodeId ? { nodeId: vars.outlineNodeId } : null);
  const stableIntent = readPendingPromoteIntent(deps.queryClient, vars);
  const existingRepairTask =
    vars.existingTask ??
    (vars.existingTaskId ? undefined : (pendingCreatedTasks.get(vars) ?? stableIntent?.createdTask));
  const taskId = getOrCreatePendingTaskId(
    vars,
    existingRepairTask?.id ?? vars.existingTaskId ?? stableIntent?.taskId ?? vars.taskId,
  );
  const linkId = getOrCreatePendingLinkId(vars, vars.linkId ?? stableIntent?.linkId);
  const requestId = getOrCreatePendingRequestId(
    vars,
    vars.requestId ?? stableIntent?.requestId,
    `req_promote_${taskId}_${linkId}`,
  );
  if (
    !vars.existingTask &&
    !vars.existingTaskId &&
    hasExplicitPromoteIntentIdentity(vars)
  ) {
    recordPendingPromoteIntent(deps.queryClient, vars, {
      taskId,
      linkId,
      requestId,
      ...(existingRepairTask ? { createdTask: existingRepairTask } : {}),
    });
  }
  const knownSourceSpaceId = await resolveKnownSourceSpaceId(
    deps.syncCtx?.replicaStore,
    deps.queryClient,
    vars,
  );
  const safeInput = sanitizePromoteTaskInput(vars.input, knownSourceSpaceId, vars);
  if (!deps.syncCtx?.engine) {
    return runOnlinePromoteChecklistWithLink(
      deps,
      vars,
      safeInput,
      relationKind,
      anchor,
      requestId,
      linkId,
    );
  }

  const replicaStore = deps.syncCtx.replicaStore;
  const nowIso = new Date().toISOString();
  const isLinkOnlyRepair = Boolean(existingRepairTask || vars.existingTaskId);
  const loadedRepairTask = isLinkOnlyRepair
    ? (existingRepairTask ?? (await loadExistingTask(replicaStore, deps.queryClient, taskId)))
    : null;
  if (isLinkOnlyRepair && !loadedRepairTask) {
    throw new Error(`Cannot repair link for missing local task "${taskId}"`);
  }
  const optimisticTask =
    loadedRepairTask ??
    (await buildOptimisticTaskRecord(
      replicaStore,
      deps.queryClient,
      taskId,
      safeInput,
      nowIso,
    ));
  const optimisticLink: EntityLinkRecord = {
    id: linkId,
    workspaceId: optimisticTask.workspaceId,
    srcType: CORE_ENTITY_TYPES.byKey.Task,
    srcId: taskId,
    srcSpaceId: optimisticTask.spaceId,
    dstType: CORE_ENTITY_TYPES.byKey.Document,
    dstId: vars.sourceDocumentId,
    dstSpaceId: knownSourceSpaceId ?? null,
    dstUnresolvedKey: null,
    relationKind,
    anchor,
    reanchorStatus: ENTITY_LINK_REANCHOR_STATUSES.byKey.Anchored,
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const linkOp: SyncMutationOp = {
    op: "relation.mutate",
    relation: "entity_link",
    action: "create",
    entityId: linkId,
    input: {
      srcType: CORE_ENTITY_TYPES.byKey.Task,
      srcId: taskId,
      dstType: CORE_ENTITY_TYPES.byKey.Document,
      dstId: vars.sourceDocumentId,
      relationKind,
      anchor,
    },
  };
  const ops: SyncMutationOp[] = isLinkOnlyRepair
    ? [linkOp]
    : [{ op: "object.upsert", entityType: "task", entityId: taskId, payload: safeInput }, linkOp];
  const puts = [
    ...(isLinkOnlyRepair
      ? []
      : [
          buildReplicaEntityRecord("task", taskId, optimisticTask, {
            spaceId: optimisticTask.spaceId,
            ...resolveTaskScopeRoot(optimisticTask),
            version: optimisticTask.version,
            updatedAt: nowIso,
          }),
        ]),
    buildReplicaEntityRecord("entity_link", linkId, optimisticLink, {
      spaceId: optimisticTask.spaceId,
      scopeRootType: CORE_ENTITY_TYPES.byKey.Task,
      scopeRootId: taskId,
      version: 1,
      updatedAt: nowIso,
    }),
  ];
  const { records } = await deps.syncCtx.engine.enqueueMutationGroupWithProjection({
    ops,
    atomicity: "atomic",
    requestId,
    ...(vars.groupId !== undefined ? { groupId: vars.groupId } : {}),
    ...(replicaStore ? { projection: { puts } } : {}),
  });
  if (replicaStore) {
    await syncTaskListCaches(deps.queryClient, replicaStore);
    await syncEntityLinkCachesFromReplica(deps.queryClient, replicaStore);
  }
  deps.queryClient.setQueryData(inkadeQueryKeys.task(taskId), optimisticTask);
  return {
    task: optimisticTask,
    link: optimisticLink,
    mutationIds: records.map((r) => r.mutationId),
  };
}

async function runBatchUpdateTasks(
  deps: TaskRunnerDeps,
  vars: LocalFirstBatchUpdateTasksInput,
): Promise<LocalFirstBatchUpdateTasksResult> {
  assertValidSyncGroupId(vars.groupId);
  if (!deps.syncCtx?.engine) {
    const res = await requireInkadeClient(deps.client).tasks.batchUpdate(vars.input);
    reconcileUpdatedTasksInCaches(deps.queryClient, res.updated);
    await Promise.all([
      ...inkadeInvalidations.taskChanged(deps.queryClient),
      invalidateCalendarEventsCaches(deps.queryClient),
    ]);
    return { updated: res.updated, mutationIds: [], settlements: [] };
  }

  const replicaStore = deps.syncCtx.replicaStore;
  const { taskIds, ...basePatch } = vars.input;
  const statusId =
    basePatch.completed !== undefined && basePatch.statusId === undefined
      ? await resolveTaskStatusIdForCategory(
          replicaStore,
          deps.queryClient,
          basePatch.completed ? ["completed"] : ["unstarted", "backlog", "triage"],
        )
      : undefined;
  const patch: UpdateTaskInput = {
    ...basePatch,
    ...(statusId ? { statusId } : {}),
  };

  const statusCategory = await resolveStatusCategoryForPatch(
    replicaStore,
    deps.queryClient,
    patch.statusId,
  );
  const nowIso = new Date().toISOString();
  const ops: SyncMutationOp[] = [];
  const optimisticEntries: ReturnType<typeof buildReplicaEntityRecord>[] = [];
  const updatedTasks: TaskRecord[] = [];
  let hasRecurringCompletion = false;

  for (const taskId of taskIds) {
    const existingEntity = replicaStore
      ? await replicaStore.getEntity<TaskRecord>("task", taskId)
      : null;
    const existing = await loadExistingTask(replicaStore, deps.queryClient, taskId);
    const updated = existing
      ? applyOptimisticTaskPatch(existing, patch, nowIso, statusCategory)
      : null;
    const knownVersion = existingEntity?.version ?? existing?.version;
    if (
      patch.completed === true &&
      (existing?.recurrenceRule || existing?.spawnedNextTaskId)
    ) {
      hasRecurringCompletion = true;
    }
    ops.push({
      op: "object.patch",
      entityType: "task",
      entityId: taskId,
      ...(knownVersion !== undefined ? { expectedVersion: knownVersion } : {}),
      patch,
    });
    if (updated) {
      updatedTasks.push(updated);
      optimisticEntries.push(
        buildReplicaEntityRecord("task", taskId, updated, {
          existing: existingEntity,
          spaceId: updated.spaceId,
          ...resolveTaskScopeRoot(updated),
          version: updated.version,
          updatedAt: nowIso,
        }),
      );
    }
  }

  const records =
    ops.length > 0
      ? (
          await deps.syncCtx.engine.enqueueMutationGroupWithProjection({
            ops,
            ...(vars.groupId !== undefined
              ? { atomicity: "atomic" as const, groupId: vars.groupId }
              : { atomicity: "independent" as const }),
            ...(replicaStore && optimisticEntries.length > 0
              ? { projection: { puts: optimisticEntries } }
              : {}),
          })
        ).records
      : [];
  const engineNamespace = deps.syncCtx.engine.namespace;
  const settlements = records.map((record) =>
    resolveLocalFirstMutationSettlement({
      identity: {
        namespace: engineNamespace,
        entityType: CORE_ENTITY_TYPES.byKey.Task,
        entityId: record.op.op === SYNC_OP_NAMES.byKey.ProsePatch ? record.op.documentId : record.op.entityId,
        mutationId: record.mutationId,
      },
      outboxEntry: { status: record.status },
    }),
  );
  if (replicaStore && optimisticEntries.length > 0) {
    await syncTaskListCaches(deps.queryClient, replicaStore);
  }
  for (const updated of updatedTasks) {
    deps.queryClient.setQueryData(inkadeQueryKeys.task(updated.id), updated);
  }

  if (hasRecurringCompletion && deps.syncCtx.engine.getState().online) {
    const syncEngine = deps.syncCtx.engine;
    void syncEngine
      .syncNow()
      .then(async () => {
        for (const taskId of taskIds) {
          const settled = await loadExistingTask(replicaStore, deps.queryClient, taskId);
          if (settled) deps.queryClient.setQueryData(inkadeQueryKeys.task(taskId), settled);
        }
        if (replicaStore) await syncTaskListCaches(deps.queryClient, replicaStore);
      })
      .catch(() => undefined);
  }

  return {
    updated: updatedTasks,
    mutationIds: records.map((r) => r.mutationId),
    settlements,
  };
}

interface LocalFirstTaskMutationHookOptions {
  readonly create?: InkadeMutationOptions<LocalFirstTaskResult, LocalFirstCreateTaskInput> | undefined;
  readonly update?: InkadeMutationOptions<LocalFirstTaskResult, LocalFirstUpdateTaskInput> | undefined;
  readonly complete?: InkadeMutationOptions<LocalFirstTaskResult, LocalFirstCompleteTaskInput> | undefined;
  readonly batchUpdate?:
    | InkadeMutationOptions<LocalFirstBatchUpdateTasksResult, LocalFirstBatchUpdateTasksInput>
    | undefined;
  readonly remove?:
    | InkadeMutationOptions<{ readonly mutationId: string | null }, LocalFirstDeleteTaskInput>
    | undefined;
  readonly promoteChecklistWithLink?:
    | InkadeMutationOptions<LocalFirstPromoteChecklistResult, LocalFirstPromoteChecklistInput>
    | undefined;
}

async function refreshTaskCachesAfterConcurrentRollback(
  deps: TaskRunnerDeps,
  affectedTaskIds: readonly TaskId[],
  tempId?: TaskId,
): Promise<void> {
  if (deps.syncCtx?.engine && deps.syncCtx.replicaStore) {
    for (const taskId of affectedTaskIds) {
      if (taskId === tempId) continue;
      const latest = await readReplicaTask(deps.syncCtx.replicaStore, taskId);
      if (latest) {
        deps.queryClient.setQueryData(inkadeQueryKeys.task(taskId), latest);
      }
    }
    await syncTaskListCaches(deps.queryClient, deps.syncCtx.replicaStore);
    return;
  }
  const singleTaskId =
    affectedTaskIds.length === 1 && affectedTaskIds[0] !== tempId ? affectedTaskIds[0] : undefined;
  await Promise.all([
    ...inkadeInvalidations.taskChanged(deps.queryClient, singleTaskId),
    invalidateCalendarEventsCaches(deps.queryClient),
  ]);
}

function buildLocalFirstTaskCallbacks<TData, TVariables>(
  deps: TaskRunnerDeps,
  params: {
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
    readonly options?: InkadeMutationOptions<TData, TVariables> | undefined;
  },
) {
  return buildOptimisticTaskMutationCallbacks<TData, TVariables>({
    queryClient: deps.queryClient,
    ...params,
    onConcurrentRollbackRefresh: ({
      affectedTaskIds,
      tempId,
    }: ConcurrentTaskRollbackRefreshArgs<TVariables>) =>
      refreshTaskCachesAfterConcurrentRollback(deps, affectedTaskIds, tempId),
  });
}

/**
 * Local-first Sync V3 task lifecycle mutations (`create`, `update`, `complete`, `batchUpdate`,
 * `remove`, and atomic `promoteChecklistWithLink` via `enqueueMutationGroup`).
 */
export function useLocalFirstTaskMutations(
  options?: LocalFirstTaskMutationHookOptions,
): UseLocalFirstTaskMutationsResult {
  const syncCtx = useOptionalSyncEngine();
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();
  const deps: TaskRunnerDeps = { syncCtx, client: sdkCtx?.client ?? null, queryClient };

  const create = useMutation({
    ...buildLocalFirstTaskCallbacks<LocalFirstTaskResult, LocalFirstCreateTaskInput>(deps, {
      applyOptimistic: (vars) => {
        const tempId = getOrCreatePendingTaskId(vars, vars.id);
        return {
          snapshot: applyOptimisticCreateToTaskCaches(
            queryClient,
            tempId,
            vars.input,
            new Date().toISOString(),
          ),
          tempId,
        };
      },
      onSuccessInternal: ({ data, variables, tempId }) => {
        clearPendingIntentState(variables);
        if (data.task) reconcileCreatedTaskInCaches(queryClient, tempId, data.task);
      },
      options: options?.create,
    }),
    networkMode: "always",
    mutationFn: (vars: LocalFirstCreateTaskInput) => runCreateTask(deps, vars),
  });
  const update = useMutation({
    ...buildLocalFirstTaskCallbacks<LocalFirstTaskResult, LocalFirstUpdateTaskInput>(deps, {
      applyOptimistic: (vars) => ({
        snapshot: applyOptimisticPatchToTaskCaches(
          queryClient,
          [{ taskId: vars.taskId, patch: vars.patch }],
          new Date().toISOString(),
        ),
      }),
      options: options?.update,
    }),
    networkMode: "always",
    mutationFn: (vars: LocalFirstUpdateTaskInput) => runUpdateTask(deps, vars),
  });
  const complete = useMutation({
    ...buildLocalFirstTaskCallbacks<LocalFirstTaskResult, LocalFirstCompleteTaskInput>(deps, {
      applyOptimistic: (vars) => ({
        snapshot: applyOptimisticPatchToTaskCaches(
          queryClient,
          [{ taskId: vars.taskId, patch: { completed: vars.completed ?? true } }],
          new Date().toISOString(),
        ),
      }),
      options: options?.complete,
    }),
    networkMode: "always",
    mutationFn: (vars: LocalFirstCompleteTaskInput) => runCompleteTask(deps, vars),
  });
  const batchUpdate = useMutation({
    ...buildLocalFirstTaskCallbacks<
      LocalFirstBatchUpdateTasksResult,
      LocalFirstBatchUpdateTasksInput
    >(deps, {
      applyOptimistic: (vars) => {
        const { taskIds, ...patch } = vars.input;
        return {
          snapshot: applyOptimisticPatchToTaskCaches(
            queryClient,
            taskIds.map((taskId) => ({ taskId, patch })),
            new Date().toISOString(),
          ),
        };
      },
      options: options?.batchUpdate,
    }),
    networkMode: "always",
    mutationFn: (vars: LocalFirstBatchUpdateTasksInput) => runBatchUpdateTasks(deps, vars),
  });
  const remove = useMutation({
    ...buildLocalFirstTaskCallbacks<
      { readonly mutationId: string | null },
      LocalFirstDeleteTaskInput
    >(deps, {
      applyOptimistic: (vars) => ({
        snapshot: applyOptimisticDeleteToTaskCaches(queryClient, vars.taskId),
      }),
      options: options?.remove,
    }),
    networkMode: "always",
    mutationFn: (vars: LocalFirstDeleteTaskInput) => runRemoveTask(deps, vars),
  });
  const promoteChecklistWithLink = useMutation({
    ...buildLocalFirstTaskCallbacks<
      LocalFirstPromoteChecklistResult,
      LocalFirstPromoteChecklistInput
    >(deps, {
      applyOptimistic: (vars) => {
        const stableIntent = readPendingPromoteIntent(queryClient, vars);
        const existingTask =
          vars.existingTask ??
          (vars.existingTaskId ? undefined : (pendingCreatedTasks.get(vars) ?? stableIntent?.createdTask));
        const existingTaskId = existingTask?.id ?? vars.existingTaskId;
        if (existingTaskId) {
          return { snapshot: { entries: [], affectedTaskIds: [] }, tempId: existingTaskId };
        }
        const tempId = getOrCreatePendingTaskId(vars, stableIntent?.taskId ?? vars.taskId);
        const syncSourceSpaceId =
          vars.sourceSpaceId !== undefined
            ? vars.sourceSpaceId
            : (queryClient.getQueryData<DocumentRecord>(
                inkadeQueryKeys.document(vars.sourceDocumentId),
              )?.spaceId ?? null);
        const safeOptimisticInput = sanitizePromoteTaskInput(vars.input, syncSourceSpaceId, vars);
        return {
          snapshot: applyOptimisticCreateToTaskCaches(
            queryClient,
            tempId,
            safeOptimisticInput,
            new Date().toISOString(),
          ),
          tempId,
        };
      },
      onSuccessInternal: ({ data, variables, tempId }) => {
        clearPendingPromoteIntent(queryClient, variables);
        reconcileCreatedTaskInCaches(queryClient, tempId, data.task);
      },
      options: options?.promoteChecklistWithLink,
    }),
    networkMode: "always",
    mutationFn: (vars: LocalFirstPromoteChecklistInput) => runPromoteChecklistWithLink(deps, vars),
  });

  return { create, update, complete, batchUpdate, remove, promoteChecklistWithLink };
}
