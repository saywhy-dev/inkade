import {
  isTaskCompleted,
  TASK_PRIORITIES,
  type TaskId,
  type TaskRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Card, Checkbox, cn, ScrollArea, SegmentedControl, SegmentedControlItem, StatusDot } from "@inkade/ui";
import { InboxIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { formatTaskDurationLabel } from "../../shared/formatters.ts";
import {
  AGENDA_CONFIG,
  getTaskPriorityLabelKey,
  getTaskPriorityStyle,
  resolveTaskDisplayTitle,
} from "../../shared/task-presenters.ts";
import { TaskComposer } from "../composer/TaskComposer.tsx";
import type { TaskSchedulePatch } from "../schedule-presets.ts";
import { TaskSchedulePopover } from "../TaskSchedulePopover.tsx";
import {
  filterAgendaBacklogTasks,
  resolveAgendaCapacity,
  type AgendaBacklogFilter,
  type AgendaCapacity,
} from "./agenda-planning-derivations.ts";

const BUCKET_LABEL_KEYS = {
  all: "tasks.agendaFilterAll",
  overdue: "tasks.agendaFilterOverdue",
  unscheduled: "tasks.agendaFilterUnscheduled",
} as const;

const BUCKETS: readonly AgendaBacklogFilter[] = ["all", "overdue", "unscheduled"];

function formatPlannedHours(minutes: number): string {
  const value = minutes / 60;
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function AgendaCapacityMeter({
  plannedMin,
  workHoursStart,
  workHoursEnd,
}: {
  readonly plannedMin: number;
  readonly workHoursStart: string;
  readonly workHoursEnd: string;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const capacity: AgendaCapacity = useMemo(
    () => resolveAgendaCapacity({ plannedMin, workHoursStart, workHoursEnd }),
    [plannedMin, workHoursEnd, workHoursStart],
  );
  return (
    <div className="flex shrink-0 flex-col gap-1 px-2.5 pt-2" data-testid="agenda-capacity-meter">
      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="truncate">{t("tasks.agendaCapacityLabelTitle")}</span>
        <span className="shrink-0 tabular-nums text-foreground">
          {t("tasks.agendaCapacityLabel", {
            planned: formatPlannedHours(capacity.plannedMin),
            capacity: formatPlannedHours(capacity.capacityMin),
          })}
        </span>
      </div>
      <div
        aria-hidden="true"
        className="h-1.5 overflow-hidden rounded-full bg-muted-foreground/20 ring-1 ring-inset ring-border/70"
        data-overloaded={capacity.overloaded ? "true" : "false"}
      >
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-[var(--duration-normal)]",
            capacity.overloaded ? "bg-warning" : "bg-primary",
          )}
          data-agenda-capacity-bar=""
          style={{ width: `${Math.round(capacity.ratio * 100)}%` }}
        />
      </div>
      {capacity.overloaded ? (
        <p className="text-[11px] text-warning-text" data-agenda-capacity-overload="">
          {t("tasks.agendaCapacityOverload")}
        </p>
      ) : null}
    </div>
  );
}

function BacklogTaskRow({
  task,
  readonly,
  schedulePending,
  todayDate,
  onToggleComplete,
  onUpdateSchedule,
  onOpenDetail,
}: {
  readonly task: TaskRecord;
  readonly readonly: boolean;
  readonly schedulePending: boolean;
  readonly todayDate: string;
  readonly onToggleComplete: (task: TaskRecord, nextCompleted: boolean) => void;
  readonly onUpdateSchedule: (task: TaskRecord, patch: TaskSchedulePatch) => void | Promise<void>;
  readonly onOpenDetail?: ((task: TaskRecord) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const displayTitle = resolveTaskDisplayTitle({ title: task.title }, t("common.untitled"));
  const priorityStyle = task.priority !== TASK_PRIORITIES.byKey.None ? getTaskPriorityStyle(task.priority) : null;
  const durationMin = task.durationMin ?? AGENDA_CONFIG.defaultDurationMin;

  return (
    <Card
      className={cn(
        "group shrink-0 flex-row items-start gap-1.5 px-2 py-1.5 text-xs transition-colors duration-[var(--duration-micro)] hover:border-border",
        !readonly && "cursor-grab active:cursor-grabbing",
      )}
      data-fc-duration-min={String(durationMin)}
      data-fc-task-id={task.id}
      data-fc-title={displayTitle}
    >
      <span className="mt-0.5 flex shrink-0 items-center">
        <Checkbox
          aria-label={t("tasks.toggleTaskAria", { title: displayTitle })}
          checked={isTaskCompleted(task)}
          className="size-3.5"
          disabled={readonly}
          onCheckedChange={(next) => onToggleComplete(task, next === true)}
        />
      </span>
      <div className="min-w-0 flex-1">
        <button
          className="line-clamp-2 w-full cursor-pointer text-left text-[11px] font-medium text-foreground hover:text-primary"
          onClick={() => onOpenDetail?.(task)}
          type="button"
        >
          {task.taskKey ? (
            <span className="mr-1 font-mono text-[11px] text-muted-foreground">{task.taskKey}</span>
          ) : null}
          {displayTitle}
        </button>
        <div className="mt-0.5 flex flex-wrap items-center gap-1">
          {priorityStyle ? (
            <Badge
              className={priorityStyle.pillClass}
              data-agenda-backlog-priority="true"
              size="sm"
              variant="secondary"
            >
              <StatusDot className={priorityStyle.dotClass} size="xs" />
              {t(getTaskPriorityLabelKey(task.priority, true))}
            </Badge>
          ) : null}
          <Badge
            className="tabular-nums"
            data-agenda-backlog-duration="true"
            size="sm"
            variant="secondary"
          >
            {formatTaskDurationLabel(durationMin, t)}
          </Badge>
        </div>
      </div>
      {!readonly ? (
        <div className="shrink-0 opacity-75 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
          <TaskSchedulePopover
            compact
            onUpdate={(patch) => onUpdateSchedule(task, patch)}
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
        </div>
      ) : null}
    </Card>
  );
}

export interface AgendaBacklogSectionProps {
  readonly tasks: readonly TaskRecord[];
  readonly todayDate: string;
  readonly readonly: boolean;
  readonly plannedMin: number;
  readonly workHoursStart: string;
  readonly workHoursEnd: string;
  readonly schedulePendingTaskId?: TaskId | null | undefined;
  readonly onToggleComplete: (task: TaskRecord, nextCompleted: boolean) => void;
  readonly onUpdateSchedule: (task: TaskRecord, patch: TaskSchedulePatch) => void | Promise<void>;
  readonly onOpenDetail?: ((task: TaskRecord) => void) | undefined;
  readonly onQuickAdd?:
    | ((draft: {
        readonly rawText: string;
        readonly dismissedTokenIds: readonly string[];
        readonly contextDefaults?: { readonly scheduledDate: null; readonly scheduledSlot: null };
      }) => void)
    | undefined;
}

/**
 * Unscheduled + overdue pool with the Sunsama-style daily capacity meter, bucket switching
 * and the inline composer. Rows carry `data-fc-task-id` so FullCalendar's `Draggable`
 * can lift them onto any grid slot.
 */
export function AgendaBacklogSection({
  tasks,
  todayDate,
  readonly,
  plannedMin,
  workHoursStart,
  workHoursEnd,
  schedulePendingTaskId,
  onToggleComplete,
  onUpdateSchedule,
  onOpenDetail,
  onQuickAdd,
}: AgendaBacklogSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [bucket, setBucket] = useState<AgendaBacklogFilter>("all");
  const visibleTasks = useMemo(
    () => filterAgendaBacklogTasks(tasks, bucket, todayDate),
    [bucket, tasks, todayDate],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <AgendaCapacityMeter
        plannedMin={plannedMin}
        workHoursEnd={workHoursEnd}
        workHoursStart={workHoursStart}
      />
      <div className="shrink-0 px-2.5 pt-2">
        <SegmentedControl className="w-full" size="sm">
          {BUCKETS.map((item) => (
            <SegmentedControlItem
              className="flex-1 justify-center"
              data-agenda-backlog-bucket={item}
              key={item}
              onClick={() => setBucket(item)}
              pressed={bucket === item}
            >
              {t(BUCKET_LABEL_KEYS[item])}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>
      <ScrollArea
        className="min-h-[120px] flex-1"
        contentClassName="flex flex-col gap-1.5 px-2.5 pt-2 pb-1 [&>*]:shrink-0"
        data-testid="agenda-backlog-list"
        lockAxis="x"
        scrollbarGutter="auto"
      >
        {visibleTasks.length === 0 ? (
          <p className="py-6 text-center text-[11px] text-muted-foreground">
            {t("tasks.agendaAnytimeEmpty")}
          </p>
        ) : (
          visibleTasks.map((task) => (
            <BacklogTaskRow
              key={task.id}
              onOpenDetail={onOpenDetail}
              onToggleComplete={onToggleComplete}
              onUpdateSchedule={onUpdateSchedule}
              readonly={readonly}
              schedulePending={schedulePendingTaskId === task.id}
              task={task}
              todayDate={todayDate}
            />
          ))
        )}
      </ScrollArea>
      {!readonly && onQuickAdd ? (
        <div className="shrink-0 border-t border-[var(--inkade-divider)] px-2.5 py-2">
          <TaskComposer
            contextDefaults={{ scheduledDate: null, scheduledSlot: null }}
            onSubmit={(payload) =>
              onQuickAdd({
                rawText: payload.rawText,
                dismissedTokenIds: payload.dismissedTokenIds,
                contextDefaults: { scheduledDate: null, scheduledSlot: null },
              })
            }
            placeholder={t("tasks.agendaQuickAddPlaceholder")}
            referenceDate={todayDate}
            showDatePill={false}
            size="xs"
            submitLabel={t("tasks.quickAddSubmit")}
            variant="inline"
          />
        </div>
      ) : null}
      <div className="flex shrink-0 items-center gap-1 border-t border-[var(--inkade-divider)] px-2.5 py-1 text-[11px] text-muted-foreground">
        <InboxIcon className="size-3" />
        {t("tasks.agendaDropHint")}
      </div>
    </div>
  );
}
