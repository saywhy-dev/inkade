import { QueryClient } from "@tanstack/react-query";
import { AUDIT_PRINCIPAL_KINDS, normalizeBaseUrl } from "@inkade/core";
import { t as inkadeT } from "@inkade/i18n";
import { InkadeApiError, InkadeClient, type FetchLike } from "@inkade/sdk";
import { createActiveEditorRebaseRegistry, type ActiveEditorRebaseRegistry } from "@inkade/client-runtime";
import { DEFAULT_QUERY_GC_TIME_MS, installBoundedDocumentDetailCache } from "@inkade/sdk/react";
import { createSdkSyncTransport, type SyncTransport } from "@inkade/sync-engine";
import {
  loadCredentials,
  SecureStorageUnavailableError,
  type MobileAuthMode,
} from "../storage/credentials.ts";
import { useAppStore } from "../store/app-store.ts";
import {
  createMobileHttpTransport,
  type MobileBridgeAuthError,
  type MobileHttpTransportController,
} from "./mobile-http-transport.ts";
import { createMobileSseFetch } from "./mobile-sse-transport.ts";

export const DISCONNECTED_MOBILE_BASE_URL = "http://inkade.disconnected.invalid";

let mobileProtocolMismatchBlocked = false;

/**
 * Shared protocol-mismatch signal read by every mobile `InkadeClient` guard so an active
 * blocked namespace fails closed across React Query screens, capture flows, and ad-hoc clients.
 */
export function setMobileProtocolMismatchBlocked(blocked: boolean): void {
  mobileProtocolMismatchBlocked = blocked;
}

function installMobileMutationGuard(client: InkadeClient): void {
  client.setMutationGuard(() => {
    if (!mobileProtocolMismatchBlocked) return;
    throw new InkadeApiError(
      409,
      "PROTOCOL_MISMATCH_BLOCKED",
      "Sync protocol version mismatch blocked this write; export an escape bundle or resolve protocol recovery before retrying.",
    );
  });
}

export const mobileQueryClient = new QueryClient({
  defaultOptions: {
    queries: {
      networkMode: "offlineFirst",
      staleTime: 15_000,
      gcTime: DEFAULT_QUERY_GC_TIME_MS,
      retry: 1,
    },
    mutations: {
      networkMode: "offlineFirst",
    },
  },
});

installBoundedDocumentDetailCache(mobileQueryClient);

export const mobileEditorRebaseRegistry: ActiveEditorRebaseRegistry =
  createActiveEditorRebaseRegistry();

const disconnectedFetch: FetchLike = () =>
  Promise.reject(new TypeError("Inkade server is not configured"));

/**
 * Safe fallback `InkadeClient` used by `<InkadeSdkProvider>` before a server connection is
 * established so React SDK hooks never throw on unconfigured screens or emit stray network calls.
 */
export function createDisconnectedInkadeClient(): InkadeClient {
  const client = new InkadeClient({
    baseUrl: DISCONNECTED_MOBILE_BASE_URL,
    fetch: disconnectedFetch,
  });
  installMobileMutationGuard(client);
  return client;
}

export interface MobileAuthCallbackContext {
  readonly kind: "session_expired" | "token_revoked";
  readonly status: 401;
  readonly code: string;
  readonly message: string;
  readonly generation: number;
  readonly identity: {
    readonly endpoint: string;
    readonly accountId: string;
    readonly sessionId: string;
  } | null;
}

export interface SharedTransportSnapshot {
  readonly key: string | null;
  readonly generation: number | null;
  readonly transport: MobileHttpTransportController | null;
}

interface CachedBearerTokenEntry {
  readonly generation: number;
  readonly connectionKey: string;
  readonly token: string;
}

interface PendingBearerTokenLoad {
  readonly generation: number;
  readonly connectionKey: string;
  readonly epoch: number;
  readonly promise: Promise<string | null>;
}

let cachedSharedTransportKey: string | null = null;
let cachedSharedTransportGeneration: number | null = null;
let cachedSharedTransport: MobileHttpTransportController | null = null;
let cachedBearerToken: CachedBearerTokenEntry | null = null;
let pendingBearerTokenLoad: PendingBearerTokenLoad | null = null;
let bearerTokenCacheEpoch = 0;

function clearBearerTokenCache(): void {
  bearerTokenCacheEpoch += 1;
  cachedBearerToken = null;
  pendingBearerTokenLoad = null;
}
let onTokenRevokedHandler:
  | ((context?: MobileAuthCallbackContext) => void | boolean | Promise<void | boolean>)
  | null = null;
