import { useInkadePreferences } from "@inkade/sdk/react";
import { useEffect, useRef } from "react";
import { useAppStore } from "../store/app-store.ts";
import { computeRemoteThemePrefPatch } from "./preferences-sync-logic.ts";
import { useMobileTheme } from "./ThemeProvider.tsx";

export interface UseMobilePreferencesSyncResult {
  readonly isSyncEnabled: boolean;
  readonly isLoading: boolean;
  readonly remoteUpdatedAt: string | null;
}

/**
 * Safely subscribes to `@inkade/sdk/react` `useInkadePreferences()` when connected & online,
 * syncing appearance and typography preferences (`surfaceTheme`, `accentPreset`, `uiSkinId`,
 * `readerFont`, `readerFontSize`, `readerPaper`, `typesetPreset`, `motionProfile`) without
 * clobbering local overrides during offline cold start.
 */
export function useMobilePreferencesSync(): UseMobilePreferencesSyncResult {
  const connectionStatus = useAppStore((s) => s.connection.status);
  const isOnline = useAppStore((s) => s.isOnline);
  const isConnected = connectionStatus === "connected";
  const isSyncEnabled = isConnected && isOnline;

  const { prefs, applyRemoteThemePrefs, getLocallyOverriddenKeys } = useMobileTheme();
  const lastAppliedUpdatedAtRef = useRef<string | null>(null);

  const query = useInkadePreferences({
    enabled: isSyncEnabled,
    staleTime: 60_000,
  });

  useEffect(() => {
    if (!isConnected) {
      lastAppliedUpdatedAtRef.current = null;
      return;
    }
    const result = computeRemoteThemePrefPatch({
      isConnected,
      isOnline,
      remoteRecord: query.data,
      currentPrefs: prefs,
      lastAppliedUpdatedAt: lastAppliedUpdatedAtRef.current,
      locallyOverriddenKeys: getLocallyOverriddenKeys(),
    });
    lastAppliedUpdatedAtRef.current = result.nextAppliedUpdatedAt;
    if (result.shouldApply) {
      applyRemoteThemePrefs(result.patch);
    }
  }, [
    applyRemoteThemePrefs,
    getLocallyOverriddenKeys,
    isConnected,
    isOnline,
    prefs,
    query.data,
  ]);

  return {
    isSyncEnabled,
    isLoading: query.isLoading,
    remoteUpdatedAt: query.data?.updatedAt ?? null,
  };
}
