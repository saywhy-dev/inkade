import {
  analyzeTaskTiming,
  type TaskPriority,
  type TaskRecurrenceRule,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
  DatePicker,
  Popover,
  PopoverPopup,
  PopoverTrigger,
} from "@inkade/ui";
import { CalendarIcon, FlagIcon, RepeatIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { formatTaskDurationLabel } from "../../shared/formatters.ts";
import {
  getTaskPriorityLabelKey,
  getTaskPriorityStyle,
  getTaskRecurrenceLabelKey,
} from "../../shared/task-presenters.ts";
import { findPresetRecurrenceRule } from "../task-filters.ts";
import { TaskPriorityButtonsList, TaskRecurrenceSelector } from "./TaskAttributeFields.tsx";
import { TaskDeadlineBadge } from "./TaskMetaBadges.tsx";
import {
  TaskDateAndTimePickers,
  TaskDurationButtonsGrid,
  TaskScheduleHeaderRow,
} from "./TaskScheduleFields.tsx";

export interface TaskDetailPropertyStripProps {
  readonly item: WorkspaceTaskItem;
  readonly todayDate: string;
  readonly readonly: boolean;
  readonly priorityDraft: TaskPriority;
  readonly scheduledDateDraft: string;
  readonly startTimeDraft: string;
  readonly durationDraft: number | null;
  readonly dueDateDraft: string;
  readonly recurrenceDraft: string;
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
  nodeId,
  recurrenceDraft,
  readonly,
  onRecurrenceSelect,
}: {
  readonly nodeId: WorkspaceTaskItem["node"]["id"];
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
          key={`${nodeId}:${recurrenceDraft}`}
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
  item,
  todayDate,
  readonly,
  priorityDraft,
  scheduledDateDraft,
  startTimeDraft,
  durationDraft,
  dueDateDraft,
  recurrenceDraft,
  onSelectPriority,
  onScheduleChange,
  onDeadlineChange,
  onRecurrenceSelect,
}: TaskDetailPropertyStripProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const timing = analyzeTaskTiming(
    { checked: item.node.checked, scheduledDate: scheduledDateDraft || null, dueDate: dueDateDraft || null },
    todayDate,
  );

  return (
    <div
      className="flex flex-wrap items-center gap-1.5 border-y border-[var(--inkade-divider)] py-2.5"
      data-testid="task-detail-property-strip"
    >
      <PriorityPropertyPill onSelectPriority={onSelectPriority} priorityDraft={priorityDraft} readonly={readonly} />
      <SchedulePropertyPill
        durationDraft={durationDraft}
        onScheduleChange={onScheduleChange}
        readonly={readonly}
        scheduledDateDraft={scheduledDateDraft}
        startTimeDraft={startTimeDraft}
      />
      <DatePicker
        ariaLabel={t("tasks.deadlineSectionTitle")}
        className="w-auto"
        disabled={readonly}
        onChange={onDeadlineChange}
        placeholder={t("tasks.deadlineSectionTitle")}
        size="xs"
        value={dueDateDraft}
      />
      <TaskDeadlineBadge dueDate={dueDateDraft} timing={timing} />
      <RecurrencePropertyPill
        nodeId={item.node.id}
        onRecurrenceSelect={onRecurrenceSelect}
        readonly={readonly}
        recurrenceDraft={recurrenceDraft}
      />
    </div>
  );
}
