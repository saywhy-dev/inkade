import { afterEach, describe, expect, test } from "bun:test";
import {
  cloneDefaultUserPreferences,
  userPreferencesPatchSchema,
  type UserPreferencesPatch,
} from "@inkade/core";
import { MOBILE_KV_KEYS } from "../storage/keys.ts";
import { removeKvKey, writeKvString } from "../storage/kv.ts";
import {
  clearMobilePreferencesSyncMeta,
  createMobilePreferencesStorageAdapter,
  extractThemePrefsFromUserPreferences,
  persistMergedPendingPreferencesPatch,
  readMobilePreferencesSyncMeta,
  readPersistedPendingPreferencesPatch,
  themePrefFieldToPatch,
  themePrefsToUserPreferences,
} from "./preferences-sync-adapter.ts";
import { readAllThemePrefs, type ThemePrefsState } from "./theme-prefs.ts";

function cleanupKv(): void {
  clearMobilePreferencesSyncMeta();
  removeKvKey(MOBILE_KV_KEYS.surface);
  removeKvKey(MOBILE_KV_KEYS.accent);
  removeKvKey(MOBILE_KV_KEYS.paper);
  removeKvKey(MOBILE_KV_KEYS.readerFont);
  removeKvKey(MOBILE_KV_KEYS.readerFontSize);
}

