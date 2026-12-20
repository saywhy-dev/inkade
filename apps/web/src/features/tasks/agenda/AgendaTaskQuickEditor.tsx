import {
  formatScheduledStartMin,
  isTaskCompleted,
  TASK_PRIORITIES,
  type TaskPriority,
  type TaskRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useStartFocusSessionMutation } from "@inkade/sdk/react";
import { Button, Checkbox, Input, SegmentedControl, SegmentedControlItem, StatusDot } from "@inkade/ui";
import { ArrowUpRightIcon, ClockIcon, CopyIcon, PlayIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useState } from "react";
import { formatTaskDurationLabel } from "../../shared/formatters.ts";
import {
  AGENDA_CONFIG,
  clampAgendaDurationMin,
  getTaskPriorityLabelKey,
  getTaskPriorityStyle,
} from "../../shared/task-presenters.ts";
import { inkadeNotifier } from "../../shell/notifier.ts";
import { isImeReactKeyEvent } from "../../../lib/shortcuts.ts";
import {
  AGENDA_DURATION_STEPS,
  resolveAgendaDurationStepPatch,
} from "./agenda-schedule-patch.ts";
import type { TaskSchedulePatch } from "../schedule-presets.ts";

export interface AgendaTaskQuickEditorProps {
  readonly task: TaskRecord;
  readonly readonly: boolean;
  readonly onToggleComplete: (task: TaskRecord, nextCompleted: boolean) => void;
  readonly onUpdateSchedule: (task: TaskRecord, patch: TaskSchedulePatch) => void | Promise<void>;
  readonly onUpdateTitle: (task: TaskRecord, title: string) => void | Promise<void>;
  readonly onUnschedule: (task: TaskRecord) => void;
  readonly onDuplicate: (task: TaskRecord) => void;
  readonly onOpenDetail: (task: TaskRecord) => void;
}

const PRIORITY_CHOICES: readonly (TaskPriority | null)[] = ["p1", "p2", "p3", "p4", null];

function formatTaskTimeLabel(task: TaskRecord, t: ReturnType<typeof useInkadeTranslation>["t"]): string {
  if (task.scheduledStartMin === null || task.scheduledStartMin === undefined) {
    return t("tasks.agendaEventAllDay");
  }
  const start = formatScheduledStartMin(task.scheduledStartMin);
  const durationMin = clampAgendaDurationMin(task.durationMin ?? AGENDA_CONFIG.defaultDurationMin);
  const end = formatScheduledStartMin(Math.min(24 * 60 - 1, task.scheduledStartMin + durationMin));
  return `${start} – ${end} · ${formatTaskDurationLabel(durationMin, t)}`;
}