let onSessionExpiredHandler:
  | ((context?: MobileAuthCallbackContext) => void | Promise<void>)
  | null = null;
let lifecycleGenerationProvider: () => number = () => 0;

export function registerMobileTokenRevokedHandler(
  handler: (context?: MobileAuthCallbackContext) => void | boolean | Promise<void | boolean>,
): void {
  onTokenRevokedHandler = handler;
}

export function registerMobileSessionExpiredHandler(
  handler: (context?: MobileAuthCallbackContext) => void | Promise<void>,
): void {
  onSessionExpiredHandler = handler;
}

export function registerMobileLifecycleGenerationProvider(provider: () => number): void {
  lifecycleGenerationProvider = provider;
}

function readConnectedAuthIdentitySnapshot(): MobileAuthCallbackContext["identity"] {
  const conn = useAppStore.getState().connection;
  if (conn.status !== "connected") return null;
  const accountId =
    conn.whoami.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User
      ? `user:${conn.whoami.userId ?? ""}`
      : `token:${conn.whoami.tokenId ?? ""}`;
  const sessionId = `${conn.authMode}:${conn.whoami.tokenId ?? conn.whoami.userId ?? "session"}`;
  return {
    endpoint: normalizeBaseUrl(conn.baseUrl),
    accountId,
    sessionId,
  };
}

export function snapshotSharedMobileHttpTransport(): SharedTransportSnapshot {
  return {
    key: cachedSharedTransportKey,
    generation: cachedSharedTransportGeneration,
    transport: cachedSharedTransport,
  };
}

export function restoreSharedMobileHttpTransport(snapshot: SharedTransportSnapshot): void {
  clearBearerTokenCache();
  cachedSharedTransportKey = snapshot.key;
  cachedSharedTransportGeneration = snapshot.generation;
  cachedSharedTransport = snapshot.transport;
}

export function resetSharedMobileHttpTransport(): void {
  clearBearerTokenCache();
  cachedSharedTransport = null;
  cachedSharedTransportKey = null;
  cachedSharedTransportGeneration = null;
}

