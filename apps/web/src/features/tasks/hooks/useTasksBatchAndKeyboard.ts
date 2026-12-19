import { isTaskCompleted, type TaskId, type TaskRecord } from "@inkade/core";
import { useAppHotkeys } from "@tanstack/react-hotkeys";
import type React from "react";
import { useCallback, useMemo, useRef } from "react";
import { computeAnchorRangeSelection } from "../../../lib/selection-range.ts";
import {
  hasActiveOverlayInDom,
  isEditableEventTarget,
  isHotkeyRecorderActive,
  isImeEvent,
  isSuppressedBySequencePrefix,
  useInkadeHotkey,
} from "../../../lib/shortcuts.ts";
import type { DispatchAdeTarget } from "../../shell/DispatchAdeDialog.tsx";

export interface UseTasksBatchAndKeyboardOptions {
  readonly isReadOnly: boolean;
  /** `false` for the Agenda view: its own keyboard map owns `D`/`S`/`X`/`Space`/arrows. */
  readonly keyboardEnabled: boolean;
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
  readonly rowRefs: React.RefObject<Map<TaskId, HTMLDivElement>>;
  readonly scrollToTaskIdRef: React.RefObject<((taskId: TaskId) => void) | null>;
  readonly setDispatchTarget: (target: DispatchAdeTarget | null) => void;
  readonly onOpenQuickAdd: () => void;
  readonly setWhenOpenTaskId: React.Dispatch<React.SetStateAction<TaskId | null>>;
  readonly onToggleComplete: (task: TaskRecord, nextCompleted: boolean) => void;
  readonly onJumpToContext: (task: TaskRecord) => void;
  readonly onOpenDetail?: ((task: TaskRecord) => void) | undefined;
}

interface TasksKeydownContext {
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
}

function isTasksShortcutBlocked(event: KeyboardEvent, ctx: TasksKeydownContext): boolean {
  return (
    event.defaultPrevented ||
    hasActiveOverlayInDom() ||
    isImeEvent(event) ||
    isHotkeyRecorderActive() ||
    isSuppressedBySequencePrefix(event) ||
    isEditableEventTarget(event.target) ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    ctx.dispatchTarget !== null
  );
}

function handleGlobalTasksShortcut(
  event: KeyboardEvent,
  lower: string,
  ctx: TasksKeydownContext,
): boolean {
  if (event.key === "Escape" && ctx.selectedBatchSize > 0) {
    event.preventDefault();
    ctx.clearBatchSelection();
    return true;
  }
  if (lower === "n" && !ctx.isReadOnly) {
    event.preventDefault();
    ctx.focusQuickAdd();
    return true;
  }
  return false;
}

function handleTasksArrowNavigation(
  event: KeyboardEvent,
  lower: string,
  ctx: TasksKeydownContext,
  currentIndex: number,
): boolean {
  const isForward = lower === "j" || event.key === "ArrowDown";
  const isBackward = lower === "k" || event.key === "ArrowUp";
  if (!isForward && !isBackward) return false;
  event.preventDefault();
  const taskCount = ctx.visibleOrderedTasks.length;
  const nextIdx =
    ctx.effectiveSelectedTaskId === null
      ? isForward
        ? 0
        : taskCount - 1
      : Math.max(
          0,
          Math.min(taskCount - 1, (currentIndex < 0 ? 0 : currentIndex) + (isForward ? 1 : -1)),
        );
  const nextItem = ctx.visibleOrderedTasks[nextIdx];
  if (nextItem) {
    ctx.setSelectedTaskId(nextItem.id);
    ctx.scrollRowIntoView(nextItem.id);
  }
  return true;
}

function handleActiveTaskShortcut(
  event: KeyboardEvent,
  lower: string,
  activeTask: TaskRecord,
  ctx: TasksKeydownContext,
): void {
  if (event.key === " " && !ctx.isReadOnly) {
    event.preventDefault();
    ctx.onToggleComplete(activeTask, !isTaskCompleted(activeTask));
    return;
  }
  if (lower === "x" && !ctx.isReadOnly) {
    event.preventDefault();
    ctx.handleToggleBatchSelect(activeTask.id, event.shiftKey);
    return;
  }
  if (lower === "s" && !ctx.isReadOnly) {
    event.preventDefault();
    ctx.setWhenOpenTaskId((prev) => (prev === activeTask.id ? null : activeTask.id));
    return;
  }
  if (lower === "d" && !ctx.isReadOnly) {
    event.preventDefault();
    ctx.setDispatchTarget({
      target: { entityType: "task", entityId: activeTask.id },
      spaceId: activeTask.spaceId,
      title: activeTask.title,
      excerpt: activeTask.descriptionText || activeTask.descriptionMarkdown || activeTask.title,
    });
    return;
  }
  if (event.key === "Enter" && ctx.whenOpenTaskId === null) {
    event.preventDefault();
    if (event.shiftKey || !ctx.onOpenDetail) ctx.onJumpToContext(activeTask);
    else ctx.onOpenDetail(activeTask);
  }
}

