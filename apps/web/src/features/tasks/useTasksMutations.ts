import type {
  BatchUpdateTasksInput,
  DocumentId,
  OutlineNode,
  OutlineNodeId,
  Space,
  SpaceId,
  TaskPriority,
  ThreadBindingId,
  UpdateTaskInput,
  WorkspaceTaskItem,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys, isLikelyNetworkError } from "@inkade/sdk";
import {
  useInkadeClient,
  useLocalFirstOutlineBatch,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { isMarkdownTaskItem, resolveTaskDisplayTitle } from "../shared/task-presenters.ts";
import type { AppNavigationAdapter } from "../shell/navigation.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useRecentlyCompletedTasks } from "./hooks/useRecentlyCompletedTasks.ts";
import { useTasksQuickAddState } from "./hooks/useTasksQuickAddState.ts";
import type { TaskSchedulePatch } from "./schedule-presets.ts";
import {
  buildQuickAddCreateInput,
  buildScheduleUpdateInput,
  convertTaskNoteToDocument,
  renderConvertNoteToastLink,
  resolveScheduleUpdateToastMessage,
  resolveTaskArticleDisplayTitle,
  undoTaskNoteConversion,
  type NoteConversionResult,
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

export function useTasksMutations({
  t,
  isReadOnly,
  todayStr,
  tomorrowStr,
  quickAddPreset,
  spaceFilter,
  spaces,
  navigation,
  onCreatedNode,
  onClearBatchSelection,
}: UseTasksMutationsOptions) {
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const localOutlineBatch = useLocalFirstOutlineBatch();
  const notifier = inkadeNotifier;
  const queryClient = useQueryClient();
  const quickAddState = useTasksQuickAddState({ t, todayStr });
  const { recentlyCompletedIds, markRecentlyCompleted } = useRecentlyCompletedTasks();
  const [whenOpenNodeId, setWhenOpenNodeId] = useState<OutlineNodeId | null>(null);

  const invalidateTasksQueries = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "tasks"] });
    void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
    void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "daily"] });
    void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
  }, [queryClient]);

  const toggleTodoMutation = useMutation({
    mutationFn: async (vars: { readonly node: OutlineNode; readonly nextChecked: boolean; readonly skipUndo?: boolean }) => {
      if (isReadOnly) throw new Error("Read-only mode");
      const isOffline =
        syncCtx?.engine?.getState().online === false ||
        (typeof navigator !== "undefined" && navigator.onLine === false);
      const isOutlineNodeId = vars.node.id.startsWith("nod_");
      const toggleOfflineOutline = async () => {
        await localOutlineBatch.mutateAsync({
          documentId: vars.node.documentId,
          operations: [{ op: "update", nodeId: vars.node.id, checked: vars.nextChecked }],
        });
        return { node: { ...vars.node, checked: vars.nextChecked }, spawnedNextNode: null };
      };
      if (isOffline && syncCtx?.engine && isOutlineNodeId) {
        return toggleOfflineOutline();
      }
      try {
        return await client.tasks.update(vars.node.id, { checked: vars.nextChecked });
      } catch (err) {
        if (syncCtx?.engine && isOutlineNodeId && isLikelyNetworkError(err)) {
          return toggleOfflineOutline();
        }
        throw err;
      }
    },
    onSuccess: (res, vars) => {
      markRecentlyCompleted(vars.node.id, vars.nextChecked);
      if (vars.nextChecked && !vars.skipUndo) {
        const title = resolveTaskDisplayTitle(vars.node, t("common.untitled"));
        const toastTitle = res.spawnedNextNode
          ? t("tasks.recurringSpawnedToast", { title, date: res.spawnedNextNode.scheduledDate ?? todayStr })
          : t("tasks.completedUndoToast", { title });
        notifier.withUndo({
          title: toastTitle,
          onUndo: () => toggleTodoMutation.mutate({ node: vars.node, nextChecked: false, skipUndo: true }),
        });
      }
      invalidateTasksQueries();
    },
    onError: (err) => notifier.error(t("tasks.toggleFailed"), err),
  });

  const toggleSubtaskMutation = useMutation({
    mutationFn: async (vars: { readonly subtaskId: OutlineNodeId; readonly nextChecked: boolean }) => {
      if (isReadOnly) throw new Error("Read-only mode");
      return client.tasks.update(vars.subtaskId, { checked: vars.nextChecked });
    },
    onSuccess: () => invalidateTasksQueries(),
    onError: (err) => notifier.error(t("tasks.toggleFailed"), err),
  });

  const quickAddMutation = useMutation({
    mutationFn: async (vars: {
      readonly rawText: string;
      readonly noteMarkdown?: string | undefined;
      readonly documentId?: DocumentId | undefined;
      readonly scheduledDate?: string | null | undefined;
      readonly scheduledSlot?: "today" | "morning" | "afternoon" | "evening" | null | undefined;
      readonly priority?: TaskPriority | undefined;
    }) => {
      if (isReadOnly) throw new Error("Read-only mode");
      return client.tasks.create(
        buildQuickAddCreateInput({ ...vars, todayStr, tomorrowStr, quickAddPreset, spaceFilter }),
      );
    },
    onSuccess: (created) => {
      quickAddState.resetQuickAdd();
      onCreatedNode(created.node);
      invalidateTasksQueries();
      const scheduledDate = created.node.scheduledDate ?? null;
      if (scheduledDate === null) notifier.success(t("tasks.quickAddCreatedAnytimeToast"));
      else if (scheduledDate === todayStr) notifier.success(t("tasks.quickAddCreatedToast"));
      else notifier.success(t("tasks.quickAddCreatedForDateToast", { date: scheduledDate }));
    },
    onError: (err) => notifier.error(t("tasks.quickAddCreateFailed"), err),
  });

  const updateScheduleMutation = useMutation({
    mutationFn: async (vars: { readonly item: WorkspaceTaskItem; readonly patch: TaskSchedulePatch }) => {
      if (isReadOnly) throw new Error("Read-only mode");
      return client.tasks.update(vars.item.taskId ?? vars.item.node.id, buildScheduleUpdateInput(vars.patch));
    },
    onSuccess: (_res, vars) => {
      setWhenOpenNodeId(null);
      invalidateTasksQueries();
      notifier.success(resolveScheduleUpdateToastMessage(vars.patch, todayStr, t));
    },
    onError: (err) => notifier.error(t("tasks.rescheduleFailed"), err),
  });

  const updateDetailMutation = useMutation({
    mutationFn: async (vars: { readonly item: WorkspaceTaskItem; readonly patch: UpdateTaskInput }) => {
      if (isReadOnly) throw new Error("Read-only mode");
      return client.tasks.update(vars.item.taskId ?? vars.item.node.id, vars.patch);
    },
    onSuccess: () => invalidateTasksQueries(),
    onError: (err, vars) => {
      const isScheduleOnly =
        vars.patch.scheduledDate !== undefined ||
        vars.patch.scheduledStartMin !== undefined ||
        vars.patch.scheduledSlot !== undefined ||
        vars.patch.durationMin !== undefined;
      notifier.error(isScheduleOnly ? t("tasks.rescheduleFailed") : t("tasks.detailSaveFailed"), err);
    },
  });

  const batchUpdateMutation = useMutation({
    mutationFn: (input: BatchUpdateTasksInput) => {
      if (isReadOnly) throw new Error("Read-only mode");
      return client.tasks.batchUpdate(input);
    },
    onSuccess: (res) => {
      onClearBatchSelection();
      invalidateTasksQueries();
      notifier.success(t("tasks.batchUpdatedToast", { count: res.updated.length }));
    },
    onError: (err) => notifier.error(t("tasks.batchUpdateFailed"), err),
  });

  const markBindingReadMutation = useMutation({
    mutationFn: (bindingId: ThreadBindingId) =>
      client.threadBindings.update(bindingId, { unreadResult: false }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "tasks"] });
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "thread-bindings"] });
    },
    onError: (err) => notifier.error(t("daily.markReadFailed"), err),
  });

  const deleteTaskMutation = useMutation({
    mutationFn: async (item: WorkspaceTaskItem) => {
      if (isReadOnly) throw new Error("Read-only mode");
      if (isMarkdownTaskItem(item)) throw new Error("Markdown tasks cannot be deleted from drawer");
      return client.outlineNodes.delete(item.node.id);
    },
    onSuccess: (_deleted, item) => {
      invalidateTasksQueries();
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.outlineNodes(item.document.id) });
      notifier.success(t("tasks.deleteSuccessToast"));
    },
    onError: (err) => notifier.error(t("tasks.deleteFailedToast"), err),
  });

  const convertNoteToDocMutation = useMutation({
    mutationFn: async (vars: { readonly item: WorkspaceTaskItem; readonly noteMarkdown: string }): Promise<NoteConversionResult> => {
      if (isReadOnly) throw new Error("Read-only mode");
      return convertTaskNoteToDocument({ client, spaces, item: vars.item, noteMarkdown: vars.noteMarkdown, t });
    },
    onSuccess: (result) => {
      invalidateTasksQueries();
      const articleTitle = resolveTaskArticleDisplayTitle(result.article, t("common.untitled"));
      notifier.withActionAndUndo({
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
          await undoTaskNoteConversion({ client, result });
          invalidateTasksQueries();
        },
      });
    },
    onError: (err) => notifier.error(t("tasks.convertNoteFailed"), err),
  });

  const handleQuickAddSubmit = quickAddState.quickAddForm.handleSubmit((values) => {
    const trimmed = values.text.trim();
    if (!trimmed || quickAddMutation.isPending) return;
    quickAddMutation.mutate({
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
    toggleTodoMutation,
    toggleSubtaskMutation,
    quickAddMutation,
    updateScheduleMutation,
    updateDetailMutation,
    batchUpdateMutation,
    markBindingReadMutation,
    deleteTaskMutation,
    convertNoteToDocMutation,
    handleQuickAddSubmit,
  };
}
