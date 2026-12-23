import {
  analyzeTaskTiming,
  isTaskCompleted,
  type ProjectId,
  type ProjectMilestoneId,
  type ProjectRecord,
  type TaskPriority,
  type TaskRecord,
  type TaskRecurrenceRule,
  type WorkflowStateId,
  type WorkflowStateRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
  Popover,
  PopoverPopup,
  PopoverTrigger,
} from "@inkade/ui";
import { CalendarIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { formatTaskDurationLabel } from "../../shared/formatters.ts";
import { buildQuickSchedulePresets } from "../schedule-presets.ts";
import { DeadlinePropertyPill } from "./DeadlinePropertyPill.tsx";
import { TaskDeadlineBadge } from "./TaskMetaBadges.tsx";
import { TaskPrimaryPropertySelects } from "./TaskPrimaryPropertySelects.tsx";
import {
  PriorityPropertyPill,
  RecurrencePropertyPill,
  TaskPropertyMoreGroup,
} from "./TaskPropertyMoreGroup.tsx";
import {
  TaskDateAndTimePickers,
  TaskDurationButtonsGrid,
  TaskScheduleHeaderRow,
} from "./TaskScheduleFields.tsx";

export interface TaskDetailPropertyStripProps {
  readonly task: TaskRecord;
  readonly todayDate: string;
  readonly readonly: boolean;
  readonly workflowStates: readonly WorkflowStateRecord[];
  readonly projects: readonly ProjectRecord[];
  readonly statusIdDraft: WorkflowStateId;
  readonly projectIdDraft: ProjectId | null;
  readonly milestoneIdDraft: ProjectMilestoneId | null;
  readonly priorityDraft: TaskPriority;
  readonly scheduledDateDraft: string;
  readonly startTimeDraft: string;
  readonly durationDraft: number | null;
  readonly dueDateDraft: string;
  readonly recurrenceDraft: string;
  readonly showMoreGroup?: boolean | undefined;
  readonly onSelectStatusId: (statusId: WorkflowStateId) => void;
  readonly onSelectProjectId: (projectId: ProjectId | null) => void;
  readonly onSelectMilestone: (milestoneId: ProjectMilestoneId | null) => void;
  readonly onSelectPriority: (priority: TaskPriority) => void;
  readonly onScheduleChange: (next: {
    readonly date?: string;
    readonly time?: string;
    readonly duration?: number | null;
  }) => void;
  readonly onDeadlineChange: (nextDue: string) => void;
  readonly onRecurrenceSelect: (rule: TaskRecurrenceRule | null) => void;
}

function SchedulePropertyPill({
  todayDate,
  scheduledDateDraft,
  startTimeDraft,
  durationDraft,
  readonly,
  onScheduleChange,
}: Pick<
  TaskDetailPropertyStripProps,
  "todayDate" | "scheduledDateDraft" | "startTimeDraft" | "durationDraft" | "readonly" | "onScheduleChange"
>): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [open, setOpen] = useState(false);
  const presets = buildQuickSchedulePresets(todayDate, null);
  const scheduleSummary = [
    scheduledDateDraft,
    startTimeDraft,
    durationDraft ? formatTaskDurationLabel(durationDraft, t) : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger
        render={
          <Button
            aria-label={t("tasks.scheduleSectionTitle")}
            className="gap-1.5 px-2 text-xs font-normal"
            disabled={readonly}
            size="sm"
            type="button"
            variant={scheduleSummary ? "secondary" : "outline"}
          />
        }
      >
        <CalendarIcon className="size-3.5 text-muted-foreground" />
        <span className={cn("tabular-nums", scheduleSummary && "font-mono text-[11.5px]")}>
          {scheduleSummary || t("tasks.scheduleSectionTitle")}
        </span>
      </PopoverTrigger>
      <PopoverPopup align="start" className="flex w-80 flex-col gap-3 p-3" density="flush">
        <TaskScheduleHeaderRow
          disabled={readonly}
          onClearToAnytime={() => onScheduleChange({ date: "", time: "", duration: null })}
          scheduledDate={scheduledDateDraft}
        />
        <div className="grid grid-cols-2 gap-1">
          {presets.map((preset) => (
            <Button
              className="justify-start"
              disabled={readonly}
              key={preset.id}
              onClick={() => {
                let targetDate = "";
                if (preset.targetDate) targetDate = preset.targetDate;
                onScheduleChange({ date: targetDate });
                setOpen(false);
              }}
              size="xs"
              type="button"
              variant={
                (scheduledDateDraft || null) === preset.targetDate ? "secondary" : "ghost"
              }
            >
              <span className="flex-1 truncate text-left">{t(preset.labelKey)}</span>
              {preset.dateLabel ? (
                <span className="font-mono text-[11px] text-muted-foreground">
                  {preset.dateLabel}
                </span>
              ) : null}
            </Button>
          ))}
        </div>
        <TaskDateAndTimePickers
          disabled={readonly}
          onChangeDate={(nextDate) => onScheduleChange({ date: nextDate })}
          onChangeTimeHm={(nextTime) => onScheduleChange({ time: nextTime })}
          scheduledDate={scheduledDateDraft}
          startTimeHm={startTimeDraft}
        />
        <TaskDurationButtonsGrid
          disabled={readonly}
          durationMin={durationDraft}
          onClear={() => onScheduleChange({ duration: null })}
          onToggleDuration={(next) => onScheduleChange({ duration: next })}
        />
      </PopoverPopup>
    </Popover>
  );
}

