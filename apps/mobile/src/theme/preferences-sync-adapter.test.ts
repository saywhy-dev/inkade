import { afterEach, describe, expect, test } from "bun:test";
import { cloneDefaultUserPreferences, type UserPreferencesPatch } from "@inkade/core";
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
    expect(themePrefFieldToPatch("surface", "system")).toEqual({
      appearance: { themePreference: "system" },
    });
    expect(themePrefFieldToPatch("surface", "dark-dimmed")).toEqual({
      appearance: { themePreference: "dark", surfaceTheme: "dark-dimmed" },
    });
    expect(themePrefFieldToPatch("accent", "terracotta")).toEqual({
      appearance: { accentPreset: "terracotta" },
    });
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
    const extracted = extractThemePrefsFromUserPreferences(projected);
    expect(extracted).toEqual({
      surface: "dark-dimmed",
      accent: "indigo",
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
      appearance: { themePreference: "dark", surfaceTheme: "dark" },
    });
    persistMergedPendingPreferencesPatch({
      appearance: { accentPreset: "sage" },
      reader: { paper: "sepia" },
    });

    expect(readPersistedPendingPreferencesPatch()).toEqual({
      appearance: { themePreference: "dark", surfaceTheme: "dark", accentPreset: "sage" },
      reader: { paper: "sepia" },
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
      appearance: { themePreference: "dark", surfaceTheme: "dark", accentPreset: "sage" },
      reader: { paper: "sepia" },
    });
    expect(hydratedPatches[0]).toEqual(snapshot?.pendingPatch ?? null);
    expect(resetCount).toBe(0);

    // Unflushed local snapshot must not re-apply remote theme patch
    adapter.applyLocal?.(snapshot!);
    expect(appliedPatches).toHaveLength(0);

    // Server flush clears pendingPatch and reconciles remote preferences
    const serverPrefs = {
      ...cloneDefaultUserPreferences(),
      appearance: {
        ...cloneDefaultUserPreferences().appearance,
        themePreference: "dark" as const,
        surfaceTheme: "dark" as const,
        accentPreset: "sage" as const,
        uiSkinId: "linear" as const,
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
    expect((appliedPatches[0] as Record<string, unknown> | undefined)?.uiSkinId).toBeUndefined();
    expect(readMobilePreferencesSyncMeta()?.preferences.appearance.uiSkinId).toBe("linear");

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

  test("preserves reader.measure, layout.{enableWorkspaceTabs,weekStartDay,sendMessageKey}, and extended appearance fields losslessly across KV roundtrip", async () => {
    const base = cloneDefaultUserPreferences();
    const extendedAppearance = {
      ...base.appearance,
      uiSkinId: "modern-apple" as const,
      hoverPeek: false,
      typesetPreset: "relaxed" as const,
      motionProfile: "reduced-pulse" as const,
    };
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
      appearance: extendedAppearance as typeof base.appearance,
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

    // Subsequent mobile-local edit on accent must not strip non-mobile or extended Web keys.
    persistMergedPendingPreferencesPatch({ appearance: { accentPreset: "sage" } });

    const meta = readMobilePreferencesSyncMeta();
    expect(meta?.preferences.reader.measure).toBe("88ch");
    expect(meta?.preferences.layout.enableWorkspaceTabs).toBe(true);
    expect(meta?.preferences.layout.weekStartDay).toBe("sunday");
    expect(meta?.preferences.layout.sendMessageKey).toBe("enter");
    expect((meta?.preferences.appearance as Record<string, unknown>).hoverPeek).toBe(false);
    expect((meta?.preferences.appearance as Record<string, unknown>).typesetPreset).toBe("relaxed");
    expect((meta?.preferences.appearance as Record<string, unknown>).motionProfile).toBe("reduced-pulse");

    const localSnap = await adapter.readLocal();
    expect(localSnap?.preferences.reader.measure).toBe("88ch");
    expect(localSnap?.preferences.layout.enableWorkspaceTabs).toBe(true);
    expect(localSnap?.preferences.layout.weekStartDay).toBe("sunday");
    expect(localSnap?.preferences.layout.sendMessageKey).toBe("enter");
    expect((localSnap?.preferences.appearance as Record<string, unknown>).hoverPeek).toBe(false);
  });

  test("ignores remote Web uiSkinId and preserves it untouched in outgoing pending patches", async () => {
    const base = cloneDefaultUserPreferences();
    const remotePrefs = {
      ...base,
      appearance: {
        ...base.appearance,
        themePreference: "dark" as const,
        surfaceTheme: "dark" as const,
        accentPreset: "indigo" as const,
        uiSkinId: "modern-apple" as const,
      },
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
    expect((appliedPatches[0] as Record<string, unknown>).uiSkinId).toBeUndefined();
    expect(Object.hasOwn(appliedPatches[0] ?? {}, "uiSkinId")).toBe(false);

    await adapter.writeLocal({
      preferences: remotePrefs,
      updatedAt: "2026-12-10T09:00:00.000Z",
      pendingPatch: null,
    });
    persistMergedPendingPreferencesPatch({ appearance: { accentPreset: "sage" } });
    const pending = readPersistedPendingPreferencesPatch();
    expect(pending).toEqual({ appearance: { accentPreset: "sage" } });
    expect((pending?.appearance as Record<string, unknown> | undefined)?.uiSkinId).toBeUndefined();
    expect(readMobilePreferencesSyncMeta()?.preferences.appearance.uiSkinId).toBe("modern-apple");

    const localSnapshot = await adapter.readLocal();
    expect(localSnapshot?.preferences.appearance.uiSkinId).toBe("modern-apple");
    const mergedWithRemote = themePrefsToUserPreferences(
      readAllThemePrefs(),
      localSnapshot?.preferences,
    );
    expect(mergedWithRemote.appearance.uiSkinId).toBe("modern-apple");
  });
});
