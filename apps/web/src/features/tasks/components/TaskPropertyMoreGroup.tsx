import {
  asProjectMilestoneId,
  TASK_PRIORITIES,
  type ProjectId,
  type ProjectMilestoneId,
  type TaskPriority,
  type TaskRecord,
  type TaskRecurrenceRule,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeProjectMilestones } from "@inkade/sdk/react";
import {
  Button,
  cn,
  OptionalSelect,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  StatusDot,
} from "@inkade/ui";
import { ChevronDownIcon, FlagIcon, RepeatIcon, SlidersHorizontalIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import {
  getTaskPriorityLabelKey,
  getTaskPriorityStyle,
  getTaskRecurrenceLabelKey,
} from "../../shared/task-presenters.ts";
import { findPresetRecurrenceRule } from "../task-filters.ts";
import { TaskPriorityButtonsList, TaskRecurrenceSelector } from "./TaskAttributeFields.tsx";

export function PriorityPropertyPill({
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
            variant={priorityDraft !== TASK_PRIORITIES.byKey.None ? "secondary" : "outline"}
          />
        }
      >
        {priorityDraft === TASK_PRIORITIES.byKey.None ? (
          <FlagIcon className="size-3.5 text-muted-foreground" />
        ) : (
          <StatusDot className={priorityStyle.dotClass} size="sm" />
        )}
        <span>
          {priorityDraft === TASK_PRIORITIES.byKey.None
            ? t("tasks.priorityLabel")
            : t(getTaskPriorityLabelKey(priorityDraft, true))}
        </span>
      </PopoverTrigger>
      <PopoverPopup align="start" className="flex w-40 flex-col gap-0.5 p-1.5" density="flush">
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

export function RecurrencePropertyPill({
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
      <PopoverPopup align="start" className="flex w-64 flex-col gap-2 p-2.5" density="flush">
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

export function TaskPropertyMoreGroup({
  milestoneIdDraft,
  projectIdDraft,
  recurrenceDraft,
  readonly,
  taskId,
  showAdvancedToggle = true,
  onRecurrenceSelect,
  onSelectMilestone,
}: {
  readonly milestoneIdDraft: ProjectMilestoneId | null;
  readonly projectIdDraft: ProjectId | null;
  readonly recurrenceDraft: string;
  readonly readonly: boolean;
  readonly taskId: TaskRecord["id"];
  readonly showAdvancedToggle?: boolean | undefined;
  readonly onRecurrenceSelect: (rule: TaskRecurrenceRule | null) => void;
  readonly onSelectMilestone: (milestoneId: ProjectMilestoneId | null) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const [open, setOpen] = useState(false);
  const milestonesQuery = useInkadeProjectMilestones(projectIdDraft ?? undefined);
  const milestones = milestonesQuery.data ?? [];
  const advancedCount = (recurrenceDraft ? 0 : 1) + (!milestoneIdDraft && projectIdDraft ? 1 : 0);

  if (!milestoneIdDraft && (!showAdvancedToggle || advancedCount === 0)) {
    return null;
  }

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      {milestoneIdDraft ? (
        <MilestonePropertyPill
          milestoneIdDraft={milestoneIdDraft}
          milestones={milestones}
          onSelectMilestone={onSelectMilestone}
          readonly={readonly}
        />
      ) : null}
      {showAdvancedToggle && advancedCount > 0 ? (
        <>
          <Button
            aria-expanded={open}
            aria-label={t("tasks.morePropertiesLabel")}
            className="h-7 gap-1 px-2 text-xs font-normal"
            data-testid="task-detail-more-properties"
            onClick={() => setOpen((prev) => !prev)}
            size="xs"
            type="button"
            variant="outline"
          >
            <SlidersHorizontalIcon className="size-3.5 text-muted-foreground" />
            <span className="font-mono text-[11px] tabular-nums">+{advancedCount}</span>
            <ChevronDownIcon className={cn("size-3 transition-transform", open && "rotate-180")} />
          </Button>
          <div className={cn("flex min-w-0 flex-wrap items-center gap-1.5", open ? undefined : "hidden")} data-testid="task-detail-more-properties-body">
            {!recurrenceDraft ? (
              <RecurrencePropertyPill
                onRecurrenceSelect={onRecurrenceSelect}
                recurrenceDraft={recurrenceDraft}
                readonly={readonly}
                taskId={taskId}
              />
            ) : null}
            {!milestoneIdDraft && projectIdDraft ? (
              <MilestonePropertyPill
                milestoneIdDraft={milestoneIdDraft}
                milestones={milestones}
                onSelectMilestone={onSelectMilestone}
                readonly={readonly}
              />
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}

function MilestonePropertyPill({
  milestoneIdDraft,
  milestones,
  readonly,
  onSelectMilestone,
}: {
  readonly milestoneIdDraft: ProjectMilestoneId | null;
  readonly milestones: readonly { readonly id: ProjectMilestoneId; readonly name: string }[];
  readonly readonly: boolean;
  readonly onSelectMilestone: (milestoneId: ProjectMilestoneId | null) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const selected = milestones.find((milestone) => milestone.id === milestoneIdDraft);
  return (
    <OptionalSelect
      ariaLabel={t("tasks.milestoneLabel")}
      className="h-7 w-auto min-w-32 max-w-full text-xs"
      disabled={readonly || milestones.length === 0}
      emptyLabel={t("tasks.noMilestoneOption")}
      onValueChange={(next) => onSelectMilestone(next ? asProjectMilestoneId(next) : null)}
      options={milestones.map((milestone) => ({ value: milestone.id, label: milestone.name }))}
      placeholder={t("tasks.milestoneLabel")}
      size="sm"
      testId="task-detail-milestone-select"
      value={selected?.id ?? null}
    />
  );
}

export function TaskMilestoneSelectorField({
  milestoneIdDraft,
  projectIdDraft,
  readonly,
  onSelectMilestone,
}: {
  readonly milestoneIdDraft: ProjectMilestoneId | null;
  readonly projectIdDraft: ProjectId | null;
  readonly readonly: boolean;
  readonly onSelectMilestone: (milestoneId: ProjectMilestoneId | null) => void;
}): React.ReactElement | null {
  const milestonesQuery = useInkadeProjectMilestones(projectIdDraft ?? undefined);
  const milestones = milestonesQuery.data ?? [];
  if (!projectIdDraft && !milestoneIdDraft) return null;
  return (
    <MilestonePropertyPill
      milestoneIdDraft={milestoneIdDraft}
      milestones={milestones}
      onSelectMilestone={onSelectMilestone}
      readonly={readonly}
    />
  );
}
