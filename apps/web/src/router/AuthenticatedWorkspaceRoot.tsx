import { useInkadeClient } from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useEffect } from "react";
import { AppShell } from "../components/AppShell.tsx";
import { WebSyncProvider } from "../features/sync/WebSyncProvider.tsx";

export function AuthenticatedWorkspaceRoot(): React.ReactElement {
  const client = useInkadeClient();
  const queryClient = useQueryClient();

  useEffect(() => {
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    // Keep offline sync diagnostics/recovery settings reachable even if a first-visit tab
    // drops offline before the Service Worker claims control on reload.
    void Promise.all([
      import("../pages/SettingsPage.tsx"),
      import("../pages/settings/OfflineSyncSettings.tsx"),
    ]).catch(() => {
      // Best-effort online warm-up; ignore transient network cancellations.
    });
  }, []);

  return (
    <WebSyncProvider client={client} queryClient={queryClient}>
      <AppShell />
    </WebSyncProvider>
  );
}
