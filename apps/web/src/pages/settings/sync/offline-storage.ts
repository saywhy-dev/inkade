export const INKADE_YJS_DB_PREFIX = "inkade-yjs:";

export interface OfflineStorageSnapshot {
  readonly supported: boolean;
  readonly usage: number;
  readonly quota: number;
  readonly dbNames: readonly string[] | null;
}

export async function readLocalStorageSnapshot(): Promise<OfflineStorageSnapshot> {
  let supported = false;
  let usage = 0;
  let quota = 0;
  if (typeof navigator !== "undefined" && navigator.storage?.estimate) {
    try {
      const estimate = await navigator.storage.estimate();
      supported = true;
      usage = estimate.usage ?? 0;
      quota = estimate.quota ?? 0;
    } catch {
      supported = false;
    }
  }

  let dbNames: readonly string[] | null = null;
  if (typeof globalThis.indexedDB !== "undefined") {
    const idb = globalThis.indexedDB as IDBFactory & {
      databases?: () => Promise<Array<{ name?: string }>>;
    };
    if (typeof idb.databases === "function") {
      try {
        const list = await idb.databases();
        dbNames = list
          .map((item) => item.name ?? "")
          .filter((name) => name.startsWith(INKADE_YJS_DB_PREFIX));
      } catch {
        dbNames = null;
      }
    }
  }

  return { supported, usage, quota, dbNames };
}

export function deleteIndexedDbByName(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (typeof globalThis.indexedDB === "undefined") {
      resolve();
      return;
    }
    const req = globalThis.indexedDB.deleteDatabase(name);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error("Failed to delete IndexedDB store"));
    req.onblocked = () => resolve();
  });
}
