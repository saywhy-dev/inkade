import {
  asWorkspaceId,
  ID_PREFIXES,
  isPrefixedId,
  isSafeExternalUrl,
  normalizeBaseUrl,
  type WorkspaceId,
} from "@inkade/core";
import { createInkadeClient, type FetchLike, type InkadeClient } from "@inkade/sdk";
import type { QueryClient } from "@tanstack/react-query";
import { bestEffortRevokeDesktopToken, resolveClientBaseUrl } from "./api-desktop-revoke.ts";
import { getAppBasePath } from "./base-path.ts";
import {
  clearAllCachedSessionSnapshots,
  clearCachedSessionSnapshot,
  clearSessionHintCookie,
} from "./session-snapshot.ts";
import {
  readStorageString,
  removeStorageKey,
  writeStorageString,
} from "./storage.ts";
import {
  assertSessionExitMayProceed,
  purgeIdentitySwitchLocalState,
  recordSessionExitOutcome,
  resolveInlineSessionExitAuthorization,
} from "./session-exit-auth.ts";
import {
  type SessionExitAuthorization,
} from "./sync-runtime/session-exit-guard.ts";
import { invokeRegisteredWebSyncSessionPurge } from "./sync-session-purge.ts";
import { clearUserScopedLocalStorage } from "./user-scoped-storage.ts";

export const TOKEN_STORAGE_KEY = "inkade:auth-token";
export const ACTIVE_WORKSPACE_ID_KEY = "inkade:active-workspace-id";
export const WORKSPACE_COOKIE_NAME = "inkade_workspace_id";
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

function writeActiveWorkspaceCookie(workspaceId: WorkspaceId | null): void {
  if (typeof document === "undefined") return;
  try {
    document.cookie = workspaceId
      ? `${WORKSPACE_COOKIE_NAME}=${encodeURIComponent(workspaceId)}; Path=/; SameSite=Lax`
      : `${WORKSPACE_COOKIE_NAME}=; Path=/; Max-Age=0; SameSite=Lax`;
  } catch {
    // Ignore cookie write errors in restricted/non-cookie runtimes.
  }
}

function clearActiveWorkspaceStorageAndCookie(): void {
  writeActiveWorkspaceCookie(null);
  if (typeof window !== "undefined") {
    removeStorageKey(window.localStorage, ACTIVE_WORKSPACE_ID_KEY);
  }
}

export function getActiveWorkspaceId(): WorkspaceId | null {
  if (typeof window === "undefined") return null;
  const raw = readStorageString(window.localStorage, ACTIVE_WORKSPACE_ID_KEY);
  if (!raw || !isPrefixedId(ID_PREFIXES.workspace, raw)) return null;
  return asWorkspaceId(raw);
}

export function setActiveWorkspaceId(workspaceId: WorkspaceId | null): void {
  const trimmed = workspaceId?.trim() ?? "";
  const next =
    trimmed && isPrefixedId(ID_PREFIXES.workspace, trimmed) ? asWorkspaceId(trimmed) : null;
  const prev = getActiveWorkspaceId();
  if (typeof window !== "undefined") {
    if (next) {
      writeStorageString(window.localStorage, ACTIVE_WORKSPACE_ID_KEY, next);
    } else {
      removeStorageKey(window.localStorage, ACTIVE_WORKSPACE_ID_KEY);
    }
  }
  writeActiveWorkspaceCookie(next);
  if (next !== prev) {
    clearCachedSessionSnapshot();
    resetInkadeClient();
  }
}

function clearAllUserScopedLocalStorage(): void {
  clearUserScopedLocalStorage();
}

function clearAllAuthStorage(): void {
  inMemoryEmbedToken = null;
  inMemoryEmbedSessionId = null;
  clearActiveWorkspaceStorageAndCookie();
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

/**
 * Wraps `fetch` so every request carries the local desktop Sidecar shared secret.
 * The secret stays in memory: it is never written to `localStorage`.
 */
export function createSidecarAwareFetch(secret: string): FetchLike {
  return (input, init) => {
    const baseHeaders = init?.headers ?? (input instanceof Request ? input.headers : undefined);
    const headers = new Headers(baseHeaders);
    if (!headers.has("x-inkade-sidecar-secret")) {
      headers.set(SIDECAR_SECRET_HEADER, secret);
    }
    return globalThis.fetch(input, { ...init, headers });
  };
}

function getOptionalSidecarFetch(): FetchLike | undefined {
  return inMemorySidecarSecret ? createSidecarAwareFetch(inMemorySidecarSecret) : undefined;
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
      writeStorageString(window.localStorage, DESKTOP_SERVER_URL_KEY, normalizeBaseUrl(trimmed));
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
  if (configured) return configured;
  return `${window.location.origin}${getAppBasePath()}`;
}

function syncSessionStorageToken(key: string, value: string | null): string | null {
  const cleaned = value && value.trim().length > 0 ? value.trim() : null;
  if (typeof window !== "undefined") {
    if (cleaned) writeStorageString(window.sessionStorage, key, cleaned);
    else removeStorageKey(window.sessionStorage, key);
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
  if (!cleaned) setEmbedSessionId(null);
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
  return val ?? undefined;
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
      clearActiveWorkspaceStorageAndCookie();
      clearAllCachedSessionSnapshots();
      // An identity switch must never wipe the previous identity's unsynced drafts/queues without
      // the guard's clearance; a deferred purge leaves them isolated in their own namespace.
      void purgeIdentitySwitchLocalState().catch(() => undefined);
    }
    writeStorageString(window.localStorage, TOKEN_STORAGE_KEY, trimmed);
  } else {
    if (prevToken) clearAllCachedSessionSnapshots();
    removeStorageKey(window.localStorage, TOKEN_STORAGE_KEY);
  }
  resetInkadeClient();
}

