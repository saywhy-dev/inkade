import {
  cloneDefaultUserPreferences,
  isEnumValue,
  isPlainRecord,
  mergeUserPreferences,
  MOBILE_PAPER_MODES,
  MOBILE_READER_FONT_SIZES,
  MOBILE_READER_FONTS,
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

const THEME_PREFS_SYNC_META_KEY = MOBILE_KV_KEYS.themePrefsSyncMeta;

export interface MobilePreferencesSyncMeta {
  readonly principalKey: string | null;
  readonly updatedAt: string | null;
  readonly pendingPatch: UserPreferencesPatch | null;
  readonly preferences: UserPreferences;
}

/**
 * Translates a single local mobile reader preference mutation into its canonical
 * `@inkade/core` `UserPreferencesPatch` for bidirectional server convergence.
 * Returns `null` for device-local-only appearance preferences (`surface`, `accent`,
 * `typeset`, `motionProfile`).
 */
export function themePrefFieldToPatch<K extends ThemePrefKey>(
  field: K,
  value: ThemePrefsState[K],
): UserPreferencesPatch | null {
  switch (field) {
    case "paper":
      return { reader: { paper: value as ThemePrefsState["paper"] } };
    case "readerFont":
      return { reader: { fontFamily: value as ThemePrefsState["readerFont"] } };
    case "fontSize":
      return { reader: { fontSize: value as ThemePrefsState["fontSize"] } };
    case "surface":
    case "accent":
    case "typeset":
    case "motionProfile":
      return null;
  }
}

/**
 * Projects synced `ThemePrefsState` reader values onto a canonical `UserPreferences` object.
 */
export function themePrefsToUserPreferences(
  prefs: ThemePrefsState,
  base?: UserPreferences,
): UserPreferences {
  const seed = base ?? cloneDefaultUserPreferences();
  return mergeUserPreferences(seed, {
    reader: {
      fontFamily: prefs.readerFont,
      fontSize: prefs.fontSize,
      paper: prefs.paper,
    },
  });
}

/**
 * Extracts validated synced reader fields from a canonical `UserPreferences` snapshot.
 * Device-local appearance fields (`surface`, `accent`, `typeset`, `motionProfile`)
 * are never overwritten from server records.
 */
export function extractThemePrefsFromUserPreferences(
  preferences: UserPreferences,
): Readonly<MutableThemePrefPatch> {
  const patch: MutableThemePrefPatch = {};
  const { reader } = preferences;

  if (isEnumValue(MOBILE_READER_FONTS, reader.fontFamily)) {
    patch.readerFont = reader.fontFamily;
  }
  if (isEnumValue(MOBILE_READER_FONT_SIZES, reader.fontSize)) {
    patch.fontSize = reader.fontSize;
  }
  if (isEnumValue(MOBILE_PAPER_MODES, reader.paper)) {
    patch.paper = reader.paper;
  }

  return patch;
}

function parsePendingPatchSafe(raw: unknown): UserPreferencesPatch | null {
  if (!isPlainRecord(raw)) return null;
  const parsed = userPreferencesPatchSchema.safeParse(raw);
  if (!parsed.success || Object.keys(parsed.data).length === 0) return null;
  return parsed.data;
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
    const preferences = parseUserPreferences(parsed.preferences);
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
  readonly onHydratedPendingPatch: (patch: UserPreferencesPatch | null) => void;
  readonly onFlushedSnapshot: () => void;
  readonly onPrincipalReset: () => void;
}

/**
 * Creates a `@inkade/sdk/react` `PreferencesStorageAdapter` bridging mobile KV storage and
 * `MobileThemeContext` so offline theme/accent/font/paper edits persist across restarts
 * and converge bidirectionally with Web while ignoring Web-only skin preferences.
 */
export function createMobilePreferencesStorageAdapter(
  deps: MobilePreferencesAdapterDeps,
): PreferencesStorageAdapter {
  const readTheme = deps.readThemePrefs ?? readAllThemePrefs;

  return {
    readLocal: (): PreferencesLocalSnapshot => {
      const stored = readMobilePreferencesSyncMeta();
      const hasStoredPrincipal =
        typeof stored?.principalKey === "string" && stored.principalKey.length > 0;
      const hasSyncedWithoutPrincipal =
        stored !== null && stored.updatedAt !== null && !hasStoredPrincipal;
      const principalChanged =
        stored !== null &&
        ((deps.principalKey !== null &&
          ((hasStoredPrincipal && stored.principalKey !== deps.principalKey) ||
            hasSyncedWithoutPrincipal)) ||
          (deps.principalKey === null && hasStoredPrincipal));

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
