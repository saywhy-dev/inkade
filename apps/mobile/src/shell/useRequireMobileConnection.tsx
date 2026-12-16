import { Redirect } from "expo-router";
import type React from "react";
import { useAppStore } from "../store/app-store.ts";

/**
 * Guards a standalone (non-tab) screen that needs a live backend connection.
 *
 * Matches the tab layout and capture modal: once the store settles on `unconfigured` or `error`
 * the screen redirects to `/connect` instead of rendering a perpetual loading or failure state.
 * `booting` / `connecting` are transient, so they keep rendering the screen as before.
 */
export function useRequireMobileConnection(): React.ReactElement | null {
  const connectionStatus = useAppStore((state) => state.connection.status);

  if (connectionStatus === "unconfigured" || connectionStatus === "error") {
    return <Redirect href="/connect" />;
  }
  return null;
}
