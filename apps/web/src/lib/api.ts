import {
  type BatchOutlineNodesResult,
  type DocumentId,
  type DocumentRecord,
  isSafeExternalUrl,
  normalizeBaseUrl,
  type OutlineBatchOperation,
} from "@inkade/core";
import { createInkadeClient, type FetchLike, InkadeApiError, InkadeClient } from "@inkade/sdk";
import type { QueryClient } from "@tanstack/react-query";
import { getAppBasePath, withBasePath } from "./base-path.ts";
import {
  clearMobileShellInjectedToken,
  getMobileShellInjectedToken,
  isNativeMobileShell,
  postToNativeShell,
} from "./mobile-shell.ts";
import {
  readStorageString,
  removeStorageKey,
  removeStorageKeysByPrefix,
  writeStorageString,
} from "./storage.ts";
import {
  clearAllCachedSessionSnapshots,
  clearCachedSessionSnapshot,
  clearSessionHintCookie,
} from "./session-snapshot.ts";
import { invokeRegisteredWebSyncSessionPurge } from "./sync-session-purge.ts";

export const TOKEN_STORAGE_KEY = "inkade:auth-token";
export const DESKTOP_TOKEN_STORAGE_KEY = "inkade:desktop:token";
export const DESKTOP_SPACE_ID_KEY = "inkade:desktop:spaceId";
export const DESKTOP_SERVER_URL_KEY = "inkade:desktop:serverUrl";
export const EMBED_SESSION_TOKEN_KEY = "inkade:embed:access_token";
export const EMBED_SESSION_ID_KEY = "inkade:embed:session_id";
export const SIDECAR_SECRET_HEADER = "X-Inkade-Sidecar-Secret";

let inMemoryEmbedToken: string | null = null;
let inMemoryEmbedSessionId: string | null = null;
let inMemorySidecarSecret: string | null = null;

function clearQueryClientCache(queryClient?: QueryClient): void {
  if (!queryClient) return;
  queryClient.clear();
  queryClient.getMutationCache().clear();
}

const USER_SCOPED_LOCAL_STORAGE_PREFIXES = [
  "inkade:new-doc-draft:v1:",
  "inkade:doc-emergency-draft:v1:",
  "inkade:offline-create-queue:v1:",
  "inkade:inbox:binding-",
  "inkade:qc-offline-queue",
  "inkade:qc-cached-spaces",
  "inkade:quick-capture-draft",
] as const;

const USER_SCOPED_LOCAL_STORAGE_KEYS = [
  "inkade:workspace-tabs",
  "inkade:command:recent-visits:v1",
] as const;

export function clearAllUserScopedLocalStorage(): void {
  if (typeof window === "undefined") return;
  removeStorageKeysByPrefix(window.localStorage, USER_SCOPED_LOCAL_STORAGE_PREFIXES);
  for (const key of USER_SCOPED_LOCAL_STORAGE_KEYS) {
    removeStorageKey(window.localStorage, key);
  }
}

function clearAllAuthStorage(): void {
  inMemoryEmbedToken = null;
  inMemoryEmbedSessionId = null;
  clearCachedSessionSnapshot();
  clearAllCachedSessionSnapshots();
  clearSessionHintCookie();
  clearAllUserScopedLocalStorage();
  if (typeof window === "undefined") return;
  removeStorageKey(window.localStorage, TOKEN_STORAGE_KEY);
  removeStorageKey(window.localStorage, DESKTOP_TOKEN_STORAGE_KEY);
  removeStorageKey(window.localStorage, DESKTOP_SPACE_ID_KEY);
  removeStorageKey(window.sessionStorage, EMBED_SESSION_TOKEN_KEY);
  removeStorageKey(window.sessionStorage, EMBED_SESSION_ID_KEY);
}

function readConfiguredRemoteServerUrl(): string | null {
  if (typeof window === "undefined") return null;
  const configured = readStorageString(window.localStorage, DESKTOP_SERVER_URL_KEY);
  if (configured && /^https?:\/\//i.test(configured)) {
    return normalizeBaseUrl(configured);
  }
  return null;
}

function resolveDesktopApiUrl(path: string, desktopServerUrl: string | null): string {
  if (desktopServerUrl && /^https?:\/\//i.test(desktopServerUrl)) {
    return `${normalizeBaseUrl(desktopServerUrl)}${path}`;
  }
  return withBasePath(path);
}

