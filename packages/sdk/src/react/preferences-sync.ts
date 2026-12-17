import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { UserPreferences, UserPreferencesPatch, UserPreferencesRecord } from "@inkade/core";
import type { SyncEngineState } from "@inkade/sync-engine";
import { useCallback, useEffect, useRef, useState } from "react";
import type { InkadeClient } from "../client.ts";
import { inkadeQueryKeys } from "../query-keys.ts";
import {
  applyLocalPreferencesPatch,
  createDefaultPreferencesLocalSnapshot,
  reconcileRemotePreferences,
  type PreferencesLocalSnapshot,
  type PreferencesStorageAdapter,
} from "./preferences-sync-core.ts";
import { useOptionalInkadeSdkContext } from "./provider.tsx";
import { useSyncEngineSelector } from "./sync-provider.tsx";

const selectSyncOnline = (state: SyncEngineState | null): boolean => state?.online ?? true;

export interface UsePreferencesBidirectionalSyncOptions {
  readonly adapter: PreferencesStorageAdapter;
  readonly enabled?: boolean | undefined;
  readonly isOnline?: boolean | undefined;
  readonly debounceMs?: number | undefined;
  readonly staleTime?: number | undefined;
  readonly principalKey?: string | null | undefined;
  readonly onSyncError?: ((error: unknown) => void) | undefined;
}

export interface UsePreferencesBidirectionalSyncResult {
  readonly preferences: UserPreferences;
  readonly updatedAt: string | null;
  readonly pendingPatch: UserPreferencesPatch | null;
  readonly isHydrated: boolean;
  readonly isSyncing: boolean;
  readonly lastError: Error | null;
  readonly updatePreferences: (patch: UserPreferencesPatch) => Promise<void>;
  readonly flushPendingPatch: () => Promise<UserPreferencesRecord | null>;
}

interface BidirectionalSyncState extends PreferencesLocalSnapshot {
  readonly isHydrated: boolean;
  readonly isSyncing: boolean;
  readonly lastError: Error | null;
}

const DEFAULT_PREFERENCES_DEBOUNCE_MS = 500;
const DEFAULT_PREFERENCES_STALE_MS = 60_000;
const MAX_CONSECUTIVE_FLUSH_ROUNDS = 5;

function resetFlushTimer(timerRef: { current: ReturnType<typeof setTimeout> | null }): void {
  if (timerRef.current !== null) {
    clearTimeout(timerRef.current);
    timerRef.current = null;
  }
}

async function hydratePreferencesFromAdapter(args: {
  readonly adapter: PreferencesStorageAdapter;
  readonly stateRef: { current: BidirectionalSyncState };
  readonly setState: React.Dispatch<React.SetStateAction<BidirectionalSyncState>>;
  readonly isActive: () => boolean;
  readonly onSyncError: ((error: unknown) => void) | undefined;
}): Promise<void> {
  const { adapter, stateRef, setState, isActive, onSyncError } = args;
  try {
    const stored = await adapter.readLocal();
    if (!isActive()) return;
    const snapshot = stored ?? createDefaultPreferencesLocalSnapshot();
    const hydrated: BidirectionalSyncState = {
      ...snapshot,
      isHydrated: true,
      isSyncing: false,
      lastError: null,
    };
    stateRef.current = hydrated;
    setState(hydrated);
    adapter.applyLocal?.(snapshot);
  } catch (err) {
    if (!isActive()) return;
    const fallback: BidirectionalSyncState = {
      ...createDefaultPreferencesLocalSnapshot(),
      isHydrated: true,
      isSyncing: false,
      lastError: err instanceof Error ? err : new Error(String(err)),
    };
    stateRef.current = fallback;
    setState(fallback);
    onSyncError?.(err);
  }
}

async function flushPendingPreferencesLoop(args: {
  readonly client: InkadeClient;
  readonly queryClient: QueryClient;
  readonly stateRef: { current: BidirectionalSyncState };
  readonly commitLocalSnapshot: (
    next: PreferencesLocalSnapshot,
    extra?: Partial<BidirectionalSyncState>,
  ) => Promise<void>;
  readonly setState: React.Dispatch<React.SetStateAction<BidirectionalSyncState>>;
  readonly onSyncError: ((error: unknown) => void) | undefined;
}): Promise<UserPreferencesRecord | null> {
  const { client, queryClient, stateRef, commitLocalSnapshot, setState, onSyncError } = args;
  let lastSaved: UserPreferencesRecord | null = null;

  for (let round = 0; round < MAX_CONSECUTIVE_FLUSH_ROUNDS; round += 1) {
    const patchToSend = stateRef.current.pendingPatch;
    if (!patchToSend) break;

    setState((prev) => ({ ...prev, isSyncing: true }));
    try {
      const saved = await client.preferences.update(patchToSend);
      lastSaved = saved;
      queryClient.setQueryData(inkadeQueryKeys.preferences(), saved);

      if (stateRef.current.pendingPatch === patchToSend) {
        await commitLocalSnapshot(
          { preferences: saved.preferences, updatedAt: saved.updatedAt, pendingPatch: null },
          { isSyncing: false, lastError: null },
        );
        break;
      }
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      setState((prev) => ({ ...prev, isSyncing: false, lastError: error }));
      onSyncError?.(err);
      return lastSaved;
    }
  }

  setState((prev) => (prev.isSyncing ? { ...prev, isSyncing: false } : prev));
  return lastSaved;
}

/**
 * Pure zero-DOM bidirectional preferences sync engine shared by Web and Mobile.
 * Persists edits locally via `adapter`, queues offline `pendingPatch` diffs, reconciles
 * server snapshots by `updatedAt`, and flushes automatically when reconnecting.
 */
