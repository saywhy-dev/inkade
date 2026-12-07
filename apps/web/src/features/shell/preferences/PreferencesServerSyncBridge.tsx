import { inkadeQueryKeys } from "@inkade/sdk";
import { inkadeQueries, useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import { QueryClientContext, useQuery } from "@tanstack/react-query";
import { createElement, useCallback, useContext, useEffect } from "react";
import type React from "react";
import { useDebounceCallback, useEventListener, useMediaQuery } from "usehooks-ts";
import type { StoreApi, UseBoundStore } from "zustand";
import {
  syncAppearanceSnapshotToDocument,
} from "./appearance-dom-sync.ts";
import {
  PREFERS_DARK_QUERY,
  USER_PREFERENCES_STORAGE_KEY,
  type InkadePreferencesStoreState,
} from "./preferences-types.ts";

type PreferencesStoreHook = UseBoundStore<StoreApi<InkadePreferencesStoreState>> & {
  readonly persist: {
    readonly rehydrate: () => Promise<void> | void;
  };
};

function createServerSyncWorker(useStore: PreferencesStoreHook): React.ComponentType {
  return function PreferencesServerSyncWorker(): null {
    const sdkCtx = useOptionalInkadeSdkContext();
    const queryClient = useContext(QueryClientContext);
    const updatedAt = useStore((s) => s.updatedAt);
    const pendingServerPatch = useStore((s) => s.pendingServerPatch);
    const applyServerRecord = useStore((s) => s.applyServerRecord);
    const setSyncing = useStore((s) => s.setSyncing);

    const prefsQuery = useQuery({
      ...(sdkCtx
        ? inkadeQueries.preferences(sdkCtx.client)
        : {
            queryKey: inkadeQueryKeys.preferences(),
            queryFn: () => Promise.reject(new Error("Missing SDK context")),
          }),
      enabled: Boolean(sdkCtx),
      staleTime: 60_000,
      retry: false,
    });

    useEffect(() => {
      setSyncing(prefsQuery.isFetching);
    }, [prefsQuery.isFetching, setSyncing]);

    useEffect(() => {
      const serverRecord = prefsQuery.data;
      if (!serverRecord?.updatedAt) return;
      if (useStore.getState().pendingServerPatch) return;

      const serverMs = Date.parse(serverRecord.updatedAt);
      const localMs = updatedAt ? Date.parse(updatedAt) : Number.NaN;
      if (!Number.isFinite(serverMs)) return;

      if (!Number.isFinite(localMs) || serverMs > localMs) {
        applyServerRecord(serverRecord);
      }
    }, [applyServerRecord, prefsQuery.data, updatedAt]);

    const flushPendingPatch = useCallback(async () => {
      const patch = useStore.getState().pendingServerPatch;
      if (!patch || !sdkCtx) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;

      try {
        setSyncing(true);
        const saved = await sdkCtx.client.preferences.update(patch);
        // Only clear once persisted on the server and only if no newer local edits superseded `patch`.
        if (useStore.getState().pendingServerPatch === patch) {
          useStore.getState().clearPendingServerPatch();
        }
        queryClient?.setQueryData(inkadeQueryKeys.preferences(), saved);
        if (!useStore.getState().pendingServerPatch && saved.updatedAt) {
          applyServerRecord(saved);
        }
      } catch {
        // Keep `pendingServerPatch` queued so it flushes automatically once back online.
      } finally {
        setSyncing(false);
      }
    }, [applyServerRecord, queryClient, sdkCtx, setSyncing]);

    const triggerFlushPendingPatch = useCallback(() => {
      void flushPendingPatch();
    }, [flushPendingPatch]);

    const debouncedFlush = useDebounceCallback(triggerFlushPendingPatch, 500);

    useEffect(() => {
      if (!pendingServerPatch || !sdkCtx) return;
      debouncedFlush();
    }, [debouncedFlush, pendingServerPatch, sdkCtx]);

    const handlePageHide = useCallback(() => {
      if (useStore.getState().pendingServerPatch && sdkCtx) {
        debouncedFlush.cancel();
        void flushPendingPatch();
      }
    }, [debouncedFlush, flushPendingPatch, sdkCtx]);

    useEventListener("pagehide", handlePageHide);
    useEventListener("online", triggerFlushPendingPatch);

    return null;
  };
}

/**
 * Creates the root sync bridge component bound to the unified preferences store
 * so AppShell keeps DOM datasets, cross-tab storage, OS color scheme, and server state synced.
 */
export function createPreferencesServerSyncBridge(
  useStore: PreferencesStoreHook,
): React.ComponentType {
  const SyncWorker = createServerSyncWorker(useStore);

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

    return canUseServerSync ? createElement(SyncWorker) : null;
  };
}
