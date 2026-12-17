import { formatInkadeDeepLink, type TaskId } from "@inkade/core";
import { isInkadeApiError, type ClaimedDueReminder } from "@inkade/sdk";
import { detectTauriRuntime, dispatchDesktopNotification } from "@inkade/desktop";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeClient } from "@inkade/sdk/react";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef } from "react";
import { inkadeNotifier } from "../shell/notifier.ts";

const POLL_INTERVAL_MS = 30_000;
const CLAIM_BROADCAST_CHANNEL = "inkade:task-reminder-claims";
const TASK_FOCUS_REQUEST_EVENT = "inkade:task-focus-request";

let pendingTaskFocusId: TaskId | null = null;

/** Routes a reminder toast click into the Tasks view, even when that view mounts afterwards. */
function requestTaskFocus(taskId: TaskId): void {
  pendingTaskFocusId = taskId;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<TaskId>(TASK_FOCUS_REQUEST_EVENT, { detail: taskId }));
  }
}

function consumePendingTaskFocus(): TaskId | null {
  const taskId = pendingTaskFocusId;
  pendingTaskFocusId = null;
  return taskId;
}

export function useTaskFocusRequest(onFocus: (taskId: TaskId) => void): void {
  useEffect(() => {
    const handleFocusRequest = (event: Event): void => {
      const taskId = (event as CustomEvent<TaskId>).detail;
      if (taskId) onFocus(taskId);
    };
    window.addEventListener(TASK_FOCUS_REQUEST_EVENT, handleFocusRequest);
    const pending = consumePendingTaskFocus();
    if (pending) onFocus(pending);
    return () => window.removeEventListener(TASK_FOCUS_REQUEST_EVENT, handleFocusRequest);
  }, [onFocus]);
}

function markBroadcastIds(
  seen: Set<string>,
  message: unknown,
): void {
  if (!message || typeof message !== "object") return;
  const ids = (message as { readonly ids?: unknown }).ids;
  if (!Array.isArray(ids)) return;
  for (const id of ids) {
    if (typeof id === "string") seen.add(id);
  }
}

async function deliverReminder(
  reminder: ClaimedDueReminder,
  translate: ReturnType<typeof useInkadeTranslation>["t"],
  navigate: ReturnType<typeof useNavigate>,
): Promise<void> {
  const title = translate("wave1Ui.reminderDueTitle");
  const taskId = reminder.taskId as TaskId;
  const deepLink = formatInkadeDeepLink({ kind: "task", taskId });

  const runtime = detectTauriRuntime();
  if (runtime) {
    try {
      await dispatchDesktopNotification(
        { title, body: reminder.taskTitle, deepLink },
        runtime,
      );
    } catch (err) {
      inkadeNotifier.error(title, err);
    }
  } else if (
    typeof globalThis.Notification !== "undefined" &&
    globalThis.Notification.permission === "granted"
  ) {
    try {
      new globalThis.Notification(title, { body: reminder.taskTitle });
    } catch (err) {
      inkadeNotifier.error(title, err);
    }
  }

  inkadeNotifier.withAction({
    actionLabel: translate("wave1Ui.reminderOpenTaskAction"),
    description: reminder.taskTitle,
    onAction: () => {
      requestTaskFocus(taskId);
      void navigate({ to: "/tasks" });
    },
    title,
    type: "info",
  });
}

export function useTaskReminderPoller(enabled: boolean): void {
  const client = useInkadeClient();
  const navigate = useNavigate();
  const { t } = useInkadeTranslation();
  const seenIdsRef = useRef<Set<string>>(new Set());
  const channelRef = useRef<BroadcastChannel | null>(null);
  const inFlightRef = useRef(false);
  const authDeniedRef = useRef(false);

  useEffect(() => {
    authDeniedRef.current = false;
  }, [enabled]);

  useEffect(() => {
    if (!enabled || typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(CLAIM_BROADCAST_CHANNEL);
    channel.onmessage = (event: MessageEvent<unknown>) => {
      markBroadcastIds(seenIdsRef.current, event.data);
    };
    channelRef.current = channel;
    return () => {
      channel.close();
      channelRef.current = null;
    };
  }, [enabled]);

  const poll = useCallback(async (): Promise<void> => {
    if (!enabled || inFlightRef.current || authDeniedRef.current) return;
    inFlightRef.current = true;
    try {
      const result = await client.tasks.claimDueReminders();
      const fresh = result.reminders.filter((reminder) => !seenIdsRef.current.has(reminder.id));
      if (fresh.length === 0) return;
      for (const reminder of fresh) seenIdsRef.current.add(reminder.id);
      channelRef.current?.postMessage({ ids: fresh.map((reminder) => reminder.id) });
      for (const reminder of fresh) {
        await deliverReminder(reminder, t, navigate);
      }
    } catch (err) {
      if (isInkadeApiError(err) && (err.status === 401 || err.status === 403)) {
        authDeniedRef.current = true;
        return;
      }
      inkadeNotifier.error(t("common.unknownError"), err);
    } finally {
      inFlightRef.current = false;
    }
  }, [client, enabled, navigate, t]);

  useEffect(() => {
    if (!enabled) return;
    void poll();
    const intervalId = window.setInterval(() => void poll(), POLL_INTERVAL_MS);
    const handleFocus = (): void => void poll();
    const handleVisibility = (): void => {
      if (document.visibilityState === "visible") void poll();
    };
    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [enabled, poll]);
}