function schedulePreferencesFlush(args: {
  readonly timerRef: { current: ReturnType<typeof setTimeout> | null };
  readonly canFlush: boolean;
  readonly debounceMs: number;
  readonly flush: () => Promise<UserPreferencesRecord | null>;
}): void {
  resetFlushTimer(args.timerRef);
  if (!args.canFlush) return;
  if (args.debounceMs === 0) {
    void args.flush();
    return;
  }
  args.timerRef.current = setTimeout(() => {
    args.timerRef.current = null;
    void args.flush();
  }, args.debounceMs);
}

export function usePreferencesBidirectionalSync(
  options: UsePreferencesBidirectionalSyncOptions,
): UsePreferencesBidirectionalSyncResult {
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();
  const enabled = options.enabled ?? true;
  const syncOnline = useSyncEngineSelector(selectSyncOnline);
  const isOnline = options.isOnline ?? syncOnline;
  const debounceMs = Math.max(0, options.debounceMs ?? DEFAULT_PREFERENCES_DEBOUNCE_MS);
  const client = sdkCtx?.client ?? null;

  const [state, setState] = useState<BidirectionalSyncState>(() => ({
    ...createDefaultPreferencesLocalSnapshot(),
    isHydrated: false,
    isSyncing: false,
    lastError: null,
  }));
  const stateRef = useRef(state);
  const adapterRef = useRef(options.adapter);
  const onSyncErrorRef = useRef(options.onSyncError);
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushInFlightRef = useRef<Promise<UserPreferencesRecord | null> | null>(null);
  const prevPrincipalKeyRef = useRef(options.principalKey);

  useEffect(() => {
    adapterRef.current = options.adapter;
    onSyncErrorRef.current = options.onSyncError;
  }, [options.adapter, options.onSyncError]);

  const commitLocalSnapshot = useCallback(
    async (next: PreferencesLocalSnapshot, extra?: Partial<BidirectionalSyncState>): Promise<void> => {
      const merged: BidirectionalSyncState = { ...stateRef.current, ...next, ...(extra ?? {}) };
      stateRef.current = merged;
      setState(merged);
      adapterRef.current.applyLocal?.(next);
      await adapterRef.current.writeLocal(next);
    },
    [],
  );

  useEffect(() => {
    if (prevPrincipalKeyRef.current !== options.principalKey) {
      prevPrincipalKeyRef.current = options.principalKey;
      resetFlushTimer(flushTimerRef);
      queryClient.removeQueries({ queryKey: inkadeQueryKeys.preferences(), exact: true });
    }
    let active = true;
    void hydratePreferencesFromAdapter({
      adapter: adapterRef.current,
      stateRef,
      setState,
      isActive: () => active,
      onSyncError: onSyncErrorRef.current,
    });
    return () => {
      active = false;
    };
  }, [options.principalKey, queryClient]);

  const prefsQuery = useQuery<UserPreferencesRecord>({
    queryKey: inkadeQueryKeys.preferences(),
    queryFn: () =>
      client ? client.preferences.get() : Promise.reject(new Error("InkadeClient is unavailable")),
    enabled: enabled && isOnline && Boolean(client) && state.isHydrated,
    staleTime: options.staleTime ?? DEFAULT_PREFERENCES_STALE_MS,
    retry: false,
  });

  useEffect(() => {
    if (!state.isHydrated || !prefsQuery.data) return;
    const { next, changed } = reconcileRemotePreferences(stateRef.current, prefsQuery.data);
    if (changed) {
      void commitLocalSnapshot(next, { lastError: null }).catch((err) => onSyncErrorRef.current?.(err));
    }
  }, [commitLocalSnapshot, prefsQuery.data, state.isHydrated]);

  const flushPendingPatch = useCallback(async (): Promise<UserPreferencesRecord | null> => {
    if (!enabled || !isOnline || !client || !stateRef.current.pendingPatch) return null;
    if (flushInFlightRef.current) return flushInFlightRef.current;
    const run = flushPendingPreferencesLoop({
      client,
      queryClient,
      stateRef,
      commitLocalSnapshot,
      setState,
      onSyncError: onSyncErrorRef.current,
    }).finally(() => {
      flushInFlightRef.current = null;
    });
    flushInFlightRef.current = run;
    return run;
  }, [client, commitLocalSnapshot, enabled, isOnline, queryClient]);

  useEffect(() => {
    if (state.isHydrated && enabled && isOnline && client && stateRef.current.pendingPatch) {
      void flushPendingPatch();
    }
    return () => resetFlushTimer(flushTimerRef);
  }, [client, enabled, flushPendingPatch, isOnline, state.isHydrated]);

  const updatePreferences = useCallback(
    async (patch: UserPreferencesPatch): Promise<void> => {
      await commitLocalSnapshot(applyLocalPreferencesPatch(stateRef.current, patch), { lastError: null });
      schedulePreferencesFlush({
        timerRef: flushTimerRef,
        canFlush: enabled && isOnline && Boolean(client),
        debounceMs,
        flush: flushPendingPatch,
      });
    },
    [client, commitLocalSnapshot, debounceMs, enabled, flushPendingPatch, isOnline],
  );

  return {
    preferences: state.preferences,
    updatedAt: state.updatedAt,
    pendingPatch: state.pendingPatch,
    isHydrated: state.isHydrated,
    isSyncing: state.isSyncing || prefsQuery.isFetching,
    lastError: state.lastError,
    updatePreferences,
    flushPendingPatch,
  };
}
