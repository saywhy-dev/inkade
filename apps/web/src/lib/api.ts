import { normalizeBaseUrl } from "@inkade/core";
import { createInkadeClient, InkadeClient } from "@inkade/sdk";
import type { QueryClient } from "@tanstack/react-query";
import { getAppBasePath, withBasePath } from "./base-path.ts";
import {
  clearMobileShellInjectedToken,
  getMobileShellInjectedToken,
  isNativeMobileShell,
  postToNativeShell,
} from "./mobile-shell.ts";
import { readStorageString, removeStorageKey, writeStorageString } from "./storage.ts";

export const TOKEN_STORAGE_KEY = "inkade:auth-token";
export const DESKTOP_TOKEN_STORAGE_KEY = "inkade:desktop:token";
export const DESKTOP_SPACE_ID_KEY = "inkade:desktop:spaceId";
export const DESKTOP_SERVER_URL_KEY = "inkade:desktop:serverUrl";
export const EMBED_SESSION_TOKEN_KEY = "inkade:embed:access_token";
export const EMBED_SESSION_ID_KEY = "inkade:embed:session_id";

let inMemoryEmbedToken: string | null = null;
let inMemoryEmbedSessionId: string | null = null;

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
    return `${normalizeBaseUrl(desktopServerUrl)}${path}`;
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
    writeStorageString(window.localStorage, TOKEN_STORAGE_KEY, trimmed);
  } else {
    removeStorageKey(window.localStorage, TOKEN_STORAGE_KEY);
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

async function submitEmailAuthRequest(
  path: string,
  payload: Record<string, string>,
  fallbackLabel: string,
  queryClient?: QueryClient,
): Promise<void> {
  const res = await fetch(withBasePath(path), {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(data?.message ?? `${fallbackLabel} (${res.status})`);
  }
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
