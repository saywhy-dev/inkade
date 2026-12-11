import { isTaskCompleted, type TaskId, type TaskRecord } from "@inkade/core";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useEventListener } from "usehooks-ts";
import { hasActiveOverlayInDom, isEditableEventTarget, isImeEvent } from "../../../lib/shortcuts.ts";
import type { DispatchAdeTarget } from "../../shell/DispatchAdeDialog.tsx";

export interface UseTasksBatchAndKeyboardOptions {
  readonly isReadOnly: boolean;
  readonly allTasks: readonly TaskRecord[];
  readonly visibleOrderedTasks: readonly TaskRecord[];
  readonly dispatchTarget: DispatchAdeTarget | null;
  readonly whenOpenTaskId: TaskId | null;
  readonly selectedTaskId: TaskId | null;
  readonly setSelectedTaskId: (id: TaskId | null) => void;
  readonly selectedBatchIds: ReadonlySet<TaskId>;
  readonly setSelectedBatchIds: React.Dispatch<React.SetStateAction<ReadonlySet<TaskId>>>;
  readonly detailTaskId: TaskId | null;
  readonly clearBatchSelection: () => void;
  readonly quickAddInputRef: React.RefObject<HTMLInputElement | null>;
  readonly rowRefs: React.RefObject<Map<TaskId, HTMLDivElement>>;
  readonly scrollToTaskIdRef: React.RefObject<((taskId: TaskId) => void) | null>;
  readonly setDispatchTarget: (target: DispatchAdeTarget | null) => void;
  readonly setQuickAddExpanded: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setWhenOpenTaskId: React.Dispatch<React.SetStateAction<TaskId | null>>;
  readonly onToggleComplete: (task: TaskRecord, nextCompleted: boolean) => void;
  readonly onJumpToContext: (task: TaskRecord) => void;
  readonly onOpenDetail?: ((task: TaskRecord) => void) | undefined;
}

function computeNextBatchSelection(
  prev: ReadonlySet<TaskId>,
  taskId: TaskId,
  shiftKey: boolean,
  lastAnchor: TaskId | null,
  visibleOrderedTasks: readonly TaskRecord[],
): Set<TaskId> {
  const next = new Set(prev);
  if (shiftKey && lastAnchor) {
    const anchorIdx = visibleOrderedTasks.findIndex((t) => t.id === lastAnchor);
    const currentIdx = visibleOrderedTasks.findIndex((t) => t.id === taskId);
    if (anchorIdx >= 0 && currentIdx >= 0) {
      const start = Math.min(anchorIdx, currentIdx);
      const end = Math.max(anchorIdx, currentIdx);
      for (let i = start; i <= end; i += 1) {
        const target = visibleOrderedTasks[i];
        if (target) next.add(target.id);
      }
      return next;
    }
  }
  if (next.has(taskId)) next.delete(taskId);
  else next.add(taskId);
  return next;
}

function handleTasksKeydownShortcut(
  event: KeyboardEvent,
  ctx: {
    readonly isReadOnly: boolean;
    readonly visibleOrderedTasks: readonly TaskRecord[];
    readonly dispatchTarget: DispatchAdeTarget | null;
    readonly whenOpenTaskId: TaskId | null;
    readonly effectiveSelectedTaskId: TaskId | null;
    readonly selectedBatchSize: number;
    readonly clearBatchSelection: () => void;
    readonly focusQuickAdd: () => void;
    readonly setSelectedTaskId: (id: TaskId | null) => void;
    readonly scrollRowIntoView: (id: TaskId) => void;
    readonly onToggleComplete: (task: TaskRecord, nextCompleted: boolean) => void;
    readonly handleToggleBatchSelect: (taskId: TaskId, shiftKey: boolean) => void;
    readonly setWhenOpenTaskId: React.Dispatch<React.SetStateAction<TaskId | null>>;
    readonly setDispatchTarget: (target: DispatchAdeTarget | null) => void;
    readonly onJumpToContext: (task: TaskRecord) => void;
    readonly onOpenDetail?: ((task: TaskRecord) => void) | undefined;
  },
): void {
  if (
    event.defaultPrevented ||
    hasActiveOverlayInDom() ||
    isImeEvent(event) ||
    isEditableEventTarget(event.target) ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    ctx.dispatchTarget !== null
  ) {
    return;
  }

  if (event.key === "Escape" && ctx.selectedBatchSize > 0) {
    event.preventDefault();
    ctx.clearBatchSelection();
    return;
  }

  const lower = event.key.toLowerCase();
  if (lower === "n") {
    event.preventDefault();
    ctx.focusQuickAdd();
    return;
  }

  if (ctx.visibleOrderedTasks.length === 0) return;

  const currentIndex = ctx.effectiveSelectedTaskId
    ? ctx.visibleOrderedTasks.findIndex((item) => item.id === ctx.effectiveSelectedTaskId)
    : 0;
  const activeTask = ctx.visibleOrderedTasks[Math.max(0, currentIndex)] ?? ctx.visibleOrderedTasks[0];

  if (lower === "j" || event.key === "ArrowDown" || lower === "k" || event.key === "ArrowUp") {
    event.preventDefault();
    const isForward = lower === "j" || event.key === "ArrowDown";
    const nextIdx =
      ctx.effectiveSelectedTaskId === null
        ? isForward
          ? 0
          : ctx.visibleOrderedTasks.length - 1
        : Math.max(
            0,
            Math.min(ctx.visibleOrderedTasks.length - 1, (currentIndex < 0 ? 0 : currentIndex) + (isForward ? 1 : -1)),
          );
    const nextItem = ctx.visibleOrderedTasks[nextIdx];
    if (nextItem) {
      ctx.setSelectedTaskId(nextItem.id);
      ctx.scrollRowIntoView(nextItem.id);
    }
    return;
  }

  if (!activeTask) return;

  if (event.key === " " && !ctx.isReadOnly) {
    event.preventDefault();
    ctx.onToggleComplete(activeTask, !isTaskCompleted(activeTask));
  } else if (lower === "x" && !ctx.isReadOnly) {
    event.preventDefault();
    ctx.handleToggleBatchSelect(activeTask.id, event.shiftKey);
  } else if (lower === "s" && !ctx.isReadOnly) {
    event.preventDefault();
    ctx.setWhenOpenTaskId((prev) => (prev === activeTask.id ? null : activeTask.id));
  } else if (lower === "d" && !ctx.isReadOnly) {
    event.preventDefault();
    ctx.setDispatchTarget({
      target: { entityType: "task", entityId: activeTask.id },
      spaceId: activeTask.spaceId,
      title: activeTask.title,
      excerpt: activeTask.descriptionText || activeTask.descriptionMarkdown || activeTask.title,
    });
  } else if (event.key === "Enter" && ctx.whenOpenTaskId === null) {
    event.preventDefault();
    if (event.shiftKey || !ctx.onOpenDetail) ctx.onJumpToContext(activeTask);
    else ctx.onOpenDetail(activeTask);
  }
}

