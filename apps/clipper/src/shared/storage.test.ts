import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { asSpaceId, clipperTemplateSchema } from "@inkade/core";
import type { ClipperOfflineQueueItem } from "./storage/types.ts";
import {
  CLIPPER_LOCAL_SECRETS_KEY,
  CLIPPER_OFFLINE_QUEUE_KEY,
  CLIPPER_PENDING_PAIRING_KEY,
  CLIPPER_POPUP_DRAFT_KEY,
  CLIPPER_STORAGE_KEY,
} from "./storage/area.ts";
import {
  DEFAULT_CLIPPER_SETTINGS,
  formatTagsCsv,
  loadClipperSettings,
  normalizeServerUrl,
  parseTagsCsv,
  resolveWebAppBaseUrl,
  resolveWebAppDocUrl,
  saveClipperSettings,
} from "./storage/settings.ts";
import { loadStoredClipperTemplates, saveStoredClipperTemplates } from "./storage/templates.ts";
import { loadOfflineQueueItems, saveOfflineQueueItems } from "./storage/offline-queue.ts";
import {
  clearPendingPairingSession,
  loadPendingPairingSession,
  savePendingPairingSession,
} from "./storage/pairing.ts";
import { clearPopupDraft, loadPopupDraft, savePopupDraft } from "./storage/popup-draft.ts";

function createMemoryStorageArea() {
  const store: Record<string, unknown> = {};
  return {
    store,
    get(keys?: string | readonly string[] | null) {
      if (!keys) return Promise.resolve({ ...store });
      const list: readonly string[] = typeof keys === "string" ? [keys] : keys;
      const out: Record<string, unknown> = {};
      for (const k of list) {
        if (k in store) out[k] = store[k];
      }
      return Promise.resolve(out);
    },
    set(items: Record<string, unknown>) {
      Object.assign(store, items);
      return Promise.resolve();
    },
    remove(keys: string | readonly string[]) {
      const list: readonly string[] = typeof keys === "string" ? [keys] : keys;
      for (const k of list) delete store[k];
      return Promise.resolve();
    },
  };
}

function createMemoryLocalStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

const SAMPLE_QUEUE_ITEM: ClipperOfflineQueueItem = {
  id: "oq_1",
  kind: "ingest-url",
  label: "Example",
  createdAt: "2026-12-01T00:00:00.000Z",
  attempts: 0,
  payload: {
    url: "https://example.com/article",
    tags: ["reading"],
  },
};

