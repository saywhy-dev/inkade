import { Redirect } from "expo-router";
import type React from "react";
import { useAppStore } from "../store/app-store.ts";
import { resolveMobileGateRedirect } from "./mobile-session-mode.ts";

/**
 * Guards a standalone (non-tab) screen against unconfigured/expired sessions.
 *
 * - `local_only` and `protocol_blocked` stay inside the app so offline notes and
 *   protocol escape exports remain reachable without redirecting to `/connect`.
 * - `auth_expired` redirects to `/connect?mode=reauth` preserving remote storage.
 * - `booting` / `connecting` are transient and keep rendering as before.
 */
export function useRequireMobileConnection(): React.ReactElement | null {
  const connectionStatus = useAppStore((state) => state.connection.status);
  const sessionMode = useAppStore((state) => state.sessionMode);
  const sessionExpired = useAppStore((state) => state.sessionExpired);

  const redirect = resolveMobileGateRedirect({
    connectionStatus,
    sessionMode,
    sessionExpired,
  });
  if (redirect) {
    return <Redirect href={redirect} />;
  }
  return null;
}