export function useTasksBatchAndKeyboard({
  isReadOnly,
  allTasks,
  visibleOrderedTasks,
  dispatchTarget,
  whenOpenTaskId,
  selectedTaskId,
  setSelectedTaskId,
  selectedBatchIds,
  setSelectedBatchIds,
  detailTaskId,
  clearBatchSelection,
  quickAddInputRef,
  rowRefs,
  scrollToTaskIdRef,
  setDispatchTarget,
  setQuickAddExpanded,
  setWhenOpenTaskId,
  onToggleComplete,
  onJumpToContext,
  onOpenDetail,
}: UseTasksBatchAndKeyboardOptions) {
  const lastBatchAnchorRef = useRef<TaskId | null>(null);
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (focusTimerRef.current !== null) clearTimeout(focusTimerRef.current);
    };
  }, []);

  const effectiveSelectedTaskId = useMemo(
    () =>
      selectedTaskId && visibleOrderedTasks.some((item) => item.id === selectedTaskId)
        ? selectedTaskId
        : null,
    [selectedTaskId, visibleOrderedTasks],
  );

  const handleToggleBatchSelect = useCallback(
    (taskId: TaskId, shiftKey: boolean): void => {
      if (isReadOnly) return;
      const anchor = lastBatchAnchorRef.current;
      setSelectedBatchIds((prev) =>
        computeNextBatchSelection(prev, taskId, shiftKey, anchor, visibleOrderedTasks),
      );
      lastBatchAnchorRef.current = taskId;
    },
    [isReadOnly, setSelectedBatchIds, visibleOrderedTasks],
  );

  const scrollRowIntoView = useCallback(
    (taskId: TaskId): void => {
      if (scrollToTaskIdRef.current) scrollToTaskIdRef.current(taskId);
      else rowRefs.current.get(taskId)?.scrollIntoView({ block: "nearest" });
    },
    [rowRefs, scrollToTaskIdRef],
  );

  const focusQuickAdd = useCallback((): void => {
    setQuickAddExpanded(true);
    if (focusTimerRef.current !== null) clearTimeout(focusTimerRef.current);
    focusTimerRef.current = setTimeout(() => {
      focusTimerRef.current = null;
      quickAddInputRef.current?.focus();
    }, 0);
  }, [quickAddInputRef, setQuickAddExpanded]);

  useEventListener("keydown", (event: KeyboardEvent) =>
    handleTasksKeydownShortcut(event, {
      isReadOnly,
      visibleOrderedTasks,
      dispatchTarget,
      whenOpenTaskId,
      effectiveSelectedTaskId,
      selectedBatchSize: selectedBatchIds.size,
      clearBatchSelection,
      focusQuickAdd,
      setSelectedTaskId,
      scrollRowIntoView,
      onToggleComplete,
      handleToggleBatchSelect,
      setWhenOpenTaskId,
      setDispatchTarget,
      onJumpToContext,
      onOpenDetail,
    }),
  );

  const selectedItemsList = useMemo(
    () => allTasks.filter((item) => selectedBatchIds.has(item.id)),
    [allTasks, selectedBatchIds],
  );
  const selectedAllCompleted =
    selectedItemsList.length > 0 && selectedItemsList.every((item) => isTaskCompleted(item));
  const selectedIdsArray = useMemo(() => [...selectedBatchIds], [selectedBatchIds]);
  const detailTask = useMemo(
    () => (detailTaskId ? allTasks.find((tItem) => tItem.id === detailTaskId) ?? null : null),
    [allTasks, detailTaskId],
  );

  return {
    selectedTaskId: effectiveSelectedTaskId,
    detailTask,
    selectedAllCompleted,
    selectedIdsArray,
    handleToggleBatchSelect,
  };
}
