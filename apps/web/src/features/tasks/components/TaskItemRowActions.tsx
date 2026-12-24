import type { TaskId, TaskRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, TaskCheckbox } from "@inkade/ui";
import { PanelRightOpenIcon } from "@inkade/ui/icons";
import type React from "react";
import type { TaskSchedulePatch } from "../schedule-presets.ts";
import { TaskSchedulePopover } from "../TaskSchedulePopover.tsx";

export interface TaskItemRowActionsProps {
  readonly task: TaskRecord;
  readonly cleanTitle: string;
  readonly todayDate: string;
  readonly readonly: boolean;
  readonly compact: boolean;
  readonly isCompleted: boolean;
  readonly checkedForBatch: boolean;
  readonly selectionActive: boolean;
  readonly showHoverActions: boolean;
  readonly singleLine?: boolean | undefined;
  readonly schedulePopoverOpen?: boolean | undefined;
  readonly schedulePending: boolean;
  readonly onSchedulePopoverOpenChange?: ((open: boolean) => void) | undefined;
  readonly onToggleBatchSelect?: ((taskId: TaskId, shiftKey: boolean) => void) | undefined;
  readonly onUpdateSchedule: (
    task: TaskRecord,
    patch: TaskSchedulePatch,
  ) => void | Promise<void>;
  readonly onOpenDetail?: ((task: TaskRecord) => void) | undefined;
}

export function TaskItemRowActions({
  task,
  cleanTitle,
  todayDate,
  readonly,
  compact,
  isCompleted,
  checkedForBatch,
  selectionActive,
  showHoverActions: _showHoverActions,
  singleLine = false,
  schedulePopoverOpen,
  schedulePending,
  onSchedulePopoverOpenChange,
  onToggleBatchSelect,
  onUpdateSchedule,
  onOpenDetail,
}: TaskItemRowActionsProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const listSlotClass = !compact
    ? cn(
        "sm:absolute sm:right-0 sm:z-10 sm:rounded-lg sm:border sm:border-[var(--border-overlay)] sm:bg-popover sm:p-0.5 sm:shadow-[var(--elevation-control)]",
        singleLine ? "sm:top-1/2 sm:-translate-y-1/2" : "sm:top-0",
        schedulePopoverOpen
          ? "sm:pointer-events-auto sm:opacity-100"
          : "sm:pointer-events-none sm:opacity-0 sm:transition-opacity sm:duration-[var(--duration-micro)] sm:group-hover:pointer-events-auto sm:group-hover:opacity-100 sm:group-focus-within:pointer-events-auto sm:group-focus-within:opacity-100 focus-within:sm:pointer-events-auto focus-within:sm:opacity-100 has-[[data-popup-open]]:sm:pointer-events-auto has-[[data-popup-open]]:sm:opacity-100 [@media(hover:none)]:sm:pointer-events-auto [@media(hover:none)]:sm:opacity-100",
      )
    : "";

  return (
    <div
      className={cn(
        "flex shrink-0 flex-wrap items-center justify-end gap-1",
        singleLine ? "self-center" : "self-end sm:self-start",
        listSlotClass,
      )}
      onClick={(e) => e.stopPropagation()}
    >
      {!readonly && onToggleBatchSelect && !compact && !(checkedForBatch || selectionActive) && (
        <button
          aria-label={t("tasks.selectTaskAria", { title: cleanTitle })}
          aria-pressed={false}
          className="hidden size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring sm:inline-flex"
          data-slot="task-batch-select"
          data-testid="task-batch-select"
          onClick={(e) => onToggleBatchSelect(task.id, e.shiftKey)}
          title={t("tasks.selectTaskAria", { title: cleanTitle })}
          type="button"
        >
          <TaskCheckbox checked={false} decorative variant="batch" />
        </button>
      )}
      {!readonly && !isCompleted && (
        <TaskSchedulePopover
          compact={compact}
          disabled={readonly}
          onOpenChange={onSchedulePopoverOpenChange}
          onUpdate={(patch) => onUpdateSchedule(task, patch)}
          open={schedulePopoverOpen}
          pending={schedulePending}
          todayDate={todayDate}
          value={{
            scheduledDate: task.scheduledDate,
            scheduledSlot: task.scheduledSlot,
            scheduledStartMin: task.scheduledStartMin,
            durationMin: task.durationMin,
            priority: task.priority,
            recurrenceRule: task.recurrenceRule,
            dueDate: task.dueDate,
          }}
        />
      )}
      {onOpenDetail && !compact && (
        <Button
          aria-label={t("tasks.openDetailAria")}
          className="[--inkade-touch-expand-block-pad:8px] [--inkade-touch-expand-inline-pad:4px]"
          data-touch-expand="true"
          onClick={() => onOpenDetail(task)}
          size="xs"
          title={t("tasks.openDetailAria")}
          variant="ghost"
        >
          <PanelRightOpenIcon className="size-3.5" />
        </Button>
      )}
    </div>
  );
}
