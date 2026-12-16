import {
  cloneDefaultUserPreferences,
  isDarkSurfaceTheme,
  isEnumValue,
  isPlainRecord,
  mergeUserPreferences,
  MOBILE_ACCENT_PRESETS,
  MOBILE_MOTION_PROFILES,
  MOBILE_PAPER_MODES,
  MOBILE_READER_FONT_SIZES,
  MOBILE_READER_FONTS,
  MOBILE_SURFACE_THEMES,
  MOBILE_TYPESET_PRESETS,
  MOBILE_UI_SKIN_IDS,
  parseUserPreferences,
  userPreferencesPatchSchema,
  type UserPreferences,
  type UserPreferencesPatch,
} from "@inkade/core";
import {
  mergePreferencesPatches,
  type PreferencesLocalSnapshot,
  type PreferencesStorageAdapter,
} from "@inkade/sdk/react";
import { MOBILE_KV_KEYS } from "../storage/keys.ts";
import { readKvString, removeKvKey, writeKvString } from "../storage/kv.ts";
import type { MutableThemePrefPatch } from "./preferences-sync-logic.ts";
import { readAllThemePrefs, type ThemePrefKey, type ThemePrefsState } from "./theme-prefs.ts";

const THEME_PREFS_SYNC_META_KEY = `${MOBILE_KV_KEYS.surface}:sync-meta`;

export interface MobilePreferencesSyncMeta {
  readonly principalKey: string | null;
  readonly updatedAt: string | null;
  readonly pendingPatch: UserPreferencesPatch | null;
  readonly preferences: UserPreferences;
}

/**
 * Translates a single local mobile theme preference mutation into its canonical
 * `@inkade/core` `UserPreferencesPatch` for bidirectional server convergence.
 * Returns `null` for mobile-local-only preferences (`typeset`, `motionProfile`).
 */
export function themePrefFieldToPatch<K extends ThemePrefKey>(
  field: K,
  value: ThemePrefsState[K],
): UserPreferencesPatch | null {
  switch (field) {
    case "surface": {
      const surface = value as ThemePrefsState["surface"];
      if (surface === "system") {
        return { appearance: { themePreference: "system" } };
      }
      return {
        appearance: {
          themePreference: isDarkSurfaceTheme(surface) ? "dark" : "light",
          surfaceTheme: surface,
        },
      };
    }
    case "accent":
      return { appearance: { accentPreset: value as ThemePrefsState["accent"] } };
    case "uiSkinId":
      return { appearance: { uiSkinId: value as ThemePrefsState["uiSkinId"] } };
    case "paper":
      return { reader: { paper: value as ThemePrefsState["paper"] } };
    case "readerFont":
      return { reader: { fontFamily: value as ThemePrefsState["readerFont"] } };
    case "fontSize":
      return { reader: { fontSize: value as ThemePrefsState["fontSize"] } };
    case "typeset":
    case "motionProfile":
      return null;
  }
}

/**
 * Projects local `ThemePrefsState` values onto a canonical `UserPreferences` object.
 */
export function themePrefsToUserPreferences(
  prefs: ThemePrefsState,
  base?: UserPreferences,
): UserPreferences {
  const seed = base ?? cloneDefaultUserPreferences();
  const surfacePatch =
    prefs.surface === "system"
      ? { themePreference: "system" as const }
      : {
          themePreference: isDarkSurfaceTheme(prefs.surface) ? ("dark" as const) : ("light" as const),
          surfaceTheme: prefs.surface,
        };
  return mergeUserPreferences(seed, {
    appearance: {
      ...surfacePatch,
      accentPreset: prefs.accent,
      uiSkinId: prefs.uiSkinId,
    },
    reader: {
      fontFamily: prefs.readerFont,
      fontSize: prefs.fontSize,
      paper: prefs.paper,
    },
  });
}

/**
 * Extracts validated mobile `ThemePrefsState` fields from a canonical `UserPreferences` snapshot.
 */
