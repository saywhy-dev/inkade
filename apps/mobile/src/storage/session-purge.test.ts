import { afterEach, beforeEach, describe, expect, test } from "bun:test";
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

function resetSessionPurgeTestKv(): void {
  purgeMobileUserKvData();
  removeKvKey(MOBILE_KV_KEYS.locale);
  removeKvKey(MOBILE_KV_KEYS.haptics);
  removeKvKey(MOBILE_KV_KEYS.readerToolbarPinned);
}

describe("@inkade/mobile session purge", () => {
  beforeEach(resetSessionPurgeTestKv);
  afterEach(resetSessionPurgeTestKv);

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
});
