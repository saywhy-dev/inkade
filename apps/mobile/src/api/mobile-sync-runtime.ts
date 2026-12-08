import { QueryClient } from "@tanstack/react-query";
import { normalizeBaseUrl } from "@inkade/core";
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
import {
  computeSyncNamespace,
  createSdkSyncTransport,
  type SyncTransport,
} from "@inkade/sync-engine";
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
  createMobileHttpTransport,
  type MobileHttpTransportController,
} from "./mobile-http-transport.ts";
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

let cachedSharedTransportKey: string | null = null;
let cachedSharedTransport: MobileHttpTransportController | null = null;

function buildTransportCacheKey(
  baseUrl?: string | null,
  authMode?: MobileAuthMode | null,
  token?: string | null,
  workspaceId?: string | null,
): string {
  if (!baseUrl || baseUrl === DISCONNECTED_MOBILE_BASE_URL || !authMode) {
    return "unconfigured";
  }
  return `${normalizeBaseUrl(baseUrl)}|${authMode}|${authMode === "token" ? (token ?? "") : ""}|${workspaceId ?? ""}`;
}

async function resolveMobileSecureToken(
  explicitAuthMode?: MobileAuthMode,
  explicitToken?: string | null,
): Promise<string | null> {
  if (explicitAuthMode === "local-auto") {
    return null;
  }
  if (explicitAuthMode === "token" && explicitToken && explicitToken.trim().length > 0) {
    return explicitToken.trim();
  }
  const creds = await loadCredentials().catch(() => null);
  if (creds?.authMode === "token" && creds.token) {
    return creds.token;
  }
  const conn = useAppStore.getState().connection;
  if (
    (conn.status === "connected" || conn.status === "connecting") &&
    conn.authMode === "token"
  ) {
    return conn.token;
  }
  return null;
}

/**
 * Returns the single shared `MobileHttpTransportController` for the active connection key so
 * React Query `InkadeClient` calls and `SyncEngine` share one Lie-Fi circuit breaker, Keychain
 * Bearer injection path, native OkHttp/URLSession stack, and 401 stratification pipeline.
 */
export function getSharedMobileHttpTransport(
  explicitBaseUrl?: string,
  explicitAuthMode?: MobileAuthMode,
  explicitToken?: string | null,
  explicitWorkspaceId?: string | null,
): MobileHttpTransportController {
  const conn = useAppStore.getState().connection;
  const activeConn = conn.status === "connected" || conn.status === "connecting" ? conn : null;
  const resolvedBaseUrl = explicitBaseUrl ?? activeConn?.baseUrl ?? null;
  const resolvedAuthMode = explicitAuthMode ?? activeConn?.authMode ?? null;
  const resolvedToken = explicitToken !== undefined ? explicitToken : (activeConn?.token ?? null);

  const key = buildTransportCacheKey(
    resolvedBaseUrl,
    resolvedAuthMode,
    resolvedToken,
    explicitWorkspaceId,
  );
  if (cachedSharedTransport && cachedSharedTransportKey === key) {
    return cachedSharedTransport;
  }

  cachedSharedTransportKey = key;
  cachedSharedTransport = createMobileHttpTransport({
    getServerBaseUrl: () => {
      if (explicitBaseUrl && explicitBaseUrl !== DISCONNECTED_MOBILE_BASE_URL) {
        return explicitBaseUrl;
      }
      const latest = useAppStore.getState().connection;
      return latest.status === "connected" || latest.status === "connecting"
        ? latest.baseUrl
        : null;
    },
    getSecureToken: () => resolveMobileSecureToken(explicitAuthMode, explicitToken),
    ...(explicitWorkspaceId ? { getWorkspaceId: () => explicitWorkspaceId } : {}),
    isOnline: () => useAppStore.getState().isOnline,
    onFetchStatusChange: (status) => {
      useAppStore.getState().setFetchStatus(status);
    },
    onAuthError: (authErr) => {
      if (useAppStore.getState().connection.status !== "connected") {
        return;
      }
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
  return cachedSharedTransport;
}

export function createConfiguredInkadeClient(
  baseUrl: string,
  authMode: MobileAuthMode,
  token?: string | null,
  workspaceId?: string | null,
): InkadeClient {
  const httpTransport = getSharedMobileHttpTransport(baseUrl, authMode, token, workspaceId);
  return new InkadeClient({
    baseUrl,
    ...(authMode === "token" && token ? { token } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    preferJsonAttachmentUpload: true,
    fetch: httpTransport.fetch,
  });
}

/**
 * Creates the active mobile `SyncTransport` by wrapping the unified `InkadeClient` with
 * `@inkade/sync-engine`'s `createSdkSyncTransport` (zero duplicated `/api/v1/sync/*` code).
 */
export function createActiveMobileSyncTransport(
  explicitBaseUrl?: string,
  explicitAuthMode?: MobileAuthMode,
  explicitToken?: string | null,
  explicitWorkspaceId?: string | null,
): SyncTransport {
  const conn = useAppStore.getState().connection;
  const activeConn = conn.status === "connected" || conn.status === "connecting" ? conn : null;
  const baseUrl = explicitBaseUrl ?? activeConn?.baseUrl ?? DISCONNECTED_MOBILE_BASE_URL;
  const authMode: MobileAuthMode = explicitAuthMode ?? activeConn?.authMode ?? "token";
  const token = explicitToken !== undefined ? explicitToken : (activeConn?.token ?? null);
  const client = createConfiguredInkadeClient(baseUrl, authMode, token, explicitWorkspaceId);
  return createSdkSyncTransport(client);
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

let onSyncSuccessHaptic: (() => void) | null = null;

export function registerMobileSyncSuccessHaptic(handler: () => void): void {
  onSyncSuccessHaptic = handler;
}

export const mobileOfflineSyncController: OfflineSyncController = createOfflineSyncController({
  getStores: getActiveMobileSyncStores,
  getConnection: () => useAppStore.getState().connection,
  getIsOnline: () => useAppStore.getState().isOnline,
  createTransport: (baseUrl, authMode, token) =>
    createActiveMobileSyncTransport(baseUrl, authMode, token),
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
