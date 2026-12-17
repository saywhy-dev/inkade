import type {
  BatchUpdateTasksInput,
  ProjectId,
  Space,
  SpaceId,
  TaskCreateContextDefaults,
  TaskRecord,
  ThreadBindingId,
  WorkflowStateId,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import {
  useInkadeClient,
  useInkadeMutation,
  useLocalFirstCreateDocument,
  useLocalFirstTaskMutations,
  useLocalFirstTrashRestoreDocument,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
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
  /** Token IDs the user dismissed in the composer; their phrases stay literal title text. */
  readonly dismissedTokenIds?: readonly string[] | undefined;
  readonly descriptionMarkdown?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly statusId?: WorkflowStateId | undefined;
}

export function useTaskBatchAndBindingMutations(params: {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly isReadOnly: boolean;
  readonly onClearBatchSelection: () => void;
}) {
  const { t, isReadOnly, onClearBatchSelection } = params;
  const syncCtx = useOptionalSyncEngine();
  const queryClient = useQueryClient();
  const localTaskMutations = useLocalFirstTaskMutations();

  const baseBatchMutation = useMutation({
    networkMode: "always",
    mutationFn: async (input: BatchUpdateTasksInput) => {
      if (isReadOnly) throw new Error("Read-only mode");
      return localTaskMutations.batchUpdate.mutateAsync({ input });
    },
    onSuccess: (res) => {
      onClearBatchSelection();
      if (!syncCtx?.engine && res.mutationIds.length === 0) {
        void Promise.all(invalidateAllTaskDomainCaches(queryClient));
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
  const localTaskMutations = useLocalFirstTaskMutations();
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
        inkadeNotifier.success(t("tasks.deleteSuccessToast"));
        if (!res.mutationId) {
          void Promise.all(invalidateAllTaskDomainCaches(queryClient, task.id));
        }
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
              result,
              updateTaskNote: updateNoteWithFallback,
              trashArticle: async (docId) => {
                if (syncCtx?.engine) {
                  await localTrashRestore.mutateAsync({ documentId: docId, action: "trash" });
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
