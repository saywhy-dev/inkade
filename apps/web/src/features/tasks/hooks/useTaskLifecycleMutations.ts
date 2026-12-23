import { invalidateQueryKey } from "../../../lib/query-invalidation.ts";
import {
  isTaskCompleted,
  type BatchUpdateTasksInput,
  type ProjectId,
  type Space,
  type SpaceId,
  type TaskCreateContextDefaults,
  type TaskId,
  type TaskRecord,
  type ThreadBindingId,
  type UpdateTaskInput,
  type WorkflowStateId,
  CORE_ENTITY_TYPES,
  SYNC_LIFECYCLE_TRANSITIONS,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, inkadeQueryKeys } from "@inkade/sdk";
import {
  buildReplicaEntityRecord,
  readReplicaTask,
  syncTaskCachesFromReplica,
  useInkadeMutation,
  useLocalFirstCreateDocument,
  useLocalFirstTaskMutations,
  useLocalFirstTrashRestoreDocument,
  useOptionalSyncEngine,
} from "@inkade/client-runtime";
import { useInkadeClient } from "@inkade/sdk/react";
import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { AppNavigationAdapter } from "../../shell/navigation.ts";
import { inkadeNotifier } from "../../shell/notifier.ts";
import { invalidateAllTaskDomainCaches } from "../tasks-local-first-helpers.ts";
import {
  buildQuickAddCreateInput,
  convertTaskNoteToDocument,
  renderConvertNoteToastLink,
  resolveTaskArticleDisplayTitle,
  undoTaskNoteConversion,
  type NoteConversionResult,
} from "../tasks-mutation-helpers.ts";
import type { QuickAddPreset } from "../types.ts";

export interface QuickAddTaskVariables {
  readonly rawText: string;
  /** Surface context (preset date, Board column target, Agenda slot, Group bucket). */
  readonly contextDefaults?: Partial<TaskCreateContextDefaults> | undefined;
  readonly scheduledEndDate?: string | null | undefined;
  /** Token IDs the user dismissed in the composer; their phrases stay literal title text. */
  readonly dismissedTokenIds?: readonly string[] | undefined;
  readonly descriptionMarkdown?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly statusId?: WorkflowStateId | undefined;
}

interface BatchTaskRevertSnapshot {
  readonly taskId: TaskId;
  readonly patch: UpdateTaskInput;
  readonly baseVersion: number;
}

function isMatchingTaskRecord(item: unknown, taskId: TaskId): item is TaskRecord {
  if (typeof item !== "object" || item === null) return false;
  const record = item as { readonly id?: unknown };
  return record.id === taskId;
}

function findCachedTaskRecord(queryClient: QueryClient, taskId: TaskId): TaskRecord | null {
  const direct = queryClient.getQueryData<TaskRecord>(inkadeQueryKeys.task(taskId));
  if (direct) return direct;
  for (const [, data] of queryClient.getQueriesData<unknown>({
    queryKey: inkadeQueryKeys.tasksPrefix(),
  })) {
    if (Array.isArray(data)) {
      const hit = (data as readonly unknown[]).find((item): item is TaskRecord =>
        isMatchingTaskRecord(item, taskId),
      );
      if (hit) return hit;
    } else if (data && typeof data === "object" && "pages" in data && Array.isArray(data.pages)) {
      for (const page of data.pages as ReadonlyArray<{ readonly tasks?: readonly TaskRecord[] }>) {
        const hit = page.tasks?.find((item) => item.id === taskId);
        if (hit) return hit;
      }
    }
  }
  return null;
}

function buildBatchRevertPatch(before: TaskRecord, input: BatchUpdateTasksInput): UpdateTaskInput {
  return {
    ...(input.projectId !== undefined ? { projectId: before.projectId } : {}),
    ...(input.milestoneId !== undefined ? { milestoneId: before.milestoneId } : {}),
    ...(input.statusId !== undefined ? { statusId: before.statusId } : {}),
    ...(input.priority !== undefined ? { priority: before.priority } : {}),
    ...(input.assigneeId !== undefined ? { assigneeId: before.assigneeId } : {}),
    ...(input.scheduledDate !== undefined
      ? {
          scheduledDate: before.scheduledDate,
          ...(before.scheduledEndDate !== undefined
            ? { scheduledEndDate: before.scheduledEndDate }
            : {}),
        }
      : {}),
    ...(input.scheduledSlot !== undefined ? { scheduledSlot: before.scheduledSlot } : {}),
    ...(input.scheduledStartMin !== undefined
      ? { scheduledStartMin: before.scheduledStartMin }
      : {}),
    ...(input.durationMin !== undefined ? { durationMin: before.durationMin } : {}),
    ...(input.dueDate !== undefined ? { dueDate: before.dueDate } : {}),
    ...(input.dueTimeMin !== undefined ? { dueTimeMin: before.dueTimeMin } : {}),
    ...(input.recurrenceRule !== undefined ? { recurrenceRule: before.recurrenceRule } : {}),
    ...(input.completed !== undefined
      ? { completed: isTaskCompleted(before), statusId: before.statusId }
      : {}),
  };
}