describe("@inkade/clipper shared storage", () => {
  let prevChrome: unknown;
  let prevBrowser: unknown;
  let prevLocalStorage: PropertyDescriptor | undefined;

  beforeEach(() => {
    const g = globalThis as unknown as {
      chrome?: unknown;
      browser?: unknown;
      localStorage?: Storage;
    };
    prevChrome = g.chrome;
    prevBrowser = g.browser;
    prevLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    delete g.chrome;
    delete g.browser;
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryLocalStorage(),
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    const g = globalThis as unknown as {
      chrome?: unknown;
      browser?: unknown;
    };
    if (prevChrome !== undefined) g.chrome = prevChrome;
    else delete g.chrome;
    if (prevBrowser !== undefined) g.browser = prevBrowser;
    else delete g.browser;
    if (prevLocalStorage) {
      Object.defineProperty(globalThis, "localStorage", prevLocalStorage);
    } else {
      delete (globalThis as unknown as { localStorage?: Storage }).localStorage;
    }
  });

  test("url and tag helpers normalize inputs consistently", () => {
    expect(normalizeServerUrl("  https://inkade.app/// ")).toBe("https://inkade.app");
    expect(
      resolveWebAppBaseUrl({
        serverUrl: "https://api.inkade.app/",
        webAppUrl: "https://web.inkade.app/",
      }),
    ).toBe("https://web.inkade.app");
    expect(
      resolveWebAppBaseUrl({
        serverUrl: "https://api.inkade.app/",
        webAppUrl: "",
      }),
    ).toBe("https://api.inkade.app");
    expect(
      resolveWebAppDocUrl(
        { serverUrl: "https://api.inkade.app", webAppUrl: "" },
        "doc/a b",
      ),
    ).toBe("https://api.inkade.app/docs/doc%2Fa%20b");
    expect(parseTagsCsv(" #ai, local-first，#ai , #crdt ")).toEqual([
      "ai",
      "local-first",
      "crdt",
    ]);
    expect(formatTagsCsv(["ai", "crdt"])).toBe("ai, crdt");
  });

  test("loadClipperSettings and saveClipperSettings separate sync settings from local secrets", async () => {
    const syncArea = createMemoryStorageArea();
    const localArea = createMemoryStorageArea();
    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: { sync: syncArea, local: localArea },
    };

    const initial = await loadClipperSettings();
    expect(initial.serverUrl).toBe(DEFAULT_CLIPPER_SETTINGS.serverUrl);
    expect(initial.token).toBe("");

    const saved = await saveClipperSettings({
      serverUrl: "https://notes.example.com/",
      token: "  tok_secret_123  ",
      defaultSpaceId: asSpaceId("spc_work"),
      defaultTags: ["web", " ", "notes"],
      readerFontSize: 99,
      aiProvider: {
        enabled: true,
        kind: "anthropic",
        baseUrl: "https://api.anthropic.com/",
        model: "claude-3-7-sonnet",
        apiKey: "  sk-ant-secret  ",
      },
    });

    expect(saved.serverUrl).toBe("https://notes.example.com");
    expect(saved.token).toBe("tok_secret_123");
    expect(saved.defaultTags).toEqual(["web", "notes"]);
    expect(saved.readerFontSize).toBe(24);
    expect(saved.aiProvider.apiKey).toBe("sk-ant-secret");

    const syncedPayload = syncArea.store[CLIPPER_STORAGE_KEY] as {
      aiProvider: { apiKey: string };
    };
    expect(syncedPayload.aiProvider.apiKey).toBe("");
    expect(localArea.store[CLIPPER_LOCAL_SECRETS_KEY]).toEqual({
      token: "tok_secret_123",
      aiApiKey: "sk-ant-secret",
    });

    const reloaded = await loadClipperSettings();
    expect(reloaded.token).toBe("tok_secret_123");
    expect(reloaded.aiProvider.apiKey).toBe("sk-ant-secret");
  });

  test("templates, pairing session, and popup draft round-trip and respect TTL", async () => {
    const localArea = createMemoryStorageArea();
    const sessionArea = createMemoryStorageArea();
    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: { local: localArea, session: sessionArea },
    };

    const template = clipperTemplateSchema.parse({
      id: "tpl_1",
      name: "Article",
      spaceId: "spc_1",
      tags: ["clip"],
      titleTemplate: "{{title}}",
      bodyTemplate: "{{markdown}}",
      properties: [],
      behavior: "create",
    });
    await saveStoredClipperTemplates([template]);
    const loadedTemplates = await loadStoredClipperTemplates();
    expect(loadedTemplates).toHaveLength(1);
    expect(loadedTemplates?.[0]?.id).toBe("tpl_1");

    await savePendingPairingSession({
      nonce: "nonce_1",
      expectedOrigin: "https://inkade.app",
      createdAt: Date.now(),
    });
    expect((await loadPendingPairingSession())?.nonce).toBe("nonce_1");
    await clearPendingPairingSession();
    expect(await loadPendingPairingSession()).toBeNull();

    localArea.store[CLIPPER_PENDING_PAIRING_KEY] = {
      nonce: "expired",
      expectedOrigin: "https://inkade.app",
      createdAt: Date.now() - 10 * 60 * 1000,
    };
    expect(await loadPendingPairingSession()).toBeNull();

    await savePopupDraft({
      url: "https://example.com/a",
      title: "Draft Title",
      tagsCsv: "a, b",
      spaceId: asSpaceId("spc_1"),
      highlightNote: "note",
      aiSummary: "summary",
    });
    expect((await loadPopupDraft("https://example.com/a"))?.title).toBe("Draft Title");
    expect(await loadPopupDraft("https://example.com/other")).toBeNull();
    await clearPopupDraft();
    expect(await loadPopupDraft("https://example.com/a")).toBeNull();

    sessionArea.store[CLIPPER_POPUP_DRAFT_KEY] = {
      url: "https://example.com/a",
      title: "Stale",
      tagsCsv: "",
      spaceId: "",
      highlightNote: "",
      aiSummary: "",
      savedAt: Date.now() - 11 * 60 * 1000,
    };
    expect(await loadPopupDraft("https://example.com/a")).toBeNull();
  });

  test("loadOfflineQueueItems filters corrupt entries and saveOfflineQueueItems returns ok on success", async () => {
    const localArea = createMemoryStorageArea();
    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: { local: localArea },
    };

    const res = await saveOfflineQueueItems([SAMPLE_QUEUE_ITEM]);
    expect(res).toEqual({ ok: true });

    localArea.store[CLIPPER_OFFLINE_QUEUE_KEY] = [
      SAMPLE_QUEUE_ITEM,
      { id: "bad", kind: "unknown-kind", payload: {} },
      null,
    ];
    const loaded = await loadOfflineQueueItems();
    expect(loaded).toEqual([SAMPLE_QUEUE_ITEM]);
  });

  test("saveOfflineQueueItems returns quota_exceeded when extension area.set hits quota", async () => {
    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: {
        local: {
          get: () => Promise.resolve({}),
          set: () =>
            Promise.reject(new DOMException("Quota exceeded", "QuotaExceededError")),
        },
      },
    };

    const res = await saveOfflineQueueItems([SAMPLE_QUEUE_ITEM]);
    expect(res).toEqual({ ok: false, error: "quota_exceeded" });
  });

  test("saveOfflineQueueItems returns quota_exceeded for Chrome QUOTA_BYTES Error and storage_error for generic errors", async () => {
    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: {
        local: {
          get: () => Promise.resolve({}),
          set: () => Promise.reject(new Error("QUOTA_BYTES quota exceeded")),
        },
      },
    };
    expect(await saveOfflineQueueItems([SAMPLE_QUEUE_ITEM])).toEqual({
      ok: false,
      error: "quota_exceeded",
    });

    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: {
        local: {
          get: () => Promise.resolve({}),
          set: () => Promise.reject(new Error("IndexedDB transaction aborted")),
        },
      },
    };
    expect(await saveOfflineQueueItems([SAMPLE_QUEUE_ITEM])).toEqual({
      ok: false,
      error: "storage_error",
    });
  });

  test("saveOfflineQueueItems returns quota_exceeded or storage_error when localStorage.setItem fails", async () => {
    Object.defineProperty(globalThis, "localStorage", {
      value: {
        getItem: () => null,
        setItem: () => {
          throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
        },
        removeItem: () => {},
        clear: () => {},
        key: () => null,
        length: 0,
      } satisfies Storage,
      configurable: true,
      writable: true,
    });

    expect(await saveOfflineQueueItems([SAMPLE_QUEUE_ITEM])).toEqual({
      ok: false,
      error: "quota_exceeded",
    });

    Object.defineProperty(globalThis, "localStorage", {
      value: {
        getItem: () => null,
        setItem: () => {
          throw new Error("SecurityError: storage disabled");
        },
        removeItem: () => {},
        clear: () => {},
        key: () => null,
        length: 0,
      } satisfies Storage,
      configurable: true,
      writable: true,
    });

    expect(await saveOfflineQueueItems([SAMPLE_QUEUE_ITEM])).toEqual({
      ok: false,
      error: "storage_error",
    });
  });
});
