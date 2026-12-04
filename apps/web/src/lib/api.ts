import { createInkadeClient, InkadeClient } from "@inkade/sdk";
import type { QueryClient } from "@tanstack/react-query";
import { getAppBasePath, withBasePath } from "./base-path.ts";
import {
  clearMobileShellInjectedToken,
  getMobileShellInjectedToken,
  isNativeMobileShell,
  postToNativeShell,
} from "./mobile-shell.ts";

export const TOKEN_STORAGE_KEY = "inkade:auth-token";
export const DESKTOP_TOKEN_STORAGE_KEY = "inkade:desktop:token";
export const DESKTOP_SPACE_ID_KEY = "inkade:desktop:spaceId";
export const DESKTOP_SERVER_URL_KEY = "inkade:desktop:serverUrl";
export const EMBED_SESSION_TOKEN_KEY = "inkade:embed:access_token";
export const EMBED_SESSION_ID_KEY = "inkade:embed:session_id";

let inMemoryEmbedToken: string | null = null;
let inMemoryEmbedSessionId: string | null = null;

function readStorageValue(storage: Storage | undefined, key: string): string | null {
  if (!storage) return null;
  try {
    const val = storage.getItem(key);
    if (val && val.trim().length > 0) return val.trim();
  } catch {
    // ignore storage errors
  }
  return null;
}

function removeStorageKey(storage: Storage | undefined, key: string): void {
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // ignore storage errors
  }
}

function clearQueryClientCache(queryClient?: QueryClient): void {
  if (!queryClient) return;
  queryClient.clear();
  queryClient.getMutationCache().clear();
}

function clearAllAuthStorage(): void {
  inMemoryEmbedToken = null;
  inMemoryEmbedSessionId = null;
  if (typeof window === "undefined") return;
  removeStorageKey(window.localStorage, TOKEN_STORAGE_KEY);
  removeStorageKey(window.localStorage, DESKTOP_TOKEN_STORAGE_KEY);
  removeStorageKey(window.localStorage, DESKTOP_SPACE_ID_KEY);
  removeStorageKey(window.sessionStorage, EMBED_SESSION_TOKEN_KEY);
  removeStorageKey(window.sessionStorage, EMBED_SESSION_ID_KEY);
}

function resolveDesktopApiUrl(path: string, desktopServerUrl: string | null): string {
  if (desktopServerUrl && /^https?:\/\//i.test(desktopServerUrl)) {
    return `${desktopServerUrl.replace(/\/+$/, "")}${path}`;
  }
  return withBasePath(path);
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

export function getApiBaseUrl(): string {
  if (typeof window === "undefined") return getAppBasePath();
  return `${window.location.origin}${getAppBasePath()}`;
}

export function setEmbedSessionId(sessionId: string | null): void {
  const cleaned = sessionId && sessionId.trim().length > 0 ? sessionId.trim() : null;
  inMemoryEmbedSessionId = cleaned;
  if (typeof window !== "undefined") {
    try {
      if (cleaned) {
        window.sessionStorage.setItem(EMBED_SESSION_ID_KEY, cleaned);
      } else {
        window.sessionStorage.removeItem(EMBED_SESSION_ID_KEY);
      }
    } catch {
      // ignore storage errors
    }
  }
}

export function getEmbedSessionId(): string | null {
  if (inMemoryEmbedSessionId) return inMemoryEmbedSessionId;
  if (typeof window === "undefined") return null;
  try {
    const val = window.sessionStorage.getItem(EMBED_SESSION_ID_KEY);
    if (val && val.trim().length > 0) {
      inMemoryEmbedSessionId = val.trim();
      return inMemoryEmbedSessionId;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

export function setEmbedAccessToken(token: string | null): void {
  const cleaned = token && token.trim().length > 0 ? token.trim() : null;
  inMemoryEmbedToken = cleaned;
  if (!cleaned) {
    setEmbedSessionId(null);
  }
  if (typeof window !== "undefined") {
    try {
      if (cleaned) {
        window.sessionStorage.setItem(EMBED_SESSION_TOKEN_KEY, cleaned);
      } else {
        window.sessionStorage.removeItem(EMBED_SESSION_TOKEN_KEY);
      }
    } catch {
      // ignore storage errors
    }
  }
  resetInkadeClient();
}

export function getStoredBearerToken(): string | undefined {
  if (inMemoryEmbedToken) return inMemoryEmbedToken;
  if (typeof window === "undefined") return undefined;
  try {
    const embedSession = window.sessionStorage.getItem(EMBED_SESSION_TOKEN_KEY);
    if (embedSession && embedSession.trim().length > 0) {
      inMemoryEmbedToken = embedSession.trim();
      return inMemoryEmbedToken;
    }
    const val = window.localStorage.getItem(TOKEN_STORAGE_KEY);
    if (val && val.trim().length > 0) return val.trim();
  } catch {
    // ignore storage errors
  }
  return getMobileShellInjectedToken();
}

export function setStoredBearerToken(token: string | null): void {
  if (token === null) {
    inMemoryEmbedToken = null;
    inMemoryEmbedSessionId = null;
  }
  if (typeof window === "undefined") return;
  try {
    if (token === null) {
      window.sessionStorage.removeItem(EMBED_SESSION_TOKEN_KEY);
      window.sessionStorage.removeItem(EMBED_SESSION_ID_KEY);
    }
    if (token && token.trim().length > 0) {
      window.localStorage.setItem(TOKEN_STORAGE_KEY, token.trim());
    } else {
      window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
  resetInkadeClient();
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
    cachedClient = createInkadeClient({
      baseUrl: getAppBasePath(),
      credentials: "include",
      ...(token ? { token } : {}),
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

export async function signInWithEmail(
  email: string,
  password: string,
  queryClient?: QueryClient,
): Promise<void> {
  const res = await fetch(withBasePath("/api/auth/sign-in/email"), {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(data?.message ?? `Sign-in failed (${res.status})`);
  }
  clearQueryClientCache(queryClient);
  setStoredBearerToken(null);
}

export async function signUpWithEmail(
  name: string,
  email: string,
  password: string,
  queryClient?: QueryClient,
): Promise<void> {
  const res = await fetch(withBasePath("/api/auth/sign-up/email"), {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, email, password }),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(data?.message ?? `Sign-up failed (${res.status})`);
  }
  clearQueryClientCache(queryClient);
  setStoredBearerToken(null);
}

export async function signOutSession(queryClient?: QueryClient): Promise<void> {
  const desktopToken =
    typeof window !== "undefined"
      ? readStorageValue(window.localStorage, DESKTOP_TOKEN_STORAGE_KEY)
      : null;
  const desktopServerUrl =
    typeof window !== "undefined"
      ? readStorageValue(window.localStorage, DESKTOP_SERVER_URL_KEY)
      : null;
  const sessionBearerToken =
    typeof window !== "undefined" ? readStorageValue(window.localStorage, TOKEN_STORAGE_KEY) : null;

  try {
    if (desktopToken) {
      await bestEffortRevokeDesktopToken(desktopToken, desktopServerUrl, sessionBearerToken);
    }
    await fetch(withBasePath("/api/auth/sign-out"), {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    }).catch(() => undefined);
  } finally {
    clearAllAuthStorage();
    clearMobileShellInjectedToken();
    resetInkadeClient();
    clearQueryClientCache(queryClient);
    if (isNativeMobileShell()) {
      postToNativeShell({ kind: "sign_out" });
    }
  }
}
