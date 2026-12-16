import type { UserPreferencesPatch } from "@inkade/core";
import {
  useOptionalSyncEngine,
  usePreferencesBidirectionalSync,
  type PreferencesLocalSnapshot,
  type PreferencesStorageAdapter,
} from "@inkade/sdk/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useEventListener } from "usehooks-ts";
import type { PreferencesStoreHook } from "./preferences-types.ts";

interface PreferencesServerSyncWorkerProps {
  readonly useStore: PreferencesStoreHook;
}

export default function PreferencesServerSyncWorker({
  useStore,
}: PreferencesServerSyncWorkerProps): null {
  const syncCtx = useOptionalSyncEngine();
  const pendingServerPatch = useStore((s) => s.pendingServerPatch);
  const setSyncing = useStore((s) => s.setSyncing);
  const lastForwardedPatchRef = useRef<UserPreferencesPatch | null>(null);

  const [browserOnline, setBrowserOnline] = useState(
    () => typeof navigator === "undefined" || navigator.onLine !== false,
  );
  const isOnline = browserOnline && (syncCtx?.syncState?.online ?? true);

  const adapter = useMemo<PreferencesStorageAdapter>(
    () => ({
      readLocal: (): PreferencesLocalSnapshot => {
        const current = useStore.getState();
        lastForwardedPatchRef.current = current.pendingServerPatch;
        return {
          preferences: current.preferences,
          updatedAt: current.updatedAt,
          pendingPatch: current.pendingServerPatch,
        };
      },
      writeLocal: (snapshot: PreferencesLocalSnapshot): void => {
        if (snapshot.pendingPatch !== null) return;
        const current = useStore.getState();
        if (
          lastForwardedPatchRef.current !== null &&
          current.pendingServerPatch === lastForwardedPatchRef.current
        ) {
          lastForwardedPatchRef.current = null;
          current.clearPendingServerPatch();
        }
        const latest = useStore.getState();
        if (!latest.pendingServerPatch && snapshot.updatedAt) {
          latest.applyServerRecord({
            preferences: snapshot.preferences,
            updatedAt: snapshot.updatedAt,
          });
        }
      },
    }),
    [useStore],
  );

  const { isHydrated, isSyncing, updatePreferences, flushPendingPatch } =
    usePreferencesBidirectionalSync({
      adapter,
      isOnline,
      debounceMs: 500,
      staleTime: 60_000,
    });

  useEffect(() => {
    setSyncing(isSyncing);
  }, [isSyncing, setSyncing]);

  useEffect(() => {
    if (!isHydrated || !pendingServerPatch) return;
    if (pendingServerPatch === lastForwardedPatchRef.current) return;
    lastForwardedPatchRef.current = pendingServerPatch;
    void updatePreferences(pendingServerPatch);
  }, [isHydrated, pendingServerPatch, updatePreferences]);

  const handleOnline = useCallback(() => {
    setBrowserOnline(true);
    void flushPendingPatch();
  }, [flushPendingPatch]);

  const handleOffline = useCallback(() => {
    setBrowserOnline(false);
  }, []);

  const handlePageHide = useCallback(() => {
    if (useStore.getState().pendingServerPatch) {
      void flushPendingPatch();
    }
  }, [flushPendingPatch, useStore]);

  useEventListener("online", handleOnline);
  useEventListener("offline", handleOffline);
  useEventListener("pagehide", handlePageHide);

  return null;
}
