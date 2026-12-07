import { QueryClient } from "@tanstack/react-query";
import { t as inkadeT } from "@inkade/i18n";
import {
  InkadeClient,
  inkadeQueryKeys,
  type FetchLike,
} from "@inkade/sdk";
import {
  createActiveEditorRebaseRegistry,
  type ActiveEditorRebaseRegistry,
} from "@inkade/sdk/react";
import { computeSyncNamespace } from "@inkade/sync-engine";
import { clearOfflineShellWebViewStorage } from "../../modules/inkade-offline-shell/index.ts";
import { loadCredentials, type MobileAuthMode } from "../storage/credentials.ts";
import {
  getSharedMobileSyncStores,
  purgeAllMobileSyncStores,
  type MobileSharedSyncStores,
} from "../storage/sync-sqlite-store.ts";
import { useAppStore } from "../store/app-store.ts";
import { clearCachedWhoami } from "../store/whoami-cache.ts";
import {
  createMobileNativeSyncTransport,
  type MobileNativeSyncTransport,
} from "./native-http-bridge.ts";
import {
  createOfflineSyncController,
  type ActiveMobileSyncSession,
  type OfflineSyncController,
} from "./offline-sync-controller.ts";

export const DISCONNECTED_MOBILE_BASE_URL = "http://inkade.disconnected.invalid";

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

export const mobileEditorRebaseRegistry: ActiveEditorRebaseRegistry =
  createActiveEditorRebaseRegistry();

type ExpoFetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

let resolvedExpoFetch: ExpoFetchLike | null | undefined;

function getExpoFetch(): ExpoFetchLike | null {
  if (resolvedExpoFetch !== undefined) {
    return resolvedExpoFetch;
  }
  try {
    // Metro requires a literal synchronous require() so non-RN Bun unit tests fall back cleanly to globalThis.fetch.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require("expo/fetch") as { readonly fetch?: ExpoFetchLike };
    if (typeof mod?.fetch === "function") {
      resolvedExpoFetch = mod.fetch;
      return resolvedExpoFetch;
    }
  } catch {
    // Fall back to globalThis.fetch when running outside React Native / Expo.
  }
  resolvedExpoFetch = null;
  return null;
}

const rnFetch: FetchLike = (input, init) => {
  const expoFetch = getExpoFetch();
  if (expoFetch) {
    const target = typeof input === "string" || input instanceof URL ? input : input.url;
    return expoFetch(target, init);
  }
  return globalThis.fetch(input, init);
};

const disconnectedFetch: FetchLike = () =>
  Promise.reject(new TypeError("Inkade server is not configured"));

/**
 * Safe fallback `InkadeClient` used by `<InkadeSdkProvider>` before a server connection is
 * established so React SDK hooks never throw on unconfigured screens or emit stray network calls.
 */
export function createDisconnectedInkadeClient(): InkadeClient {
  return new InkadeClient({
    baseUrl: DISCONNECTED_MOBILE_BASE_URL,
    fetch: disconnectedFetch,
  });
}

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

let onSyncSuccessHaptic: (() => void) | null = null;

export function registerMobileSyncSuccessHaptic(handler: () => void): void {
  onSyncSuccessHaptic = handler;
}

export const mobileOfflineSyncController: OfflineSyncController = createOfflineSyncController({
  getStores: getActiveMobileSyncStores,
  getConnection: () => useAppStore.getState().connection,
  getIsOnline: () => useAppStore.getState().isOnline,
  createTransport: (baseUrl, authMode, token) =>
    createActiveMobileNativeTransport(baseUrl, authMode, token),
  editorRebaseBridge: mobileEditorRebaseRegistry.bridge,
  setSyncState: (syncing, pendingCount, deadLetterCount) => {
    useAppStore.getState().setSyncState(syncing, pendingCount, deadLetterCount);
  },
  onApplied: async (_state, { silent, appliedCount }) => {
    await mobileQueryClient.invalidateQueries({ queryKey: inkadeQueryKeys.all });
    useAppStore.getState().bumpWebRefresh();
    if (!silent) {
      onSyncSuccessHaptic?.();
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

export function getActiveMobileSyncSession(): ActiveMobileSyncSession | null {
  return mobileOfflineSyncController.getActiveSession();
}

export function ensureActiveMobileSyncSession(): Promise<ActiveMobileSyncSession | null> {
  return mobileOfflineSyncController.ensureActiveSession();
}

export function subscribeMobileSyncSession(listener: () => void): () => void {
  return mobileOfflineSyncController.subscribeSession(listener);
}

export function setMobileSyncOnline(online: boolean): void {
  mobileOfflineSyncController.setOnline(online);
}

export function disposeMobileSyncSession(): Promise<void> {
  return mobileOfflineSyncController.disposeSession();
}

/**
 * Flushes pending offline mutations with a module-level single-flight lock so reconnect events,
 * foreground transitions, and manual sync taps never race against duplicate replays.
 */
export function flushOfflineQueueNow(silent = false): Promise<void> {
  return mobileOfflineSyncController.flushOfflineQueueNow(silent);
}

/**
 * Wipes every local user-scoped persistence layer (active SyncEngine, SQLite replica/outbox/FTS5,
 * WebView WebStorage/cookies, React Query cache, and cached transport) on sign-out, account/server
 * switch, or 401/403 token revocation.
 */
export async function purgeMobileLocalSessionData(): Promise<void> {
  const activeNamespace = resolveMobileSyncNamespace();
  await disposeMobileSyncSession();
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
