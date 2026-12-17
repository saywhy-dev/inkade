import { useInkadeClient } from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useEffect } from "react";
import { AppShell } from "../components/AppShell.tsx";
import { WebSyncProvider } from "../features/sync/WebSyncProvider.tsx";

const IDLE_SYNC_SETTINGS_WARM_DELAY_MS = 300;

export function AuthenticatedWorkspaceRoot(): React.ReactElement {
  const client = useInkadeClient();
  const queryClient = useQueryClient();

  useEffect(() => {
    if (typeof window === "undefined") return;
    let cancelled = false;
    let idleId: number | null = null;
    const winWithIdle = window as Window & {
      requestIdleCallback?: (fn: () => void, opts?: { readonly timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const warmSyncDiagnosticsChunks = (): void => {
      if (cancelled || (typeof navigator !== "undefined" && navigator.onLine === false)) return;
      // Deferred post-paint idle warm-up keeps `/settings?section=sync` diagnostics & M6 escape
      // hatch reachable if a first-visit tab drops offline before SW control, without blocking boot
      // or bloating `prewarm-manifest.json`.
      void Promise.all([
        import("../pages/SettingsPage.tsx"),
        import("../pages/settings/SyncAndMirrorSettings.tsx"),
      ]).catch(() => {
        // intentional-fallback: best-effort idle warm-up ignores transient offline cancellations.
      });
    };
    const timer = setTimeout(() => {
      if (cancelled) return;
      if (typeof winWithIdle.requestIdleCallback === "function") {
        idleId = winWithIdle.requestIdleCallback(warmSyncDiagnosticsChunks, { timeout: 2_000 });
      } else {
        warmSyncDiagnosticsChunks();
      }
    }, IDLE_SYNC_SETTINGS_WARM_DELAY_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (idleId !== null) {
        winWithIdle.cancelIdleCallback?.(idleId);
      }
    };
  }, []);

  return (
    <WebSyncProvider client={client} queryClient={queryClient}>
      <AppShell />
    </WebSyncProvider>
  );
}
