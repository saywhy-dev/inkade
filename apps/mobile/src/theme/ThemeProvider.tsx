import type {
  MobileAccentPreset,
  MobileMotionProfile,
  MobilePaperMode,
  MobileReaderFont,
  MobileReaderFontSize,
  MobileTypesetPreset,
  UserPreferencesPatch,
} from "@inkade/core";
import { mergePreferencesPatches } from "@inkade/sdk/react";
import { StatusBar } from "expo-status-bar";
import React, {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import { Platform, useColorScheme } from "react-native";
import { writeKvString } from "../storage/kv.ts";
import {
  persistMergedPendingPreferencesPatch,
  readPersistedPendingPreferencesPatch,
  themePrefFieldToPatch,
} from "./preferences-sync-adapter.ts";
import {
  useNativeThemeChromeSync,
  useSystemReduceMotion,
} from "./theme-native-effects.ts";
import {
  readAllThemePrefs,
  THEME_PREF_SPECS,
  type ThemePrefKey,
  type ThemePrefsState,
} from "./theme-prefs.ts";
import {
  buildMobileTheme,
  type MobileTheme,
  type SurfacePreference,
  type UiSkinId,
} from "./tokens.ts";

export interface MobileThemeContextValue {
  readonly theme: MobileTheme;
  readonly prefs: ThemePrefsState;
  readonly systemReduceMotion: boolean;
  readonly pendingPreferencesPatch: UserPreferencesPatch | null;
  getLocallyOverriddenKeys: () => ReadonlySet<ThemePrefKey>;
  clearLocallyOverriddenKeys: () => void;
  clearPendingPreferencesPatch: (expected?: UserPreferencesPatch | null) => void;
  setSurfacePreference: (next: SurfacePreference) => void;
  setAccentPreset: (next: MobileAccentPreset) => void;
  setUiSkinId: (next: UiSkinId) => void;
  setPaperMode: (next: MobilePaperMode) => void;
  setReaderFont: (next: MobileReaderFont) => void;
  setFontSize: (next: MobileReaderFontSize) => void;
  setTypesetPreset: (next: MobileTypesetPreset) => void;
  setMotionProfile: (next: MobileMotionProfile) => void;
  applyRemoteThemePrefs: (patch: Partial<ThemePrefsState>) => void;
}

const MobileThemeContext = createContext<MobileThemeContextValue | null>(null);

function applyDefinedThemePrefEntries(
  prev: ThemePrefsState,
  definedEntries: readonly [ThemePrefKey, ThemePrefsState[ThemePrefKey]][],
): ThemePrefsState {
  let changed = false;
  const next: Record<string, string> = { ...prev };
  for (const [field, value] of definedEntries) {
    if (prev[field] !== value) {
      next[field] = value;
      changed = true;
    }
  }
  return changed ? (next as unknown as ThemePrefsState) : prev;
}

function resolveThemeFromPrefs(
  prefs: ThemePrefsState,
  systemScheme: "light" | "dark" | null | undefined,
  systemReduceMotion: boolean,
): MobileTheme {
  return buildMobileTheme({
    preference: prefs.surface,
    systemScheme,
    accentPreset: prefs.accent,
    uiSkinId: prefs.uiSkinId,
    paperMode: prefs.paper,
    readerFont: prefs.readerFont,
    fontSize: prefs.fontSize,
    typesetPreset: prefs.typeset,
    motionProfile: prefs.motionProfile,
    systemReduceMotion,
    platformOs: Platform.OS,
  });
}

export function InkadeMobileThemeProvider({
  children,
}: {
  readonly children: React.ReactNode;
}): React.ReactElement {
  const systemScheme = useColorScheme();
  const [prefs, setPrefs] = useState<ThemePrefsState>(readAllThemePrefs);
  const [pendingPreferencesPatch, setPendingPreferencesPatch] =
    useState<UserPreferencesPatch | null>(readPersistedPendingPreferencesPatch);
  const systemReduceMotion = useSystemReduceMotion();
  const locallyOverriddenRef = useRef<Set<ThemePrefKey>>(new Set());

  const theme = useMemo(
    () => resolveThemeFromPrefs(prefs, systemScheme, systemReduceMotion),
    [prefs, systemScheme, systemReduceMotion],
  );

  useNativeThemeChromeSync(theme);

  const createPrefSetter = useCallback(
    <K extends ThemePrefKey>(field: K) =>
      (next: ThemePrefsState[K]) => {
        locallyOverriddenRef.current.add(field);
        writeKvString(THEME_PREF_SPECS[field].key, next);
        setPrefs((prev) => (prev[field] === next ? prev : { ...prev, [field]: next }));
        const syncPatch = themePrefFieldToPatch(field, next);
        if (syncPatch) {
          persistMergedPendingPreferencesPatch(syncPatch);
          setPendingPreferencesPatch((prev) => mergePreferencesPatches(prev, syncPatch));
        }
      },
    [],
  );

  const applyRemoteThemePrefs = useCallback((patch: Partial<ThemePrefsState>) => {
    const entries = Object.entries(patch) as [ThemePrefKey, ThemePrefsState[ThemePrefKey] | undefined][];
    const definedEntries = entries.filter(
      (entry): entry is [ThemePrefKey, ThemePrefsState[ThemePrefKey]] => entry[1] !== undefined,
    );
    if (definedEntries.length === 0) return;

    for (const [field, value] of definedEntries) {
      writeKvString(THEME_PREF_SPECS[field].key, value);
    }
    setPrefs((prev) => applyDefinedThemePrefEntries(prev, definedEntries));
  }, []);

  const getLocallyOverriddenKeys = useCallback(
    (): ReadonlySet<ThemePrefKey> => locallyOverriddenRef.current,
    [],
  );
  const clearLocallyOverriddenKeys = useCallback((): void => {
    locallyOverriddenRef.current.clear();
  }, []);
  const clearPendingPreferencesPatch = useCallback(
    (expected?: UserPreferencesPatch | null): void => {
      setPendingPreferencesPatch((prev) =>
        expected !== undefined && prev !== expected ? prev : null,
      );
    },
    [],
  );

  const value = useMemo<MobileThemeContextValue>(
    () => ({
      theme,
      prefs,
      systemReduceMotion,
      pendingPreferencesPatch,
      setSurfacePreference: createPrefSetter("surface"),
      setAccentPreset: createPrefSetter("accent"),
      setUiSkinId: createPrefSetter("uiSkinId"),
      setPaperMode: createPrefSetter("paper"),
      setReaderFont: createPrefSetter("readerFont"),
      setFontSize: createPrefSetter("fontSize"),
      setTypesetPreset: createPrefSetter("typeset"),
      setMotionProfile: createPrefSetter("motionProfile"),
      applyRemoteThemePrefs,
      getLocallyOverriddenKeys,
      clearLocallyOverriddenKeys,
      clearPendingPreferencesPatch,
    }),
    [
      applyRemoteThemePrefs,
      clearLocallyOverriddenKeys,
      clearPendingPreferencesPatch,
      createPrefSetter,
      getLocallyOverriddenKeys,
      pendingPreferencesPatch,
      prefs,
      systemReduceMotion,
      theme,
    ],
  );

  return React.createElement(
    MobileThemeContext.Provider,
    { value },
    React.createElement(StatusBar, { style: theme.isDark ? "light" : "dark" }),
    children,
  );
}

export function useMobileTheme(): MobileThemeContextValue {
  const ctx = useContext(MobileThemeContext);
  if (!ctx) {
    throw new Error("useMobileTheme must be used inside InkadeMobileThemeProvider");
  }
  return ctx;
}
