import { QueryClient } from "@tanstack/react-query";
import { normalizeBaseUrl } from "@inkade/core";
import { t as inkadeT } from "@inkade/i18n";
import { InkadeClient, type FetchLike } from "@inkade/sdk";
import {
  createActiveEditorRebaseRegistry,
  type ActiveEditorRebaseRegistry,
} from "@inkade/sdk/react";
import { createSdkSyncTransport, type SyncTransport } from "@inkade/sync-engine";
import { loadCredentials, type MobileAuthMode } from "../storage/credentials.ts";
import { useAppStore } from "../store/app-store.ts";
import {
  createMobileHttpTransport,
  type MobileHttpTransportController,
} from "./mobile-http-transport.ts";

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

export interface SharedTransportSnapshot {
  readonly key: string | null;
  readonly transport: MobileHttpTransportController | null;
}

let cachedSharedTransportKey: string | null = null;
let cachedSharedTransport: MobileHttpTransportController | null = null;
let onTokenRevokedHandler: (() => void) | null = null;

export function registerMobileTokenRevokedHandler(handler: () => void): void {
  onTokenRevokedHandler = handler;
}

export function snapshotSharedMobileHttpTransport(): SharedTransportSnapshot {
  return { key: cachedSharedTransportKey, transport: cachedSharedTransport };
}

export function restoreSharedMobileHttpTransport(snapshot: SharedTransportSnapshot): void {
  cachedSharedTransportKey = snapshot.key;
  cachedSharedTransport = snapshot.transport;
}

export function resetSharedMobileHttpTransport(): void {
  cachedSharedTransport = null;
  cachedSharedTransportKey = null;
}

export function resolveActiveMobileWorkspaceId(explicitWorkspaceId?: string | null): string | null {
  if (explicitWorkspaceId !== undefined) {
    const clean = typeof explicitWorkspaceId === "string" ? explicitWorkspaceId.trim() : "";
    return clean.length > 0 ? clean : null;
  }
  const state = useAppStore.getState();
  if (state.activeWorkspaceId) {
    return state.activeWorkspaceId;
  }
  return state.connection.status === "connected" ? state.connection.whoami.workspaceId : null;
}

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
 * Returns the single shared `MobileHttpTransportController` for the active connection + workspace
 * key so React Query `InkadeClient` calls and `SyncEngine` share one Lie-Fi circuit breaker,
 * Keychain Bearer injection path, native OkHttp/URLSession stack, and 401 stratification pipeline.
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
  const resolvedWorkspaceId = resolveActiveMobileWorkspaceId(explicitWorkspaceId);

  const key = buildTransportCacheKey(
    resolvedBaseUrl,
    resolvedAuthMode,
    resolvedToken,
    resolvedWorkspaceId,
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
    getWorkspaceId: () => resolveActiveMobileWorkspaceId(explicitWorkspaceId),
    isOnline: () => useAppStore.getState().isOnline,
    onFetchStatusChange: (status) => {
      useAppStore.getState().setFetchStatus(status);
    },
    onAuthError: (authErr) => {
      if (useAppStore.getState().connection.status !== "connected") {
        return;
      }
      if (authErr.kind === "token_revoked") {
        onTokenRevokedHandler?.();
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
  const resolvedWorkspaceId = resolveActiveMobileWorkspaceId(workspaceId);
  const httpTransport = getSharedMobileHttpTransport(
    baseUrl,
    authMode,
    token,
    workspaceId !== undefined ? resolvedWorkspaceId : undefined,
  );
  return new InkadeClient({
    baseUrl,
    ...(authMode === "token" && token ? { token } : {}),
    ...(workspaceId !== undefined && resolvedWorkspaceId ? { workspaceId: resolvedWorkspaceId } : {}),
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
  const resolvedWorkspaceId = resolveActiveMobileWorkspaceId(explicitWorkspaceId);
  const client = createConfiguredInkadeClient(baseUrl, authMode, token, resolvedWorkspaceId);
  return createSdkSyncTransport(client);
}
