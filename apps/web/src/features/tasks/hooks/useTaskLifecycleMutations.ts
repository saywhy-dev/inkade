import type {
  BatchUpdateTasksInput,
  DocumentId,
  OutlineNode,
  Space,
  SpaceId,
  TaskPriority,
  ThreadBindingId,
  UpdateTaskInput,
  WorkspaceTaskItem,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import {
  useInkadeClient,
  useInkadeMutation,
  useLocalFirstCreateDocument,
  useLocalFirstOutlineBatch,
  useLocalFirstTrashRestoreDocument,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import { isMarkdownTaskItem } from "../../shared/task-presenters.ts";
import type { AppNavigationAdapter } from "../../shell/navigation.ts";
import { inkadeNotifier } from "../../shell/notifier.ts";
import {
  findTaskItemInQueryCache,
  invalidateAllTaskDomainCaches,
  patchTasksQueryCaches,
  resolveTaskTargetId,
  runTaskMutationOnlineWithLocalFirstFallback,
} from "../tasks-local-first-helpers.ts";
import {
  buildQuickAddCreateInput,
  convertTaskNoteToDocument,
  renderConvertNoteToastLink,
  resolveTaskArticleDisplayTitle,
  undoTaskNoteConversion,
  type NoteConversionResult,
} from "../tasks-mutation-helpers.ts";
import { createQuickAddTaskOffline } from "../tasks-offline-quick-add.ts";
import type { QuickAddPreset } from "../types.ts";

export type LocalFirstTaskPatcher = (
  node: OutlineNode,
  patch: UpdateTaskInput,
  item?: WorkspaceTaskItem | null,
) => Promise<{ readonly node: OutlineNode; readonly spawnedNextNode: OutlineNode | null }>;

export interface QuickAddTaskVariables {
  readonly rawText: string;
  readonly noteMarkdown?: string | undefined;
  readonly documentId?: DocumentId | undefined;
  readonly scheduledDate?: string | null | undefined;
  readonly scheduledSlot?: "today" | "morning" | "afternoon" | "evening" | null | undefined;
  readonly priority?: TaskPriority | undefined;
}

export function useTaskBatchAndBindingMutations(params: {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly isReadOnly: boolean;
  readonly onClearBatchSelection: () => void;
  readonly runLocalFirstPatch: LocalFirstTaskPatcher;
}) {
  const { t, isReadOnly, onClearBatchSelection, runLocalFirstPatch } = params;
  const syncCtx = useOptionalSyncEngine();
  const queryClient = useQueryClient();

  const batchUpdateMutation = useInkadeMutation<
    { readonly updated: readonly OutlineNode[] },
    BatchUpdateTasksInput
  >(
    {
      mutationFn: (client, input) => {
        if (isReadOnly) return Promise.reject(new Error("Read-only mode"));
        const { nodeIds, ...patch } = input;
        return runTaskMutationOnlineWithLocalFirstFallback<{ readonly updated: readonly OutlineNode[] }>({
          engine: syncCtx?.engine,
          runOnline: () => client.tasks.batchUpdate(input),
          runLocalFirst: async () => {
            const updated: OutlineNode[] = [];
            for (const targetId of nodeIds) {
              const cached = findTaskItemInQueryCache(queryClient, targetId);
              if (!cached) continue;
              const res = await runLocalFirstPatch(cached.node, patch, cached);
              updated.push(res.node);
            }
            return { updated };
          },
        });
      },
      onSuccessInvalidate: ({ queryClient: qc }) => invalidateAllTaskDomainCaches(qc),
    },
    {
      networkMode: "always",
      onSuccess: (res) => {
        onClearBatchSelection();
        inkadeNotifier.success(t("tasks.batchUpdatedToast", { count: res.updated.length }));
      },
      onError: (err) => inkadeNotifier.error(t("tasks.batchUpdateFailed"), err),
    },
  );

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
  readonly resetQuickAdd: () => void;
  readonly onCreatedNode: (node: OutlineNode) => void;
}) {
  const { t, isReadOnly, todayStr, tomorrowStr, quickAddPreset, spaceFilter, resetQuickAdd, onCreatedNode } = params;
  const syncCtx = useOptionalSyncEngine();
  const localOutlineBatch = useLocalFirstOutlineBatch();
  const queryClient = useQueryClient();

  const quickAddMutation = useInkadeMutation<{ readonly node: OutlineNode }, QuickAddTaskVariables>(
    {
      mutationFn: (apiClient, vars) => {
        if (isReadOnly) return Promise.reject(new Error("Read-only mode"));
        const input = buildQuickAddCreateInput({
          ...vars,
          todayStr,
          tomorrowStr,
          quickAddPreset,
          spaceFilter,
        });
        return runTaskMutationOnlineWithLocalFirstFallback<{ readonly node: OutlineNode }>({
          engine: syncCtx?.engine,
          runOnline: () => apiClient.tasks.create(input),
          // Offline capture must still create the task, not just show an error.
          runLocalFirst: () =>
            createQuickAddTaskOffline({
              queryClient,
              vars,
              input,
              todayStr,
              unavailableMessage: t("tasks.quickAddOfflineUnavailable"),
              createBatch: (batch) => localOutlineBatch.mutateAsync(batch),
            }),
        });
      },
      onSuccessInvalidate: ({ queryClient: qc }) => invalidateAllTaskDomainCaches(qc),
    },
    {
      onSuccess: (created) => {
        resetQuickAdd();
        onCreatedNode(created.node);
        const scheduledDate = created.node.scheduledDate ?? null;
        if (scheduledDate === null) inkadeNotifier.success(t("tasks.quickAddCreatedAnytimeToast"));
        else if (scheduledDate === todayStr) inkadeNotifier.success(t("tasks.quickAddCreatedToast"));
        else inkadeNotifier.success(t("tasks.quickAddCreatedForDateToast", { date: scheduledDate }));
      },
      onError: (err) => inkadeNotifier.error(t("tasks.quickAddCreateFailed"), err),
    },
  );

  const deleteTaskMutation = useInkadeMutation<unknown, WorkspaceTaskItem>(
    {
      mutationFn: (apiClient, item) => {
        if (isReadOnly) return Promise.reject(new Error("Read-only mode"));
        if (isMarkdownTaskItem(item)) return Promise.reject(new Error("Markdown tasks cannot be deleted from drawer"));
        return runTaskMutationOnlineWithLocalFirstFallback<unknown>({
          engine: syncCtx?.engine,
          runOnline: () => apiClient.outlineNodes.delete(item.node.id),
          runLocalFirst: async () => {
            await localOutlineBatch.mutateAsync({
              documentId: item.document.id,
              ...(item.document.dailyDate ? { dailyDate: item.document.dailyDate } : {}),
              operations: [{ op: "delete", nodeId: item.node.id }],
            });
            patchTasksQueryCaches(queryClient, (entry) => (entry.node.id === item.node.id ? null : entry));
          },
        });
      },
      onSuccessInvalidate: ({ variables: item, queryClient: qc }) =>
        invalidateAllTaskDomainCaches(qc, item.document.id),
    },
    {
      networkMode: "always",
      onSuccess: () => inkadeNotifier.success(t("tasks.deleteSuccessToast")),
      onError: (err) => inkadeNotifier.error(t("tasks.deleteFailedToast"), err),
    },
  );

  return { quickAddMutation, deleteTaskMutation };
}

export function useTaskConvertNoteMutation(params: {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly isReadOnly: boolean;
  readonly spaces: readonly Space[];
  readonly navigation: AppNavigationAdapter;
  readonly runLocalFirstPatch: LocalFirstTaskPatcher;
}) {
  const { t, isReadOnly, spaces, navigation, runLocalFirstPatch } = params;
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const localCreateDoc = useLocalFirstCreateDocument();
  const localTrashRestore = useLocalFirstTrashRestoreDocument();
  const queryClient = useQueryClient();

  const updateNoteWithFallback = (target: WorkspaceTaskItem, note: string) =>
    runTaskMutationOnlineWithLocalFirstFallback({
      engine: syncCtx?.engine,
      runOnline: async () => {
        await client.tasks.update(resolveTaskTargetId(target.node, target), { noteMarkdown: note });
      },
      runLocalFirst: async () => {
        await runLocalFirstPatch(target.node, { noteMarkdown: note }, target);
      },
    });

  return useInkadeMutation<
    NoteConversionResult,
    { readonly item: WorkspaceTaskItem; readonly noteMarkdown: string }
  >(
    {
      mutationFn: (apiClient, vars) => {
        if (isReadOnly) return Promise.reject(new Error("Read-only mode"));
        return convertTaskNoteToDocument({
          client: apiClient,
          spaces,
          item: vars.item,
          noteMarkdown: vars.noteMarkdown,
          t,
          createArticle: (input) =>
            runTaskMutationOnlineWithLocalFirstFallback({
              engine: syncCtx?.engine,
              runOnline: () => apiClient.documents.create(input),
              runLocalFirst: async () => (await localCreateDoc.mutateAsync(input)).document,
            }),
          updateTaskNote: updateNoteWithFallback,
        });
      },
      onSuccessInvalidate: ({ queryClient: qc }) => invalidateAllTaskDomainCaches(qc),
    },
    {
      networkMode: "always",
      onSuccess: (result) => {
        const articleTitle = resolveTaskArticleDisplayTitle(result.article, t("common.untitled"));
        inkadeNotifier.withActionAndUndo({
          title: t("tasks.convertNoteSuccessTitle", { title: articleTitle }),
          description: ({ close }) =>
            renderConvertNoteToastLink({ label: t("tasks.convertNoteOpenDoc"), close, navigation, articleId: result.article.id }),
          timeout: 6500,
          undoLabel: t("tasks.convertNoteUndo"),
          undoErrorTitle: t("tasks.convertNoteFailed"),
          onUndo: async () => {
            await undoTaskNoteConversion({
              client,
              result,
              updateTaskNote: updateNoteWithFallback,
              trashArticle: (docId) =>
                runTaskMutationOnlineWithLocalFirstFallback({
                  engine: syncCtx?.engine,
                  runOnline: async () => {
                    await client.documents.trash(docId);
                  },
                  runLocalFirst: async () => {
                    await localTrashRestore.mutateAsync({ documentId: docId, action: "trash" });
                  },
                }),
            });
            await Promise.all(invalidateAllTaskDomainCaches(queryClient));
          },
        });
      },
      onError: (err) => inkadeNotifier.error(t("tasks.convertNoteFailed"), err),
    },
  );
}
