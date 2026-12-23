import { isTaskCompleted, type TaskId, type TaskRecord, CORE_ENTITY_TYPES } from "@inkade/core";
import { useAppHotkeys } from "@tanstack/react-hotkeys";
import type React from "react";
import { useCallback, useMemo, useRef } from "react";
import { computeAnchorRangeSelection } from "../../../lib/selection-range.ts";
import { useInkadeHotkey, withShiftModifier } from "../../../lib/shortcuts.ts";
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

function resolveActiveTask(
  visibleOrderedTasks: readonly TaskRecord[],
  effectiveSelectedTaskId: TaskId | null,
): { readonly activeTask: TaskRecord | null; readonly currentIndex: number } {
  if (visibleOrderedTasks.length === 0) {
    return { activeTask: null, currentIndex: -1 };
  }
  const currentIndex = effectiveSelectedTaskId
    ? visibleOrderedTasks.findIndex((item) => item.id === effectiveSelectedTaskId)
    : 0;
  const activeTask = visibleOrderedTasks[Math.max(0, currentIndex)] ?? visibleOrderedTasks[0] ?? null;
  return { activeTask, currentIndex };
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

  const { activeTask, currentIndex } = resolveActiveTask(
    visibleOrderedTasks,
    effectiveSelectedTaskId,
  );

  const moveSelection = (event: KeyboardEvent, delta: 1 | -1): void => {
    if (visibleOrderedTasks.length === 0) return;
    event.preventDefault();
    const taskCount = visibleOrderedTasks.length;
    const nextIdx =
      effectiveSelectedTaskId === null
        ? delta > 0
          ? 0
          : taskCount - 1
        : Math.max(
            0,
            Math.min(taskCount - 1, (currentIndex < 0 ? 0 : currentIndex) + delta),
          );
    const nextItem = visibleOrderedTasks[nextIdx];
    if (nextItem) {
      setSelectedTaskId(nextItem.id);
      scrollRowIntoView(nextItem.id);
    }
  };

  const appHotkeys = useAppHotkeys();
  const baseHotkeyOpts = {
    enabled: keyboardEnabled,
    guardMode: "editable" as const,
    ignoreWhenOverlayOpen: true,
    shouldHandle: () => dispatchTarget === null,
  };

  useInkadeHotkey(
    appHotkeys["tasks-clear-selection"],
    (event) => {
      if (selectedBatchIds.size === 0) return;
      event.preventDefault();
      clearBatchSelection();
    },
    baseHotkeyOpts,
  );
  useInkadeHotkey(
    appHotkeys["tasks-quick-add"],
    (event) => {
      if (isReadOnly) return;
      event.preventDefault();
      onOpenQuickAdd();
    },
    baseHotkeyOpts,
  );
  useInkadeHotkey(appHotkeys["tasks-next"], (e) => moveSelection(e, 1), baseHotkeyOpts);
  useInkadeHotkey("ArrowDown", (e) => moveSelection(e, 1), baseHotkeyOpts);
  useInkadeHotkey(appHotkeys["tasks-prev"], (e) => moveSelection(e, -1), baseHotkeyOpts);
  useInkadeHotkey("ArrowUp", (e) => moveSelection(e, -1), baseHotkeyOpts);
  useInkadeHotkey(
    appHotkeys["tasks-toggle-complete"],
    (event) => {
      if (isReadOnly || !activeTask) return;
      event.preventDefault();
      onToggleComplete(activeTask, !isTaskCompleted(activeTask));
    },
    baseHotkeyOpts,
  );
  useInkadeHotkey(
    appHotkeys["tasks-select-toggle"],
    (event) => {
      if (isReadOnly || !activeTask) return;
      event.preventDefault();
      handleToggleBatchSelect(activeTask.id, false);
    },
    baseHotkeyOpts,
  );
  useInkadeHotkey(
    withShiftModifier(appHotkeys["tasks-select-toggle"]),
    (event) => {
      if (isReadOnly || !activeTask) return;
      event.preventDefault();
      handleToggleBatchSelect(activeTask.id, true);
    },
    baseHotkeyOpts,
  );
  useInkadeHotkey(
    appHotkeys["tasks-when"],
    (event) => {
      if (isReadOnly || !activeTask) return;
      event.preventDefault();
      setWhenOpenTaskId((prev) => (prev === activeTask.id ? null : activeTask.id));
    },
    baseHotkeyOpts,
  );
  useInkadeHotkey(
    appHotkeys["tasks-dispatch"],
    (event) => {
      if (isReadOnly || !activeTask) return;
      event.preventDefault();
      setDispatchTarget({
        target: { entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: activeTask.id },
        spaceId: activeTask.spaceId,
        title: activeTask.title,
        excerpt: activeTask.descriptionText || activeTask.descriptionMarkdown || activeTask.title,
      });
    },
    baseHotkeyOpts,
  );
  useInkadeHotkey(
    appHotkeys["tasks-open-details"],
    (event) => {
      if (!activeTask || whenOpenTaskId !== null) return;
      event.preventDefault();
      if (onOpenDetail) onOpenDetail(activeTask);
      else onJumpToContext(activeTask);
    },
    baseHotkeyOpts,
  );
  useInkadeHotkey(
    withShiftModifier(appHotkeys["tasks-open-details"]),
    (event) => {
      if (!activeTask || whenOpenTaskId !== null) return;
      event.preventDefault();
      onJumpToContext(activeTask);
    },
    baseHotkeyOpts,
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
