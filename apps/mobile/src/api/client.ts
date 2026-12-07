import { QueryClient } from "@tanstack/react-query";
import { t as inkadeT } from "@inkade/i18n";
import {
  InkadeClient,
  inkadeQueryKeys,
  type FetchLike,
} from "@inkade/sdk";
import {
  computeSyncNamespace,
  SingleTabLeaderElector,
  SyncEngine,
} from "@inkade/sync-engine";
import { router } from "expo-router";
import { fetch as expoFetch } from "expo/fetch";
import * as Network from "expo-network";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { AppState } from "react-native";
import { clearOfflineShellWebViewStorage } from "../../modules/inkade-offline-shell/index.ts";
import { triggerOutcomeHaptic } from "../lib/haptics.ts";
import {
  clearCredentials,
  loadCredentials,
  type MobileAuthMode,
} from "../storage/credentials.ts";
import {
  captureOfflineNoteToSharedOutbox,
  getSharedMobileSyncStores,
  purgeAllMobileSyncStores,
  type CaptureOfflineNoteInput,
  type CaptureOfflineNoteResult,
  type MobileSharedSyncStores,
} from "../storage/sync-sqlite-store.ts";
import { useAppStore } from "../store/app-store.ts";
import { clearCachedWhoami } from "../store/whoami-cache.ts";
import {
  createMobileNativeSyncTransport,
  type MobileNativeSyncTransport,
} from "./native-http-bridge.ts";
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

export function resolveMobileSyncNamespace(): string {
  const state = useAppStore.getState();
  if (state.connection.status !== "connected") {
    return "default";
  }
  const { baseUrl, whoami } = state.connection;
  const principalId =
    whoami.principalKind === "user"
      ? `user:${whoami.userId ?? ""}`
      : `token:${whoami.tokenId ?? ""}`;
  return computeSyncNamespace({
    serverOrigin: baseUrl,
    serverInstanceId: whoami.serverInstanceId ?? null,
    workspaceId: whoami.workspaceId,
    principalId,
  });
}

export function getActiveMobileSyncStores(): Promise<MobileSharedSyncStores> {
  return getSharedMobileSyncStores(resolveMobileSyncNamespace());
}

let cachedSharedTransportKey: string | null = null;
let cachedSharedTransport: MobileNativeSyncTransport | null = null;

/**
 * Returns a long-lived Native HTTP `SyncTransport` per active connection key so the Lie-Fi
 * circuit breaker state persists across WebView bridge calls instead of resetting per message.
 */
export function getSharedMobileNativeTransport(): MobileNativeSyncTransport {
  const conn = useAppStore.getState().connection;
  const key =
    conn.status === "connected" || conn.status === "connecting"
      ? `${conn.baseUrl}|${conn.authMode}|${conn.token ?? ""}`
      : "unconfigured";
  if (cachedSharedTransport && cachedSharedTransportKey === key) {
    return cachedSharedTransport;
  }
  cachedSharedTransportKey = key;
  cachedSharedTransport = createActiveMobileNativeTransport();
  return cachedSharedTransport;
}

/**
 * Wipes every local user-scoped persistence layer (SQLite replica/outbox/FTS5, WebView
 * WebStorage/cookies, React Query cache, and cached transport) on sign-out, account/server switch,
 * or 401/403 token revocation.
 */
export async function purgeMobileLocalSessionData(): Promise<void> {
  const activeNamespace = resolveMobileSyncNamespace();
  cachedSharedTransport = null;
  cachedSharedTransportKey = null;
  clearCachedWhoami();
  mobileQueryClient.clear();
  mobileQueryClient.getMutationCache().clear();
  await Promise.all([
    purgeAllMobileSyncStores([activeNamespace]).catch(() => undefined),
    clearOfflineShellWebViewStorage().catch(() => undefined),
  ]);
}

/**
 * Creates a Native HTTP `SyncTransport` reading Bearer tokens directly from Keychain/SecureStore
 * (`loadCredentials`) rather than JS `localStorage` and syncing `fetchStatus` into `useAppStore`.
 */
export function createActiveMobileNativeTransport(
  explicitBaseUrl?: string,
  explicitAuthMode?: MobileAuthMode,
  explicitToken?: string | null,
): MobileNativeSyncTransport {
  return createMobileNativeSyncTransport({
    getServerBaseUrl: () => {
      if (explicitBaseUrl) return explicitBaseUrl;
      const conn = useAppStore.getState().connection;
      if (conn.status === "connected" || conn.status === "connecting") {
        return conn.baseUrl;
      }
      return null;
    },
    getSecureToken: async () => {
      const creds = await loadCredentials().catch(() => null);
      if (creds?.authMode === "token" && creds.token) {
        return creds.token;
      }
      if (explicitAuthMode === "token" && explicitToken) {
        return explicitToken;
      }
      const conn = useAppStore.getState().connection;
      if (
        (conn.status === "connected" || conn.status === "connecting") &&
        conn.authMode === "token"
      ) {
        return conn.token;
      }
      return null;
    },
    isOnline: () => useAppStore.getState().isOnline,
    onFetchStatusChange: (status) => {
      useAppStore.getState().setFetchStatus(status);
    },
    onAuthError: (authErr) => {
      if (authErr.kind === "token_revoked") {
        void purgeMobileLocalSessionData();
      }
      useAppStore.getState().showToast({
        message:
          authErr.kind === "token_revoked"
            ? inkadeT("sync.authRevokedTitle")
            : inkadeT("sync.authExpiredTitle"),
        tone: "error",
      });
    },
  });
}

