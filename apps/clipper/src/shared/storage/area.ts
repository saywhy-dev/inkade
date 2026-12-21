import { ignoreExpectedError } from "@inkade/core/worker-safe";
import { getWebExt, type WebExtStorageArea } from "../webext.ts";

export const CLIPPER_STORAGE_KEY = "inkade:clipper:settings";
export const CLIPPER_LOCAL_SECRETS_KEY = "inkade:clipper:local-secrets";
export const CLIPPER_TEMPLATES_KEY = "inkade:clipper:templates";
export const CLIPPER_OFFLINE_QUEUE_KEY = "inkade:clipper:offline-queue";
export const CLIPPER_SYNC_CLIENT_STATE_KEY = `${CLIPPER_OFFLINE_QUEUE_KEY}:sync-client`;
export const CLIPPER_STORAGE_MIGRATION_KEY = "inkade:clipper:storage-migration-v3-v4";
export const CLIPPER_OFFLINE_QUEUE_V3_BACKUP_KEY = "inkade:clipper:offline-queue-v3-backup";
export const CLIPPER_SYNC_CLIENT_V3_BACKUP_KEY =
  "inkade:clipper:offline-queue:sync-client-v3-backup";
export const CLIPPER_OFFLINE_QUEUE_QUARANTINE_KEY =
  "inkade:clipper:offline-queue-migration-quarantine";
/**
 * Monotonically increasing revision of the offline queue / connection scope, advanced by the
 * background single writer on every queue or scope write. UI surfaces order snapshots by it.
 */
export const CLIPPER_OFFLINE_QUEUE_REVISION_KEY = "inkade:clipper:offline-queue-revision";
export const CLIPPER_PENDING_PAIRING_KEY = "inkade:clipper:pending-pairing";
export const CLIPPER_TAG_CACHE_KEY = "inkade:clipper:tag-cache";
export const CLIPPER_POPUP_DRAFT_KEY = "inkade:clipper:popup-draft";
export const CLIPPER_ADE_DRAFT_KEY = "inkade:clipper:ade-draft";
/**
 * Per-scope quarantine of queued offline actions, drafts and workspace tags that belonged to a
 * connection the extension is no longer paired to. Slots are keyed by the exact connection scope
 * fingerprint, so a new identity can never read, flush or overwrite another identity's slot.
 */
export const CLIPPER_SCOPE_QUARANTINE_KEY = "inkade:clipper:scope-quarantine";
/** Non-secret, per-scope cache of the last server-verified identity (`whoami`) for the gate. */
export const CLIPPER_VERIFIED_IDENTITY_KEY = "inkade:clipper:verified-identity";

export function getSyncOrLocalArea(): WebExtStorageArea | null {
  const ext = getWebExt();
  return ext?.storage?.sync ?? ext?.storage?.local ?? null;
}

export function getLocalOnlyArea(): WebExtStorageArea | null {
  const ext = getWebExt();
  return ext?.storage?.local ?? null;
}

export function getSessionOrLocalArea(): WebExtStorageArea | null {
  const ext = getWebExt();
  return ext?.storage?.session ?? ext?.storage?.local ?? null;
}

/** Narrows an unknown storage value to an object of the expected shape. */
export function asRecord<T>(raw: unknown): T | null {
  return raw && typeof raw === "object" ? (raw as T) : null;
}

/**
 * True inside an arbitrary host page (content scripts): `window.localStorage` is that page's
 * storage, readable and writable by the page itself, so the clipper must never use it there.
 */
function isHostedWebpageContext(): boolean {
  if (typeof window === "undefined") return false;
  return /^https?:$/i.test(window.location?.protocol ?? "");
}

function shouldMirrorToLocalStorage(
  area: WebExtStorageArea | null,
  key: string,
  override: boolean | undefined,
): boolean {
  if (typeof globalThis.localStorage === "undefined") return false;
  if (isHostedWebpageContext()) return false;
  // Secrets stay in extension storage; the localStorage mirror is plaintext and page-shared.
  if (area && key === CLIPPER_LOCAL_SECRETS_KEY) return false;
  return override ?? true;
}

