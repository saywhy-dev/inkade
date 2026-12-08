import type {
  MobileAccentPreset,
  MobileMotionProfile,
  MobilePaperMode,
  MobileReaderFont,
  MobileReaderFontSize,
  MobileTypesetPreset,
} from "@inkade/core";
import { StatusBar } from "expo-status-bar";
import * as SystemUI from "expo-system-ui";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AccessibilityInfo, Appearance, Platform, useColorScheme } from "react-native";
import { writeKvString } from "../storage/kv.ts";
import {
  readAllThemePrefs,
  THEME_PREF_SPECS,
  type ThemePrefKey,
  type ThemePrefsState,
} from "./theme-prefs.ts";
import {
  buildMobileTheme,
  resolveNativeColorSchemeOverride,
  type MobileTheme,
  type SurfacePreference,
  type UiSkinId,
} from "./tokens.ts";

export interface MobileThemeContextValue {
  readonly theme: MobileTheme;
  readonly prefs: ThemePrefsState;
  readonly systemReduceMotion: boolean;
  getLocallyOverriddenKeys: () => ReadonlySet<ThemePrefKey>;
  clearLocallyOverriddenKeys: () => void;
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

export function InkadeMobileThemeProvider({
  children,
}: {
  readonly children: React.ReactNode;
}): React.ReactElement {
  const systemScheme = useColorScheme();
  const [prefs, setPrefs] = useState<ThemePrefsState>(readAllThemePrefs);
  const [systemReduceMotion, setSystemReduceMotion] = useState(false);
  const locallyOverriddenRef = useRef<Set<ThemePrefKey>>(new Set());

  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (active) setSystemReduceMotion(enabled);
      })
      .catch(() => {
        /* AccessibilityInfo reduceMotion query unsupported on some platforms */
      });
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", (enabled) => {
      setSystemReduceMotion(enabled);
    });
    return () => {
      active = false;
      sub.remove();
    };
  }, []);

  const theme = useMemo(
    () =>
      buildMobileTheme({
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
      }),
    [prefs, systemScheme, systemReduceMotion],
  );

  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(theme.colors.ground).catch(() => {
      /* native root background sync is best-effort */
    });
  }, [theme.colors.ground]);

  const nativeColorScheme = resolveNativeColorSchemeOverride(theme);
  useEffect(() => {
    if (typeof Appearance?.setColorScheme !== "function") {
      return;
    }
    try {
      Appearance.setColorScheme(nativeColorScheme);
    } catch {
      /* native Appearance override may be unsupported in headless tests or older runtimes */
    }
  }, [nativeColorScheme, theme.isDark]);

  const createPrefSetter = useCallback(
    <K extends ThemePrefKey>(field: K) =>
      (next: ThemePrefsState[K]) => {
        locallyOverriddenRef.current.add(field);
        writeKvString(THEME_PREF_SPECS[field].key, next);
        setPrefs((prev) => (prev[field] === next ? prev : { ...prev, [field]: next }));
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
    setPrefs((prev) => {
      let changed = false;
      const next: Record<string, string> = { ...prev };
      for (const [field, value] of definedEntries) {
        if (prev[field] !== value) {
          next[field] = value;
          changed = true;
        }
      }
      return changed ? (next as unknown as ThemePrefsState) : prev;
    });
  }, []);

  const getLocallyOverriddenKeys = useCallback(
    (): ReadonlySet<ThemePrefKey> => locallyOverriddenRef.current,
    [],
  );

  const clearLocallyOverriddenKeys = useCallback((): void => {
    locallyOverriddenRef.current.clear();
  }, []);

  const setters = useMemo(
    () => ({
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
    }),
    [applyRemoteThemePrefs, clearLocallyOverriddenKeys, createPrefSetter, getLocallyOverriddenKeys],
  );

  const value = useMemo<MobileThemeContextValue>(
    () => ({
      theme,
      prefs,
      systemReduceMotion,
      ...setters,
    }),
    [theme, prefs, systemReduceMotion, setters],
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
