import type { FocusSessionMode, TaskRecord, TaskReminderId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useCreateTaskReminderMutation,
  useDeleteTaskReminderMutation,
  useInkadeFocusSessions,
  useInkadeTaskReminders,
  useStartFocusSessionMutation,
  useStopFocusSessionMutation,
} from "@inkade/client-runtime";
import {
  Badge,
  Button,
  ConfirmActionDialog,
  DatePicker,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  TimePicker,
} from "@inkade/ui";
import { BellRingIcon, ChevronDownIcon, ClockIcon, PlayIcon, StopIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { formatTimestamp, getTodayDailyDate } from "../../shell/dates.ts";
import { inkadeNotifier } from "../../shell/notifier.ts";
import { FOCUS_SESSION_MODES, TASK_REMINDER_CHANNELS } from "@inkade/core";

const FOCUS_MODE_LABEL_KEYS: Readonly<Record<FocusSessionMode, "tasks.focusModePomodoro" | "tasks.focusModeDeepWork" | "tasks.focusModeStopwatch">> = {
  pomodoro: "tasks.focusModePomodoro",
  deep_work: "tasks.focusModeDeepWork",
  stopwatch: "tasks.focusModeStopwatch",
};

const REMINDER_CHANNEL_LABEL_KEYS = {
  in_app: "tasks.reminderChannelInApp",
  push: "tasks.reminderChannelPush",
} as const;

type PermissionLabelKey =
  | "wave1Ui.reminderBrowserPermissionGranted"
  | "wave1Ui.reminderBrowserPermissionDenied"
  | "wave1Ui.reminderBrowserPermissionDefault"
  | "wave1Ui.reminderBrowserPermissionUnsupported";

function resolvePermissionLabelKey(permission: NotificationPermission | "unsupported"): PermissionLabelKey {
  switch (permission) {
    case "granted":
      return "wave1Ui.reminderBrowserPermissionGranted";
    case "denied":
      return "wave1Ui.reminderBrowserPermissionDenied";
    case "default":
      return "wave1Ui.reminderBrowserPermissionDefault";
    case "unsupported":
      return "wave1Ui.reminderBrowserPermissionUnsupported";
  }
}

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
          {sessions.length > 0 ? <Badge className="tabular-nums" size="sm" variant="secondary">{t("tasks.focusSessionsCount", { count: sessions.length })}</Badge> : null}
        </span>
        {activeSession ? (
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-primary tabular-nums" data-testid="task-focus-elapsed">{formatElapsedMmSs(activeElapsedSeconds)}</span>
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
              <SelectTrigger className="w-auto text-xs" size="xs"><SelectValue>{t(FOCUS_MODE_LABEL_KEYS[focusMode])}</SelectValue></SelectTrigger>
              <SelectPopup>
                <SelectItem value="pomodoro">{t("tasks.focusModePomodoro")}</SelectItem>
                <SelectItem value="deep_work">{t("tasks.focusModeDeepWork")}</SelectItem>
                <SelectItem value="stopwatch">{t("tasks.focusModeStopwatch")}</SelectItem>
              </SelectPopup>
            </Select>
            <Button data-testid="task-focus-start-btn" loading={startFocus.isPending} onClick={() => startFocus.mutate({ taskId: task.id, mode: focusMode, plannedMinutes: focusMode === FOCUS_SESSION_MODES.byKey.Pomodoro ? 25 : focusMode === FOCUS_SESSION_MODES.byKey.DeepWork ? 50 : null })} size="xs" type="button" variant="secondary">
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
  const [pendingDeleteReminderId, setPendingDeleteReminderId] = useState<TaskReminderId | null>(null);
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">(() =>
    typeof Notification === "undefined" ? "unsupported" : Notification.permission,
  );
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
                <span className="tabular-nums text-foreground">{formatTimestamp(rem.fireAt, { variant: "local-short" })}</span>
                <Badge size="sm" variant="outline">{t(REMINDER_CHANNEL_LABEL_KEYS[rem.channel])}</Badge>
              </div>
              {!readonly ? (
                <Button aria-label={t("common.delete")} disabled={deleteReminder.isPending} onClick={() => setPendingDeleteReminderId(rem.id)} size="icon-xs" type="button" variant="ghost">
                  <TrashIcon className="size-3 text-muted-foreground hover:text-destructive-text" />
                </Button>
              ) : null}
            </div>
          ))}
        </div>
      ) : (
        <p className="text-[11px] text-muted-foreground">{t("tasks.remindersEmpty")}</p>
      )}
      <p className="text-[11px] text-muted-foreground">
        {t("wave1Ui.reminderAutoHint")}
      </p>
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
        <span>{t("wave1Ui.reminderBrowserPermissionLabel")}</span>
        <span>{t(resolvePermissionLabelKey(permission))}</span>
        {permission === "default" && typeof Notification !== "undefined" ? (
          <Button
            onClick={() => {
              void Notification.requestPermission()
                .then((next) => setPermission(next))
                .catch((err: unknown) => inkadeNotifier.error(t("common.unknownError"), err));
            }}
            size="xs"
            type="button"
            variant="outline"
          >
            {t("wave1Ui.reminderBrowserPermissionEnable")}
          </Button>
        ) : null}
      </div>
      {!readonly ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <DatePicker ariaLabel={t("tasks.remindersTitle")} className="w-auto min-w-36" onChange={setRemDate} size="xs" value={remDate} />
          <TimePicker ariaLabel={t("tasks.startTimeLabel")} className="w-auto min-w-24" onChange={setRemTime} size="xs" value={remTime} />
          <Button data-testid="task-reminder-add-btn" loading={createReminder.isPending} onClick={() => remDate && createReminder.mutate({ taskId: task.id, input: { taskId: task.id, fireAt: new Date(`${remDate}T${remTime || "09:00"}:00`).toISOString(), channel: TASK_REMINDER_CHANNELS.byKey.InApp } })} size="xs" type="button" variant="outline">
            {t("tasks.reminderAddBtn")}
          </Button>
        </div>
      ) : null}
      <ConfirmActionDialog
        confirmLabel={t("common.delete")}
        description={t("tasks.reminderDeleteConfirmDesc")}
        destructive
        onConfirm={() => {
          if (!pendingDeleteReminderId || deleteReminder.isPending) return;
          const reminderId = pendingDeleteReminderId;
          void deleteReminder
            .mutateAsync({ reminderId, taskId: task.id })
            .then(() => setPendingDeleteReminderId(null))
            .catch(() => undefined);
        }}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !deleteReminder.isPending) setPendingDeleteReminderId(null);
        }}
        open={pendingDeleteReminderId !== null}
        pending={deleteReminder.isPending}
        testId="task-reminder-delete-confirm"
        title={t("tasks.reminderDeleteConfirmTitle")}
      />
    </div>
  );
}

