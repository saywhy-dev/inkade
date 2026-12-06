import type { OutlineNodeId, WorkspaceTaskItem } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn } from "@inkade/ui";
import { ArrowRightIcon } from "@solar-icons/react/linear/arrow-right";
import { PanelRightOpenIcon } from "@solar-icons/react/linear/panel-right-open";
import { PlaneIcon } from "@solar-icons/react/linear/plane";
import type React from "react";
import type { TaskSchedulePatch } from "../schedule-presets.ts";
import { TaskSchedulePopover } from "../TaskSchedulePopover.tsx";

export interface TaskItemRowActionsProps {
  readonly item: WorkspaceTaskItem;
  readonly cleanTitle: string;
  readonly todayDate: string;
  readonly readonly: boolean;
  readonly compact: boolean;
  readonly isCompleted: boolean;
  readonly checkedForBatch: boolean;
  readonly selectionActive: boolean;
  readonly showHoverActions: boolean;
  readonly schedulePopoverOpen?: boolean | undefined;
  readonly schedulePending: boolean;
  readonly onSchedulePopoverOpenChange?: ((open: boolean) => void) | undefined;
  readonly onToggleBatchSelect?: ((nodeId: OutlineNodeId, shiftKey: boolean) => void) | undefined;
  readonly onUpdateSchedule: (
    item: WorkspaceTaskItem,
    patch: TaskSchedulePatch,
  ) => void | Promise<void>;
  readonly onOpenDetail?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onDispatchAde?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onJumpToContext?: ((item: WorkspaceTaskItem) => void) | undefined;
}

export function TaskItemRowActions({
  item,
  cleanTitle,
  todayDate,
  readonly,
  compact,
  isCompleted,
  checkedForBatch,
  selectionActive,
  showHoverActions,
  schedulePopoverOpen,
  schedulePending,
  onSchedulePopoverOpenChange,
  onToggleBatchSelect,
  onUpdateSchedule,
  onOpenDetail,
  onDispatchAde,
  onJumpToContext,
}: TaskItemRowActionsProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div
      className={cn(
        "flex shrink-0 flex-wrap items-center justify-end gap-1 self-end sm:self-start",
        showHoverActions &&
          "sm:opacity-0 sm:transition-opacity sm:duration-[var(--duration-micro)] sm:group-hover:opacity-100 sm:group-focus-within:opacity-100",
      )}
      onClick={(e) => e.stopPropagation()}
    >
      {!readonly && onToggleBatchSelect && !compact && !(checkedForBatch || selectionActive) && (
        <button
          aria-label={t("tasks.selectTaskAria", { title: cleanTitle })}
          aria-pressed={false}
          className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          data-slot="task-batch-select"
          data-testid="task-batch-select"
          onClick={(e) => onToggleBatchSelect(item.node.id, e.shiftKey)}
          title={t("tasks.selectTaskAria", { title: cleanTitle })}
          type="button"
        >
          <span aria-hidden="true" className="inline-flex size-3.5 items-center justify-center rounded-[4px] border border-dashed border-muted-foreground/65 bg-background/80" />
        </button>
      )}
      {!readonly && !isCompleted && !item.node.rolledOverToDocId && (
        <TaskSchedulePopover
          compact={compact}
          disabled={readonly}
          onOpenChange={onSchedulePopoverOpenChange}
          onUpdate={(patch) => onUpdateSchedule(item, patch)}
          open={schedulePopoverOpen}
          pending={schedulePending}
          todayDate={todayDate}
          value={{
            scheduledDate: item.node.scheduledDate ?? null,
            scheduledSlot: item.node.scheduledSlot ?? null,
            scheduledStartMin: item.node.scheduledStartMin ?? null,
            durationMin: item.node.durationMin ?? null,
            priority: item.node.priority ?? null,
            recurrenceRule: item.node.recurrenceRule ?? null,
            dueDate: item.node.dueDate ?? null,
          }}
        />
      )}
      {onOpenDetail && !compact && (
        <Button aria-label={t("tasks.openDetailAria")} className="hidden sm:inline-flex" onClick={() => onOpenDetail(item)} size="xs" title={t("tasks.openDetailAria")} variant="ghost">
          <PanelRightOpenIcon className="size-3.5" />
        </Button>
      )}
      {!readonly && onDispatchAde && !compact && (
        <Button aria-label={t("tasks.dispatchAde")} className="hidden sm:inline-flex" onClick={() => onDispatchAde(item)} size="xs" title={t("tasks.dispatchAde")} variant="ghost">
          <PlaneIcon className="size-3.5" />
          <span className="hidden md:inline">{t("tasks.dispatchAde")}</span>
        </Button>
      )}
      {onJumpToContext && !compact && (
        <Button aria-label={t("tasks.jumpToContext")} onClick={() => onJumpToContext(item)} size="xs" title={t("tasks.jumpToContext")} variant="ghost">
          <span className="hidden sm:inline">{t("tasks.jumpToContext")}</span>
          <ArrowRightIcon className="size-3.5" />
        </Button>
      )}
    </div>
  );
}