function classifyStorageError(err: unknown): "quota_exceeded" | "storage_error" {
  if (
    typeof err === "object" &&
    err !== null &&
    "name" in err &&
    (err.name === "QuotaExceededError" || err.name === "NS_ERROR_DOM_QUOTA_REACHED")
  ) {
    return "quota_exceeded";
  }
  if (err instanceof Error && /quota/i.test(err.message)) {
    return "quota_exceeded";
  }
  return "storage_error";
}

/**
 * Reads `key` from the extension storage area when available, falling back to
 * `localStorage` (UI pages without extension APIs). `parse` returns null to reject a value.
 * The `localStorage` mirror is skipped inside host pages and for the secrets key.
 */
export async function readStored<T>(
  area: WebExtStorageArea | null,
  key: string,
  parse: (raw: unknown) => T | null,
  options?: { readonly mirrorToLocalStorage?: boolean | undefined },
): Promise<T | null> {
  if (area) {
    try {
      const data = await area.get(key);
      const parsed = parse(data[key]);
      if (parsed !== null) return parsed;
    } catch {
      // intentional-fallback: extension storage read failed; fall through to localStorage/null
    }
  }
  if (shouldMirrorToLocalStorage(area, key, options?.mirrorToLocalStorage)) {
    try {
      const raw = globalThis.localStorage.getItem(key);
      if (raw) return parse(JSON.parse(raw) as unknown);
    } catch {
      // intentional-fallback: localStorage read/parse failed; absence is a valid fallback
    }
  }
  return null;
}

/**
 * Writes `key` to the extension storage area and to `localStorage`, returning the most
 * severe write error so quota surfacing stays possible for the offline queue.
 */
export async function writeStored<T>(
  area: WebExtStorageArea | null,
  key: string,
  value: T,
  options?: { readonly mirrorToLocalStorage?: boolean | undefined },
): Promise<"quota_exceeded" | "storage_error" | null> {
  let error: "quota_exceeded" | "storage_error" | null = null;
  const record = (err: unknown): void => {
    const classified = classifyStorageError(err);
    if (error === null || classified === "quota_exceeded") {
      error = classified;
    }
  };

  if (area) {
    try {
      await area.set({ [key]: value });
    } catch (err) {
      record(err);
    }
  }
  if (shouldMirrorToLocalStorage(area, key, options?.mirrorToLocalStorage)) {
    try {
      globalThis.localStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
      record(err);
    }
  }
  return error;
}

export function mirrorKeyToLocalStorage(
  area: WebExtStorageArea | null,
  key: string,
  value: unknown,
): void {
  if (!shouldMirrorToLocalStorage(area, key, undefined)) return;
  try {
    globalThis.localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    ignoreExpectedError(err, "cleanup_best_effort");
  }
}

export function removeMirrorKeyFromLocalStorage(
  area: WebExtStorageArea | null,
  key: string,
): void {
  if (!shouldMirrorToLocalStorage(area, key, undefined)) return;
  try {
    globalThis.localStorage.removeItem(key);
  } catch (err) {
    ignoreExpectedError(err, "cleanup_best_effort");
  }
}

export async function removeStored(
  area: WebExtStorageArea | null,
  key: string,
  options?: { readonly mirrorToLocalStorage?: boolean | undefined },
): Promise<void> {
  if (area?.remove) {
    try {
      await area.remove(key);
    } catch {
      // intentional-fallback: best-effort extension storage remove failed
    }
  } else if (area) {
    try {
      await area.set({ [key]: null });
    } catch {
      // intentional-fallback: best-effort extension storage clear failed
    }
  }
  if (shouldMirrorToLocalStorage(area, key, options?.mirrorToLocalStorage)) {
    try {
      globalThis.localStorage.removeItem(key);
    } catch {
      // intentional-fallback: best-effort localStorage remove failed
    }
  }
}