export interface TaskDetailTrackingSectionProps {
  readonly task: TaskRecord;
  readonly readonly: boolean;
}

/** Compact focus-timer chip for the property strip; expands the full timer + reminder panel. */
export function TaskTrackingChip({ task, readonly }: TaskDetailTrackingSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [expanded, setExpanded] = useState(false);
  return (
    <section className="flex flex-col gap-2 border-t border-border/60 pt-3" data-testid="task-tracking-chip">
      <Button
        aria-expanded={expanded}
        aria-label={t("tasks.focusTimerTitle")}
        className="w-full justify-between gap-1.5"
        data-testid="task-focus-chip"
        onClick={() => setExpanded((prev) => !prev)}
        size="xs"
        type="button"
        variant="ghost"
      >
        <span className="inline-flex items-center gap-1.5">
          <ClockIcon className="size-3.5 text-muted-foreground" />
          <span>{t("tasks.focusTimerTitle")}</span>
        </span>
        <ChevronDownIcon className={expanded ? "size-3.5 rotate-180 transition-transform" : "size-3.5 transition-transform"} />
      </Button>
      {expanded ? (
        <div className="flex flex-col gap-3" data-testid="task-tracking-panel">
          <TaskFocusTimerSubSection readonly={readonly} task={task} />
          <TaskRemindersSubSection readonly={readonly} task={task} />
        </div>
      ) : null}
    </section>
  );
}

