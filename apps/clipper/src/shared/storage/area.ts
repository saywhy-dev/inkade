import { getWebExt, type WebExtStorageArea } from "../webext.ts";

export const CLIPPER_STORAGE_KEY = "inkade:clipper:settings";
export const CLIPPER_LOCAL_SECRETS_KEY = "inkade:clipper:local-secrets";
export const CLIPPER_TEMPLATES_KEY = "inkade:clipper:templates";
export const CLIPPER_OFFLINE_QUEUE_KEY = "inkade:clipper:offline-queue";
export const CLIPPER_PENDING_PAIRING_KEY = "inkade:clipper:pending-pairing";
export const CLIPPER_TAG_CACHE_KEY = "inkade:clipper:tag-cache";
export const CLIPPER_POPUP_DRAFT_KEY = "inkade:clipper:popup-draft";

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
 */
export async function readStored<T>(
  area: WebExtStorageArea | null,
  key: string,
  parse: (raw: unknown) => T | null,
): Promise<T | null> {
  if (area) {
    try {
      const data = await area.get(key);
      const parsed = parse(data[key]);
      if (parsed !== null) return parsed;
    } catch {
      // fall through to localStorage
    }
  }
  if (typeof globalThis.localStorage !== "undefined") {
    try {
      const raw = globalThis.localStorage.getItem(key);
      if (raw) return parse(JSON.parse(raw) as unknown);
    } catch {
      // ignore unreadable or invalid JSON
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
  if (typeof globalThis.localStorage !== "undefined") {
    try {
      globalThis.localStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
      record(err);
    }
  }
  return error;
}

export async function removeStored(area: WebExtStorageArea | null, key: string): Promise<void> {
  if (area?.remove) {
    try {
      await area.remove(key);
    } catch {
      // ignore
    }
  } else if (area) {
    try {
      await area.set({ [key]: null });
    } catch {
      // ignore
    }
  }
  if (typeof globalThis.localStorage !== "undefined") {
    try {
      globalThis.localStorage.removeItem(key);
    } catch {
      // ignore
    }
  }
}
