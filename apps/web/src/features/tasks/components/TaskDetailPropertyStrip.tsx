import {
  analyzeTaskTiming,
  asProjectId,
  asWorkflowStateId,
  isTaskCompleted,
  type ProjectId,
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
  OptionalSelect,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "@inkade/ui";
import { CalendarIcon, FlagIcon, FolderKanbanIcon, RepeatIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { formatTaskDurationLabel } from "../../shared/formatters.ts";
import {
  getTaskPriorityLabelKey,
  getTaskPriorityStyle,
  getTaskRecurrenceLabelKey,
  getWorkflowStateCategoryStyle,
} from "../../shared/task-presenters.ts";
import { findPresetRecurrenceRule } from "../task-filters.ts";
import { DeadlinePropertyPill } from "./DeadlinePropertyPill.tsx";
import { TaskPriorityButtonsList, TaskRecurrenceSelector } from "./TaskAttributeFields.tsx";
import { TaskDeadlineBadge } from "./TaskMetaBadges.tsx";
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
  readonly priorityDraft: TaskPriority;
  readonly scheduledDateDraft: string;
  readonly startTimeDraft: string;
  readonly durationDraft: number | null;
  readonly dueDateDraft: string;
  readonly recurrenceDraft: string;
  readonly onSelectStatusId: (statusId: WorkflowStateId) => void;
  readonly onSelectProjectId: (projectId: ProjectId | null) => void;
  readonly onSelectPriority: (priority: TaskPriority) => void;
  readonly onScheduleChange: (next: {
    readonly date?: string;
    readonly time?: string;
    readonly duration?: number | null;
  }) => void;
  readonly onDeadlineChange: (nextDue: string) => void;
  readonly onRecurrenceSelect: (rule: TaskRecurrenceRule | null) => void;
}

function PriorityPropertyPill({
  priorityDraft,
  readonly,
  onSelectPriority,
}: {
  readonly priorityDraft: TaskPriority;
  readonly readonly: boolean;
  readonly onSelectPriority: (priority: TaskPriority) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [open, setOpen] = useState(false);
  const priorityStyle = getTaskPriorityStyle(priorityDraft);

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger
        render={
          <Button
            aria-label={t("tasks.priorityLabel")}
            className="h-7 gap-1.5 px-2 text-xs font-normal"
            disabled={readonly}
            size="xs"
            type="button"
            variant={priorityDraft !== "none" ? "secondary" : "outline"}
          />
        }
      >
        {priorityDraft === "none" ? (
          <FlagIcon className="size-3.5 text-muted-foreground" />
        ) : (
          <span className={cn("size-2 shrink-0 rounded-full", priorityStyle.dotClass)} />
        )}
        <span>
          {priorityDraft === "none"
            ? t("tasks.priorityLabel")
            : t(getTaskPriorityLabelKey(priorityDraft, true))}
        </span>
      </PopoverTrigger>
      <PopoverPopup align="start" className="w-40" viewportClassName="gap-0.5 p-1.5">
        <TaskPriorityButtonsList
          disabled={readonly}
          layout="list"
          onSelect={(priority) => {
            onSelectPriority(priority);
            setOpen(false);
          }}
          value={priorityDraft}
        />
      </PopoverPopup>
    </Popover>
  );
}

function SchedulePropertyPill({
  scheduledDateDraft,
  startTimeDraft,
  durationDraft,
  readonly,
  onScheduleChange,
}: Pick<
  TaskDetailPropertyStripProps,
  "scheduledDateDraft" | "startTimeDraft" | "durationDraft" | "readonly" | "onScheduleChange"
>): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [open, setOpen] = useState(false);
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
            className="h-7 gap-1.5 px-2 text-xs font-normal"
            disabled={readonly}
            size="xs"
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
      <PopoverPopup align="start" className="w-80" viewportClassName="gap-3 p-3">
        <TaskScheduleHeaderRow
          disabled={readonly}
          onClearToAnytime={() => onScheduleChange({ date: "", time: "" })}
          scheduledDate={scheduledDateDraft}
        />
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

function RecurrencePropertyPill({
  taskId,
  recurrenceDraft,
  readonly,
  onRecurrenceSelect,
}: {
  readonly taskId: TaskRecord["id"];
  readonly recurrenceDraft: string;
  readonly readonly: boolean;
  readonly onRecurrenceSelect: (rule: TaskRecurrenceRule | null) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [open, setOpen] = useState(false);
  const presetRule = recurrenceDraft ? findPresetRecurrenceRule(recurrenceDraft) : null;
  let recurrenceSummary = "";
  if (recurrenceDraft) {
    recurrenceSummary = presetRule ? t(getTaskRecurrenceLabelKey(presetRule)) : recurrenceDraft;
  }

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger
        render={
          <Button
            aria-label={t("tasks.recurrenceLabel")}
            className="h-7 gap-1.5 px-2 text-xs font-normal"
            disabled={readonly}
            size="xs"
            type="button"
            variant={recurrenceSummary ? "secondary" : "outline"}
          />
        }
      >
        <RepeatIcon className="size-3.5 text-muted-foreground" />
        <span className="max-w-28 truncate">{recurrenceSummary || t("tasks.recurrenceLabel")}</span>
      </PopoverTrigger>
      <PopoverPopup align="start" className="w-64" viewportClassName="gap-2 p-2.5">
        <TaskRecurrenceSelector
          allowCustom
          disabled={readonly}
          key={`${taskId}:${recurrenceDraft}`}
          onSelectRule={(rule) => {
            onRecurrenceSelect(rule);
            setOpen(false);
          }}
          value={recurrenceDraft}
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
  priorityDraft,
  scheduledDateDraft,
  startTimeDraft,
  durationDraft,
  dueDateDraft,
  recurrenceDraft,
  onSelectStatusId,
  onSelectProjectId,
  onSelectPriority,
  onScheduleChange,
  onDeadlineChange,
  onRecurrenceSelect,
}: TaskDetailPropertyStripProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const timing = analyzeTaskTiming(
    {
      completedAt: isTaskCompleted(task) ? (task.completedAt ?? task.updatedAt) : null,
      canceledAt: task.canceledAt,
      scheduledDate: scheduledDateDraft || null,
      dueDate: dueDateDraft || null,
    },
    todayDate,
  );
  const activeState = workflowStates.find((w) => w.id === statusIdDraft);

  return (
    <div
      className="flex min-w-0 w-full flex-wrap items-center gap-1.5 border-y border-[var(--inkade-divider)] py-2.5"
      data-testid="task-detail-property-strip"
    >
      {workflowStates.length > 0 ? (
        <Select
          disabled={readonly}
          onValueChange={(next) => {
            if (next) onSelectStatusId(asWorkflowStateId(next));
          }}
          value={statusIdDraft}
        >
          <SelectTrigger aria-label={t("tasks.workflowStatusLabel")} className="h-7 w-auto max-w-full gap-1.5 px-2 text-xs" data-testid="task-detail-workflow-select" size="sm">
            {activeState ? (
              <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", getWorkflowStateCategoryStyle(activeState.category).dotClass)} />
            ) : null}
            <SelectValue>{activeState?.name ?? t("tasks.workflowStatusLabel")}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {workflowStates.map((wf) => (
              <SelectItem key={wf.id} value={wf.id}>
                <span className="inline-flex items-center gap-1.5">
                  <span aria-hidden="true" className={cn("size-2 rounded-full", getWorkflowStateCategoryStyle(wf.category).dotClass)} />
                  <span>{wf.name}</span>
                </span>
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}

      <OptionalSelect
        ariaLabel={t("tasks.projectLabel")}
        className="h-7 w-auto min-w-28 max-w-full text-xs"
        disabled={readonly}
        emptyLabel={t("tasks.noProjectOption")}
        onValueChange={(next) => onSelectProjectId(next ? asProjectId(next) : null)}
        options={projects
          .filter((p) => p.archivedAt === null)
          .map((p) => ({
            value: p.id,
            label: (
              <span className="inline-flex min-w-0 max-w-full items-center gap-1">
                <FolderKanbanIcon className="size-3 shrink-0" />
                <span className="min-w-0 truncate">{p.keyPrefix} · {p.name}</span>
              </span>
            ),
          }))}
        placeholder={t("tasks.projectLabel")}
        size="sm"
        testId="task-detail-project-select"
        value={projectIdDraft}
      />

      <PriorityPropertyPill onSelectPriority={onSelectPriority} priorityDraft={priorityDraft} readonly={readonly} />
      <SchedulePropertyPill
        durationDraft={durationDraft}
        onScheduleChange={onScheduleChange}
        readonly={readonly}
        scheduledDateDraft={scheduledDateDraft}
        startTimeDraft={startTimeDraft}
      />
      <DeadlinePropertyPill
        deadlineStatus={timing.deadlineStatus}
        dueDateDraft={dueDateDraft}
        onDeadlineChange={onDeadlineChange}
        readonly={readonly}
      />
      <TaskDeadlineBadge dueDate={dueDateDraft} timing={timing} />
      <RecurrencePropertyPill
        onRecurrenceSelect={onRecurrenceSelect}
        recurrenceDraft={recurrenceDraft}
        readonly={readonly}
        taskId={task.id}
      />
    </div>
  );
}
