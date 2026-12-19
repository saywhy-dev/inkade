import type { TaskId, TaskRecord } from "@inkade/core";
import { useAppHotkeys } from "@tanstack/react-hotkeys";
import { useInkadeHotkey } from "../../lib/shortcuts.ts";

export interface UseTasksKeyboardExtrasOptions {
  readonly enabled: boolean;
  readonly isReadOnly: boolean;
  readonly dispatchOpen: boolean;
  readonly visibleOrderedTasks: readonly TaskRecord[];
  readonly activeTaskId: TaskId | null;
  readonly onOpenPriorityPicker: (task: TaskRecord) => void;
}

/** Binds the `tasks-priority` shortcut directly to `APP_HOTKEYS` under `view:tasks`. */
export function useTasksKeyboardExtras({
  enabled,
  isReadOnly,
  dispatchOpen,
  visibleOrderedTasks,
  activeTaskId,
  onOpenPriorityPicker,
}: UseTasksKeyboardExtrasOptions): void {
  const appHotkeys = useAppHotkeys();
  const activeTask =
    (activeTaskId
      ? visibleOrderedTasks.find((item) => item.id === activeTaskId)
      : undefined) ?? visibleOrderedTasks[0];

  useInkadeHotkey(
    appHotkeys["tasks-priority"],
    (event) => {
      if (isReadOnly || !activeTask) return;
      event.preventDefault();
      onOpenPriorityPicker(activeTask);
    },
    {
      enabled: enabled && !isReadOnly,
      guardMode: "editable",
      ignoreWhenOverlayOpen: true,
      shouldHandle: () => !dispatchOpen,
    },
  );
}
