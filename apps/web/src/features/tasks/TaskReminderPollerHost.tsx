import { useInkadeWhoami } from "@inkade/client-runtime";
import { useSessionConnectivity } from "../../lib/session-connectivity-store.ts";
import { useTaskReminderPoller } from "./useTaskReminderPoller.ts";
import { AUDIT_PRINCIPAL_KINDS } from "@inkade/core";

export function TaskReminderPollerHost({
  enabled = true,
}: {
  readonly enabled?: boolean | undefined;
}): null {
  const whoamiQuery = useInkadeWhoami({ enabled });
  const connectivity = useSessionConnectivity();
  // `/api/v1/task-reminders/claim-due` is strictly user-session-only on the server;
  // token principals must not poll it or trigger repeated 403 error toasts.
  const active =
    enabled &&
    whoamiQuery.data?.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User &&
    connectivity.phase === "online";
  useTaskReminderPoller(active);
  return null;
}
