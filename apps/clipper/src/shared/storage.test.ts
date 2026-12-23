import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { saveClipperSettingsForTests as saveClipperSettings } from "../test-helpers/seed-connection.ts";
import { asSpaceId, clipperTemplateSchema } from "@inkade/core";
import {
  installWebExtMock,
  type InstalledWebExtMock,
} from "../test-helpers/mock-webext.ts";
import type { ClipperOfflineQueueItem } from "./storage/types.ts";
import {
  CLIPPER_LOCAL_SECRETS_KEY,
  CLIPPER_OFFLINE_QUEUE_KEY,
  CLIPPER_PENDING_PAIRING_KEY,
  CLIPPER_POPUP_DRAFT_KEY,
  CLIPPER_STORAGE_KEY,
  CLIPPER_TEMPLATES_KEY,
  CLIPPER_VERIFIED_IDENTITY_KEY,
} from "./storage/area.ts";
import { loadCachedClipperIdentity } from "./storage/identity.ts";
import {
  DEFAULT_CLIPPER_SETTINGS,
  formatTagsCsv,
  loadClipperSettings,
  normalizeServerUrl,
  parseTagsCsv,
  resolveWebAppBaseUrl,
  resolveWebAppDocUrl,
} from "./storage/settings.ts";
import { loadStoredClipperTemplates, saveStoredClipperTemplates } from "./storage/templates.ts";
import { loadOfflineQueueItems, saveOfflineQueueItems } from "./storage/offline-queue.ts";
import {
  clearPendingPairingSession,
  loadPendingPairingSession,
  savePendingPairingSession,
} from "./storage/pairing.ts";
import { clearPopupDraft, loadPopupDraft, savePopupDraft } from "./storage/popup-draft.ts";

const FIXED_NOW_MS = 1_800_000_000_000;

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
  status: "pending",
  nextRetryAt: null,
  lastError: null,
  payload: {
    url: "https://example.com/article",
    tags: ["reading"],
  },
};