export function TaskDetailPropertyStrip({
  task,
  todayDate,
  readonly,
  workflowStates,
  projects,
  statusIdDraft,
  projectIdDraft,
  milestoneIdDraft,
  priorityDraft,
  scheduledDateDraft,
  startTimeDraft,
  durationDraft,
  dueDateDraft,
  recurrenceDraft,
  showMoreGroup = true,
  onSelectStatusId,
  onSelectProjectId,
  onSelectMilestone,
  onSelectPriority,
  onScheduleChange,
  onDeadlineChange,
  onRecurrenceSelect,
}: TaskDetailPropertyStripProps): React.ReactElement {
  const timing = analyzeTaskTiming(
    {
      completedAt: isTaskCompleted(task) ? (task.completedAt ?? task.updatedAt) : null,
      canceledAt: task.canceledAt,
      scheduledDate: scheduledDateDraft || null,
      dueDate: dueDateDraft || null,
    },
    todayDate,
  );
  const spaceProjects = projects.filter(
    (p) => p.archivedAt === null && (p.spaceId === task.spaceId || p.id === projectIdDraft),
  );

  return (
    <div
      className="flex min-w-0 w-full flex-wrap items-center gap-1.5 border-y border-[var(--inkade-divider)] py-2.5"
      data-testid="task-detail-property-strip"
      key={task.id}
    >
      <TaskPrimaryPropertySelects
        onSelectProjectId={onSelectProjectId}
        onSelectStatusId={onSelectStatusId}
        projectIdDraft={projectIdDraft}
        readonly={readonly}
        spaceProjects={spaceProjects}
        statusIdDraft={statusIdDraft}
        workflowStates={workflowStates}
      />
      <SchedulePropertyPill
        durationDraft={durationDraft}
        onScheduleChange={onScheduleChange}
        readonly={readonly}
        scheduledDateDraft={scheduledDateDraft}
        startTimeDraft={startTimeDraft}
        todayDate={todayDate}
      />
      <DeadlinePropertyPill
        deadlineStatus={timing.deadlineStatus}
        dueDateDraft={dueDateDraft}
        onDeadlineChange={onDeadlineChange}
        readonly={readonly}
      />
      <TaskDeadlineBadge dueDate={dueDateDraft} timing={timing} />
      <PriorityPropertyPill onSelectPriority={onSelectPriority} priorityDraft={priorityDraft} readonly={readonly} />
      {recurrenceDraft ? (
        <RecurrencePropertyPill
          onRecurrenceSelect={onRecurrenceSelect}
          recurrenceDraft={recurrenceDraft}
          readonly={readonly}
          taskId={task.id}
        />
      ) : null}
      <TaskPropertyMoreGroup
        milestoneIdDraft={milestoneIdDraft}
        onRecurrenceSelect={onRecurrenceSelect}
        onSelectMilestone={onSelectMilestone}
        projectIdDraft={projectIdDraft}
        readonly={readonly}
        recurrenceDraft={recurrenceDraft}
        showAdvancedToggle={showMoreGroup}
        taskId={task.id}
      />
    </div>
  );
}

