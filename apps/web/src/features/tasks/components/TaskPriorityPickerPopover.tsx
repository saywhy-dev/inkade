import type { TaskPriority } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { TaskPriorityPicker } from "../../shell/pickers/TaskPriorityPicker.tsx";

export interface TaskPriorityPickerPopoverProps {
  readonly open: boolean;
  readonly currentPriority: TaskPriority;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSelectPriority: (priority: TaskPriority) => void;
  readonly onRestoreFocus?: (() => void) | undefined;
}

/** Linear-style keyboard-driven priority picker anchored directly over the focused task row/card. */
export function TaskPriorityPickerPopover({
  open,
  currentPriority,
  onOpenChange,
  onSelectPriority,
  onRestoreFocus,
}: TaskPriorityPickerPopoverProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!open) return null;

  const restoreFocus = (): void => {
    window.requestAnimationFrame(() => onRestoreFocus?.());
  };

  return (
    <TaskPriorityPicker
      align="start"
      anchor={
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-6 h-full w-40"
        />
      }
      listAriaLabel={t("tasks.priorityPickerTitle")}
      listTestId="task-priority-picker"
      mode="popover"
      onChange={(priority) => {
        onSelectPriority(priority);
        onOpenChange(false);
        restoreFocus();
      }}
      onEscape={() => {
        onOpenChange(false);
        restoreFocus();
      }}
      onOpenChange={onOpenChange}
      onPopupClick={(e) => e.stopPropagation()}
      open={open}
      popupClassName="w-56 p-1.5"
      scrollable={false}
      searchMode="never"
      sideOffset={6}
      title={t("tasks.priorityPickerTitle")}
      value={currentPriority}
    />
  );
}
