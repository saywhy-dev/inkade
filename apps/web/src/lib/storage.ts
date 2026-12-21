import type { StateStorage } from "zustand/middleware";

export function readStorageRaw(storage: Storage | undefined, key: string): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
    return null;
  }
}

export function readStorageString(storage: Storage | undefined, key: string): string | null {
  const raw = readStorageRaw(storage, key);
  if (!raw) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function writeStorageString(
  storage: Storage | undefined,
  key: string,
  value: string,
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    // intentional-fallback: best-effort check failed; treat as false
    return false;
  }
}

export function removeStorageKey(storage: Storage | undefined, key: string): void {
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // ignore storage errors in restricted contexts
  }
}

export function readStorageJson(storage: Storage | undefined, key: string): unknown;
export function readStorageJson<T>(
  storage: Storage | undefined,
  key: string,
  parse: (raw: unknown) => T | null,
): T | null;
export function readStorageJson<T>(
  storage: Storage | undefined,
  key: string,
  parse?: (raw: unknown) => T | null,
): unknown {
  const raw = readStorageRaw(storage, key);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parse ? parse(parsed) : parsed;
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
    return null;
  }
}

export function writeStorageJson(
  storage: Storage | undefined,
  key: string,
  value: unknown,
): boolean {
  try {
    return writeStorageString(storage, key, JSON.stringify(value));
  } catch {
    // intentional-fallback: best-effort check failed; treat as false
    return false;
  }
}

function defaultLocalStorage(): Storage | undefined {
  return typeof window !== "undefined" ? window.localStorage : undefined;
}

export function readLocalStorageJson(key: string): unknown;
export function readLocalStorageJson<T>(
  key: string,
  parse: (raw: unknown) => T | null,
): T | null;
export function readLocalStorageJson<T>(
  key: string,
  parse?: (raw: unknown) => T | null,
): unknown {
  const storage = defaultLocalStorage();
  return parse ? readStorageJson(storage, key, parse) : readStorageJson(storage, key);
}

export function writeLocalStorageJson(key: string, value: unknown): boolean {
  return writeStorageJson(defaultLocalStorage(), key, value);
}

export function createSafeWebStorage(
  getStorage: () => Storage | undefined = defaultLocalStorage,
): StateStorage {
  return {
    getItem: (name) => readStorageRaw(getStorage(), name),
    setItem: (name, value) => {
      writeStorageString(getStorage(), name, value);
    },
    removeItem: (name) => {
      removeStorageKey(getStorage(), name);
    },
  };
}

export function removeLocalStorageKey(key: string): void {
  if (typeof window === "undefined") return;
  removeStorageKey(window.localStorage, key);
}

export function removeStorageKeysByPrefix(
  storage: Storage | undefined,
  prefixes: readonly string[],
): void {
  if (!storage || prefixes.length === 0) return;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key && prefixes.some((prefix) => key.startsWith(prefix))) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      removeStorageKey(storage, key);
    }
  } catch {
    // ignore storage iteration errors in restricted contexts
  }
}
