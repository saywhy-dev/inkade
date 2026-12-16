import { sha256Hex } from "@inkade/core";
import {
  readBrowserCookieValue,
  readCachedSessionSnapshot,
  SESSION_HINT_COOKIE_NAME,
} from "./session-snapshot.ts";
import { readStorageString } from "./storage.ts";

const AUTH_TOKEN_STORAGE_KEY = "inkade:auth-token";
const DESKTOP_TOKEN_STORAGE_KEY = "inkade:desktop:token";
const EMBED_TOKEN_STORAGE_KEY = "inkade:embed:access_token";

/** Deterministic owner scope token for a raw bearer/desktop credential. */
function ownerKeyForToken(token: string | null | undefined): string | undefined {
  const clean = token?.trim();
  if (!clean) return undefined;
  return `tok:${sha256Hex(clean).slice(0, 16)}`;
}

/**
 * Resolves the current browser identity's draft owner key from the same credential/session signals
 * every draft storage uses. Returns `undefined` only when no identity signal exists at all.
 */
export function resolveCurrentDraftOwnerKey(
  workspaceScope?: string,
  explicitToken?: string | null,
): string | undefined {
  const fromExplicit = ownerKeyForToken(explicitToken);
  if (fromExplicit) return fromExplicit;
  if (typeof window === "undefined") return undefined;

  const embedToken = readStorageString(window.sessionStorage, EMBED_TOKEN_STORAGE_KEY);
  const embedOwner = ownerKeyForToken(embedToken);
  if (embedOwner) return embedOwner;

  const authToken = readStorageString(window.localStorage, AUTH_TOKEN_STORAGE_KEY);
  const authOwner = ownerKeyForToken(authToken);
  if (authOwner) return authOwner;

  const desktopToken = readStorageString(window.localStorage, DESKTOP_TOKEN_STORAGE_KEY);
  const desktopOwner = ownerKeyForToken(desktopToken);
  if (desktopOwner) return desktopOwner;

  const snapshot = readCachedSessionSnapshot(workspaceScope);
  if (snapshot?.authBinding?.mode === "cookie" && snapshot.authBinding.principalHint) {
    return `cookie:${snapshot.authBinding.principalHint}`;
  }
  if (snapshot?.authBinding?.mode === "local-auto") {
    return `local:${snapshot.whoami.workspaceId}`;
  }
  const cookieHint = readBrowserCookieValue(SESSION_HINT_COOKIE_NAME);
  if (cookieHint) return `cookie:${cookieHint}`;
  return undefined;
}

/**
 * Fail-closed owner validation for persisted local drafts: a draft carrying an ownerKey is readable
 * only by that exact identity; an unowned legacy draft is readable only while no identity exists.
 */
export function doesDraftOwnerMatch(
  storedOwnerKey: unknown,
  currentOwnerKey: string | undefined,
): boolean {
  const stored = typeof storedOwnerKey === "string" ? storedOwnerKey.trim() : "";
  if (!stored) return currentOwnerKey === undefined;
  return currentOwnerKey !== undefined && stored === currentOwnerKey;
}