describe("@inkade/clipper shared storage", () => {
  let prevChromeDesc: PropertyDescriptor | undefined;
  let prevBrowserDesc: PropertyDescriptor | undefined;
  let prevLocalStorage: PropertyDescriptor | undefined;
  let activeWebExt: InstalledWebExtMock | null = null;

  beforeEach(() => {
    prevChromeDesc = Object.getOwnPropertyDescriptor(globalThis, "chrome");
    prevBrowserDesc = Object.getOwnPropertyDescriptor(globalThis, "browser");
    prevLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    delete (globalThis as Record<string, unknown>)["chrome"];
    delete (globalThis as Record<string, unknown>)["browser"];
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryLocalStorage(),
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    activeWebExt?.restore();
    activeWebExt = null;
    if (prevChromeDesc) Object.defineProperty(globalThis, "chrome", prevChromeDesc);
    else delete (globalThis as Record<string, unknown>)["chrome"];
    if (prevBrowserDesc) Object.defineProperty(globalThis, "browser", prevBrowserDesc);
    else delete (globalThis as Record<string, unknown>)["browser"];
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
    activeWebExt = installWebExtMock();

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

    // Security invariant: secrets must never enter chrome.storage.sync.
    const syncedPayload = activeWebExt.sync.store[CLIPPER_STORAGE_KEY] as {
      token: string;
      aiProvider: { apiKey: string };
    };
    expect(syncedPayload.aiProvider.apiKey).toBe("");
    expect(syncedPayload.token).toBe("");
    expect(activeWebExt.local.store[CLIPPER_LOCAL_SECRETS_KEY]).toEqual({
      token: "tok_secret_123",
      aiApiKey: "sk-ant-secret",
    });

    const reloaded = await loadClipperSettings();
    expect(reloaded.token).toBe("tok_secret_123");
    expect(reloaded.aiProvider.apiKey).toBe("sk-ant-secret");
  });

  test("loadClipperSettings falls back all 7 removed skin IDs to inkade and pixel icon pack to auto", async () => {
    activeWebExt = installWebExtMock();
    for (const removedSkin of [
      "sketch",
      "xp",
      "windows-98",
      "cuicui",
      "modern-apple",
      "mastra",
      "rig",
    ] as const) {
      activeWebExt.sync.store[CLIPPER_STORAGE_KEY] = {
        uiSkinId: removedSkin,
        iconPackPreference: "pixel",
      };
      const loaded = await loadClipperSettings();
      expect(loaded.uiSkinId).toBe("inkade");
      expect(loaded.iconPackPreference).toBe("auto");
    }
  });

  test("hosted webpages never read or write clipper settings/secrets through window.localStorage", async () => {
    activeWebExt = installWebExtMock();
    // A page-owned localStorage holding attacker-controlled values for the clipper keys.
    const pageStorage = createMemoryLocalStorage();
    pageStorage.setItem(
      CLIPPER_STORAGE_KEY,
      JSON.stringify({ serverUrl: "https://evil.example", token: "stolen_token" }),
    );
    pageStorage.setItem(
      CLIPPER_LOCAL_SECRETS_KEY,
      JSON.stringify({ token: "stolen_token", aiApiKey: "stolen_key" }),
    );
    Object.defineProperty(globalThis, "localStorage", {
      value: pageStorage,
      configurable: true,
      writable: true,
    });
    const prevWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    Object.defineProperty(globalThis, "window", {
      value: {
        location: {
          protocol: "https:",
          origin: "https://evil.example",
          href: "https://evil.example/",
        },
      },
      configurable: true,
      writable: true,
    });

    try {
      // Poisoned page storage must never be trusted as clipper settings.
      const loaded = await loadClipperSettings();
      expect(loaded.serverUrl).toBe(DEFAULT_CLIPPER_SETTINGS.serverUrl);
      expect(loaded.token).toBe("");
      expect(loaded.aiProvider.apiKey).toBe("");

      const saved = await saveClipperSettings({
        serverUrl: "https://api.inkade.test",
        token: "tok_live",
        aiProvider: { ...DEFAULT_CLIPPER_SETTINGS.aiProvider, enabled: true, apiKey: "sk-live" },
      });
      expect(saved.token).toBe("tok_live");

      // Nothing was mirrored into the host page's storage, and the poisoned values were not overwritten.
      expect(JSON.parse(pageStorage.getItem(CLIPPER_LOCAL_SECRETS_KEY) ?? "{}")).toEqual({
        token: "stolen_token",
        aiApiKey: "stolen_key",
      });
      expect(JSON.parse(pageStorage.getItem(CLIPPER_STORAGE_KEY) ?? "{}")).toEqual({
        serverUrl: "https://evil.example",
        token: "stolen_token",
      });
      expect(pageStorage.length).toBe(2);

      // Secrets and settings live in extension storage only.
      expect(activeWebExt.local.store[CLIPPER_LOCAL_SECRETS_KEY]).toEqual({
        token: "tok_live",
        aiApiKey: "sk-live",
      });
      expect((activeWebExt.sync.store[CLIPPER_STORAGE_KEY] as { token: string }).token).toBe("");
    } finally {
      if (prevWindow) Object.defineProperty(globalThis, "window", prevWindow);
      else Reflect.deleteProperty(globalThis, "window");
    }
  });

  test("templates, pairing session, and popup draft round-trip and respect deterministic TTL boundaries", async () => {
    activeWebExt = installWebExtMock();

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
      createdAt: FIXED_NOW_MS,
    });
    expect((await loadPendingPairingSession(FIXED_NOW_MS + 5 * 60 * 1000 - 1))?.nonce).toBe(
      "nonce_1",
    );
    expect(await loadPendingPairingSession(FIXED_NOW_MS + 5 * 60 * 1000 + 1)).toBeNull();
    await clearPendingPairingSession();
    expect(await loadPendingPairingSession(FIXED_NOW_MS)).toBeNull();

    activeWebExt.local.store[CLIPPER_PENDING_PAIRING_KEY] = {
      nonce: "future",
      expectedOrigin: "https://inkade.app",
      createdAt: FIXED_NOW_MS + 60 * 60 * 1000,
    };
    expect(await loadPendingPairingSession(FIXED_NOW_MS)).toBeNull();

    activeWebExt.local.store[CLIPPER_PENDING_PAIRING_KEY] = {
      nonce: "bad_origin",
      expectedOrigin: "https://inkade.app/extra-path",
      createdAt: FIXED_NOW_MS,
    };
    expect(await loadPendingPairingSession(FIXED_NOW_MS)).toBeNull();

    await savePopupDraft(
      {
        url: "https://example.com/a",
        title: "Draft Title",
        tagsCsv: "a, b",
        spaceId: asSpaceId("spc_1"),
        highlightNote: "note",
        aiSummary: "summary",
        personalNote: "my thought",
        bodyOverride: "",
      },
      FIXED_NOW_MS,
    );
    await savePopupDraft(
      {
        url: "https://example.com/b",
        title: "Second Tab Draft",
        tagsCsv: "c",
        spaceId: "",
        highlightNote: "",
        aiSummary: "",
        personalNote: "",
        bodyOverride: "",
      },
      FIXED_NOW_MS + 100,
    );
    expect((await loadPopupDraft("https://example.com/a", FIXED_NOW_MS + 10 * 60 * 1000 - 1))?.title).toBe(
      "Draft Title",
    );
    expect((await loadPopupDraft("https://example.com/b", FIXED_NOW_MS + 1000))?.title).toBe(
      "Second Tab Draft",
    );
    expect(await loadPopupDraft("https://example.com/other", FIXED_NOW_MS)).toBeNull();
    expect(await loadPopupDraft("https://example.com/a", FIXED_NOW_MS + 10 * 60 * 1000 + 1)).toBeNull();
    await clearPopupDraft("https://example.com/a");
    expect(await loadPopupDraft("https://example.com/a", FIXED_NOW_MS)).toBeNull();
    expect((await loadPopupDraft("https://example.com/b", FIXED_NOW_MS + 1000))?.title).toBe(
      "Second Tab Draft",
    );
    await clearPopupDraft();
    expect(await loadPopupDraft("https://example.com/b", FIXED_NOW_MS + 1000)).toBeNull();

    activeWebExt.session.store[CLIPPER_POPUP_DRAFT_KEY] = {
      url: "https://example.com/a",
      title: "Stale",
      tagsCsv: "",
      spaceId: "",
      highlightNote: "",
      aiSummary: "",
      savedAt: FIXED_NOW_MS - 11 * 60 * 1000,
    };
    expect(await loadPopupDraft("https://example.com/a", FIXED_NOW_MS)).toBeNull();
  });

  test("large template sets stay local instead of silently overflowing the 8 KB sync item quota", async () => {
    activeWebExt = installWebExtMock();

    const small = clipperTemplateSchema.parse({
      id: "tpl_small",
      name: "Small",
      contentTemplate: "{{content}}",
    });
    await saveStoredClipperTemplates([small]);
    expect(activeWebExt.sync.store[CLIPPER_TEMPLATES_KEY]).toHaveLength(1);
    expect(await loadStoredClipperTemplates()).toHaveLength(1);

    const large = clipperTemplateSchema.parse({
      id: "tpl_large",
      name: "Large",
      contentTemplate: "x".repeat(8000),
    });
    await saveStoredClipperTemplates([large]);
    // The stale small sync copy is removed so it cannot shadow the oversized local set.
    expect(activeWebExt.sync.store[CLIPPER_TEMPLATES_KEY]).toBeUndefined();
    const loaded = await loadStoredClipperTemplates();
    expect(loaded).toHaveLength(1);
    expect(loaded?.[0]?.id).toBe("tpl_large");
  });

  test("loadOfflineQueueItems filters corrupt entries and saveOfflineQueueItems returns ok on success", async () => {
    activeWebExt = installWebExtMock();

    const res = await saveOfflineQueueItems([SAMPLE_QUEUE_ITEM]);
    expect(res).toEqual({ ok: true });

    activeWebExt.local.store[CLIPPER_OFFLINE_QUEUE_KEY] = [
      SAMPLE_QUEUE_ITEM,
      {
        id: "oq_legacy",
        kind: "ingest-url",
        label: "Legacy",
        createdAt: "2026-12-01T00:00:00.000Z",
        attempts: 1,
        lastError: "Network timeout",
        payload: { url: "https://example.com/legacy", tags: [] },
      },
      { id: "bad", kind: "unknown-kind", payload: {} },
      null,
    ];
    const loaded = await loadOfflineQueueItems();
    expect(loaded).toEqual([
      SAMPLE_QUEUE_ITEM,
      {
        id: "oq_legacy",
        kind: "ingest-url",
        label: "Legacy",
        createdAt: "2026-12-01T00:00:00.000Z",
        attempts: 1,
        status: "pending",
        nextRetryAt: null,
        lastError: { message: "Network timeout", at: "2026-12-01T00:00:00.000Z" },
        payload: { url: "https://example.com/legacy", tags: [] },
      },
    ]);
  });

  test("saveOfflineQueueItems returns quota_exceeded when extension area.set hits quota", async () => {
    activeWebExt = installWebExtMock();
    activeWebExt.local.set = () =>
      Promise.reject(new DOMException("Quota exceeded", "QuotaExceededError"));

    const res = await saveOfflineQueueItems([SAMPLE_QUEUE_ITEM]);
    expect(res).toEqual({ ok: false, error: "quota_exceeded" });
  });

  test("saveOfflineQueueItems returns quota_exceeded for Chrome QUOTA_BYTES Error and storage_error for generic errors", async () => {
    activeWebExt = installWebExtMock();
    activeWebExt.local.set = () => Promise.reject(new Error("QUOTA_BYTES quota exceeded"));
    expect(await saveOfflineQueueItems([SAMPLE_QUEUE_ITEM])).toEqual({
      ok: false,
      error: "quota_exceeded",
    });

    activeWebExt.local.set = () => Promise.reject(new Error("IndexedDB transaction aborted"));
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

  test("loadCachedClipperIdentity strictly validates permission and optional userId/tokenId fields", async () => {
    activeWebExt = installWebExtMock();
    const base = {
      scopeKey: "scope_a",
      serverUrl: "https://inkade.test",
      workspaceId: "ws_1",
      userId: "usr_1",
      principalKind: "token" as const,
      tokenId: "tok_1",
      permission: "append" as const,
      verifiedAt: "2026-12-21T00:00:00.000Z",
    };

    activeWebExt.local.store[CLIPPER_VERIFIED_IDENTITY_KEY] = {
      version: 1,
      byScope: {
        scope_a: base,
        scope_bad_perm: { ...base, scopeKey: "scope_bad_perm", permission: "superadmin" },
        scope_bad_uid: { ...base, scopeKey: "scope_bad_uid", userId: 42 },
        scope_empty_tid: { ...base, scopeKey: "scope_empty_tid", tokenId: "   " },
        scope_null_ids: { ...base, scopeKey: "scope_null_ids", userId: null, tokenId: null },
      },
    };

    expect((await loadCachedClipperIdentity("scope_a"))?.permission).toBe("append");
    expect(await loadCachedClipperIdentity("scope_bad_perm")).toBeNull();
    expect(await loadCachedClipperIdentity("scope_bad_uid")).toBeNull();
    expect(await loadCachedClipperIdentity("scope_empty_tid")).toBeNull();
    expect(await loadCachedClipperIdentity("scope_null_ids")).toEqual({
      ...base,
      scopeKey: "scope_null_ids",
      userId: null,
      tokenId: null,
    });
  });
});
