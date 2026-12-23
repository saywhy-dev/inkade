import { TASKS_VIEW_MODES, type EntityCommentId, type TaskBucket, type TaskId, type TaskRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeTask } from "@inkade/client-runtime";
import { useRouter } from "@tanstack/react-router";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { computeDeferTargetDate } from "../shell/daily-studio.ts";
import { getTodayDailyDate } from "../shell/dates.ts";
import { useReadOnlyMode } from "../shell/embed-host-bridge.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import {
  hasSameOriginInAppHistory,
  type OptionalHistoryRouter,
} from "../shell/useWorkspaceListReturnRestore.ts";
import { useTasksBatchAndKeyboard } from "./hooks/useTasksBatchAndKeyboard.ts";
import { useTaskSyncIssues } from "./hooks/useTaskSyncIssues.ts";
import { useTaskContextJump, useTasksWorkspaceActions } from "./tasks-workspace-actions.ts";
import { useTasksWorkspaceData } from "./tasks-workspace-data.ts";
import { useTasksWorkspaceSelectionState } from "./tasks-workspace-selection.ts";
import { useTasksKeyboardExtras } from "./tasks-keyboard-extras.ts";
import type { TasksViewProps } from "./types.ts";

export interface UseTasksWorkspaceOptions extends TasksViewProps {
  readonly scrollToTaskIdRef: React.MutableRefObject<((taskId: TaskId) => void) | null>;
}