export function extractThemePrefsFromUserPreferences(
  preferences: UserPreferences,
): Readonly<MutableThemePrefPatch> {
  const patch: MutableThemePrefPatch = {};
  const { appearance, reader } = preferences;

  if (appearance.themePreference === "system") {
    patch.surface = "system";
  } else if (isEnumValue(MOBILE_SURFACE_THEMES, appearance.surfaceTheme)) {
    patch.surface = appearance.surfaceTheme;
  }

  if (isEnumValue(MOBILE_ACCENT_PRESETS, appearance.accentPreset)) {
    patch.accent = appearance.accentPreset;
  }
  if (isEnumValue(MOBILE_UI_SKIN_IDS, appearance.uiSkinId)) {
    patch.uiSkinId = appearance.uiSkinId;
  }
  if (isEnumValue(MOBILE_READER_FONTS, reader.fontFamily)) {
    patch.readerFont = reader.fontFamily;
  }
  if (isEnumValue(MOBILE_READER_FONT_SIZES, reader.fontSize)) {
    patch.fontSize = reader.fontSize;
  }
  if (isEnumValue(MOBILE_PAPER_MODES, reader.paper)) {
    patch.paper = reader.paper;
  }

  const extended = appearance as Readonly<Record<string, unknown>>;
  if (isEnumValue(MOBILE_TYPESET_PRESETS, extended.typesetPreset)) {
    patch.typeset = extended.typesetPreset;
  }
  if (isEnumValue(MOBILE_MOTION_PROFILES, extended.motionProfile)) {
    patch.motionProfile = extended.motionProfile;
  }

  return patch;
}

function parsePendingPatchSafe(raw: unknown): UserPreferencesPatch | null {
  if (!isPlainRecord(raw)) return null;
  const parsed = userPreferencesPatchSchema.safeParse(raw);
  if (!parsed.success || Object.keys(parsed.data).length === 0) return null;
  return parsed.data;
}

function restoreExtendedAppearanceFields(
  preferences: UserPreferences,
  rawPreferences: unknown,
): UserPreferences {
  if (!isPlainRecord(rawPreferences) || !isPlainRecord(rawPreferences.appearance)) {
    return preferences;
  }
  const rawAppearance = rawPreferences.appearance;
  const extended: Record<string, unknown> = { ...preferences.appearance };
  let hasExtra = false;

  if (typeof rawAppearance.hoverPeek === "boolean") {
    extended.hoverPeek = rawAppearance.hoverPeek;
    hasExtra = true;
  }
  if (isEnumValue(MOBILE_TYPESET_PRESETS, rawAppearance.typesetPreset)) {
    extended.typesetPreset = rawAppearance.typesetPreset;
    hasExtra = true;
  }
  if (isEnumValue(MOBILE_MOTION_PROFILES, rawAppearance.motionProfile)) {
    extended.motionProfile = rawAppearance.motionProfile;
    hasExtra = true;
  }

  return hasExtra
    ? { ...preferences, appearance: extended as UserPreferences["appearance"] }
    : preferences;
}

export function readMobilePreferencesSyncMeta(): MobilePreferencesSyncMeta | null {
  const raw = readKvString(THEME_PREFS_SYNC_META_KEY);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) return null;
    const principalKey = typeof parsed.principalKey === "string" ? parsed.principalKey : null;
    const updatedAt = typeof parsed.updatedAt === "string" ? parsed.updatedAt : null;
    const pendingPatch = parsePendingPatchSafe(parsed.pendingPatch);
    const preferences = restoreExtendedAppearanceFields(
      parseUserPreferences(parsed.preferences),
      parsed.preferences,
    );
    return { principalKey, updatedAt, pendingPatch, preferences };
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
    return null;
  }
}

function writeMobilePreferencesSyncMeta(meta: MobilePreferencesSyncMeta): void {
  writeKvString(THEME_PREFS_SYNC_META_KEY, JSON.stringify(meta));
}

export function clearMobilePreferencesSyncMeta(): void {
  removeKvKey(THEME_PREFS_SYNC_META_KEY);
}

