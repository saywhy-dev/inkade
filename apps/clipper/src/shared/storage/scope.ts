import { DEFAULT_SERVER_URL, sha256Hex } from "@inkade/core/clipper-lite";
import {
  asRecord,
  CLIPPER_LOCAL_SECRETS_KEY,
  CLIPPER_OFFLINE_QUEUE_KEY,
  CLIPPER_STORAGE_KEY,
  getLocalOnlyArea,
  getSyncOrLocalArea,
  readStored,
  removeStored,
  writeStored,
} from "./area.ts";

export function normalizeClipperScopeServerUrl(raw: string): string {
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
  } catch {
    // intentional-fallback: best-effort parse failed; empty string is a safe fallback
    return "";
  }
}

const NORMALIZED_DEFAULT_SERVER_URL = normalizeClipperScopeServerUrl(DEFAULT_SERVER_URL);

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
  if (!isClipperConnectionConfigured(rawServerUrl, rawToken)) {
    return null;
  }
  return computeClipperConnectionScopeKey(rawServerUrl, rawToken);
}

/**
 * Drops queued offline actions in `CLIPPER_OFFLINE_QUEUE_KEY` that do not belong to `allowedScope`
 * without importing `core/offline-action-registry.ts` so injected `content-page-ui.js` stays lean.
 */
export async function purgeForeignScopeStoredOfflineQueue(allowedScope: string): Promise<number> {
  const area = getLocalOnlyArea();
  const existing = await readStored<unknown[]>(area, CLIPPER_OFFLINE_QUEUE_KEY, (raw) =>
    Array.isArray(raw) ? raw : null,
  );
  if (!existing || existing.length === 0) return 0;
  const kept = existing.filter(
    (item) =>
      typeof item === "object" &&
      item !== null &&
      "targetScope" in item &&
      (item as { readonly targetScope?: unknown }).targetScope === allowedScope,
  );
  if (kept.length === existing.length) return 0;
  if (kept.length === 0) {
    await removeStored(area, CLIPPER_OFFLINE_QUEUE_KEY);
  } else {
    await writeStored(area, CLIPPER_OFFLINE_QUEUE_KEY, kept);
  }
  return existing.length - kept.length;
}