/** Composition root for the V2 first-class Tasks workspace. */
export function useTasksWorkspace({
  readonly: readonlyProp,
  embedded = false,
  embeddedInSpaceHub = false,
  lockedProjectId,
  lockedSpaceId,
  initialViewMode,
  urlState,
  onUrlStateChange,
  scrollToTaskIdRef,
}: UseTasksWorkspaceOptions) {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const router = useRouter({ warn: false }) as OptionalHistoryRouter | null;
  const isReadOnly = useReadOnlyMode(readonlyProp);
  const todayStr = getTodayDailyDate();
  const tomorrowStr = computeDeferTargetDate(todayStr, "tomorrow");
  const selection = useTasksWorkspaceSelectionState();
  const taskSyncIssues = useTaskSyncIssues();
  const [focusedCommentId, setFocusedCommentId] = useState<EntityCommentId | null>(
    () => urlState?.commentId ?? null,
  );
  const [pendingDeleteTask, setPendingDeleteTask] = useState<TaskRecord | null>(null);
  const detailOriginRef = useRef<{
    readonly taskId: TaskId;
    readonly bucket: TaskBucket | null;
    readonly indexInBucket: number;
  } | null>(null);
  const setSelectedBatchIds = selection.setSelectedBatchIds;
  const clearBatchSelection = useCallback(() => setSelectedBatchIds(new Set()), [setSelectedBatchIds]);
  const retainFailedSelection = useCallback(
    (failedIds: readonly TaskId[]) => setSelectedBatchIds(new Set(failedIds)),
    [setSelectedBatchIds],
  );
  const handleJumpToContext = useTaskContextJump(navigation);

  const data = useTasksWorkspaceData({
    t,
    navigation,
    embedded,
    lockedProjectId,
    lockedSpaceId,
    isReadOnly,
    todayStr,
    tomorrowStr,
    initialViewMode,
    urlState,
    onUrlStateChange,
    clearBatchSelection,
    onRetainFailedSelection: retainFailedSelection,
  });
  const { filterState, mutations, listModel, visibleOrderedTasks } = data;

  const {
    detailTaskId: activeDetailTaskId,
    setDetailTaskId,
    setSelectedTaskId,
    rowRefs,
  } = selection;
  const urlTaskId = urlState?.taskId;
  const urlCommentId = urlState?.commentId;
  const prevUrlTaskIdRef = useRef<TaskId | undefined>(urlTaskId);
  useEffect(() => {
    const prevUrlTaskId = prevUrlTaskIdRef.current;
    prevUrlTaskIdRef.current = urlTaskId;
    if (urlTaskId) {
      setDetailTaskId(urlTaskId);
      setSelectedTaskId(urlTaskId);
      setFocusedCommentId(urlCommentId ?? null);
      return;
    }
    if (prevUrlTaskId !== undefined) {
      detailOriginRef.current = null;
      setDetailTaskId(null);
      setFocusedCommentId(null);
    }
  }, [setDetailTaskId, setSelectedTaskId, urlCommentId, urlTaskId]);

  const recordDetailOrigin = useCallback(
    (taskId: TaskId) => {
      for (const [bucket, items] of Object.entries(data.bucketedGroups) as Array<
        [TaskBucket, readonly { readonly id: TaskId }[]]
      >) {
        const idx = items.findIndex((item) => item.id === taskId);
        if (idx >= 0) {
          detailOriginRef.current = { taskId, bucket, indexInBucket: idx };
          return;
        }
      }
      detailOriginRef.current = { taskId, bucket: null, indexInBucket: -1 };
    },
    [data.bucketedGroups],
  );

  const openDetailById = useCallback(
    (taskId: TaskId, commentId?: EntityCommentId | null) => {
      recordDetailOrigin(taskId);
      setSelectedTaskId(taskId);
      setDetailTaskId(taskId);
      setFocusedCommentId(commentId ?? null);
      const nextCommentId = commentId ?? undefined;
      if (urlState?.taskId !== taskId || urlState?.commentId !== nextCommentId) {
        onUrlStateChange?.({ taskId, commentId: nextCommentId });
      }
    },
    [onUrlStateChange, recordDetailOrigin, setDetailTaskId, setSelectedTaskId, urlState?.commentId, urlState?.taskId],
  );

  const restoreFocusAfterDetailClose = useCallback(
    (closedTaskId: TaskId | null) => {
      if (!closedTaskId) return;
      const origin = detailOriginRef.current;
      detailOriginRef.current = null;
      if (visibleOrderedTasks.some((item) => item.id === closedTaskId)) {
        setSelectedTaskId(closedTaskId);
        scrollToTaskIdRef.current?.(closedTaskId);
        window.requestAnimationFrame(() => rowRefs.current.get(closedTaskId)?.focus());
        return;
      }
      const bucket = origin?.taskId === closedTaskId ? origin.bucket : null;
      if (bucket) {
        const groupItems = data.bucketedGroups[bucket] ?? [];
        const fallbackIndex = Math.min(origin?.indexInBucket ?? 0, groupItems.length - 1);
        const nextTask = fallbackIndex >= 0 ? (groupItems[fallbackIndex] ?? null) : null;
        if (nextTask) {
          setSelectedTaskId(nextTask.id);
          window.requestAnimationFrame(() => rowRefs.current.get(nextTask.id)?.focus());
          return;
        }
        window.requestAnimationFrame(() => {
          const header = document.querySelector<HTMLElement>(
            `[data-task-group-header="${bucket}"]`,
          );
          header?.focus();
        });
      }
    },
    [data.bucketedGroups, rowRefs, scrollToTaskIdRef, setSelectedTaskId, visibleOrderedTasks],
  );

  const closeLocalDetail = useCallback(() => {
    const closingId = activeDetailTaskId;
    setDetailTaskId(null);
    setFocusedCommentId(null);
    restoreFocusAfterDetailClose(closingId);
  }, [activeDetailTaskId, restoreFocusAfterDetailClose, setDetailTaskId]);

  const closeDetailDrawer = useCallback(() => {
    closeLocalDetail();
    if (urlState?.taskId !== undefined || urlState?.commentId !== undefined) {
      onUrlStateChange?.({ taskId: undefined, commentId: undefined });
    }
  }, [closeLocalDetail, onUrlStateChange, urlState?.commentId, urlState?.taskId]);

  const handleCloseDetailAndReturn = useCallback(() => {
    if (
      !embedded &&
      detailOriginRef.current === null &&
      urlState?.taskId &&
      hasSameOriginInAppHistory(router)
    ) {
      closeLocalDetail();
      if (router) router.history.back();
      else window.history.back();
      return;
    }
    closeDetailDrawer();
  }, [closeDetailDrawer, closeLocalDetail, embedded, router, urlState?.taskId]);

  const actions = useTasksWorkspaceActions({
    filterState,
    filterRulesLayer: data.filterRulesLayer,
    mutations,
    projectById: listModel.projectById,
    todayStr,
    requestDeleteTask: setPendingDeleteTask,
    setDetailTaskId: (nextId) => {
      if (nextId) openDetailById(nextId);
      else closeDetailDrawer();
    },
  });

  const hydratedSavedViewIdRef = useRef<string | null>(null);
  const urlViewId = urlState?.viewId;
  useEffect(() => {
    if (!urlViewId) {
      hydratedSavedViewIdRef.current = null;
      return;
    }
    if (hydratedSavedViewIdRef.current === urlViewId) return;
    const matched = data.savedViews.taskSavedViews.find((entry) => entry.id === urlViewId);
    if (!matched) return;
    hydratedSavedViewIdRef.current = urlViewId;
    const hasExplicitFilters = Boolean(
      urlState?.filter ||
        urlState?.group ||
        urlState?.status ||
        urlState?.statusId ||
        urlState?.priority ||
        urlState?.project ||
        urlState?.space ||
        urlState?.tag ||
        urlState?.q,
    );
    if (!hasExplicitFilters) {
      actions.applyTaskSavedView(matched);
    }
  }, [
    actions,
    data.savedViews.taskSavedViews,
    urlState?.filter,
    urlState?.group,
    urlState?.priority,
    urlState?.project,
    urlState?.q,
    urlState?.space,
    urlState?.status,
    urlState?.statusId,
    urlState?.tag,
    urlViewId,
  ]);

  const batch = useTasksBatchAndKeyboard({
    isReadOnly,
    keyboardEnabled: filterState.viewMode !== TASKS_VIEW_MODES.byKey.Agenda,
    allTasks: listModel.allTasks,
    visibleOrderedTasks,
    dispatchTarget: selection.dispatchTarget,
    setDispatchTarget: selection.setDispatchTarget,
    whenOpenTaskId: mutations.whenOpenTaskId,
    setWhenOpenTaskId: mutations.setWhenOpenTaskId,
    selectedTaskId: selection.selectedTaskId,
    setSelectedTaskId: selection.setSelectedTaskId,
    selectedBatchIds: selection.selectedBatchIds,
    setSelectedBatchIds: selection.setSelectedBatchIds,
    detailTaskId: selection.detailTaskId,
    clearBatchSelection,
    rowRefs: selection.rowRefs,
    scrollToTaskIdRef,
    onOpenQuickAdd: actions.openQuickAdd,
    onJumpToContext: handleJumpToContext,
    onOpenDetail: actions.handleOpenDetail,
    onToggleComplete: (task, nextCompleted) =>
      mutations.toggleTodoMutation.mutate({ task, nextCompleted }),
  });

  useTasksKeyboardExtras({
    enabled: filterState.viewMode === TASKS_VIEW_MODES.byKey.List || filterState.viewMode === TASKS_VIEW_MODES.byKey.Board,
    isReadOnly,
    dispatchOpen: selection.dispatchTarget !== null,
    visibleOrderedTasks,
    activeTaskId: batch.selectedTaskId,
    onOpenPriorityPicker: (task) => {
      selection.setSelectedTaskId(task.id);
      selection.setPriorityPickerTaskId((prev) => (prev === task.id ? null : task.id));
    },
  });

  const inListDetailTask = batch.detailTask;
  const shouldFetchDirectTask = Boolean(selection.detailTaskId && !inListDetailTask);
  const directDetailTaskQuery = useInkadeTask(
    shouldFetchDirectTask ? (selection.detailTaskId ?? undefined) : undefined,
    { enabled: shouldFetchDirectTask },
  );
  // Guard against stale/out-of-order responses: only bind data matching the current detailTaskId.
  const resolvedDetailTask = useMemo(() => {
    if (inListDetailTask) return inListDetailTask;
    if (
      selection.detailTaskId &&
      directDetailTaskQuery.data &&
      directDetailTaskQuery.data.id === selection.detailTaskId
    ) {
      return directDetailTaskQuery.data;
    }
    return null;
  }, [directDetailTaskQuery.data, inListDetailTask, selection.detailTaskId]);
  const detailTaskLoading = Boolean(
    selection.detailTaskId && !resolvedDetailTask && directDetailTaskQuery.isPending,
  );
  const detailTaskUnavailable = Boolean(
    selection.detailTaskId &&
      !resolvedDetailTask &&
      !directDetailTaskQuery.isPending &&
      (directDetailTaskQuery.isError || directDetailTaskQuery.data === null),
  );

  return {
    t, navigation, isReadOnly, embedded, embeddedInSpaceHub, lockedProjectId, lockedSpaceId, todayStr, tomorrowStr,
    ...filterState, ...data.savedViews, ...data.filterRulesLayer, ...data.filterRulesLayer.scalars,
    filterRules: data.filterRules,
    hasStatusRule: data.hasStatusRule,
    effectiveStatusFilter: data.effectiveStatusFilter,
    setStatusIdFilter: data.filterRulesLayer.setStatusIdFilter, setPriorityFilter: data.filterRulesLayer.setPriorityFilter,
    setProjectFilter: data.filterRulesLayer.setProjectFilter, setSpaceFilter: data.filterRulesLayer.setSpaceFilter,
    setTagFilter: data.filterRulesLayer.setTagFilter,
    applyTaskSavedView: actions.applyTaskSavedView, clearAllTaskFilters: actions.clearAllTaskFilters,
    dispatchTarget: selection.dispatchTarget, setDispatchTarget: selection.setDispatchTarget,
    selectedTaskId: batch.selectedTaskId, setSelectedTaskId: selection.setSelectedTaskId,
    detailTaskId: selection.detailTaskId,
    setDetailTaskId: (nextId: TaskId | null) => {
      if (nextId) openDetailById(nextId);
      else closeDetailDrawer();
    },
    focusedCommentId,
    detailTaskLoading,
    detailTaskUnavailable,
    handleCloseDetailAndReturn,
    priorityPickerTaskId: selection.priorityPickerTaskId, setPriorityPickerTaskId: selection.setPriorityPickerTaskId,
    detailTask: resolvedDetailTask, selectedBatchIds: selection.selectedBatchIds, setSelectedBatchIds: selection.setSelectedBatchIds,
    clearBatchSelection, selectedAllCompleted: batch.selectedAllCompleted, selectedIdsArray: batch.selectedIdsArray,
    handleToggleBatchSelect: batch.handleToggleBatchSelect, rowRefs: selection.rowRefs, taskSyncIssues,
    ...listModel, filteredTasks: data.filteredTasks, bucketedGroups: data.bucketedGroups, visibleOrderedTasks,
    agendaFilteredTasks: data.agendaFilteredTasks,
    handleJumpToContext, handleOpenDetail: actions.handleOpenDetail, handleCyclePriority: actions.handleCyclePriority,
    openQuickAdd: actions.openQuickAdd, handleConvertTaskToDoc: actions.handleConvertTaskToDoc, handleDeleteTask: actions.handleDeleteTask,
    pendingDeleteTask, clearPendingDeleteTask: () => setPendingDeleteTask(null),
    ...mutations,
  };
}

export type TasksWorkspaceState = ReturnType<typeof useTasksWorkspace>;