function resolveActiveMobileWorkspaceId(explicitWorkspaceId?: string | null): string | null {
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

function resolveCurrentTokenScopeKey(
  explicitBaseUrl?: string,
  explicitAuthMode?: MobileAuthMode,
  explicitToken?: string | null,
  explicitWorkspaceId?: string | null,
): string {
  const conn = useAppStore.getState().connection;
  const activeConn = conn.status === "connected" || conn.status === "connecting" ? conn : null;
  const resolvedBaseUrl = explicitBaseUrl ?? activeConn?.baseUrl ?? null;
  const resolvedAuthMode = explicitAuthMode ?? activeConn?.authMode ?? null;
  const resolvedWorkspaceId = resolveActiveMobileWorkspaceId(explicitWorkspaceId);
  const tokenHint =
    explicitToken !== undefined ? (explicitToken ?? "") : (activeConn?.token ?? "");
  let principalKey: string = conn.status;
  if (conn.status === "connected") {
    principalKey =
      conn.whoami.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User
        ? `user:${conn.whoami.userId ?? ""}`
        : `token:${conn.whoami.tokenId ?? ""}`;
  }
  return `${buildTransportCacheKey(
    resolvedBaseUrl,
    resolvedAuthMode,
    tokenHint,
    resolvedWorkspaceId,
  )}|${principalKey}`;
}

async function resolveMobileSecureToken(
  boundGeneration: number,
  explicitBaseUrl?: string,
  explicitAuthMode?: MobileAuthMode,
  explicitToken?: string | null,
  explicitWorkspaceId?: string | null,
): Promise<string | null> {
  if (explicitAuthMode === "local-auto") {
    return null;
  }
  const currentGeneration = lifecycleGenerationProvider();
  if (currentGeneration !== boundGeneration) {
    clearBearerTokenCache();
    return null;
  }
  if (explicitAuthMode === "token" && explicitToken && explicitToken.trim().length > 0) {
    return explicitToken.trim();
  }

  const connectionKey = resolveCurrentTokenScopeKey(
    explicitBaseUrl,
    explicitAuthMode,
    explicitToken,
    explicitWorkspaceId,
  );
  if (
    cachedBearerToken &&
    cachedBearerToken.generation === currentGeneration &&
    cachedBearerToken.connectionKey === connectionKey
  ) {
    return cachedBearerToken.token;
  }

  const startEpoch = bearerTokenCacheEpoch;
  if (
    pendingBearerTokenLoad &&
    pendingBearerTokenLoad.generation === currentGeneration &&
    pendingBearerTokenLoad.connectionKey === connectionKey &&
    pendingBearerTokenLoad.epoch === startEpoch
  ) {
    return pendingBearerTokenLoad.promise;
  }

  const loadPromise = (async (): Promise<string | null> => {
    let creds: Awaited<ReturnType<typeof loadCredentials>>;
    try {
      creds = await loadCredentials();
    } catch (err) {
      console.warn(
        "[mobile-auth] credential storage read failed; refusing to treat as missing credentials",
        err,
      );
      throw err instanceof SecureStorageUnavailableError
        ? err
        : new SecureStorageUnavailableError(
            "Credential storage read failed; refusing to treat storage failure as missing credentials.",
            { cause: err },
          );
    }
    let resolved: string | null = null;
    if (creds?.authMode === "token" && creds.token) {
      resolved = creds.token;
    } else {
      const conn = useAppStore.getState().connection;
      if (
        (conn.status === "connected" || conn.status === "connecting") &&
        conn.authMode === "token"
      ) {
        resolved = conn.token ?? null;
      }
    }
    const trimmed = resolved && resolved.trim().length > 0 ? resolved.trim() : null;
    if (
      startEpoch !== bearerTokenCacheEpoch ||
      lifecycleGenerationProvider() !== currentGeneration
    ) {
      return null;
    }
    if (trimmed) {
      cachedBearerToken = {
        generation: currentGeneration,
        connectionKey,
        token: trimmed,
      };
    }
    return trimmed;
  })().finally(() => {
    if (pendingBearerTokenLoad?.epoch === startEpoch) {
      pendingBearerTokenLoad = null;
    }
  });

  pendingBearerTokenLoad = {
    generation: currentGeneration,
    connectionKey,
    epoch: startEpoch,
    promise: loadPromise,
  };
  return loadPromise;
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
  const boundGeneration = lifecycleGenerationProvider();
  if (
    cachedSharedTransport &&
    cachedSharedTransportKey === key &&
    cachedSharedTransportGeneration === boundGeneration
  ) {
    return cachedSharedTransport;
  }

  cachedSharedTransportKey = key;
  cachedSharedTransportGeneration = boundGeneration;
  let boundIdentity = readConnectedAuthIdentitySnapshot();
  let transportRevoked = false;
  const handleAuthError = async (authErr: MobileBridgeAuthError): Promise<void> => {
    clearBearerTokenCache();
    if (authErr.kind === "token_revoked") {
      transportRevoked = true;
      if (cachedSharedTransport === createdTransport) {
        cachedSharedTransport = null;
        cachedSharedTransportKey = null;
        cachedSharedTransportGeneration = null;
      }
    }
    if (useAppStore.getState().connection.status !== "connected") {
      return;
    }
    if (!boundIdentity && lifecycleGenerationProvider() === boundGeneration) {
      boundIdentity = readConnectedAuthIdentitySnapshot();
    }
    const context: MobileAuthCallbackContext = {
      ...authErr,
      generation: boundGeneration,
      identity: boundIdentity,
    };
    if (authErr.kind === "token_revoked") {
      const result = await onTokenRevokedHandler?.(context);
      if (result === false) {
        return;
      }
    } else {
      await onSessionExpiredHandler?.(context);
    }
    useAppStore.getState().showToast({
      message:
        authErr.kind === "token_revoked"
          ? inkadeT("sync.authRevokedTitle")
          : inkadeT("sync.authExpiredTitle"),
      tone: "error",
    });
  };
  const createdTransport = createMobileHttpTransport({
    getServerBaseUrl: () => {
      if (explicitBaseUrl && explicitBaseUrl !== DISCONNECTED_MOBILE_BASE_URL) {
        return explicitBaseUrl;
      }
      const latest = useAppStore.getState().connection;
      return latest.status === "connected" || latest.status === "connecting"
        ? latest.baseUrl
        : null;
    },
    getSecureToken: () => {
      if (transportRevoked) {
        return null;
      }
      return resolveMobileSecureToken(
        boundGeneration,
        explicitBaseUrl,
        explicitAuthMode,
        explicitToken,
        explicitWorkspaceId,
      );
    },
    getWorkspaceId: () => resolveActiveMobileWorkspaceId(explicitWorkspaceId),
    isOnline: () => useAppStore.getState().isOnline,
    onFetchStatusChange: (status) => {
      useAppStore.getState().setFetchStatus(status);
    },
    onAuthError: handleAuthError,
  });
  cachedSharedTransport = createdTransport;
  return createdTransport;
}

/**
 * Returns a streaming `FetchLike` for foreground Mobile SSE (`/api/v1/events`) sharing the exact
 * same Keychain Bearer cache, lifecycle generation fence, workspace header, and 401 handler.
 */
export function createActiveMobileSseFetch(
  explicitBaseUrl?: string,
  explicitAuthMode?: MobileAuthMode,
  explicitToken?: string | null,
  explicitWorkspaceId?: string | null,
): FetchLike {
  const boundGeneration = lifecycleGenerationProvider();
  let boundIdentity = readConnectedAuthIdentitySnapshot();
  let revoked = false;
  return createMobileSseFetch({
    getServerBaseUrl: () => {
      if (explicitBaseUrl && explicitBaseUrl !== DISCONNECTED_MOBILE_BASE_URL) {
        return explicitBaseUrl;
      }
      const latest = useAppStore.getState().connection;
      return latest.status === "connected" || latest.status === "connecting"
        ? latest.baseUrl
        : null;
    },
    getAuthToken: () => {
      if (revoked) return null;
      return resolveMobileSecureToken(
        boundGeneration,
        explicitBaseUrl,
        explicitAuthMode,
        explicitToken,
        explicitWorkspaceId,
      );
    },
    getWorkspaceId: () => resolveActiveMobileWorkspaceId(explicitWorkspaceId),
    isOnline: () => useAppStore.getState().isOnline,
    onAuthError: async (authErr) => {
      clearBearerTokenCache();
      if (authErr.kind === "token_revoked") {
        revoked = true;
      }
      if (useAppStore.getState().connection.status !== "connected") return;
      if (!boundIdentity && lifecycleGenerationProvider() === boundGeneration) {
        boundIdentity = readConnectedAuthIdentitySnapshot();
      }
      const context: MobileAuthCallbackContext = {
        ...authErr,
        generation: boundGeneration,
        identity: boundIdentity,
      };
      if (authErr.kind === "token_revoked") {
        const result = await onTokenRevokedHandler?.(context);
        if (result === false) return;
      } else {
        await onSessionExpiredHandler?.(context);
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

/**
 * Creates a dedicated reachability-probe `InkadeClient` for cold-start `sessionBoot()` and
 * offline-fallback recovery. Bypasses the stale `useAppStore.getState().isOnline` short-circuit
 * and leaves shared transport circuit state untouched so callers can safely test server recovery.
 */
export function createMobileSessionProbeClient(
  baseUrl: string,
  authMode: MobileAuthMode,
  token?: string | null,
  workspaceId?: string | null,
  timeoutMs = 6_000,
  fetchImpl?: FetchLike,
): InkadeClient {
  const boundGeneration = lifecycleGenerationProvider();
  const resolvedWorkspaceId = resolveActiveMobileWorkspaceId(workspaceId);
  const probeTransport = createMobileHttpTransport({
    getServerBaseUrl: () => baseUrl,
    getSecureToken: () =>
      resolveMobileSecureToken(
        boundGeneration,
        baseUrl,
        authMode,
        token,
        workspaceId !== undefined ? resolvedWorkspaceId : undefined,
      ),
    getWorkspaceId: () => resolveActiveMobileWorkspaceId(workspaceId),
    isOnline: () => true,
    requestTimeoutMs: timeoutMs,
    ...(fetchImpl ? { fetchImpl } : {}),
  });
  const client = new InkadeClient({
    baseUrl,
    ...(authMode === "token" && token ? { token } : {}),
    ...(workspaceId !== undefined && resolvedWorkspaceId ? { workspaceId: resolvedWorkspaceId } : {}),
    preferJsonAttachmentUpload: true,
    fetch: probeTransport.fetch,
  });
  installMobileMutationGuard(client);
  return client;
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
  const client = new InkadeClient({
    baseUrl,
    ...(authMode === "token" && token ? { token } : {}),
    ...(workspaceId !== undefined && resolvedWorkspaceId ? { workspaceId: resolvedWorkspaceId } : {}),
    preferJsonAttachmentUpload: true,
    fetch: httpTransport.fetch,
  });
  installMobileMutationGuard(client);
  return client;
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