export function useTaskBatchAndBindingMutations(params: {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly isReadOnly: boolean;
  readonly onClearBatchSelection: () => void;
  readonly onRetainFailedSelection?: ((failedIds: readonly TaskId[]) => void) | undefined;
}) {
  const { t, isReadOnly, onClearBatchSelection, onRetainFailedSelection } = params;
  const syncCtx = useOptionalSyncEngine();
  const queryClient = useQueryClient();
  const localTaskMutations = useLocalFirstTaskMutations();

  const baseBatchMutation = useMutation({
    networkMode: "always",
    mutationFn: async (input: BatchUpdateTasksInput) => {
      if (isReadOnly) throw new Error("Read-only mode");
      const snapshots: BatchTaskRevertSnapshot[] = [];
      for (const taskId of input.taskIds) {
        const before =
          (syncCtx?.replicaStore ? await readReplicaTask(syncCtx.replicaStore, taskId) : null) ??
          findCachedTaskRecord(queryClient, taskId);
        if (before) {
          snapshots.push({
            taskId,
            patch: buildBatchRevertPatch(before, input),
            baseVersion: before.version,
          });
        }
      }
      const res = await localTaskMutations.batchUpdate.mutateAsync({ input });
      return { ...res, snapshots };
    },
    onSuccess: (res, input) => {
      if (!syncCtx?.engine && res.mutationIds.length === 0) {
        void Promise.all(invalidateAllTaskDomainCaches(queryClient));
      }
      const uniqueIds = [...new Set(input.taskIds)];
      const updatedIdSet = new Set(res.updated.map((item) => item.id));
      const failedIds = uniqueIds.filter((id) => !updatedIdSet.has(id));
      if (failedIds.length > 0) {
        if (onRetainFailedSelection) onRetainFailedSelection(failedIds);
        else onClearBatchSelection();
        inkadeNotifier.warning(
          t("tasks.batchPartialUpdatedToast", { updated: res.updated.length, failed: failedIds.length }),
        );
        return;
      }
      onClearBatchSelection();
      if (res.updated.length > 0 && res.snapshots.length > 0) {
        const updatedById = new Map(res.updated.map((item) => [item.id, item]));
        inkadeNotifier.withUndo({
          title: t("tasks.batchUpdatedToast", { count: res.updated.length }),
          timeout: 5000,
          undoLabel: t("common.undo"),
          undoErrorTitle: t("tasks.batchUpdateFailed"),
          onUndo: async () => {
            let needsRemoteInvalidate = false;
            for (const snap of res.snapshots) {
              const after = updatedById.get(snap.taskId);
              const revertRes = await localTaskMutations.update.mutateAsync({
                taskId: snap.taskId,
                patch: snap.patch,
                baseVersion: after?.version ?? snap.baseVersion,
              });
              if (!revertRes.mutationId) needsRemoteInvalidate = true;
            }
            if (needsRemoteInvalidate) {
              await Promise.all(invalidateAllTaskDomainCaches(queryClient));
            }
          },
        });
        return;
      }
      inkadeNotifier.success(t("tasks.batchUpdatedToast", { count: res.updated.length }));
    },
    onError: (err) => inkadeNotifier.error(t("tasks.batchUpdateFailed"), err),
  });

  const batchUpdateMutation = {
    isPending: baseBatchMutation.isPending,
    mutate: (input: BatchUpdateTasksInput): void => {
      if (isReadOnly) return;
      baseBatchMutation.mutate(input);
    },
    mutateAsync: (input: BatchUpdateTasksInput) => {
      if (isReadOnly) return Promise.reject(new Error("Read-only mode"));
      return baseBatchMutation.mutateAsync(input);
    },
  };

  const markBindingReadMutation = useInkadeMutation<unknown, ThreadBindingId>(
    {
      mutationFn: (client, bindingId) => client.threadBindings.update(bindingId, { unreadResult: false }),
      onSuccessInvalidate: ({ queryClient: qc }) => [
        ...inkadeInvalidations.taskChanged(qc),
        ...inkadeInvalidations.threadBindingChanged(qc),
      ],
    },
    { onError: (err) => inkadeNotifier.error(t("daily.markReadFailed"), err) },
  );

  return { batchUpdateMutation, markBindingReadMutation };
}

