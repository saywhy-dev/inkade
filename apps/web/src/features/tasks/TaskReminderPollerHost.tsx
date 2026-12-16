import { useInkadeWhoami } from "@inkade/sdk/react";
import { useSessionConnectivity } from "../../lib/session-connectivity-store.ts";
import { useTaskReminderPoller } from "./useTaskReminderPoller.ts";

export function TaskReminderPollerHost({
  enabled = true,
}: {
  readonly enabled?: boolean | undefined;
}): null {
  const whoamiQuery = useInkadeWhoami({ enabled });
  const connectivity = useSessionConnectivity();
  const active = enabled && Boolean(whoamiQuery.data) && connectivity.phase === "online";
  useTaskReminderPoller(active);
  return null;
}
