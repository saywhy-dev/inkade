import {
  FOCUS_SESSION_MODES,
  formatScheduledStartMin,
  isTaskCompleted,
  slotForScheduledStartMin,
  todayLocalDateString,
  type TaskRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useStartFocusSessionMutation } from "@inkade/client-runtime";
import {
  Button,
  Checkbox,
  DatePicker,
  Input,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import { ArrowRightIcon, ArrowUpRightIcon, CopyIcon, PlayIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useState } from "react";
import { formatTaskDurationLabel } from "../../shared/formatters.ts";
import { AGENDA_CONFIG, clampAgendaDurationMin } from "../../shared/task-presenters.ts";
import { inkadeNotifier } from "../../shell/notifier.ts";
import { TaskPriorityPicker } from "../../shell/pickers/TaskPriorityPicker.tsx";
import { isImeReactKeyEvent } from "../../../lib/shortcuts.ts";
import {
  AGENDA_DURATION_STEPS,
  isAgendaTaskAllDay,
  resolveAgendaDurationStepPatch,
} from "./agenda-schedule-patch.ts";
import type { TaskSchedulePatch } from "../schedule-presets.ts";

const DEFAULT_TIMED_START_MIN = 9 * 60;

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

function formatTaskSchedulePillLabel(
  task: TaskRecord,
  allDay: boolean,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  if (allDay) {
    if (task.scheduledDate && task.scheduledEndDate && task.scheduledEndDate > task.scheduledDate) {
      return `${task.scheduledDate} – ${task.scheduledEndDate} · ${t("tasks.agendaEventAllDay")}`;
    }
    return t("tasks.agendaEventAllDay");
  }
  const startMin = task.scheduledStartMin ?? DEFAULT_TIMED_START_MIN;
  const start = formatScheduledStartMin(startMin);
  const durationMin = clampAgendaDurationMin(task.durationMin ?? AGENDA_CONFIG.defaultDurationMin);
  const end = formatScheduledStartMin(Math.min(24 * 60 - 1, startMin + durationMin));
  return `${start} – ${end} · ${formatTaskDurationLabel(durationMin, t)}`;
}

function AgendaAllDayDateRangeRow({
  startDate,
  endDate,
  readonly,
  onStartDateChange,
  onEndDateChange,
}: {
  readonly startDate: string;
  readonly endDate: string;
  readonly readonly: boolean;
  readonly onStartDateChange: (nextStart: string) => void;
  readonly onEndDateChange: (nextEnd: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex items-center gap-1.5" data-testid="agenda-popover-allday-dates">
      <span className="shrink-0 text-[11px] font-medium text-muted-foreground">
        {t("entities.agendaDateRangeLabel")}
      </span>
      <DatePicker
        align="start"
        ariaLabel={t("entities.agendaStartDateLabel")}
        className="min-w-0 flex-1"
        disabled={readonly}
        onChange={onStartDateChange}
        placeholder={t("entities.agendaStartDateLabel")}
        size="xs"
        testId="agenda-popover-start-date"
        value={startDate}
      />
      <ArrowRightIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
      <DatePicker
        align="end"
        ariaLabel={t("entities.agendaEndDateLabel")}
        className="min-w-0 flex-1"
        clearable
        disabled={readonly}
        onChange={onEndDateChange}
        placeholder={t("entities.agendaEndDatePlaceholder")}
        size="xs"
        testId="agenda-popover-end-date"
        value={endDate}
      />
    </div>
  );
}

function AgendaQuickEditorFooter({
  task,
  readonly,
  onUnschedule,
  onDuplicate,
  onOpenDetail,
}: {
  readonly task: TaskRecord;
  readonly readonly: boolean;
  readonly onUnschedule: (task: TaskRecord) => void;
  readonly onDuplicate: (task: TaskRecord) => void;
  readonly onOpenDetail: (task: TaskRecord) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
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
  );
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
  const isAllDay = isAgendaTaskAllDay(task);
  const durationMin = clampAgendaDurationMin(task.durationMin ?? AGENDA_CONFIG.defaultDurationMin);
  const activeEndDate =
    task.scheduledDate && task.scheduledEndDate && task.scheduledEndDate > task.scheduledDate
      ? task.scheduledEndDate
      : "";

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

  const handleToggleAllDayMode = (): void => {
    const baseDate = task.scheduledDate ?? todayLocalDateString();
    if (isAllDay) {
      void Promise.resolve(
        onUpdateSchedule(task, {
          scheduledDate: baseDate,
          scheduledEndDate: null,
          scheduledStartMin: DEFAULT_TIMED_START_MIN,
          scheduledSlot: slotForScheduledStartMin(DEFAULT_TIMED_START_MIN),
          durationMin: clampAgendaDurationMin(task.durationMin ?? AGENDA_CONFIG.defaultDurationMin),
        }),
      );
      return;
    }
    void Promise.resolve(
      onUpdateSchedule(task, {
        scheduledDate: baseDate,
        scheduledEndDate: null,
        scheduledStartMin: null,
        scheduledSlot: null,
      }),
    );
  };

  const handleStartDateChange = (nextStart: string): void => {
    if (!nextStart) return;
    const nextEnd =
      task.scheduledEndDate && task.scheduledEndDate > nextStart ? task.scheduledEndDate : null;
    void Promise.resolve(
      onUpdateSchedule(task, {
        scheduledDate: nextStart,
        scheduledEndDate: nextEnd,
        scheduledStartMin: null,
        scheduledSlot: null,
      }),
    );
  };

  const handleEndDateChange = (nextEnd: string): void => {
    const anchorStart = task.scheduledDate ?? nextEnd;
    if (!anchorStart) return;
    const resolvedEnd = nextEnd && nextEnd > anchorStart ? nextEnd : null;
    void Promise.resolve(
      onUpdateSchedule(task, {
        scheduledDate: anchorStart,
        scheduledEndDate: resolvedEnd,
        scheduledStartMin: null,
        scheduledSlot: null,
      }),
    );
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
      <div className="flex items-center gap-1.5">
        <span
          className="inline-flex min-w-0 flex-1 items-center truncate rounded-md bg-muted/60 px-2 py-0.5 font-mono text-[11px] tabular-nums text-muted-foreground"
          data-testid="agenda-popover-schedule-pill"
        >
          {formatTaskSchedulePillLabel(task, isAllDay, t)}
        </span>
        {!readonly ? (
          <Button
            className="shrink-0"
            data-testid="agenda-popover-all-day-toggle"
            onClick={handleToggleAllDayMode}
            size="xs"
            type="button"
            variant={isAllDay ? "outline" : "ghost"}
          >
            {isAllDay ? t("entities.agendaSwitchToTimed") : t("tasks.agendaEventAllDay")}
          </Button>
        ) : null}
      </div>
      {isAllDay ? (
        <AgendaAllDayDateRangeRow
          endDate={activeEndDate}
          onEndDateChange={handleEndDateChange}
          onStartDateChange={handleStartDateChange}
          readonly={readonly}
          startDate={task.scheduledDate ?? ""}
        />
      ) : (
        <SegmentedControl
          aria-label={t("tasks.agendaEventDurationLabel")}
          className="grid w-full grid-cols-5"
          size="sm"
        >
          {AGENDA_DURATION_STEPS.map((step) => (
            <SegmentedControlItem
              className="min-w-0 justify-center px-1 text-[11px] tabular-nums"
              data-agenda-duration-step={step}
              disabled={readonly}
              key={step}
              onClick={() =>
                void Promise.resolve(onUpdateSchedule(task, resolveAgendaDurationStepPatch(step)))
              }
              pressed={durationMin === step}
            >
              {formatTaskDurationLabel(step, t)}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      )}
      <TaskPriorityPicker
        ariaLabel={t("tasks.agendaEventPriorityLabel")}
        className="grid w-full grid-cols-5"
        disabled={readonly}
        mode="segmented"
        onChange={(priority) => void Promise.resolve(onUpdateSchedule(task, { priority }))}
        value={task.priority}
      />
      {!readonly ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            disabled={startFocus.isPending}
            onClick={() =>
              startFocus.mutate({
                taskId: task.id,
                mode: FOCUS_SESSION_MODES.byKey.Pomodoro,
                plannedMinutes: 25,
              })
            }
            size="xs"
            type="button"
            variant="outline"
          >
            <PlayIcon className="size-3" />
            {t("tasks.agendaStartPomodoro")}
          </Button>
          <Button
            disabled={startFocus.isPending}
            onClick={() =>
              startFocus.mutate({
                taskId: task.id,
                mode: FOCUS_SESSION_MODES.byKey.DeepWork,
                plannedMinutes: 50,
              })
            }
            size="xs"
            type="button"
            variant="ghost"
          >
            <PlayIcon className="size-3" />
            {t("tasks.agendaStartDeepWork")}
          </Button>
        </div>
      ) : null}
      <AgendaQuickEditorFooter
        onDuplicate={onDuplicate}
        onOpenDetail={onOpenDetail}
        onUnschedule={onUnschedule}
        readonly={readonly}
        task={task}
      />
    </div>
  );
}
