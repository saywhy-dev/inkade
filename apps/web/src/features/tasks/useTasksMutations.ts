import type {
  DocumentId,
  OutlineNode,
  OutlineNodeId,
  Space,
  SpaceId,
  UpdateTaskInput,
  WorkspaceTaskItem,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeMutation,
  useLocalFirstMarkdownTaskPatch,
  useLocalFirstOutlineBatch,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { resolveTaskDisplayTitle } from "../shared/task-presenters.ts";
import type { AppNavigationAdapter } from "../shell/navigation.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useRecentlyCompletedTasks } from "./hooks/useRecentlyCompletedTasks.ts";
import {
  useTaskBatchAndBindingMutations,
  useTaskConvertNoteMutation,
  useTaskQuickAddAndDeleteMutations,
  type LocalFirstTaskPatcher,
} from "./hooks/useTaskLifecycleMutations.ts";
import { useTasksQuickAddState } from "./hooks/useTasksQuickAddState.ts";
import type { TaskSchedulePatch } from "./schedule-presets.ts";
import {
  applyTaskPatchToNode,
  buildMarkdownTaskSelector,
  buildOutlineNodeUpdateOp,
  findSubtaskOwnerInQueryCache,
  findTaskItemInQueryCache,
  invalidateAllTaskDomainCaches,
  isMarkdownTaskNodeOrItem,
  patchTasksQueryCaches,
  resolveTaskTargetId,
  runTaskMutationOnlineWithLocalFirstFallback,
} from "./tasks-local-first-helpers.ts";
import {
  buildScheduleUpdateInput,
  resolveScheduleUpdateToastMessage,
} from "./tasks-mutation-helpers.ts";
import type { QuickAddPreset } from "./types.ts";

export interface UseTasksMutationsOptions {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly isReadOnly: boolean;
  readonly todayStr: string;
  readonly tomorrowStr: string;
  readonly quickAddPreset: QuickAddPreset;
  readonly spaceFilter: SpaceId | null;
  readonly spaces: readonly Space[];
  readonly navigation: AppNavigationAdapter;
  readonly onCreatedNode: (node: OutlineNode) => void;
  readonly onClearBatchSelection: () => void;
}

interface ToggleTodoVariables {
  readonly node: OutlineNode;
  readonly nextChecked: boolean;
  readonly skipUndo?: boolean;
  readonly item?: WorkspaceTaskItem | undefined;
}

function useLocalFirstTaskPatcher(): LocalFirstTaskPatcher {
  const localOutlineBatch = useLocalFirstOutlineBatch();
  const localMarkdownTaskPatch = useLocalFirstMarkdownTaskPatch();
  const queryClient = useQueryClient();

  return useCallback<LocalFirstTaskPatcher>(
    async (node, patch, explicitItem) => {
      const resolvedItem = explicitItem ?? findTaskItemInQueryCache(queryClient, node.id);
      const nextNode = applyTaskPatchToNode(node, patch);
      const targetId = resolveTaskTargetId(node, resolvedItem);

      if (isMarkdownTaskNodeOrItem(node, resolvedItem)) {
        await localMarkdownTaskPatch.mutateAsync({
          documentId: resolvedItem?.document.id ?? node.documentId,
          selector: buildMarkdownTaskSelector(node, resolvedItem),
          patch,
          taskId: targetId,
        });
      } else {
        await localOutlineBatch.mutateAsync({
          documentId: resolvedItem?.document.id ?? node.documentId,
          ...(resolvedItem?.document.dailyDate ? { dailyDate: resolvedItem.document.dailyDate } : {}),
          operations: [buildOutlineNodeUpdateOp(node.id, patch)],
        });
      }

      patchTasksQueryCaches(queryClient, (entry) =>
        entry.node.id === node.id || entry.taskId === targetId
          ? { ...entry, node: applyTaskPatchToNode(entry.node, patch) }
          : entry,
      );
      return { node: nextNode, spawnedNextNode: null };
    },
    [localMarkdownTaskPatch, localOutlineBatch, queryClient],
  );
}

function useTaskToggleMutations(params: {
  readonly t: UseTasksMutationsOptions["t"];
  readonly isReadOnly: boolean;
  readonly todayStr: string;
  readonly markRecentlyCompleted: (nodeId: OutlineNodeId, checked: boolean) => void;
  readonly runLocalFirstPatch: LocalFirstTaskPatcher;
}) {
  const { t, isReadOnly, todayStr, markRecentlyCompleted, runLocalFirstPatch } = params;
  const syncCtx = useOptionalSyncEngine();
  const localOutlineBatch = useLocalFirstOutlineBatch();
  const queryClient = useQueryClient();

  const toggleTodoMutation = useInkadeMutation<
    { readonly node: OutlineNode; readonly spawnedNextNode?: OutlineNode | null | undefined },
    ToggleTodoVariables
  >(
    {
      mutationFn: (client, vars) => {
        if (isReadOnly) return Promise.reject(new Error("Read-only mode"));
        const resolvedItem = vars.item ?? findTaskItemInQueryCache(queryClient, vars.node.id);
        const patch: UpdateTaskInput = { checked: vars.nextChecked, completed: vars.nextChecked };
        return runTaskMutationOnlineWithLocalFirstFallback({
          engine: syncCtx?.engine,
          runOnline: () => client.tasks.update(resolveTaskTargetId(vars.node, resolvedItem), { checked: vars.nextChecked }),
          runLocalFirst: () => runLocalFirstPatch(vars.node, patch, resolvedItem),
        });
      },
      onSuccessInvalidate: ({ queryClient: qc }) => invalidateAllTaskDomainCaches(qc),
    },
    {
      networkMode: "always",
      onSuccess: (res, vars) => {
        markRecentlyCompleted(vars.node.id, vars.nextChecked);
        if (vars.nextChecked && !vars.skipUndo) {
          const title = resolveTaskDisplayTitle(vars.node, t("common.untitled"));
          const toastTitle = res.spawnedNextNode
            ? t("tasks.recurringSpawnedToast", { title, date: res.spawnedNextNode.scheduledDate ?? todayStr })
            : t("tasks.completedUndoToast", { title });
          inkadeNotifier.withUndo({
            title: toastTitle,
            onUndo: () => toggleTodoMutation.mutate({ node: vars.node, item: vars.item, nextChecked: false, skipUndo: true }),
          });
        }
      },
      onError: (err) => inkadeNotifier.error(t("tasks.toggleFailed"), err),
    },
  );

  const toggleSubtaskMutation = useInkadeMutation<
    unknown,
    { readonly subtaskId: OutlineNodeId; readonly nextChecked: boolean; readonly documentId?: DocumentId | undefined }
  >(
    {
      mutationFn: (client, vars) => {
        if (isReadOnly) return Promise.reject(new Error("Read-only mode"));
        const owner = findSubtaskOwnerInQueryCache(queryClient, vars.subtaskId);
        const targetDocId = vars.documentId ?? owner?.document.id;
        return runTaskMutationOnlineWithLocalFirstFallback<unknown>({
          engine: targetDocId ? syncCtx?.engine : null,
          runOnline: () => client.tasks.update(vars.subtaskId, { checked: vars.nextChecked }),
          runLocalFirst: async () => {
            await localOutlineBatch.mutateAsync({
              documentId: targetDocId!,
              operations: [{ op: "update", nodeId: vars.subtaskId, checked: vars.nextChecked }],
            });
            patchTasksQueryCaches(queryClient, (entry) =>
              entry.subtasks?.some((sub) => sub.id === vars.subtaskId)
                ? {
                    ...entry,
                    subtasks: entry.subtasks.map((sub) =>
                      sub.id === vars.subtaskId ? { ...sub, checked: vars.nextChecked } : sub,
                    ),
                  }
                : entry,
            );
          },
        });
      },
      onSuccessInvalidate: ({ queryClient: qc }) => invalidateAllTaskDomainCaches(qc),
    },
    { networkMode: "always", onError: (err) => inkadeNotifier.error(t("tasks.toggleFailed"), err) },
  );

  return { toggleTodoMutation, toggleSubtaskMutation };
}

function useTaskScheduleAndDetailMutations(params: {
  readonly t: UseTasksMutationsOptions["t"];
  readonly isReadOnly: boolean;
  readonly todayStr: string;
  readonly setWhenOpenNodeId: (id: OutlineNodeId | null) => void;
  readonly runLocalFirstPatch: LocalFirstTaskPatcher;
}) {
  const { t, isReadOnly, todayStr, setWhenOpenNodeId, runLocalFirstPatch } = params;
  const syncCtx = useOptionalSyncEngine();

  const updateScheduleMutation = useInkadeMutation<
    unknown,
    { readonly item: WorkspaceTaskItem; readonly patch: TaskSchedulePatch }
  >(
    {
      mutationFn: (client, vars) => {
        if (isReadOnly) return Promise.reject(new Error("Read-only mode"));
        const input = buildScheduleUpdateInput(vars.patch);
        return runTaskMutationOnlineWithLocalFirstFallback({
          engine: syncCtx?.engine,
          runOnline: () => client.tasks.update(resolveTaskTargetId(vars.item.node, vars.item), input),
          runLocalFirst: () => runLocalFirstPatch(vars.item.node, input, vars.item),
        });
      },
      onSuccessInvalidate: ({ queryClient: qc }) => invalidateAllTaskDomainCaches(qc),
    },
    {
      networkMode: "always",
      onSuccess: (_res, vars) => {
        setWhenOpenNodeId(null);
        inkadeNotifier.success(resolveScheduleUpdateToastMessage(vars.patch, todayStr, t));
      },
      onError: (err) => inkadeNotifier.error(t("tasks.rescheduleFailed"), err),
    },
  );

  const updateDetailMutation = useInkadeMutation<
    unknown,
    { readonly item: WorkspaceTaskItem; readonly patch: UpdateTaskInput }
  >(
    {
      mutationFn: (client, vars) => {
        if (isReadOnly) return Promise.reject(new Error("Read-only mode"));
        return runTaskMutationOnlineWithLocalFirstFallback({
          engine: syncCtx?.engine,
          runOnline: () => client.tasks.update(resolveTaskTargetId(vars.item.node, vars.item), vars.patch),
          runLocalFirst: () => runLocalFirstPatch(vars.item.node, vars.patch, vars.item),
        });
      },
      onSuccessInvalidate: ({ queryClient: qc }) => invalidateAllTaskDomainCaches(qc),
    },
    {
      networkMode: "always",
      onError: (err, vars) => {
        const isScheduleOnly =
          vars.patch.scheduledDate !== undefined ||
          vars.patch.scheduledStartMin !== undefined ||
          vars.patch.scheduledSlot !== undefined ||
          vars.patch.durationMin !== undefined;
        inkadeNotifier.error(isScheduleOnly ? t("tasks.rescheduleFailed") : t("tasks.detailSaveFailed"), err);
      },
    },
  );

  return { updateScheduleMutation, updateDetailMutation };
}

export function useTasksMutations(options: UseTasksMutationsOptions) {
  const quickAddState = useTasksQuickAddState({ t: options.t, todayStr: options.todayStr });
  const { recentlyCompletedIds, markRecentlyCompleted } = useRecentlyCompletedTasks();
  const [whenOpenNodeId, setWhenOpenNodeId] = useState<OutlineNodeId | null>(null);
  const runLocalFirstPatch = useLocalFirstTaskPatcher();

  const toggleMutations = useTaskToggleMutations({
    t: options.t,
    isReadOnly: options.isReadOnly,
    todayStr: options.todayStr,
    markRecentlyCompleted,
    runLocalFirstPatch,
  });
  const patchMutations = useTaskScheduleAndDetailMutations({
    t: options.t,
    isReadOnly: options.isReadOnly,
    todayStr: options.todayStr,
    setWhenOpenNodeId,
    runLocalFirstPatch,
  });
  const batchAndBinding = useTaskBatchAndBindingMutations({
    t: options.t,
    isReadOnly: options.isReadOnly,
    onClearBatchSelection: options.onClearBatchSelection,
    runLocalFirstPatch,
  });
  const quickAddAndDelete = useTaskQuickAddAndDeleteMutations({
    ...options,
    resetQuickAdd: quickAddState.resetQuickAdd,
  });
  const convertNoteToDocMutation = useTaskConvertNoteMutation({
    t: options.t,
    isReadOnly: options.isReadOnly,
    spaces: options.spaces,
    navigation: options.navigation,
    runLocalFirstPatch,
  });

  const handleQuickAddSubmit = quickAddState.quickAddForm.handleSubmit((values) => {
    const trimmed = values.text.trim();
    if (!trimmed || quickAddAndDelete.quickAddMutation.isPending) return;
    quickAddAndDelete.quickAddMutation.mutate({
      rawText: trimmed,
      noteMarkdown: quickAddState.quickAddNote,
      documentId: quickAddState.quickAddLinkDoc?.id,
    });
  });

  return {
    ...quickAddState,
    whenOpenNodeId,
    setWhenOpenNodeId,
    recentlyCompletedIds,
    ...toggleMutations,
    ...patchMutations,
    ...batchAndBinding,
    ...quickAddAndDelete,
    convertNoteToDocMutation,
    handleQuickAddSubmit,
  };
}