describe("Mobile bidirectional preferences sync storage adapter", () => {
  afterEach(() => {
    cleanupKv();
  });

  test("maps local theme fields to canonical patches and round-trips UserPreferences", () => {
    expect(themePrefFieldToPatch("surface", "system")).toBeNull();
    expect(themePrefFieldToPatch("surface", "dark-dimmed")).toBeNull();
    expect(themePrefFieldToPatch("accent", "terracotta")).toBeNull();
    expect(themePrefFieldToPatch("paper", "sepia")).toEqual({ reader: { paper: "sepia" } });
    expect(themePrefFieldToPatch("readerFont", "serif")).toEqual({ reader: { fontFamily: "serif" } });
    expect(themePrefFieldToPatch("fontSize", "lg")).toEqual({ reader: { fontSize: "lg" } });
    expect(themePrefFieldToPatch("typeset", "relaxed")).toBeNull();
    expect(themePrefFieldToPatch("motionProfile", "reduced-pulse")).toBeNull();

    const prefs: ThemePrefsState = {
      surface: "dark-dimmed",
      accent: "indigo",
      paper: "sepia",
      readerFont: "mono",
      fontSize: "lg",
      typeset: "standard",
      motionProfile: "comfort",
    };
    const projected = themePrefsToUserPreferences(prefs);
    expect(projected.appearance).toEqual({});
    expect(
      userPreferencesPatchSchema.parse({
        appearance: {
          themePreference: "dark",
          surfaceTheme: "dark",
          accentPreset: "sage",
          uiSkinId: "linear",
          iconPackPreference: "lucide",
        },
      }),
    ).toEqual({ appearance: {} });
    const extracted = extractThemePrefsFromUserPreferences(projected);
    expect(extracted).toEqual({
      paper: "sepia",
      readerFont: "mono",
      fontSize: "lg",
    });
    expect(Object.hasOwn(prefs, "uiSkinId")).toBe(false);
  });

  test("coalesces offline pending patches in KV across restarts and clears on flush", async () => {
    writeKvString(MOBILE_KV_KEYS.surface, "dark");
    writeKvString(MOBILE_KV_KEYS.accent, "sage");
    persistMergedPendingPreferencesPatch({
      reader: { fontFamily: "serif" },
    });
    persistMergedPendingPreferencesPatch({
      reader: { paper: "sepia" },
    });

    expect(readPersistedPendingPreferencesPatch()).toEqual({
      reader: { fontFamily: "serif", paper: "sepia" },
    });

    const appliedPatches: Partial<ThemePrefsState>[] = [];
    const hydratedPatches: (UserPreferencesPatch | null)[] = [];
    let flushedCount = 0;
    let resetCount = 0;

    const adapter = createMobilePreferencesStorageAdapter({
      principalKey: "https://a.test|token|t1|ws_1|usr_1",
      readThemePrefs: readAllThemePrefs,
      getPendingPatch: () => null,
      applyRemoteThemePrefs: (p) => appliedPatches.push(p),
      clearLocallyOverriddenKeys: () => undefined,
      onHydratedPendingPatch: (p) => {
        hydratedPatches.push(p);
      },
      onFlushedSnapshot: () => {
        flushedCount += 1;
      },
      onPrincipalReset: () => {
        resetCount += 1;
      },
    });

    const snapshot = await adapter.readLocal();
    expect(snapshot?.pendingPatch).toEqual({
      reader: { fontFamily: "serif", paper: "sepia" },
    });
    expect(hydratedPatches[0]).toEqual(snapshot?.pendingPatch ?? null);
    expect(resetCount).toBe(0);

    // Unflushed local snapshot must not re-apply remote theme patch
    adapter.applyLocal?.(snapshot!);
    expect(appliedPatches).toHaveLength(0);

    // Server flush clears pendingPatch and reconciles remote reader preferences only
    const serverPrefs = {
      ...cloneDefaultUserPreferences(),
      reader: {
        ...cloneDefaultUserPreferences().reader,
        fontFamily: "mono" as const,
        paper: "sepia" as const,
      },
    };
    await adapter.writeLocal({
      preferences: serverPrefs,
      updatedAt: "2026-12-08T12:00:00.000Z",
      pendingPatch: null,
    });
    adapter.applyLocal?.({
      preferences: serverPrefs,
      updatedAt: "2026-12-08T12:00:00.000Z",
      pendingPatch: null,
    });

    expect(flushedCount).toBe(1);
    expect(readMobilePreferencesSyncMeta()?.pendingPatch).toBeNull();
    expect(readMobilePreferencesSyncMeta()?.updatedAt).toBe("2026-12-08T12:00:00.000Z");
    expect(appliedPatches).toHaveLength(1);
    expect(appliedPatches[0]).toEqual({
      readerFont: "mono",
      fontSize: "base",
      paper: "sepia",
    });
    expect(appliedPatches[0]?.surface).toBeUndefined();
    expect(appliedPatches[0]?.accent).toBeUndefined();
    expect(Object.hasOwn(appliedPatches[0] ?? {}, "uiSkinId")).toBe(false);

    // Switching principal resets stored sync meta cleanly
    const adapterNextPrincipal = createMobilePreferencesStorageAdapter({
      principalKey: "https://a.test|token|t2|ws_2|usr_2",
      readThemePrefs: readAllThemePrefs,
      getPendingPatch: () => null,
      applyRemoteThemePrefs: () => undefined,
      clearLocallyOverriddenKeys: () => undefined,
      onHydratedPendingPatch: () => undefined,
      onFlushedSnapshot: () => undefined,
      onPrincipalReset: () => {
        resetCount += 1;
      },
    });
    const nextSnap = await adapterNextPrincipal.readLocal();
    expect(resetCount).toBe(1);
    expect(nextSnap?.updatedAt).toBeNull();
    expect(nextSnap?.pendingPatch).toBeNull();
  });

  test("preserves reader.measure and layout.{enableWorkspaceTabs,weekStartDay,sendMessageKey} losslessly across KV roundtrip", async () => {
    const base = cloneDefaultUserPreferences();
    const serverPrefs = {
      ...base,
      reader: {
        ...base.reader,
        measure: "88ch" as const,
        fontFamily: "serif" as const,
      },
      layout: {
        ...base.layout,
        enableWorkspaceTabs: true,
        weekStartDay: "sunday" as const,
        sendMessageKey: "enter" as const,
      },
    };

    const adapter = createMobilePreferencesStorageAdapter({
      principalKey: "https://a.test|token|t_lossless|ws_1|usr_1",
      readThemePrefs: readAllThemePrefs,
      getPendingPatch: () => null,
      applyRemoteThemePrefs: () => undefined,
      clearLocallyOverriddenKeys: () => undefined,
      onHydratedPendingPatch: () => undefined,
      onFlushedSnapshot: () => undefined,
      onPrincipalReset: () => undefined,
    });

    await adapter.writeLocal({
      preferences: serverPrefs,
      updatedAt: "2026-12-09T09:00:00.000Z",
      pendingPatch: null,
    });

    // Subsequent mobile-local edit on reader.paper must not strip non-mobile Web keys.
    persistMergedPendingPreferencesPatch({ reader: { paper: "sepia" } });

    const meta = readMobilePreferencesSyncMeta();
    expect(meta?.preferences.reader.measure).toBe("88ch");
    expect(meta?.preferences.layout.enableWorkspaceTabs).toBe(true);
    expect(meta?.preferences.layout.weekStartDay).toBe("sunday");
    expect(meta?.preferences.layout.sendMessageKey).toBe("enter");
    expect(meta?.preferences.appearance).toEqual({});

    const localSnap = await adapter.readLocal();
    expect(localSnap?.preferences.reader.measure).toBe("88ch");
    expect(localSnap?.preferences.layout.enableWorkspaceTabs).toBe(true);
    expect(localSnap?.preferences.layout.weekStartDay).toBe("sunday");
    expect(localSnap?.preferences.layout.sendMessageKey).toBe("enter");
    expect(localSnap?.preferences.appearance).toEqual({});
  });

  test("ignores legacy remote appearance payloads and keeps mobile appearance device-local", async () => {
    const base = cloneDefaultUserPreferences();
    const remotePrefs = {
      ...base,
      reader: {
        ...base.reader,
        fontFamily: "serif" as const,
      },
      appearance: {},
    };
    const appliedPatches: Partial<ThemePrefsState>[] = [];
    const adapter = createMobilePreferencesStorageAdapter({
      principalKey: "https://a.test|token|t_skin|ws_1|usr_1",
      readThemePrefs: readAllThemePrefs,
      getPendingPatch: () => null,
      applyRemoteThemePrefs: (patch) => appliedPatches.push(patch),
      clearLocallyOverriddenKeys: () => undefined,
      onHydratedPendingPatch: () => undefined,
      onFlushedSnapshot: () => undefined,
      onPrincipalReset: () => undefined,
    });

    adapter.applyLocal?.({
      preferences: remotePrefs,
      updatedAt: "2026-12-10T09:00:00.000Z",
      pendingPatch: null,
    });
    expect(appliedPatches).toHaveLength(1);
    expect(appliedPatches[0]).toEqual({
      readerFont: "serif",
      fontSize: "base",
      paper: "default",
    });
    expect(Object.hasOwn(appliedPatches[0] ?? {}, "uiSkinId")).toBe(false);
    expect(appliedPatches[0]?.surface).toBeUndefined();
    expect(appliedPatches[0]?.accent).toBeUndefined();

    await adapter.writeLocal({
      preferences: remotePrefs,
      updatedAt: "2026-12-10T09:00:00.000Z",
      pendingPatch: null,
    });
    persistMergedPendingPreferencesPatch({ reader: { fontSize: "lg" } });
    const pending = readPersistedPendingPreferencesPatch();
    expect(pending).toEqual({ reader: { fontSize: "lg" } });
    expect(readMobilePreferencesSyncMeta()?.preferences.appearance).toEqual({});

    const localSnapshot = await adapter.readLocal();
    expect(localSnapshot?.preferences.appearance).toEqual({});
    const mergedWithRemote = themePrefsToUserPreferences(
      readAllThemePrefs(),
      localSnapshot?.preferences,
    );
    expect(mergedWithRemote.appearance).toEqual({});
  });
});
