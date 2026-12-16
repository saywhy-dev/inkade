import type { UserPreferencesPatch } from "@inkade/core";
import { usePreferencesBidirectionalSync } from "@inkade/sdk/react";
import { useEffect, useMemo, useRef } from "react";
import { AppState } from "react-native";
import { useAppStore } from "../store/app-store.ts";
import { createMobilePreferencesStorageAdapter } from "./preferences-sync-adapter.ts";
import { buildPreferencesSyncPrincipalKey } from "./preferences-sync-logic.ts";
import { useMobileTheme } from "./ThemeProvider.tsx";

export interface UseMobilePreferencesSyncResult {
  readonly isSyncEnabled: boolean;
  readonly isLoading: boolean;
  readonly remoteUpdatedAt: string | null;
  readonly isSyncing: boolean;
  readonly hasPendingPatch: boolean;
  readonly flushPendingPatch: () => Promise<void>;
}

/**
 * Subscribes to `@inkade/sdk/react` `usePreferencesBidirectionalSync` bridging
 * `MobileThemeContext` / `theme-prefs.ts` as its `PreferencesStorageAdapter`.
 * Persists offline theme/accent/skin/font/paper edits across restarts and flushes
 * automatically on `isOnline` reconnect and `AppState` active transitions.
 */
export function useMobilePreferencesSync(): UseMobilePreferencesSyncResult {
  const connection = useAppStore((s) => s.connection);
  const isOnline = useAppStore((s) => s.isOnline);
  const isConnected = connection.status === "connected";
  const isSyncEnabled = isConnected && isOnline;
  const principalKey =
    connection.status === "connected"
      ? buildPreferencesSyncPrincipalKey({
          baseUrl: connection.baseUrl,
          authMode: connection.authMode,
          token: connection.token,
          workspaceId: connection.whoami.workspaceId,
          principalId: connection.whoami.userId ?? connection.whoami.tokenId ?? null,
        })
      : null;

  const {
    pendingPreferencesPatch,
    applyRemoteThemePrefs,
    clearLocallyOverriddenKeys,
    clearPendingPreferencesPatch,
  } = useMobileTheme();

  const pendingPatchRef = useRef<UserPreferencesPatch | null>(pendingPreferencesPatch);
  const lastForwardedPatchRef = useRef<UserPreferencesPatch | null>(null);
  const syncEnabledRef = useRef(isSyncEnabled);

  useEffect(() => {
    pendingPatchRef.current = pendingPreferencesPatch;
  }, [pendingPreferencesPatch]);

  useEffect(() => {
    syncEnabledRef.current = isSyncEnabled;
  }, [isSyncEnabled]);

  const adapter = useMemo(
    () =>
      createMobilePreferencesStorageAdapter({
        principalKey,
        getPendingPatch: () => pendingPatchRef.current,
        applyRemoteThemePrefs,
        clearLocallyOverriddenKeys,
        onHydratedPendingPatch: (hydratedPatch) => {
          lastForwardedPatchRef.current = hydratedPatch;
        },
        onFlushedSnapshot: () => {
          const flushed = lastForwardedPatchRef.current;
          lastForwardedPatchRef.current = null;
          clearPendingPreferencesPatch(flushed);
        },
        onPrincipalReset: () => {
          lastForwardedPatchRef.current = null;
          clearLocallyOverriddenKeys();
          clearPendingPreferencesPatch();
        },
      }),
    [
      applyRemoteThemePrefs,
      clearLocallyOverriddenKeys,
      clearPendingPreferencesPatch,
      principalKey,
    ],
  );

  const {
    isHydrated,
    isSyncing,
    updatedAt,
    pendingPatch,
    updatePreferences,
    flushPendingPatch,
  } = usePreferencesBidirectionalSync({
    adapter,
    enabled: isConnected,
    isOnline,
    debounceMs: 500,
    staleTime: 60_000,
    principalKey,
  });

  const flushRef = useRef(flushPendingPatch);
  useEffect(() => {
    flushRef.current = flushPendingPatch;
  }, [flushPendingPatch]);

  useEffect(() => {
    if (!isHydrated || !pendingPreferencesPatch) return;
    if (pendingPreferencesPatch === lastForwardedPatchRef.current) return;
    lastForwardedPatchRef.current = pendingPreferencesPatch;
    void updatePreferences(pendingPreferencesPatch);
  }, [isHydrated, pendingPreferencesPatch, updatePreferences]);

  useEffect(() => {
    if (isHydrated && isSyncEnabled && (pendingPatch || pendingPatchRef.current)) {
      void flushRef.current();
    }
  }, [isHydrated, isSyncEnabled, pendingPatch]);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active" && syncEnabledRef.current) {
        void flushRef.current();
      }
    });
    return () => sub.remove();
  }, []);

  return {
    isSyncEnabled,
    isLoading: !isHydrated || isSyncing,
    remoteUpdatedAt: updatedAt,
    isSyncing,
    hasPendingPatch: pendingPatch !== null,
    flushPendingPatch: async () => {
      await flushRef.current();
    },
  };
}
