import { useInkadePreferences } from "@inkade/sdk/react";
import { useEffect, useRef } from "react";
import { useAppStore } from "../store/app-store.ts";
import {
  buildPreferencesSyncPrincipalKey,
  computeRemoteThemePrefPatch,
  shouldResetLocalPrefOverrides,
} from "./preferences-sync-logic.ts";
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

  const { prefs, applyRemoteThemePrefs, getLocallyOverriddenKeys, clearLocallyOverriddenKeys } =
    useMobileTheme();
  const lastAppliedUpdatedAtRef = useRef<string | null>(null);
  const lastPrincipalKeyRef = useRef<string | null>(principalKey);

  const query = useInkadePreferences({
    enabled: isSyncEnabled,
    staleTime: 60_000,
  });

  useEffect(() => {
    const prevPrincipalKey = lastPrincipalKeyRef.current;
    const principalChanged = prevPrincipalKey !== principalKey;
    if (principalChanged) {
      lastPrincipalKeyRef.current = principalKey;
      lastAppliedUpdatedAtRef.current = null;
      clearLocallyOverriddenKeys();
    }

    if (!isConnected) {
      lastAppliedUpdatedAtRef.current = null;
      return;
    }

    const prevAppliedUpdatedAt = lastAppliedUpdatedAtRef.current;
    const result = computeRemoteThemePrefPatch({
      isConnected,
      isOnline,
      remoteRecord: query.data,
      currentPrefs: prefs,
      lastAppliedUpdatedAt: prevAppliedUpdatedAt,
      locallyOverriddenKeys: getLocallyOverriddenKeys(),
    });
    lastAppliedUpdatedAtRef.current = result.nextAppliedUpdatedAt;
    if (result.shouldApply) {
      applyRemoteThemePrefs(result.patch);
    }
    if (
      shouldResetLocalPrefOverrides({
        prevPrincipalKey,
        nextPrincipalKey: principalKey,
        prevAppliedUpdatedAt,
        nextAppliedUpdatedAt: result.nextAppliedUpdatedAt,
      })
    ) {
      clearLocallyOverriddenKeys();
    }
  }, [
    applyRemoteThemePrefs,
    clearLocallyOverriddenKeys,
    getLocallyOverriddenKeys,
    isConnected,
    isOnline,
    prefs,
    principalKey,
    query.data,
  ]);

  return {
    isSyncEnabled,
    isLoading: query.isLoading,
    remoteUpdatedAt: query.data?.updatedAt ?? null,
  };
}