export function useTaskQuickAddAndDeleteMutations(params: {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly isReadOnly: boolean;
  readonly todayStr: string;
  readonly tomorrowStr: string;
  readonly quickAddPreset: QuickAddPreset;
  readonly spaceFilter: SpaceId | null;
  readonly projectFilter: ProjectId | null;
  readonly spaces: readonly Space[];
  readonly onCreatedTask: (task: TaskRecord) => void;
}) {
  const {
    t,
    isReadOnly,
    todayStr,
    tomorrowStr,
    quickAddPreset,
    spaceFilter,
    projectFilter,
    spaces,
    onCreatedTask,
  } = params;
  const client = useInkadeClient();
  const localTaskMutations = useLocalFirstTaskMutations();
  const syncCtx = useOptionalSyncEngine();
  const queryClient = useQueryClient();

  const runQuickAdd = async (vars: QuickAddTaskVariables): Promise<TaskRecord | null> => {
    if (isReadOnly) throw new Error("Read-only mode");
    const input = buildQuickAddCreateInput({
      ...vars,
      contextDefaults: {
        ...(projectFilter ? { projectId: projectFilter } : {}),
        ...vars.contextDefaults,
      },
      todayStr,
      tomorrowStr,
      quickAddPreset,
      spaceFilter,
      spaces,
    });
    try {
      const res = await localTaskMutations.create.mutateAsync({ input });
      if (res.task) {
        onCreatedTask(res.task);
        const scheduledDate = res.task.scheduledDate ?? null;
        if (scheduledDate === null) inkadeNotifier.success(t("tasks.quickAddCreatedAnytimeToast"));
        else if (scheduledDate === todayStr) inkadeNotifier.success(t("tasks.quickAddCreatedToast"));
        else inkadeNotifier.success(t("tasks.quickAddCreatedForDateToast", { date: scheduledDate }));
      }
      if (!res.mutationId) {
        void Promise.all(invalidateAllTaskDomainCaches(queryClient, res.task?.id));
      }
      return res.task;
    } catch (err) {
      inkadeNotifier.error(t("tasks.quickAddCreateFailed"), err);
      throw err;
    }
  };

  const quickAddMutation = {
    isPending: localTaskMutations.create.isPending,
    mutate: (vars: QuickAddTaskVariables): void => {
      void runQuickAdd(vars).catch(() => undefined);
    },
    mutateAsync: runQuickAdd,
  };

  const deleteTaskMutation = {
    isPending: localTaskMutations.remove.isPending,
    mutate: (task: TaskRecord): void => {
      void deleteTaskMutation.mutateAsync(task).catch(() => undefined);
    },
    mutateAsync: async (task: TaskRecord): Promise<void> => {
      if (isReadOnly) throw new Error("Read-only mode");
      try {
        const res = await localTaskMutations.remove.mutateAsync({ taskId: task.id });
        if (!res.mutationId) {
          void Promise.all(invalidateAllTaskDomainCaches(queryClient, task.id));
        }
        inkadeNotifier.withUndo({
          title: t("tasks.deleteSuccessToast"),
          timeout: 5000,
          undoLabel: t("common.undo"),
          undoErrorTitle: t("tasks.restoreFailedToast"),
          onUndo: async () => {
            if (res.mutationId && syncCtx?.engine) {
              const nowIso = new Date().toISOString();
              const existingEntity = syncCtx.replicaStore
                ? await syncCtx.replicaStore.getEntity<TaskRecord>("task", task.id)
                : null;
              const baseTask = existingEntity?.data ?? task;
              const optimisticRestored: TaskRecord = {
                ...baseTask,
                trashedAt: null,
                updatedAt: nowIso,
              };
              const projection = syncCtx.replicaStore
                ? {
                    puts: [
                      buildReplicaEntityRecord("task", task.id, optimisticRestored, {
                        existing: existingEntity,
                        spaceId: optimisticRestored.spaceId,
                        scopeRootType: CORE_ENTITY_TYPES.byKey.Task,
                        scopeRootId: optimisticRestored.id,
                        version: existingEntity?.version ?? task.version,
                        updatedAt: nowIso,
                      }),
                    ],
                  }
                : undefined;
              await syncCtx.engine.enqueueMutationWithProjection({
                op: {
                  op: "object.lifecycle",
                  entityType: "task",
                  entityId: task.id,
                  transition: SYNC_LIFECYCLE_TRANSITIONS.byKey.Restore,
                },
                ...(projection ? { projection } : {}),
              });
              if (syncCtx.replicaStore) {
                queryClient.setQueryData(inkadeQueryKeys.task(task.id), optimisticRestored);
                await syncTaskCachesFromReplica(queryClient, syncCtx.replicaStore);
              }
              return;
            }
            const restored = await client.tasks.restore(task.id);
            queryClient.setQueryData(inkadeQueryKeys.task(restored.id), restored);
            await Promise.all([
              ...invalidateAllTaskDomainCaches(queryClient, restored.id),
              invalidateQueryKey(queryClient, inkadeQueryKeys.calendarEventsPrefix()),
            ]);
          },
        });
      } catch (err) {
        inkadeNotifier.error(t("tasks.deleteFailedToast"), err);
        throw err;
      }
    },
  };

  return { quickAddMutation, deleteTaskMutation };
}