function createSidecarAwareFetch(secret: string): FetchLike {
  return (input, init) => {
    const baseHeaders =
      init?.headers ?? (input instanceof Request ? input.headers : undefined);
    const headers = new Headers(baseHeaders);
    if (!headers.has("x-inkade-sidecar-secret")) {
      headers.set(SIDECAR_SECRET_HEADER, secret);
    }
    return globalThis.fetch(input, { ...init, headers });
  };
}

function withOptionalSidecarHeaders(headersInit?: HeadersInit): Headers {
  const headers = new Headers(headersInit);
  if (inMemorySidecarSecret && !headers.has("x-inkade-sidecar-secret")) {
    headers.set(SIDECAR_SECRET_HEADER, inMemorySidecarSecret);
  }
  return headers;
}

async function bestEffortRevokeDesktopToken(
  desktopToken: string,
  desktopServerUrl: string | null,
  sessionBearerToken: string | null,
): Promise<void> {
  try {
    const whoamiUrl = resolveDesktopApiUrl("/api/v1/whoami", desktopServerUrl);
    const whoamiRes = await fetch(whoamiUrl, {
      method: "GET",
      headers: { authorization: `Bearer ${desktopToken}` },
    });
    if (!whoamiRes.ok) return;
    const whoami = (await whoamiRes.json().catch(() => null)) as {
      readonly principalKind?: string;
      readonly tokenId?: string | null;
    } | null;
    if (whoami?.principalKind !== "token" || !whoami.tokenId) return;

    const revokeUrl = resolveDesktopApiUrl(
      `/api/v1/tokens/${encodeURIComponent(whoami.tokenId)}/revoke`,
      desktopServerUrl,
    );
    const revokeHeaders: Record<string, string> = { "content-type": "application/json" };
    if (sessionBearerToken && !sessionBearerToken.startsWith("ink_emb_")) {
      revokeHeaders.authorization = `Bearer ${sessionBearerToken}`;
    }
    const revokeRes = await fetch(revokeUrl, {
      method: "POST",
      credentials: "include",
      headers: revokeHeaders,
      body: JSON.stringify({}),
    });
    if (
      !revokeRes.ok &&
      (revokeRes.status === 401 || revokeRes.status === 403) &&
      desktopToken !== sessionBearerToken
    ) {
      await fetch(revokeUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${desktopToken}`,
        },
        body: JSON.stringify({}),
      }).catch(() => undefined);
    }
  } catch {
    // Best-effort revocation must never block local sign-out cleanup
  }
}

export function getEffectiveServerBaseUrl(): string {
  return readConfiguredRemoteServerUrl() ?? getAppBasePath();
}

export function setRemoteServerBaseUrl(url: string | null): void {
  const trimmed = url?.trim() ?? "";
  if (typeof window !== "undefined") {
    if (!trimmed) {
      removeStorageKey(window.localStorage, DESKTOP_SERVER_URL_KEY);
    } else {
      if (!/^https?:\/\//i.test(trimmed) || !isSafeExternalUrl(trimmed)) {
        throw new Error("Invalid remote server URL: expected http:// or https:// URL");
      }
      writeStorageString(
        window.localStorage,
        DESKTOP_SERVER_URL_KEY,
        normalizeBaseUrl(trimmed),
      );
    }
  }
  resetInkadeClient();
}

export function setSidecarSecret(secret: string | null): void {
  const cleaned = secret && secret.trim().length > 0 ? secret.trim() : null;
  if (inMemorySidecarSecret === cleaned) return;
  inMemorySidecarSecret = cleaned;
  resetInkadeClient();
}

export function getSidecarSecret(): string | null {
  return inMemorySidecarSecret;
}

export function getApiBaseUrl(): string {
  if (typeof window === "undefined") return getAppBasePath();
  const configured = readConfiguredRemoteServerUrl();
  if (configured) {
    return configured;
  }
  return `${window.location.origin}${getAppBasePath()}`;
}

function syncSessionStorageToken(key: string, value: string | null): string | null {
  const cleaned = value && value.trim().length > 0 ? value.trim() : null;
  if (typeof window !== "undefined") {
    if (cleaned) {
      writeStorageString(window.sessionStorage, key, cleaned);
    } else {
      removeStorageKey(window.sessionStorage, key);
    }
  }
  return cleaned;
}

export function setEmbedSessionId(sessionId: string | null): void {
  inMemoryEmbedSessionId = syncSessionStorageToken(EMBED_SESSION_ID_KEY, sessionId);
}

export function getEmbedSessionId(): string | null {
  if (inMemoryEmbedSessionId) return inMemoryEmbedSessionId;
  if (typeof window === "undefined") return null;
  const val = readStorageString(window.sessionStorage, EMBED_SESSION_ID_KEY);
  if (val) {
    inMemoryEmbedSessionId = val;
    return val;
  }
  return null;
}

export function setEmbedAccessToken(token: string | null): void {
  const cleaned = syncSessionStorageToken(EMBED_SESSION_TOKEN_KEY, token);
  inMemoryEmbedToken = cleaned;
  if (!cleaned) {
    setEmbedSessionId(null);
  }
  resetInkadeClient();
}

export function getStoredBearerToken(): string | undefined {
  if (inMemoryEmbedToken) return inMemoryEmbedToken;
  if (typeof window === "undefined") return undefined;
  const embedSession = readStorageString(window.sessionStorage, EMBED_SESSION_TOKEN_KEY);
  if (embedSession) {
    inMemoryEmbedToken = embedSession;
    return embedSession;
  }
  const val = readStorageString(window.localStorage, TOKEN_STORAGE_KEY);
  if (val) return val;
  return getMobileShellInjectedToken();
}

export function setStoredBearerToken(token: string | null): void {
  const prevToken =
    typeof window !== "undefined"
      ? readStorageString(window.localStorage, TOKEN_STORAGE_KEY)
      : null;
  if (token === null) {
    inMemoryEmbedToken = null;
    inMemoryEmbedSessionId = null;
  }
  if (typeof window === "undefined") return;
  if (token === null) {
    removeStorageKey(window.sessionStorage, EMBED_SESSION_TOKEN_KEY);
    removeStorageKey(window.sessionStorage, EMBED_SESSION_ID_KEY);
  }
  const trimmed = token?.trim();
  if (trimmed) {
    if (prevToken && prevToken !== trimmed) {
      clearAllCachedSessionSnapshots();
      clearAllUserScopedLocalStorage();
      void invokeRegisteredWebSyncSessionPurge().catch(() => undefined);
    }
    writeStorageString(window.localStorage, TOKEN_STORAGE_KEY, trimmed);
  } else {
    if (prevToken) {
      clearAllCachedSessionSnapshots();
    }
    removeStorageKey(window.localStorage, TOKEN_STORAGE_KEY);
  }
  resetInkadeClient();
}

export const KEEPALIVE_MAX_BYTES = 60_000;
const MAX_KEEPALIVE_OUTLINE_OPS = 450;

function measureUtf8Bytes(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export type KeepaliveDispatchResult<T> =
  | { readonly dispatched: true; readonly promise: Promise<T> }
  | { readonly dispatched: false; readonly oversized: boolean };

/**
 * Dispatches an article content update with `keepalive: true` synchronously when within browser keepalive size limits.
 */
export function dispatchKeepaliveDocumentUpdate(
  client: InkadeClient,
  input: {
    readonly documentId: DocumentId;
    readonly contentMarkdown: string;
    readonly expectedVersion?: number | undefined;
  },
): KeepaliveDispatchResult<DocumentRecord> {
  const payload = {
    contentMarkdown: input.contentMarkdown,
    ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
  };
  if (measureUtf8Bytes(JSON.stringify(payload)) > KEEPALIVE_MAX_BYTES) {
    return { dispatched: false, oversized: true };
  }
  const promise = client.documents.update(input.documentId, payload, { keepalive: true });
  return { dispatched: true, promise };
}

/**
 * Dispatches an outline batch request with `keepalive: true` synchronously before page teardown.
 */
export function dispatchKeepaliveOutlineBatch(
  client: InkadeClient,
  input: {
    readonly documentId: DocumentId;
    readonly operations: readonly OutlineBatchOperation[];
  },
): KeepaliveDispatchResult<BatchOutlineNodesResult> {
  if (input.operations.length === 0) {
    return { dispatched: false, oversized: false };
  }
  const body = JSON.stringify({
    documentId: input.documentId,
    operations: [...input.operations],
  });
  if (
    input.operations.length > MAX_KEEPALIVE_OUTLINE_OPS ||
    measureUtf8Bytes(body) > KEEPALIVE_MAX_BYTES
  ) {
    return { dispatched: false, oversized: true };
  }

  const conn = client.getConnectionConfig();
  const headers = new Headers({ "content-type": "application/json" });
  if (conn.token) {
    headers.set("authorization", `Bearer ${conn.token}`);
  }
  const responsePromise = conn.fetch(`${conn.baseUrl}/api/v1/outline-nodes/batch`, {
    method: "POST",
    headers,
    body,
    keepalive: true,
    ...(conn.credentials !== undefined ? { credentials: conn.credentials } : {}),
  });

  const promise = responsePromise.then(async (response) => {
    if (!response.ok) {
      let code = "HTTP_ERROR";
      let message = response.statusText || `HTTP ${response.status}`;
      let details: Record<string, unknown> | undefined;
      try {
        const parsed = (await response.json()) as {
          readonly error?: {
            readonly code?: string;
            readonly message?: string;
            readonly details?: Record<string, unknown>;
          };
        };
        if (parsed?.error) {
          if (parsed.error.code) code = parsed.error.code;
          if (parsed.error.message) message = parsed.error.message;
          if (parsed.error.details) details = parsed.error.details;
        }
      } catch {
        // Non-JSON error response keeps statusText fallback
      }
      throw new InkadeApiError(response.status, code, message, details);
    }
    return (await response.json()) as BatchOutlineNodesResult;
  });
  return { dispatched: true, promise };
}

let cachedClient: InkadeClient | null = null;
const clientListeners = new Set<() => void>();

export function subscribeInkadeClient(listener: () => void): () => void {
  clientListeners.add(listener);
  return () => {
    clientListeners.delete(listener);
  };
}

export function getInkadeClient(): InkadeClient {
  if (!cachedClient) {
    const token = getStoredBearerToken();
    const sidecarSecret = inMemorySidecarSecret;
    cachedClient = createInkadeClient({
      baseUrl: getEffectiveServerBaseUrl(),
      credentials: "include",
      ...(token ? { token } : {}),
      ...(sidecarSecret ? { fetch: createSidecarAwareFetch(sidecarSecret) } : {}),
    });
  }
  return cachedClient;
}

export function resetInkadeClient(): void {
  cachedClient = null;
  for (const listener of clientListeners) {
    listener();
  }
}

async function submitEmailAuthRequest(
  path: string,
  payload: Record<string, string>,
  fallbackLabel: string,
  queryClient?: QueryClient,
): Promise<void> {
  const remoteUrl = readConfiguredRemoteServerUrl();
  const res = await fetch(resolveDesktopApiUrl(path, remoteUrl), {
    method: "POST",
    credentials: "include",
    headers: withOptionalSidecarHeaders({ "content-type": "application/json" }),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(data?.message ?? `${fallbackLabel} (${res.status})`);
  }
  // Switching accounts via email sign-in/sign-up without explicit sign-out must invalidate the
  // previous principal's cached snapshot, local drafts/queues, and sync sessions.
  await invokeRegisteredWebSyncSessionPurge().catch(() => undefined);
  clearAllCachedSessionSnapshots();
  clearAllUserScopedLocalStorage();
  clearQueryClientCache(queryClient);
  setStoredBearerToken(null);
}

export async function signInWithEmail(
  email: string,
  password: string,
  queryClient?: QueryClient,
): Promise<void> {
  return submitEmailAuthRequest(
    "/api/auth/sign-in/email",
    { email, password },
    "Sign-in failed",
    queryClient,
  );
}

export async function signUpWithEmail(
  name: string,
  email: string,
  password: string,
  queryClient?: QueryClient,
): Promise<void> {
  return submitEmailAuthRequest(
    "/api/auth/sign-up/email",
    { name, email, password },
    "Sign-up failed",
    queryClient,
  );
}

export async function signOutSession(queryClient?: QueryClient): Promise<void> {
  const desktopToken =
    typeof window !== "undefined"
      ? readStorageString(window.localStorage, DESKTOP_TOKEN_STORAGE_KEY)
      : null;
  const desktopServerUrl =
    typeof window !== "undefined"
      ? readStorageString(window.localStorage, DESKTOP_SERVER_URL_KEY)
      : null;
  const sessionBearerToken =
    typeof window !== "undefined" ? readStorageString(window.localStorage, TOKEN_STORAGE_KEY) : null;

  try {
    if (desktopToken) {
      await bestEffortRevokeDesktopToken(desktopToken, desktopServerUrl, sessionBearerToken);
    }
    await fetch(resolveDesktopApiUrl("/api/auth/sign-out", desktopServerUrl), {
      method: "POST",
      credentials: "include",
      headers: withOptionalSidecarHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({}),
    }).catch(() => undefined);
  } finally {
    await invokeRegisteredWebSyncSessionPurge().catch(() => undefined);
    clearAllAuthStorage();
    clearAllCachedSessionSnapshots();
    clearMobileShellInjectedToken();
    resetInkadeClient();
    clearQueryClientCache(queryClient);
    if (isNativeMobileShell()) {
      postToNativeShell({ kind: "sign_out" });
    }
  }
}