export function AgendaTaskQuickEditor({
  task,
  readonly,
  onToggleComplete,
  onUpdateSchedule,
  onUpdateTitle,
  onUnschedule,
  onDuplicate,
  onOpenDetail,
}: AgendaTaskQuickEditorProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [title, setTitle] = useState(task.title);
  const startFocus = useStartFocusSessionMutation({
    onSuccess: () => inkadeNotifier.success(t("tasks.focusStartedToast")),
    onError: (error) => inkadeNotifier.error(t("tasks.focusActionFailed"), error),
  });
  const completed = isTaskCompleted(task);
  const durationMin = clampAgendaDurationMin(task.durationMin ?? AGENDA_CONFIG.defaultDurationMin);

  useEffect(() => {
    setTitle(task.title);
  }, [task.id, task.title]);

  const commitTitle = (): void => {
    const next = title.trim();
    if (!next || next === task.title) {
      setTitle(task.title);
      return;
    }
    void Promise.resolve(onUpdateTitle(task, next)).catch(() => setTitle(task.title));
  };

  return (
    <div className="flex min-h-0 flex-col gap-2 overflow-y-auto p-2.5">
      <div className="flex items-start gap-1.5">
        <span className="mt-0.5 flex shrink-0 items-center" data-agenda-popover-checkbox="">
          <Checkbox
            aria-label={t("tasks.toggleTaskAria", { title: task.title })}
            checked={completed}
            disabled={readonly}
            onCheckedChange={(next) => onToggleComplete(task, next === true)}
          />
        </span>
        <Input
          aria-label={t("tasks.agendaEventTitleAria")}
          className="min-w-0 flex-1"
          data-testid="agenda-popover-title"
          disabled={readonly}
          onBlur={commitTitle}
          onChange={(event) => setTitle(event.target.value)}
          onKeyDown={(event) => {
            if (isImeReactKeyEvent(event)) return;
            if (event.key === "Enter") {
              event.preventDefault();
              commitTitle();
              event.currentTarget.blur();
            }
          }}
          size="sm"
          value={title}
        />
      </div>
      <p className="flex items-center gap-1.5 font-mono text-[11px] tabular-nums text-muted-foreground">
        <ClockIcon className="size-3" />
        {formatTaskTimeLabel(task, t)}
      </p>
      <div className="flex flex-col gap-1">
        <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          {t("tasks.agendaEventDurationLabel")}
        </span>
        <SegmentedControl className="grid w-full grid-cols-5" size="sm">
          {AGENDA_DURATION_STEPS.map((step) => (
            <SegmentedControlItem
              className="min-w-0 justify-center px-1 text-[11px] tabular-nums"
              data-agenda-duration-step={step}
              disabled={readonly}
              key={step}
              onClick={() => void Promise.resolve(onUpdateSchedule(task, resolveAgendaDurationStepPatch(step)))}
              pressed={durationMin === step}
            >
              {formatTaskDurationLabel(step, t)}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          {t("tasks.agendaEventPriorityLabel")}
        </span>
        <SegmentedControl className="grid w-full grid-cols-5" size="sm">
          {PRIORITY_CHOICES.map((priority) => {
            const choice = priority ?? "none";
            const priorityStyle = choice !== TASK_PRIORITIES.byKey.None ? getTaskPriorityStyle(choice) : null;
            return (
              <SegmentedControlItem
                className="min-w-0 justify-center gap-1 px-1 text-[11px]"
                data-agenda-priority-option={choice}
                disabled={readonly}
                key={choice}
                onClick={() => void Promise.resolve(onUpdateSchedule(task, { priority: choice }))}
                pressed={task.priority === choice}
              >
                {priorityStyle ? (
                  <StatusDot aria-hidden="true" className={priorityStyle.dotClass} size="xs" />
                ) : null}
                <span>{t(getTaskPriorityLabelKey(choice, true))}</span>
              </SegmentedControlItem>
            );
          })}
        </SegmentedControl>
      </div>
      {!readonly ? (
        <div className="flex flex-wrap gap-1.5">
          <Button
            disabled={startFocus.isPending}
            onClick={() =>
              startFocus.mutate({ taskId: task.id, mode: "pomodoro", plannedMinutes: 25 })
            }
            size="xs"
            type="button"
            variant="secondary"
          >
            <PlayIcon className="size-3" />
            {t("tasks.agendaStartPomodoro")}
          </Button>
          <Button
            disabled={startFocus.isPending}
            onClick={() =>
              startFocus.mutate({ taskId: task.id, mode: "deep_work", plannedMinutes: 50 })
            }
            size="xs"
            type="button"
            variant="outline"
          >
            <PlayIcon className="size-3" />
            {t("tasks.agendaStartDeepWork")}
          </Button>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-1 border-t border-border/70 pt-2">
        {!readonly ? (
          <>
            <Button
              className="text-muted-foreground hover:text-foreground"
              onClick={() => onUnschedule(task)}
              size="xs"
              type="button"
              variant="ghost"
            >
              {t("tasks.agendaUnscheduleAction")}
            </Button>
            <Button
              className="text-muted-foreground hover:text-foreground"
              onClick={() => onDuplicate(task)}
              size="xs"
              type="button"
              variant="ghost"
            >
              <CopyIcon className="size-3" />
              {t("tasks.agendaDuplicateAction")}
            </Button>
          </>
        ) : null}
        <Button
          className="ml-auto"
          onClick={() => onOpenDetail(task)}
          size="xs"
          type="button"
          variant="secondary"
        >
          {t("tasks.agendaOpenDetailsAction")}
          <ArrowUpRightIcon className="size-3" />
        </Button>
      </div>
    </div>
  );
}