export function useTaskConvertNoteMutation(params: {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly isReadOnly: boolean;
  readonly spaces: readonly Space[];
  readonly navigation: AppNavigationAdapter;
}) {
  const { t, isReadOnly, spaces, navigation } = params;
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const localCreateDoc = useLocalFirstCreateDocument();
  const localTrashRestore = useLocalFirstTrashRestoreDocument();
  const localTaskMutations = useLocalFirstTaskMutations();
  const queryClient = useQueryClient();

  const updateNoteWithFallback = async (target: TaskRecord, descriptionMarkdown: string) => {
    await localTaskMutations.update.mutateAsync({
      taskId: target.id,
      patch: { descriptionMarkdown },
      baseVersion: target.version,
    });
  };

  return useInkadeMutation<
    NoteConversionResult,
    { readonly task: TaskRecord; readonly noteMarkdown: string }
  >(
    {
      mutationFn: (apiClient, vars) => {
        if (isReadOnly) return Promise.reject(new Error("Read-only mode"));
        return convertTaskNoteToDocument({
          client: apiClient,
          spaces,
          task: vars.task,
          noteMarkdown: vars.noteMarkdown,
          t,
          createArticle: async (input) => {
            if (syncCtx?.engine) return (await localCreateDoc.mutateAsync(input)).document;
            return apiClient.documents.create(input);
          },
          updateTaskNote: updateNoteWithFallback,
        });
      },
      onSuccessInvalidate: ({ variables, queryClient: qc }) =>
        syncCtx?.engine ? [] : invalidateAllTaskDomainCaches(qc, variables.task.id),
    },
    {
      networkMode: "always",
      onSuccess: (result) => {
        const articleTitle = resolveTaskArticleDisplayTitle(result.article, t("common.untitled"));
        inkadeNotifier.withUndo({
          title: t("tasks.convertNoteSuccessTitle", { title: articleTitle }),
          description: ({ close }) =>
            renderConvertNoteToastLink({
              label: t("tasks.convertNoteOpenDoc"),
              close,
              navigation,
              articleId: result.article.id,
            }),
          timeout: 6500,
          undoLabel: t("tasks.convertNoteUndo"),
          undoErrorTitle: t("tasks.convertNoteFailed"),
          onUndo: async () => {
            await undoTaskNoteConversion({
              client,
              syncCtx,
              result,
              updateTaskNote: updateNoteWithFallback,
              trashArticle: async (docId) => {
                if (syncCtx?.engine) {
                  await localTrashRestore.mutateAsync({ documentId: docId, action: SYNC_LIFECYCLE_TRANSITIONS.byKey.Trash });
                } else {
                  await client.documents.trash(docId);
                }
              },
            });
            if (!syncCtx?.engine) {
              await Promise.all(invalidateAllTaskDomainCaches(queryClient, result.task.id));
            }
          },
        });
      },
      onError: (err) => inkadeNotifier.error(t("tasks.convertNoteFailed"), err),
    },
  );
}
