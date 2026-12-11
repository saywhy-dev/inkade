import type { TaskId, TaskRecord } from "@inkade/core";
import { useEventListener } from "usehooks-ts";
import { hasActiveOverlayInDom, isEditableEventTarget, isImeEvent } from "../../lib/shortcuts.ts";

export interface UseTasksKeyboardExtrasOptions {
  readonly enabled: boolean;
  readonly isReadOnly: boolean;
  readonly dispatchOpen: boolean;
  readonly visibleOrderedTasks: readonly TaskRecord[];
  readonly activeTaskId: TaskId | null;
  readonly onOpenDetail: (task: TaskRecord) => void;
  readonly onJumpToContext: (task: TaskRecord) => void;
  readonly onOpenPriorityPicker: (task: TaskRecord) => void;
}

export function useTasksKeyboardExtras({
  enabled,
  isReadOnly,
  dispatchOpen,
  visibleOrderedTasks,
  activeTaskId,
  onOpenDetail,
  onJumpToContext,
  onOpenPriorityPicker,
}: UseTasksKeyboardExtrasOptions): void {
  useEventListener(
    "keydown",
    (event: KeyboardEvent) => {
      if (!enabled) return;
      if (
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        isImeEvent(event) ||
        dispatchOpen ||
        isEditableEventTarget(event.target) ||
        hasActiveOverlayInDom()
      ) {
        return;
      }

      const activeTask =
        (activeTaskId
          ? visibleOrderedTasks.find((item) => item.id === activeTaskId)
          : undefined) ?? visibleOrderedTasks[0];
      if (!activeTask) return;

      if (event.key === "Enter") {
        event.preventDefault();
        if (event.shiftKey) onJumpToContext(activeTask);
        else onOpenDetail(activeTask);
        return;
      }
      if (!isReadOnly && !event.shiftKey && event.key.toLowerCase() === "p") {
        event.preventDefault();
        onOpenPriorityPicker(activeTask);
      }
    },
    undefined,
    { capture: true },
  );
}
