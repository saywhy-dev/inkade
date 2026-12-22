import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { ensureRnModuleMocks, setExpoMediaMocksForTesting } from "../test-utils/rn-module-mocks.ts";
import {
  MOBILE_KV_KEYS,
  MOBILE_KV_PREFIXES,
  MOBILE_THEME_PREF_KV_KEYS,
} from "./keys.ts";
import { readKvString, removeKvKey, writeKvString } from "./kv.ts";
import {
  getDocumentReadingProgress,
  saveDocumentReadingProgress,
} from "./reading-progress.ts";
import { registerMobileThemeResetListener } from "../theme/theme-prefs.ts";
import { purgeMobileUserKvData } from "./session-purge.ts";

const RECENT_SEARCHES_KEY = "inkade:mobile:recent-searches";
const PENDING_VOICE_QUEUE_KEY = "inkade:mobile:pending-voice-queue";

let fsMod: typeof import("expo-file-system");

function resetSessionPurgeTestKv(): void {
  purgeMobileUserKvData();
  removeKvKey(MOBILE_KV_KEYS.locale);
  removeKvKey(MOBILE_KV_KEYS.haptics);
  removeKvKey(MOBILE_KV_KEYS.readerToolbarPinned);
}

describe("@inkade/mobile session purge", () => {
  beforeAll(async () => {
    await ensureRnModuleMocks();
    fsMod = await import("expo-file-system");
  });

  beforeEach(() => {
    setExpoMediaMocksForTesting({ voiceSupported: true });
    resetSessionPurgeTestKv();
  });
  afterEach(() => {
    resetSessionPurgeTestKv();
    setExpoMediaMocksForTesting(null);
  });

  test("registers the recent searches KV key and wipes it on session purge", () => {
    expect(MOBILE_KV_KEYS.recentSearches).toBe(RECENT_SEARCHES_KEY);

    const persisted = JSON.stringify(["private query", "second query"]);
    writeKvString(RECENT_SEARCHES_KEY, persisted);
    expect(readKvString(RECENT_SEARCHES_KEY)).toBe(persisted);

    purgeMobileUserKvData();

    expect(readKvString(RECENT_SEARCHES_KEY)).toBeNull();
    expect(readKvString(MOBILE_KV_KEYS.recentSearches)).toBeNull();
  });

  test("wipes all user-scoped KV data while preserving device-level locale and haptics", () => {
    saveDocumentReadingProgress("doc_private", 0.5);
    writeKvString(`${MOBILE_KV_PREFIXES.readingProgress}.legacy`, "0.4");
    for (const themeKey of MOBILE_THEME_PREF_KV_KEYS) {
      writeKvString(themeKey, "custom_value");
    }
    writeKvString(`${MOBILE_KV_PREFIXES.themeLegacy}custom`, "dark");
    writeKvString(MOBILE_KV_KEYS.activeWorkspaceId, "ws_private");
    writeKvString(`${MOBILE_KV_PREFIXES.crashDraft}doc_123`, "unsaved private draft");
    writeKvString(MOBILE_KV_KEYS.recentSearches, JSON.stringify(["secret search"]));
    writeKvString(MOBILE_KV_KEYS.locale, "zh-CN");
    writeKvString(MOBILE_KV_KEYS.haptics, "true");
    writeKvString(MOBILE_KV_KEYS.readerToolbarPinned, "true");

    purgeMobileUserKvData();

    expect(getDocumentReadingProgress("doc_private")).toBe(0);
    expect(readKvString(MOBILE_KV_KEYS.readingProgress)).toBeNull();
    expect(readKvString(`${MOBILE_KV_PREFIXES.readingProgress}.legacy`)).toBeNull();
    for (const themeKey of MOBILE_THEME_PREF_KV_KEYS) {
      expect(readKvString(themeKey)).toBeNull();
    }
    expect(readKvString(`${MOBILE_KV_PREFIXES.themeLegacy}custom`)).toBeNull();
    expect(readKvString(MOBILE_KV_KEYS.activeWorkspaceId)).toBeNull();
    expect(readKvString(`${MOBILE_KV_PREFIXES.crashDraft}doc_123`)).toBeNull();
    expect(readKvString(MOBILE_KV_KEYS.recentSearches)).toBeNull();

    // Device-level settings must survive a user-scoped purge.
    expect(readKvString(MOBILE_KV_KEYS.locale)).toBe("zh-CN");
    expect(readKvString(MOBILE_KV_KEYS.haptics)).toBe("true");
    expect(readKvString(MOBILE_KV_KEYS.readerToolbarPinned)).toBe("true");
    expect(Object.hasOwn(MOBILE_KV_KEYS, "uiSkin")).toBe(false);
    expect(MOBILE_THEME_PREF_KV_KEYS).not.toContain("inkade:mobile:ui-skin");
  });

  test("M-P1-03: wipes THEME_PREFS_SYNC_META_KEY and notifies registered ThemeProvider reset listeners on purge", () => {
    writeKvString(
      MOBILE_KV_KEYS.themePrefsSyncMeta,
      JSON.stringify({ updatedAt: "2026-12-10T00:00:00.000Z", principalKey: "tok_abc" }),
    );
    let resetCalls = 0;
    const unsubscribe = registerMobileThemeResetListener(() => {
      resetCalls += 1;
    });
    try {
      purgeMobileUserKvData();
      expect(readKvString(MOBILE_KV_KEYS.themePrefsSyncMeta)).toBeNull();
      expect(resetCalls).toBe(1);
    } finally {
      unsubscribe();
    }
  });

  test("registers pendingVoiceQueue in MOBILE_KV_KEYS and purges queue metadata plus all persistedUri audio files", async () => {
    expect((MOBILE_KV_KEYS as Record<string, string>).pendingVoiceQueue).toBe(
      PENDING_VOICE_QUEUE_KEY,
    );

    const uri1 = "file:///mock-sandbox/document/inkade-voice-recordings/session-purge-1.m4a";
    const uri2 = "file:///mock-sandbox/document/inkade-voice-recordings/session-purge-2.m4a";
    await new fsMod.File("file:///mock-sandbox/seed.m4a").copy(new fsMod.File(uri1));
    await new fsMod.File("file:///mock-sandbox/seed.m4a").copy(new fsMod.File(uri2));
    expect(new fsMod.File(uri1).exists).toBe(true);
    expect(new fsMod.File(uri2).exists).toBe(true);

    writeKvString(
      PENDING_VOICE_QUEUE_KEY,
      JSON.stringify([
        {
          id: "vq_purge_1",
          baseUrl: "https://mock.inkade.test",
          workspaceId: "ws_1",
          principalKey: "user:usr_1",
          asset: {
            filename: "session-purge-1.m4a",
            mimeType: "audio/mp4",
            uri: uri1,
            persistedUri: uri1,
            byteSize: 64,
          },
          snapshot: {
            target: "inbox",
            captureMorphMode: "note",
            tags: [],
          },
          createdAt: Date.now(),
        },
        {
          id: "vq_purge_2",
          baseUrl: "https://mock.inkade.test",
          workspaceId: "ws_1",
          principalKey: "user:usr_1",
          asset: {
            filename: "session-purge-2.m4a",
            mimeType: "audio/mp4",
            uri: uri2,
            persistedUri: uri2,
            byteSize: 64,
          },
          snapshot: {
            target: "daily",
            captureMorphMode: "note",
            tags: [],
          },
          createdAt: Date.now() + 1,
        },
      ]),
    );
    writeKvString(MOBILE_KV_KEYS.locale, "zh-CN");

    purgeMobileUserKvData();

    expect(readKvString(PENDING_VOICE_QUEUE_KEY)).toBeNull();
    expect(new fsMod.File(uri1).exists).toBe(false);
    expect(new fsMod.File(uri2).exists).toBe(false);
    expect(readKvString(MOBILE_KV_KEYS.locale)).toBe("zh-CN");
  });

  test("purge wipes inkade-voice-recordings directories even when KV is corrupted and deletes asset.uri-only files", async () => {
    const docVoiceUri = "file:///mock-sandbox/document/inkade-voice-recordings/corrupt-doc.m4a";
    const cacheVoiceUri = "file:///mock-sandbox/cache/inkade-voice-recordings/corrupt-cache.m4a";
    await new fsMod.File("file:///mock-sandbox/seed.m4a").copy(new fsMod.File(docVoiceUri));
    await new fsMod.File("file:///mock-sandbox/seed.m4a").copy(new fsMod.File(cacheVoiceUri));

    writeKvString(PENDING_VOICE_QUEUE_KEY, "{not-valid-json");
    writeKvString(MOBILE_KV_KEYS.pendingVoiceQueueBackup, "{not-valid-json");
    const corruptResult = purgeMobileUserKvData();

    expect(corruptResult.purged).toBe(false);
    expect(corruptResult.failedReason).toContain("voice_queue_parse_failed");
    expect(readKvString(PENDING_VOICE_QUEUE_KEY)).toBeNull();
    expect(readKvString(MOBILE_KV_KEYS.pendingVoiceQueueBackup)).toBeNull();
    expect(new fsMod.File(docVoiceUri).exists).toBe(false);
    expect(new fsMod.File(cacheVoiceUri).exists).toBe(false);

    const uriOnly = "file:///mock-sandbox/cache/outside-voice-only.m4a";
    await new fsMod.File("file:///mock-sandbox/seed.m4a").copy(new fsMod.File(uriOnly));
    writeKvString(
      PENDING_VOICE_QUEUE_KEY,
      JSON.stringify([
        {
          id: "vq_uri_only",
          baseUrl: "https://mock.inkade.test",
          workspaceId: "ws_1",
          principalKey: "user:usr_1",
          asset: {
            filename: "outside-voice-only.m4a",
            mimeType: "audio/mp4",
            uri: uriOnly,
            byteSize: 64,
          },
          snapshot: {
            target: "inbox",
            captureMorphMode: "note",
            tags: [],
          },
          createdAt: Date.now(),
        },
      ]),
    );

    const cleanResult = purgeMobileUserKvData();
    expect(cleanResult).toEqual({ purged: true, failedReason: null, errors: [] });
    expect(new fsMod.File(uriOnly).exists).toBe(false);
  });

  test("preserves standalone local vault registry, session mode intent, and first-bind migration state on purge", () => {
    const registryJson = JSON.stringify({ version: 1, activeVaultId: null, vaults: [] });
    const migrationJson = JSON.stringify({ version: 1, phase: "paused_retryable" });
    writeKvString(MOBILE_KV_KEYS.localVaultRegistry, registryJson);
    writeKvString(MOBILE_KV_KEYS.activeSessionMode, "local_only");
    writeKvString(MOBILE_KV_KEYS.firstBindMigrationState, migrationJson);

    purgeMobileUserKvData();

    expect(readKvString(MOBILE_KV_KEYS.localVaultRegistry)).toBe(registryJson);
    expect(readKvString(MOBILE_KV_KEYS.activeSessionMode)).toBe("local_only");
    expect(readKvString(MOBILE_KV_KEYS.firstBindMigrationState)).toBe(migrationJson);
    removeKvKey(MOBILE_KV_KEYS.localVaultRegistry);
    removeKvKey(MOBILE_KV_KEYS.activeSessionMode);
    removeKvKey(MOBILE_KV_KEYS.firstBindMigrationState);
  });
});
