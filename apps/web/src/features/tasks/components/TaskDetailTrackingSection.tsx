import type { FocusSessionMode, TaskRecord, TaskReminderChannel } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useCreateTaskReminderMutation,
  useDeleteTaskReminderMutation,
  useInkadeFocusSessions,
  useInkadeTaskReminders,
  useStartFocusSessionMutation,
  useStopFocusSessionMutation,
} from "@inkade/sdk/react";
import {
  Badge,
  Button,
  DatePicker,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  TimePicker,
} from "@inkade/ui";
import { BellRingIcon, ClockIcon, PlayIcon, StopIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { formatTimestamp, getTodayDailyDate } from "../../shell/dates.ts";
import { inkadeNotifier } from "../../shell/notifier.ts";

const FOCUS_MODE_LABEL_KEYS: Readonly<Record<FocusSessionMode, "tasks.focusModePomodoro" | "tasks.focusModeDeepWork" | "tasks.focusModeStopwatch">> = {
  pomodoro: "tasks.focusModePomodoro",
  deep_work: "tasks.focusModeDeepWork",
  stopwatch: "tasks.focusModeStopwatch",
};

function formatElapsedMmSs(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function TaskFocusTimerSubSection({ task, readonly }: { readonly task: TaskRecord; readonly readonly: boolean }): React.ReactElement {
  const { t } = useInkadeTranslation();
  const focusQuery = useInkadeFocusSessions(task.id);
  const [focusMode, setFocusMode] = useState<FocusSessionMode>("pomodoro");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const startFocus = useStartFocusSessionMutation({ onSuccess: () => inkadeNotifier.success(t("tasks.focusStartedToast")), onError: (err) => inkadeNotifier.error(t("tasks.focusActionFailed"), err) });
  const stopFocus = useStopFocusSessionMutation({ onSuccess: () => inkadeNotifier.success(t("tasks.focusStoppedToast")), onError: (err) => inkadeNotifier.error(t("tasks.focusActionFailed"), err) });
  const sessions = useMemo(() => focusQuery.data ?? [], [focusQuery.data]);
  const activeSession = useMemo(() => sessions.find((s) => s.endedAt === null) ?? null, [sessions]);

  useEffect(() => {
    if (!activeSession) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [activeSession]);

  const activeElapsedSeconds = activeSession ? Math.max(0, Math.floor((nowMs - Date.parse(activeSession.startedAt)) / 1000)) : 0;

  return (
    <div className="flex flex-col gap-2" data-testid="task-focus-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
          <ClockIcon className="size-3.5 text-primary" />
          <span>{t("tasks.focusTimerTitle")}</span>
          {sessions.length > 0 ? <Badge className="font-mono" size="sm" variant="secondary">{t("tasks.focusSessionsCount", { count: sessions.length })}</Badge> : null}
        </span>
        {activeSession ? (
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs font-semibold text-primary tabular-nums" data-testid="task-focus-elapsed">{formatElapsedMmSs(activeElapsedSeconds)}</span>
            {!readonly ? (
              <Button data-testid="task-focus-stop-btn" loading={stopFocus.isPending} onClick={() => stopFocus.mutate({ sessionId: activeSession.id, taskId: task.id, input: { actualSeconds: activeElapsedSeconds, completed: true } })} size="xs" type="button" variant="destructive">
                <StopIcon className="size-3" />
                <span>{t("tasks.focusStopBtn")}</span>
              </Button>
            ) : null}
          </div>
        ) : !readonly ? (
          <div className="flex items-center gap-1.5">
            <Select onValueChange={(v) => v && setFocusMode(v)} value={focusMode}>
              <SelectTrigger className="h-7 w-auto text-xs" size="sm"><SelectValue>{t(FOCUS_MODE_LABEL_KEYS[focusMode])}</SelectValue></SelectTrigger>
              <SelectPopup>
                <SelectItem value="pomodoro">{t("tasks.focusModePomodoro")}</SelectItem>
                <SelectItem value="deep_work">{t("tasks.focusModeDeepWork")}</SelectItem>
                <SelectItem value="stopwatch">{t("tasks.focusModeStopwatch")}</SelectItem>
              </SelectPopup>
            </Select>
            <Button data-testid="task-focus-start-btn" loading={startFocus.isPending} onClick={() => startFocus.mutate({ taskId: task.id, mode: focusMode, plannedMinutes: focusMode === "pomodoro" ? 25 : focusMode === "deep_work" ? 50 : null })} size="xs" type="button" variant="secondary">
              <PlayIcon className="size-3" />
              <span>{t("tasks.focusStartBtn")}</span>
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function TaskRemindersSubSection({ task, readonly }: { readonly task: TaskRecord; readonly readonly: boolean }): React.ReactElement {
  const { t } = useInkadeTranslation();
  const remindersQuery = useInkadeTaskReminders(task.id);
  const [remDate, setRemDate] = useState(getTodayDailyDate);
  const [remTime, setRemTime] = useState("09:00");
  const [remChannel, setRemChannel] = useState<TaskReminderChannel>("in_app");
  const createReminder = useCreateTaskReminderMutation({ onSuccess: () => inkadeNotifier.success(t("tasks.reminderAddedToast")), onError: (err) => inkadeNotifier.error(t("tasks.reminderFailedToast"), err) });
  const deleteReminder = useDeleteTaskReminderMutation({ onSuccess: () => inkadeNotifier.success(t("tasks.reminderDeletedToast")), onError: (err) => inkadeNotifier.error(t("tasks.reminderFailedToast"), err) });
  const reminders = remindersQuery.data ?? [];

  return (
    <div className="flex flex-col gap-2" data-testid="task-reminders-section">
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
        <BellRingIcon className="size-3.5 text-amber-500" />
        <span>{t("tasks.remindersTitle")}</span>
      </span>
      {reminders.length > 0 ? (
        <div className="flex flex-col gap-1">
          {reminders.map((rem) => (
            <div className="flex items-center justify-between gap-2 rounded-md border border-border/50 bg-muted/20 px-2.5 py-1 text-xs" data-testid={`task-reminder-${rem.id}`} key={rem.id}>
              <div className="flex items-center gap-2">
                <span className="font-mono tabular-nums text-foreground">{formatTimestamp(rem.fireAt, { variant: "local-short" })}</span>
                <Badge size="sm" variant="outline">{rem.channel === "push" ? t("tasks.reminderChannelPush") : t("tasks.reminderChannelInApp")}</Badge>
              </div>
              {!readonly ? (
                <Button aria-label={t("common.delete")} onClick={() => deleteReminder.mutate({ reminderId: rem.id, taskId: task.id })} size="icon-xs" type="button" variant="ghost">
                  <TrashIcon className="size-3 text-muted-foreground hover:text-destructive" />
                </Button>
              ) : null}
            </div>
          ))}
        </div>
      ) : (
        <p className="text-[11px] text-muted-foreground">{t("tasks.remindersEmpty")}</p>
      )}
      {!readonly ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <DatePicker ariaLabel={t("tasks.remindersTitle")} className="w-32" onChange={setRemDate} size="xs" value={remDate} />
          <TimePicker ariaLabel={t("tasks.startTimeLabel")} className="w-24" onChange={setRemTime} size="xs" value={remTime} />
          <Select onValueChange={(v) => v && setRemChannel(v)} value={remChannel}>
            <SelectTrigger className="h-7 w-24 text-xs" size="sm"><SelectValue>{remChannel === "push" ? t("tasks.reminderChannelPush") : t("tasks.reminderChannelInApp")}</SelectValue></SelectTrigger>
            <SelectPopup>
              <SelectItem value="in_app">{t("tasks.reminderChannelInApp")}</SelectItem>
              <SelectItem value="push">{t("tasks.reminderChannelPush")}</SelectItem>
            </SelectPopup>
          </Select>
          <Button data-testid="task-reminder-add-btn" loading={createReminder.isPending} onClick={() => remDate && createReminder.mutate({ taskId: task.id, input: { taskId: task.id, fireAt: new Date(`${remDate}T${remTime || "09:00"}:00`).toISOString(), channel: remChannel } })} size="xs" type="button" variant="outline">
            {t("tasks.reminderAddBtn")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export interface TaskDetailTrackingSectionProps {
  readonly task: TaskRecord;
  readonly readonly: boolean;
}

export function TaskDetailTrackingSection({ task, readonly }: TaskDetailTrackingSectionProps): React.ReactElement {
  return (
    <div className="flex flex-col gap-3 border-t border-border/60 pt-3">
      <TaskFocusTimerSubSection readonly={readonly} task={task} />
      <TaskRemindersSubSection readonly={readonly} task={task} />
    </div>
  );
}
