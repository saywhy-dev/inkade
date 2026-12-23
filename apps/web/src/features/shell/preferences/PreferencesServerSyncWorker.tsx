import { AUDIT_PRINCIPAL_KINDS, type UserPreferencesPatch } from "@inkade/core";
import {
  useInkadeWhoami,
  usePreferencesBidirectionalSync,
  useSyncEngineSelector,
  type PreferencesLocalSnapshot,
  type PreferencesStorageAdapter,
} from "@inkade/client-runtime";
import { useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useEventListener } from "usehooks-ts";
import { registerScopedClientState } from "../../../lib/user-scoped-storage.ts";
import type { PreferencesStoreHook } from "./preferences-types.ts";

interface PreferencesServerSyncWorkerProps {
  readonly useStore: PreferencesStoreHook;
}

const selectSyncOnline = (state: { readonly online: boolean } | null): boolean =>
  state?.online ?? true;

export default function PreferencesServerSyncWorker({
  useStore,
}: PreferencesServerSyncWorkerProps): null {
  const sdkCtx = useOptionalInkadeSdkContext();
  const whoami = useInkadeWhoami({ enabled: false }).data;
  const pendingServerPatch = useStore((s) => s.pendingServerPatch);
  const setSyncing = useStore((s) => s.setSyncing);
  const lastForwardedPatchRef = useRef<UserPreferencesPatch | null>(null);

  const principalKey = useMemo(() => {
    if (!whoami) return null;
    const baseUrl = sdkCtx?.client.getConnectionConfig().baseUrl ?? "";
    const actor =
      whoami.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User
        ? `user:${whoami.userId ?? whoami.tokenName}`
        : `token:${whoami.tokenId ?? whoami.tokenName}`;
    return `${baseUrl}|${whoami.workspaceId}|${actor}`;
  }, [sdkCtx, whoami]);

  useEffect(() => {
    lastForwardedPatchRef.current = null;
  }, [principalKey]);

  useEffect(() => {
    return registerScopedClientState("preferences-sync-worker", {
      scope: "identity",
      reset: () => {
        lastForwardedPatchRef.current = null;
      },
    });
  }, []);

  const [browserOnline, setBrowserOnline] = useState(
    () => typeof navigator === "undefined" || navigator.onLine !== false,
  );
  const syncOnline = useSyncEngineSelector(selectSyncOnline);
  const isOnline = browserOnline && syncOnline;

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
      principalKey,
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