export async function refreshPendingMutationCount(
  storesProvider: () => Promise<MobileSharedSyncStores> = getActiveMobileSyncStores,
): Promise<number> {
  const stores = await storesProvider();
  const [mutations, deadLetters] = await Promise.all([
    stores.outboxStore.listMutations(),
    stores.outboxStore.listDeadLetters(),
  ]);
  const { pendingCount, deadLetterCount } = countOfflineMutationBuckets(mutations, deadLetters);
  useAppStore.getState().setPendingMutationCount(pendingCount);
  useAppStore.getState().setDeadLetterMutationCount(deadLetterCount);
  return pendingCount;
}

export async function captureOfflineNote(
  input: CaptureOfflineNoteInput,
  storesProvider: () => Promise<MobileSharedSyncStores> = getActiveMobileSyncStores,
): Promise<CaptureOfflineNoteResult> {
  const stores = await storesProvider();
  const result = await captureOfflineNoteToSharedOutbox(stores, input);
  await refreshPendingMutationCount(() => Promise.resolve(stores));
  return result;
}

export async function retryMobileDeadLetterMutation(
  mutationId: string,
  storesProvider: () => Promise<MobileSharedSyncStores> = getActiveMobileSyncStores,
): Promise<boolean> {
  const stores = await storesProvider();
  const deadLetters = await stores.outboxStore.listDeadLetters();
  if (!deadLetters.some((d) => d.mutationId === mutationId)) {
    return false;
  }

  const engine = new SyncEngine({
    namespace: stores.namespace,
    replicaStore: stores.replicaStore,
    outboxStore: stores.outboxStore,
    searchIndex: stores.searchIndex,
    transport: createActiveMobileNativeTransport(),
    leaderElector: new SingleTabLeaderElector(),
    initialOnline: useAppStore.getState().isOnline,
    fallbackPullIntervalMs: 0,
  });
  await engine.retryDeadLetter(mutationId);
  await refreshPendingMutationCount(() => Promise.resolve(stores));

  const { connection, isOnline } = useAppStore.getState();
  if (connection.status === "connected" && isOnline) {
    void flushOfflineQueueNow(false);
  }
  return true;
}

export async function discardMobileDeadLetterMutation(
  mutationId: string,
  storesProvider: () => Promise<MobileSharedSyncStores> = getActiveMobileSyncStores,
): Promise<boolean> {
  const stores = await storesProvider();
  const deadLetters = await stores.outboxStore.listDeadLetters();
  if (!deadLetters.some((d) => d.mutationId === mutationId)) {
    return false;
  }

  const engine = new SyncEngine({
    namespace: stores.namespace,
    replicaStore: stores.replicaStore,
    outboxStore: stores.outboxStore,
    searchIndex: stores.searchIndex,
    transport: createActiveMobileNativeTransport(),
    leaderElector: new SingleTabLeaderElector(),
    initialOnline: useAppStore.getState().isOnline,
    fallbackPullIntervalMs: 0,
  });
  await engine.discardDeadLetter(mutationId);
  await refreshPendingMutationCount(() => Promise.resolve(stores));
  return true;
}

const defaultOfflineSyncController = createOfflineSyncController({
  getStores: getActiveMobileSyncStores,
  getConnection: () => useAppStore.getState().connection,
  getIsOnline: () => useAppStore.getState().isOnline,
  createTransport: (baseUrl, authMode, token) =>
    createActiveMobileNativeTransport(baseUrl, authMode, token),
  setSyncState: (syncing, pendingCount, deadLetterCount) => {
    useAppStore.getState().setSyncState(syncing, pendingCount, deadLetterCount);
  },
  onApplied: async (_state, { silent, appliedCount }) => {
    await mobileQueryClient.invalidateQueries({ queryKey: inkadeQueryKeys.all });
    useAppStore.getState().bumpWebRefresh();
    if (!silent) {
      void triggerOutcomeHaptic(useAppStore.getState().hapticsEnabled, "success");
      useAppStore.getState().showToast({
        message: inkadeT("mobile.offline.flushedToast", { applied: appliedCount }),
        tone: "success",
      });
    }
  },
  onConflicts: async (conflictCount) => {
    await mobileQueryClient.invalidateQueries({ queryKey: inkadeQueryKeys.all });
    useAppStore.getState().showToast({
      message: inkadeT("mobile.offline.conflictToast", { count: conflictCount }),
      tone: "warning",
    });
  },
  onDeadLetters: (newDeadCount) => {
    useAppStore.getState().showToast({
      message: inkadeT("mobile.offline.deadLetterToast", { count: newDeadCount }),
      tone: "error",
    });
  },
  onAuthAction: (action) => {
    if (action.kind === "token_revoked") {
      void purgeMobileLocalSessionData();
    }
    useAppStore.getState().showToast({
      message:
        action.kind === "token_revoked"
          ? inkadeT("sync.authRevokedTitle")
          : inkadeT("sync.authExpiredTitle"),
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
  await purgeMobileLocalSessionData();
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
  // Self-hosted LAN/Tailscale/CN/emulator networks often have isConnected=true while
  // OS internet validation (Google 204 probe) sets isInternetReachable=false.
  const online = networkState.isConnected !== false;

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
