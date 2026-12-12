export interface MemoryStorageArea {
  readonly store: Record<string, unknown>;
  get: (keys?: string | readonly string[] | Record<string, unknown> | null) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
  remove: (keys: string | readonly string[]) => Promise<void>;
  clear: () => Promise<void>;
}

function createMemoryStorageArea(
  initial: Record<string, unknown> = {},
): MemoryStorageArea {
  const store: Record<string, unknown> = { ...initial };
  return {
    store,
    get(keys?: string | readonly string[] | Record<string, unknown> | null) {
      if (keys == null) return Promise.resolve({ ...store });
      if (typeof keys === "string") {
        return Promise.resolve(keys in store ? { [keys]: store[keys] } : {});
      }
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const k of keys as readonly string[]) {
          if (k in store) out[k] = store[k];
        }
        return Promise.resolve(out);
      }
      const out: Record<string, unknown> = {};
      for (const [k, def] of Object.entries(keys)) {
        out[k] = k in store ? store[k] : def;
      }
      return Promise.resolve(out);
    },
    set(items: Record<string, unknown>) {
      Object.assign(store, items);
      return Promise.resolve();
    },
    remove(keys: string | readonly string[]) {
      const list = typeof keys === "string" ? [keys] : keys;
      for (const k of list) delete store[k];
      return Promise.resolve();
    },
    clear() {
      for (const k of Object.keys(store)) delete store[k];
      return Promise.resolve();
    },
  };
}

export interface StorageChangeRecord {
  readonly oldValue?: unknown;
  readonly newValue?: unknown;
}

export interface InstalledWebExtMock {
  readonly local: MemoryStorageArea;
  readonly sync: MemoryStorageArea;
  readonly session: MemoryStorageArea;
  readonly sentMessages: unknown[];
  readonly openedTabs: Array<Record<string, unknown>>;
  readonly badgeTexts: Array<Record<string, unknown>>;
  readonly executedScripts: Array<Record<string, unknown>>;
  readonly chromeMock: Record<string, unknown>;
  /** Dispatches a `chrome.storage.onChanged` event to every registered listener. */
  emitStorageChanged(
    changes: Record<string, StorageChangeRecord>,
    areaName?: string,
  ): void;
  /** Number of currently registered `chrome.storage.onChanged` listeners. */
  readonly storageChangeListenerCount: number;
  restore(): void;
}

/**
 * Installs a deterministic `globalThis.chrome` WebExtension mock and restores
 * the previous descriptor cleanly on `restore()`.
 */
export function installWebExtMock(overrides?: {
  readonly runtimeSendMessage?: ((msg: unknown) => Promise<unknown>) | undefined;
  readonly tabsQuery?: ((query: Record<string, unknown>) => Promise<unknown[]>) | undefined;
  readonly tabsSendMessage?: ((tabId: number, msg: unknown) => Promise<unknown>) | undefined;
  readonly tabsGet?: ((tabId: number) => Promise<unknown>) | undefined;
  readonly local?: MemoryStorageArea | undefined;
  readonly sync?: MemoryStorageArea | undefined;
  readonly session?: MemoryStorageArea | undefined;
}): InstalledWebExtMock {
  const prevChromeDesc = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  const prevBrowserDesc = Object.getOwnPropertyDescriptor(globalThis, "browser");
  const local = overrides?.local ?? createMemoryStorageArea();
  const sync = overrides?.sync ?? createMemoryStorageArea();
  const session = overrides?.session ?? createMemoryStorageArea();
  const sentMessages: unknown[] = [];
  const openedTabs: Array<Record<string, unknown>> = [];
  const badgeTexts: Array<Record<string, unknown>> = [];
  const executedScripts: Array<Record<string, unknown>> = [];
  const storageChangeListeners = new Set<
    (changes: Record<string, StorageChangeRecord>, areaName: string) => void
  >();

  delete (globalThis as Record<string, unknown>)["browser"];

  const chromeMock: Record<string, unknown> = {
    storage: {
      local,
      sync,
      session,
      onChanged: {
        addListener: (
          listener: (changes: Record<string, StorageChangeRecord>, areaName: string) => void,
        ) => {
          storageChangeListeners.add(listener);
        },
        removeListener: (
          listener: (changes: Record<string, StorageChangeRecord>, areaName: string) => void,
        ) => {
          storageChangeListeners.delete(listener);
        },
      },
    },
    runtime: {
      id: "inkade-test-ext",
      lastError: undefined,
      sendMessage: async (msg: unknown) => {
        sentMessages.push(msg);
        if (overrides?.runtimeSendMessage) {
          return await overrides.runtimeSendMessage(msg);
        }
        return { ok: true };
      },
      openOptionsPage: async () => {},
      onMessage: {
        addListener: () => {},
        removeListener: () => {},
      },
    },
    tabs: {
      query: async (q: Record<string, unknown>) =>
        overrides?.tabsQuery ? await overrides.tabsQuery(q) : [],
      get: async (tabId: number) =>
        overrides?.tabsGet
          ? await overrides.tabsGet(tabId)
          : { id: tabId, url: "https://example.com/article", title: "Example" },
      create: (opts: Record<string, unknown>) => {
        openedTabs.push(opts);
        return Promise.resolve({ id: openedTabs.length, ...opts });
      },
      sendMessage: async (tabId: number, msg: unknown) => {
        sentMessages.push({ tabId, msg });
        if (overrides?.tabsSendMessage) {
          return await overrides.tabsSendMessage(tabId, msg);
        }
        return { ok: true };
      },
    },
    action: {
      setBadgeText: (opts: Record<string, unknown>) => {
        badgeTexts.push(opts);
        return Promise.resolve();
      },
      setBadgeBackgroundColor: () => Promise.resolve(),
    },
    scripting: {
      executeScript: (opts: Record<string, unknown>) => {
        executedScripts.push(opts);
        return Promise.resolve([{ result: true }]);
      },
    },
  };

  Object.defineProperty(globalThis, "chrome", {
    configurable: true,
    writable: true,
    value: chromeMock,
  });

  let restored = false;
  return {
    local,
    sync,
    session,
    sentMessages,
    openedTabs,
    badgeTexts,
    executedScripts,
    chromeMock,
    emitStorageChanged(changes, areaName = "local") {
      for (const listener of [...storageChangeListeners]) listener(changes, areaName);
    },
    get storageChangeListenerCount() {
      return storageChangeListeners.size;
    },
    restore(): void {
      storageChangeListeners.clear();
      if (restored) return;
      restored = true;
      if (prevChromeDesc) {
        Object.defineProperty(globalThis, "chrome", prevChromeDesc);
      } else {
        delete (globalThis as Record<string, unknown>)["chrome"];
      }
      if (prevBrowserDesc) {
        Object.defineProperty(globalThis, "browser", prevBrowserDesc);
      } else {
        delete (globalThis as Record<string, unknown>)["browser"];
      }
    },
  };
}