export {
  dispatchKeepaliveDocumentUpdate,
  dispatchKeepaliveOutlineBatch,
  type KeepaliveDispatchResult,
} from "./api-keepalive.ts";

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
    const workspaceId = getActiveWorkspaceId();
    const sidecarFetch = getOptionalSidecarFetch();
    cachedClient = createInkadeClient({
      baseUrl: getEffectiveServerBaseUrl(),
      credentials: "include",
      ...(token ? { token } : {}),
      ...(workspaceId ? { workspaceId } : {}),
      ...(sidecarFetch ? { fetch: sidecarFetch } : {}),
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

/**
 * Applies a new identity after an in-place email sign-in/sign-up.
 *
 * The previous identity's local stores are only purged when the session-exit guard proves nothing
 * would be lost; otherwise the old namespace is kept on disk (it is keyed by principal, so the new
 * identity cannot read it) and the deferral is recorded in the content-free audit trail.
 */
async function finalizeEmailAuthSwitch(queryClient?: QueryClient): Promise<void> {
  await purgeIdentitySwitchLocalState();
  clearActiveWorkspaceStorageAndCookie();
  clearAllCachedSessionSnapshots();
  clearQueryClientCache(queryClient);
  setStoredBearerToken(null);
}

export async function signInWithEmail(
  email: string,
  password: string,
  queryClient?: QueryClient,
): Promise<void> {
  await getInkadeClient().auth.signInEmail({ email, password });
  await finalizeEmailAuthSwitch(queryClient);
}

export async function signUpWithEmail(
  name: string,
  email: string,
  password: string,
  queryClient?: QueryClient,
): Promise<void> {
  await getInkadeClient().auth.signUpEmail({ name, email, password });
  await finalizeEmailAuthSwitch(queryClient);
}

/**
 * Signs the current identity out of this browser.
 *
 * This is the only destructive session-exit entry point. Without an explicit `exit` authorization
 * it self-guards: buffered drafts are flushed, every namespace/local draft slot a purge would
 * destroy is inspected, and `SessionExitBlockedError` is thrown (nothing is cleared) whenever any
 * unsynced queue, conflict, dead letter, attachment draft or local draft is still present.
 *
 * `{ kind: "forced_revocation" }` is the separate security path for a credential the server has
 * already revoked: it is never blocked, and it records a closed-set reason (never content).
 */
export async function signOutSession(
  queryClient?: QueryClient,
  exit?: SessionExitAuthorization,
): Promise<void> {
  const authorization = exit ?? (await resolveInlineSessionExitAuthorization());

  await assertSessionExitMayProceed(authorization);

  const desktopToken =
    typeof window !== "undefined"
      ? readStorageString(window.localStorage, DESKTOP_TOKEN_STORAGE_KEY)
      : null;
  const desktopServerUrl =
    typeof window !== "undefined"
      ? readStorageString(window.localStorage, DESKTOP_SERVER_URL_KEY)
      : null;
  const sessionBearerToken =
    typeof window !== "undefined"
      ? readStorageString(window.localStorage, TOKEN_STORAGE_KEY)
      : null;

  try {
    const sidecarFetch = getOptionalSidecarFetch();
    if (desktopToken) {
      await bestEffortRevokeDesktopToken(
        desktopToken,
        desktopServerUrl,
        sessionBearerToken,
        sidecarFetch,
      );
    }
    const signOutClient = desktopServerUrl
      ? createInkadeClient({
          baseUrl: resolveClientBaseUrl(desktopServerUrl),
          credentials: "include",
          ...(sidecarFetch ? { fetch: sidecarFetch } : {}),
        })
      : getInkadeClient();
    await signOutClient.auth.signOut().catch(() => undefined);
  } finally {
    await assertSessionExitMayProceed(authorization);
    recordSessionExitOutcome(authorization);
    await invokeRegisteredWebSyncSessionPurge().catch(() => undefined);
    clearAllAuthStorage();
    clearAllCachedSessionSnapshots();
    resetInkadeClient();
    clearQueryClientCache(queryClient);
  }
}