function handleTasksKeydownShortcut(event: KeyboardEvent, ctx: TasksKeydownContext): void {
  if (isTasksShortcutBlocked(event, ctx)) return;

  const lower = event.key.toLowerCase();
  if (handleGlobalTasksShortcut(event, lower, ctx)) return;
  if (ctx.visibleOrderedTasks.length === 0) return;

  const currentIndex = ctx.effectiveSelectedTaskId
    ? ctx.visibleOrderedTasks.findIndex((item) => item.id === ctx.effectiveSelectedTaskId)
    : 0;
  if (handleTasksArrowNavigation(event, lower, ctx, currentIndex)) return;

  const activeTask = ctx.visibleOrderedTasks[Math.max(0, currentIndex)] ?? ctx.visibleOrderedTasks[0];
  if (!activeTask) return;
  handleActiveTaskShortcut(event, lower, activeTask, ctx);
}

export function useTasksBatchAndKeyboard({
  isReadOnly,
  keyboardEnabled,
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
  rowRefs,
  scrollToTaskIdRef,
  setDispatchTarget,
  onOpenQuickAdd,
  setWhenOpenTaskId,
  onToggleComplete,
  onJumpToContext,
  onOpenDetail,
}: UseTasksBatchAndKeyboardOptions) {
  const lastBatchAnchorRef = useRef<TaskId | null>(null);

  const effectiveSelectedTaskId = useMemo(
    () =>
      selectedTaskId &&
      (visibleOrderedTasks.some((item) => item.id === selectedTaskId) ||
        selectedTaskId === detailTaskId)
        ? selectedTaskId
        : null,
    [detailTaskId, selectedTaskId, visibleOrderedTasks],
  );

  const handleToggleBatchSelect = useCallback(
    (taskId: TaskId, shiftKey: boolean): void => {
      if (isReadOnly) return;
      const anchor = lastBatchAnchorRef.current;
      setSelectedBatchIds((prev) =>
        computeAnchorRangeSelection(prev, taskId, shiftKey, anchor, visibleOrderedTasks),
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
    onOpenQuickAdd();
  }, [onOpenQuickAdd]);

  const appHotkeys = useAppHotkeys();
  const baseHotkeyOpts = {
    enabled: keyboardEnabled,
    guardMode: "editable" as const,
    ignoreWhenOverlayOpen: true,
    shouldHandle: (event: KeyboardEvent) =>
      !event.metaKey && !event.ctrlKey && !event.altKey && dispatchTarget === null,
  };
  const fireKeydown = (event: KeyboardEvent): void => {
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
    });
  };
  useInkadeHotkey(appHotkeys["tasks-clear-selection"], fireKeydown, baseHotkeyOpts);
  useInkadeHotkey(appHotkeys["tasks-quick-add"], fireKeydown, baseHotkeyOpts);
  useInkadeHotkey(appHotkeys["tasks-next"], fireKeydown, baseHotkeyOpts);
  useInkadeHotkey("ArrowDown", fireKeydown, baseHotkeyOpts);
  useInkadeHotkey(appHotkeys["tasks-prev"], fireKeydown, baseHotkeyOpts);
  useInkadeHotkey("ArrowUp", fireKeydown, baseHotkeyOpts);
  useInkadeHotkey(appHotkeys["tasks-toggle-complete"], fireKeydown, baseHotkeyOpts);
  useInkadeHotkey("X", fireKeydown, baseHotkeyOpts);
  useInkadeHotkey("Shift+X", fireKeydown, baseHotkeyOpts);
  useInkadeHotkey(appHotkeys["tasks-when"], fireKeydown, baseHotkeyOpts);
  useInkadeHotkey(appHotkeys["tasks-dispatch"], fireKeydown, baseHotkeyOpts);
  useInkadeHotkey(appHotkeys["tasks-open-details"], fireKeydown, baseHotkeyOpts);
  useInkadeHotkey("Shift+Enter", fireKeydown, baseHotkeyOpts);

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
