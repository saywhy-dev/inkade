import type { TaskId, TaskRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn } from "@inkade/ui";
import { CheckIcon } from "@inkade/ui/icons";
import type React from "react";
import type { TaskCardDerivations } from "../task-card-derivations.ts";
import type { TaskSchedulePatch } from "../schedule-presets.ts";
import { TaskCardTitle } from "./TaskCardTitle.tsx";
import { TaskItemRowActions } from "./TaskItemRowActions.tsx";
import { TaskLeadingBatchToggle } from "./TaskLeadingBatchToggle.tsx";

export interface TaskCardBodyProps {
  readonly task: TaskRecord;
  readonly model: TaskCardDerivations;
  readonly details: React.ReactNode;
  readonly todayDate: string;
  readonly readonly: boolean;
  readonly compact: boolean;
  readonly showDetails?: boolean | undefined;
  readonly checkedForBatch: boolean;
  readonly selectionActive: boolean;
  readonly schedulePopoverOpen: boolean | undefined;
  readonly schedulePending: boolean;
  readonly onSchedulePopoverOpenChange: ((open: boolean) => void) | undefined;
  readonly onToggleBatchSelect: ((taskId: TaskId, shiftKey: boolean) => void) | undefined;
  readonly onToggleComplete: (task: TaskRecord, nextCompleted: boolean) => void;
  readonly onUpdateSchedule: (task: TaskRecord, patch: TaskSchedulePatch) => void | Promise<void>;
  readonly onOpenDetail: ((task: TaskRecord) => void) | undefined;
}

function resolveTaskCardBodyLayoutClass(compact: boolean, isSingleLine: boolean): string {
  if (compact) return "flex min-w-0 flex-1 items-start justify-between gap-1.5";
  if (isSingleLine) {
    return "flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-x-3";
  }
  return "flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-start sm:justify-between";
}

export function TaskCardBody(props: TaskCardBodyProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { checkedForBatch, compact, details, task, model } = props;
  const isSingleLine = !compact && !(props.showDetails ?? true);

  return (
    <div className={cn("relative flex gap-2", isSingleLine ? "items-start sm:items-center" : "items-start")}>
      {model.showLeadingBatch && props.onToggleBatchSelect ? (
        <div
          className={cn(
            "flex shrink-0 items-center",
            isSingleLine ? "max-sm:mt-0.5 sm:mt-0" : "mt-0.5",
          )}
        >
          <TaskLeadingBatchToggle
            checkedForBatch={checkedForBatch}
            cleanTitle={model.cleanTitle}
            onToggleBatchSelect={props.onToggleBatchSelect}
            taskId={task.id}
          />
        </div>
      ) : null}
      <div
        className={cn("shrink-0", isSingleLine ? "max-sm:mt-0.5 sm:mt-0" : "mt-0.5")}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          aria-checked={model.isCompleted}
          aria-disabled={props.readonly ? "true" : undefined}
          aria-label={t("tasks.toggleTaskAria", { title: model.cleanTitle })}
          className={cn(
            "group/ring inline-flex size-[18px] cursor-pointer items-center justify-center rounded-full border transition-[border-color,background-color,transform] duration-[var(--duration-micro)] [--inkade-touch-expand-block-pad:13px] [--inkade-touch-expand-inline-pad:13px] focus-visible:outline-2 focus-visible:outline-ring active:scale-95",
            model.isCompleted
              ? "border-primary bg-primary text-primary-foreground"
              : "border-muted-foreground/55 bg-background text-transparent hover:border-primary/80 hover:text-primary/50",
            props.readonly && "cursor-not-allowed opacity-45",
          )}
          data-slot="task-complete-toggle"
          data-state={model.isCompleted ? "checked" : "unchecked"}
          data-testid="task-complete-toggle"
          data-touch-expand="true"
          disabled={props.readonly}
          onClick={() => props.onToggleComplete(task, !model.isCompleted)}
          role="checkbox"
          type="button"
        >
          <CheckIcon className={cn("size-2.5 stroke-[2.75]", !model.isCompleted && "opacity-0 group-hover/ring:opacity-45")} />
        </button>
      </div>
      <div className={resolveTaskCardBodyLayoutClass(compact, isSingleLine)}>
        <div className={cn("min-w-0", isSingleLine ? "max-sm:w-full sm:flex-1" : "flex-1")}>
          <TaskCardTitle
            cleanMarkdownTitle={model.cleanMarkdownTitle}
            cleanTitle={model.cleanTitle}
            descriptionMarkdown={task.descriptionMarkdown}
            isCompleted={model.isCompleted}
            singleLine={isSingleLine}
            taskKey={task.taskKey}
          />
          {!compact && !isSingleLine ? details : null}
        </div>
        <div
          className={
            isSingleLine
              ? "flex flex-wrap items-center gap-1.5 sm:shrink-0 sm:flex-nowrap sm:gap-2"
              : "flex shrink-0 items-center"
          }
        >
          {isSingleLine ? details : null}
          <TaskItemRowActions
            checkedForBatch={checkedForBatch}
            cleanTitle={model.cleanTitle}
            compact={compact}
            isCompleted={model.isCompleted}
            onOpenDetail={props.onOpenDetail}
            onSchedulePopoverOpenChange={props.onSchedulePopoverOpenChange}
            onToggleBatchSelect={props.onToggleBatchSelect}
            onUpdateSchedule={props.onUpdateSchedule}
            readonly={props.readonly}
            schedulePending={props.schedulePending}
            schedulePopoverOpen={props.schedulePopoverOpen}
            selectionActive={props.selectionActive}
            showHoverActions={model.showHoverActions}
            singleLine={isSingleLine}
            task={task}
            todayDate={props.todayDate}
          />
        </div>
      </div>
    </div>
  );
}