export function readPersistedPendingPreferencesPatch(): UserPreferencesPatch | null {
  return readMobilePreferencesSyncMeta()?.pendingPatch ?? null;
}

export function persistMergedPendingPreferencesPatch(
  patch: UserPreferencesPatch,
): UserPreferencesPatch {
  const existing = readMobilePreferencesSyncMeta();
  const mergedPatch = mergePreferencesPatches(existing?.pendingPatch ?? null, patch);
  const basePrefs = existing?.preferences ?? themePrefsToUserPreferences(readAllThemePrefs());
  writeMobilePreferencesSyncMeta({
    principalKey: existing?.principalKey ?? null,
    updatedAt: existing?.updatedAt ?? null,
    pendingPatch: mergedPatch,
    preferences: mergeUserPreferences(basePrefs, patch),
  });
  return mergedPatch;
}

export interface MobilePreferencesAdapterDeps {
  readonly principalKey: string | null;
  readonly readThemePrefs?: (() => ThemePrefsState) | undefined;
  readonly getPendingPatch: () => UserPreferencesPatch | null;
  readonly applyRemoteThemePrefs: (patch: Partial<ThemePrefsState>) => void;
  readonly clearLocallyOverriddenKeys: () => void;
  readonly onHydratedPendingPatch: (patch: UserPreferencesPatch | null) => void;
  readonly onFlushedSnapshot: () => void;
  readonly onPrincipalReset: () => void;
}

/**
 * Creates a `@inkade/sdk/react` `PreferencesStorageAdapter` bridging mobile KV storage and
 * `MobileThemeContext` so offline theme/accent/skin/font/paper edits persist across restarts
 * and converge bidirectionally with Web.
 */
export function createMobilePreferencesStorageAdapter(
  deps: MobilePreferencesAdapterDeps,
): PreferencesStorageAdapter {
  const readTheme = deps.readThemePrefs ?? readAllThemePrefs;

  return {
    readLocal: (): PreferencesLocalSnapshot => {
      const stored = readMobilePreferencesSyncMeta();
      const principalChanged =
        deps.principalKey !== null &&
        stored?.principalKey !== null &&
        stored?.principalKey !== undefined &&
        stored.principalKey !== deps.principalKey;

      if (principalChanged) {
        deps.onPrincipalReset();
        const freshPrefs = themePrefsToUserPreferences(readTheme());
        writeMobilePreferencesSyncMeta({
          principalKey: deps.principalKey,
          updatedAt: null,
          pendingPatch: null,
          preferences: freshPrefs,
        });
        deps.onHydratedPendingPatch(null);
        return { preferences: freshPrefs, updatedAt: null, pendingPatch: null };
      }

      const contextPending = deps.getPendingPatch();
      let pendingPatch = stored?.pendingPatch ?? null;
      if (contextPending) {
        pendingPatch = mergePreferencesPatches(pendingPatch, contextPending);
      }
      const preferences = themePrefsToUserPreferences(readTheme(), stored?.preferences);
      deps.onHydratedPendingPatch(pendingPatch);
      return {
        preferences,
        updatedAt: stored?.updatedAt ?? null,
        pendingPatch,
      };
    },

    applyLocal: (snapshot: PreferencesLocalSnapshot): void => {
      if (snapshot.pendingPatch !== null || snapshot.updatedAt === null) {
        return;
      }
      const patch = extractThemePrefsFromUserPreferences(snapshot.preferences);
      if (Object.keys(patch).length > 0) {
        deps.applyRemoteThemePrefs(patch);
      }
      deps.clearLocallyOverriddenKeys();
    },

    writeLocal: (snapshot: PreferencesLocalSnapshot): void => {
      writeMobilePreferencesSyncMeta({
        principalKey: deps.principalKey,
        updatedAt: snapshot.updatedAt,
        pendingPatch: snapshot.pendingPatch,
        preferences: snapshot.preferences,
      });
      if (snapshot.pendingPatch === null) {
        deps.onFlushedSnapshot();
      }
    },
  };
}
