import { DEFAULT_SERVER_URL, ignoreExpectedError, sha256Hex } from "@inkade/core/clipper-lite";
import {
  asRecord,
  CLIPPER_LOCAL_SECRETS_KEY,
  CLIPPER_STORAGE_KEY,
  getLocalOnlyArea,
  getSyncOrLocalArea,
  readStored,
} from "./area.ts";

function normalizeClipperScopeServerUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "";
    }
    if (!parsed.host) {
      return "";
    }
    const pathname = parsed.pathname === "/" ? "" : parsed.pathname;
    return `${parsed.protocol}//${parsed.host}${pathname}`.replace(/\/+$/, "");
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return "";
  }
}

const NORMALIZED_DEFAULT_SERVER_URL = normalizeClipperScopeServerUrl(DEFAULT_SERVER_URL);

/**
 * Synthetic scope key for artifacts captured while no connection was configured. It gives the
 * single-writer gate a quarantine slot that can never collide with a real `(serverUrl, token)`.
 */
export const CLIPPER_UNCONFIGURED_SCOPE_KEY = "inkade-unconfigured";

/**
 * Single source of truth for offline queue scope visibility, replay ownership, and quarantine
 * collection. Unscoped / unconfigured items belong solely to the unconfigured (`null`) scope and
 * are fail-closed as foreign whenever a real `(serverUrl, token)` connection is active.
 */
export function matchesClipperQueueScope(
  targetScope: string | undefined,
  activeScope: string | null,
): boolean {
  if (targetScope === undefined || targetScope === CLIPPER_UNCONFIGURED_SCOPE_KEY) {
    return activeScope === null;
  }
  return targetScope === activeScope;
}

/**
 * Computes a deterministic, non-secret fingerprint binding Clipper local state (offline queue,
 * cached tags, drafts) to one `(serverUrl, token)` principal pair.
 */
export function computeClipperConnectionScopeKey(serverUrl: string, token: string): string {
  const normalizedUrl = normalizeClipperScopeServerUrl(serverUrl) || NORMALIZED_DEFAULT_SERVER_URL;
  const trimmedToken = token.trim();
  const tokenDigest = trimmedToken ? sha256Hex(trimmedToken).slice(0, 16) : "anon";
  return `${normalizedUrl}::${tokenDigest}`;
}

export function isClipperConnectionConfigured(serverUrl: string, token: string): boolean {
  if (token.trim().length > 0) return true;
  const normalizedUrl = normalizeClipperScopeServerUrl(serverUrl);
  return normalizedUrl.length > 0 && normalizedUrl !== NORMALIZED_DEFAULT_SERVER_URL;
}

/**
 * Resolves the scope fingerprint of an explicit connection pair, or `null` while the extension has
 * not been paired to a non-default server or principal token yet.
 */
export function resolveClipperConnectionScopeKey(
  serverUrl: string,
  token: string,
): string | null {
  if (!isClipperConnectionConfigured(serverUrl, token)) return null;
  return computeClipperConnectionScopeKey(serverUrl, token);
}

/**
 * Reads the currently configured Clipper connection scope from storage, or `null` if the
 * extension has not been paired to a non-default server or principal token yet.
 */
export async function loadActiveClipperScopeKey(): Promise<string | null> {
  const [localSecrets, rawSettings] = await Promise.all([
    readStored<{ readonly token?: unknown }>(
      getLocalOnlyArea(),
      CLIPPER_LOCAL_SECRETS_KEY,
      asRecord,
      { mirrorToLocalStorage: false },
    ),
    readStored<{ readonly serverUrl?: unknown; readonly token?: unknown }>(
      getSyncOrLocalArea(),
      CLIPPER_STORAGE_KEY,
      asRecord,
    ),
  ]);
  const rawServerUrl =
    typeof rawSettings?.serverUrl === "string" ? rawSettings.serverUrl : DEFAULT_SERVER_URL;
  const rawToken =
    typeof rawSettings?.token === "string" && rawSettings.token.trim()
      ? rawSettings.token.trim()
      : typeof localSecrets?.token === "string"
        ? localSecrets.token.trim()
        : "";
  return resolveClipperConnectionScopeKey(rawServerUrl, rawToken);
}
