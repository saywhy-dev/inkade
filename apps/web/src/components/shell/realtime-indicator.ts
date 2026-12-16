import type { ShellTranslateFn } from "../../features/shell/document-kind-ui-registry.ts";

export interface RealtimeIndicatorPresentation {
  readonly statusText: string;
  readonly dotClass: string;
  readonly pulse: boolean;
}

const REALTIME_DOT_CLASSES: Readonly<Record<string, { readonly dotClass: string; readonly pulse: boolean }>> = {
  connected: { dotClass: "bg-success", pulse: false },
  reconnecting: { dotClass: "bg-warning animate-pulse", pulse: true },
  fatal: { dotClass: "bg-destructive", pulse: false },
};

const DEFAULT_DOT_STATE = { dotClass: "bg-muted-foreground/50", pulse: false } as const;

/**
 * Unified realtime status presenter shared by TopHeaderBar, WorkspaceSidebar, and
 * MobileViewSwitcherDrawer so dot color, pulse motion attribute, and label stay in sync.
 */
export function resolveRealtimeIndicator(
  realtimeState: string,
  reconnectAttempt: number,
  t: ShellTranslateFn,
): RealtimeIndicatorPresentation {
  let statusText: string;
  if (realtimeState === "connected") {
    statusText = t("nav.realtimeConnected");
  } else if (realtimeState === "reconnecting") {
    statusText = t("nav.realtimeReconnecting", { attempt: reconnectAttempt });
  } else if (realtimeState === "fatal") {
    statusText = t("nav.realtimeFatal");
  } else {
    statusText = t("nav.realtimeConnecting");
  }

  const visual = REALTIME_DOT_CLASSES[realtimeState] ?? DEFAULT_DOT_STATE;
  return {
    statusText,
    dotClass: visual.dotClass,
    pulse: visual.pulse,
  };
}
