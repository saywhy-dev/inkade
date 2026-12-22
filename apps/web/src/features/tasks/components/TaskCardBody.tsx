import type { TaskId, TaskRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn, TaskCheckbox } from "@inkade/ui";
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
  readonly showTaskKey?: boolean | undefined;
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
    return "flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-1";
  }
  return "flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-start sm:justify-between";
}

export function TaskCardBody(props: TaskCardBodyProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { checkedForBatch, compact, details, task, model } = props;
  const isSingleLine = !compact && !(props.showDetails ?? true);

  return (
    <div className={cn("relative flex gap-2", isSingleLine ? "items-center" : "items-start")}>
      {model.showLeadingBatch && props.onToggleBatchSelect ? (
        <div className={cn("flex shrink-0 items-center", !isSingleLine && "h-5")}>
          <TaskLeadingBatchToggle
            checkedForBatch={checkedForBatch}
            cleanTitle={model.cleanTitle}
            onToggleBatchSelect={props.onToggleBatchSelect}
            taskId={task.id}
          />
        </div>
      ) : null}
      <div
        className={cn("flex shrink-0 items-center", !isSingleLine && "h-5")}
        onClick={(e) => e.stopPropagation()}
      >
        <TaskCheckbox
          ariaLabel={t("tasks.toggleTaskAria", { title: model.cleanTitle })}
          checked={model.isCompleted}
          data-testid="task-complete-toggle"
          disabled={props.readonly}
          onCheckedChange={() => props.onToggleComplete(task, !model.isCompleted)}
          variant="complete"
        />
      </div>
      <div className={resolveTaskCardBodyLayoutClass(compact, isSingleLine)}>
        <div className={cn("min-w-0", isSingleLine ? "min-w-[min(100%,14rem)] flex-1" : "flex-1")}>
          <TaskCardTitle
            cleanMarkdownTitle={model.cleanMarkdownTitle}
            cleanTitle={model.cleanTitle}
            descriptionMarkdown={task.descriptionMarkdown}
            isCompleted={model.isCompleted}
            showTaskKey={props.showTaskKey}
            singleLine={isSingleLine}
            taskKey={task.taskKey}
          />
          {!compact && !isSingleLine ? details : null}
        </div>
        <div
          className={
            isSingleLine
              ? "flex max-w-full flex-wrap items-center gap-1.5 sm:gap-2"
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
