import { QueryClient } from "@tanstack/react-query";
import { t as inkadeT } from "@inkade/i18n";
import {
  InkadeClient,
  inkadeQueryKeys,
  type FetchLike,
} from "@inkade/sdk";
import {
  discardDeadLetterMutation,
  enqueueOfflineMutationWithCache,
  retryDeadLetterMutation,
  type OfflineMutationPayload,
  type OfflineMutationQueueBackend,
} from "@inkade/sdk/offline";
import { router } from "expo-router";
import { fetch as expoFetch } from "expo/fetch";
import * as Network from "expo-network";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { AppState } from "react-native";
import { triggerOutcomeHaptic } from "../lib/haptics.ts";
import { clearCredentials, type MobileAuthMode } from "../storage/credentials.ts";
import { SqliteOfflineCacheBackend } from "../storage/sqlite-offline-backend.ts";
import { useAppStore } from "../store/app-store.ts";
import {
  countOfflineMutationBuckets,
  createOfflineSyncController,
} from "./offline-sync-controller.ts";

export const mobileQueryClient = new QueryClient({
  defaultOptions: {
    queries: {
      networkMode: "offlineFirst",
      staleTime: 15_000,
      gcTime: 1000 * 60 * 60 * 24,
      retry: 1,
    },
    mutations: {
      networkMode: "offlineFirst",
    },
  },
});

export const mobileOfflineBackend = new SqliteOfflineCacheBackend();

const rnFetch: FetchLike = (input, init) => {
  if (typeof expoFetch === "function") {
    const target = typeof input === "string" || input instanceof URL ? input : input.url;
    return expoFetch(target, init) as unknown as Promise<Response>;
  }
  return globalThis.fetch(input, init);
};

export function createConfiguredInkadeClient(
  baseUrl: string,
  authMode: MobileAuthMode,
  token?: string | null,
): InkadeClient {
  return new InkadeClient({
    baseUrl,
    ...(authMode === "token" && token ? { token } : {}),
    fetch: rnFetch,
  });
}

export function useInkadeClient(): InkadeClient | null {
  const connection = useAppStore((s) => s.connection);
  const connected = connection.status === "connected" ? connection : null;
  const baseUrl = connected?.baseUrl ?? null;
  const authMode = connected?.authMode ?? null;
  const token = connected?.token ?? null;

  return useMemo(() => {
    if (!baseUrl || !authMode) return null;
    return createConfiguredInkadeClient(baseUrl, authMode, token);
  }, [baseUrl, authMode, token]);
}

let mutationCounter = 0;

export async function refreshPendingMutationCount(
  backend: OfflineMutationQueueBackend = mobileOfflineBackend,
): Promise<number> {
  const all = await backend.listMutations();
  const { pendingCount, deadLetterCount } = countOfflineMutationBuckets(all);
  useAppStore.getState().setPendingMutationCount(pendingCount);
  useAppStore.getState().setDeadLetterMutationCount(deadLetterCount);
  return pendingCount;
}

export async function queueOfflineMutation(
  payload: OfflineMutationPayload,
): Promise<void> {
  const id = `mob_mut_${Date.now()}_${++mutationCounter}`;
  await enqueueOfflineMutationWithCache(mobileOfflineBackend, payload, id);
  await refreshPendingMutationCount(mobileOfflineBackend);
}

export async function retryMobileDeadLetterMutation(
  mutationId: string,
  backend: OfflineMutationQueueBackend = mobileOfflineBackend,
): Promise<boolean> {
  const reset = await retryDeadLetterMutation(backend, mutationId);
  if (!reset) return false;
  await refreshPendingMutationCount(backend);
  if (backend === mobileOfflineBackend) {
    const { connection, isOnline } = useAppStore.getState();
    if (connection.status === "connected" && isOnline) {
      void flushOfflineQueueNow(false);
    }
  }
  return true;
}

export async function discardMobileDeadLetterMutation(
  mutationId: string,
  backend: OfflineMutationQueueBackend = mobileOfflineBackend,
): Promise<boolean> {
  const removed = await discardDeadLetterMutation(backend, mutationId);
  if (removed) {
    await refreshPendingMutationCount(backend);
  }
  return removed;
}

const defaultOfflineSyncController = createOfflineSyncController({
  backend: mobileOfflineBackend,
  getConnection: () => useAppStore.getState().connection,
  createClient: createConfiguredInkadeClient,
  setSyncState: (syncing, pendingCount, deadLetterCount) => {
    useAppStore.getState().setSyncState(syncing, pendingCount, deadLetterCount);
  },
  onApplied: async (res, { silent }) => {
    await mobileQueryClient.invalidateQueries({ queryKey: inkadeQueryKeys.all });
    useAppStore.getState().bumpWebRefresh();
    if (!silent) {
      void triggerOutcomeHaptic(useAppStore.getState().hapticsEnabled, "success");
      useAppStore.getState().showToast({
        message: inkadeT("mobile.offline.flushedToast", { applied: res.applied.length }),
        tone: "success",
      });
    }
  },
  onConflicts: async (res) => {
    await mobileQueryClient.invalidateQueries({ queryKey: inkadeQueryKeys.all });
    useAppStore.getState().showToast({
      message: inkadeT("mobile.offline.conflictToast", { count: res.conflicts.length }),
      tone: "warning",
    });
  },
  onDeadLetters: (nonConflictDeadCount) => {
    useAppStore.getState().showToast({
      message: inkadeT("mobile.offline.deadLetterToast", { count: nonConflictDeadCount }),
      tone: "error",
    });
  },
  onRetryableFailure: () => {
    useAppStore.getState().showToast({
      message: inkadeT("mobile.offline.bannerOffline"),
      tone: "warning",
    });
  },
});

/**
 * Signs out of the current mobile server session, clears stored credentials and query cache,
 * resets store state + toast timers, and navigates back to `/connect`.
 */
export async function signOutMobileSession(
  onSignedOut: () => void = () => router.replace("/connect"),
): Promise<void> {
  try {
    await clearCredentials();
  } catch {
    // Proceed clearing session even if credential cleanup fails.
  }
  mobileQueryClient.clear();
  useAppStore.getState().clearConnection();
  onSignedOut();
}

/**
 * Flushes pending offline mutations with a module-level single-flight lock so reconnect events,
 * foreground transitions, and manual sync taps never race against duplicate replays.
 */
export function flushOfflineQueueNow(silent = false): Promise<void> {
  return defaultOfflineSyncController.flushOfflineQueueNow(silent);
}

/**
 * Mount once at the root app shell (`app/_layout.tsx`) to track OS connectivity transitions and
 * automatically trigger single-flight queue flushes on reconnect or foreground resume.
 */
export function useOfflineSyncController(): void {
  const client = useInkadeClient();
  const clientRef = useRef(client);
  useLayoutEffect(() => {
    clientRef.current = client;
  });

  const networkState = Network.useNetworkState();
  const online =
    networkState.isConnected !== false && networkState.isInternetReachable !== false;

  useEffect(() => {
    useAppStore.getState().setIsOnline(online);
  }, [online]);

  useEffect(() => {
    void refreshPendingMutationCount().catch((err) => {
      console.warn("[mobile-offline] failed to refresh pending mutation count", err);
    });
  }, []);

  useEffect(() => {
    if (online && client) {
      void flushOfflineQueueNow(true);
    }
  }, [online, client]);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active" && clientRef.current) {
        void flushOfflineQueueNow(true);
      }
    });
    return () => sub.remove();
  }, []);
}
