import { useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import { QueryClientContext } from "@tanstack/react-query";
import { createElement, lazy, Suspense, useCallback, useContext, useEffect } from "react";
import type React from "react";
import { useEventListener, useMediaQuery } from "usehooks-ts";
import { syncAppearanceSnapshotToDocument } from "./appearance-dom-sync.ts";
import {
  PREFERS_DARK_QUERY,
  USER_PREFERENCES_STORAGE_KEY,
  type PreferencesStoreHook,
} from "./preferences-types.ts";

const LazyPreferencesServerSyncWorker = lazy(
  () => import("./PreferencesServerSyncWorker.tsx"),
);

/**
 * Creates the root sync bridge component bound to the unified preferences store
 * so AppShell keeps DOM datasets, cross-tab storage, OS color scheme, and server state synced.
 */
export function createPreferencesServerSyncBridge(
  useStore: PreferencesStoreHook,
): React.ComponentType {
  return function PreferencesServerSyncBridge(): React.ReactElement | null {
    const sdkCtx = useOptionalInkadeSdkContext();
    const queryClient = useContext(QueryClientContext);
    const canUseServerSync = Boolean(sdkCtx && queryClient);
    const themePreference = useStore((s) => s.themePreference);
    const systemIsDark = useMediaQuery(PREFERS_DARK_QUERY);

    useEffect(() => {
      syncAppearanceSnapshotToDocument(useStore.getState());
    }, [systemIsDark, themePreference]);

    const handleStorageEvent = useCallback((event: StorageEvent) => {
      if (event.key === null || event.key === USER_PREFERENCES_STORAGE_KEY) {
        void useStore.persist.rehydrate();
      }
    }, []);

    useEventListener("storage", handleStorageEvent);

    if (!canUseServerSync) return null;
    return createElement(
      Suspense,
      { fallback: null },
      createElement(LazyPreferencesServerSyncWorker, { useStore }),
    );
  };
}
