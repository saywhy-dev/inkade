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
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { AccessibilityInfo, useColorScheme } from "react-native";
import { writeKvString } from "../storage/kv.ts";
import {
  readAllThemePrefs,
  THEME_PREF_SPECS,
  type ThemePrefKey,
  type ThemePrefsState,
} from "./theme-prefs.ts";
import { buildMobileTheme, type MobileTheme, type SurfacePreference } from "./tokens.ts";

export interface MobileThemeContextValue {
  readonly theme: MobileTheme;
  readonly systemReduceMotion: boolean;
  setSurfacePreference: (next: SurfacePreference) => void;
  setAccentPreset: (next: MobileAccentPreset) => void;
  setPaperMode: (next: MobilePaperMode) => void;
  setReaderFont: (next: MobileReaderFont) => void;
  setFontSize: (next: MobileReaderFontSize) => void;
  setTypesetPreset: (next: MobileTypesetPreset) => void;
  setMotionProfile: (next: MobileMotionProfile) => void;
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

  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (active) setSystemReduceMotion(enabled);
      })
      .catch(() => { /* AccessibilityInfo reduceMotion query unsupported on some platforms */ });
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
        paperMode: prefs.paper,
        readerFont: prefs.readerFont,
        fontSize: prefs.fontSize,
        typesetPreset: prefs.typeset,
        motionProfile: prefs.motionProfile,
        systemReduceMotion,
      }),
    [prefs, systemScheme, systemReduceMotion],
  );

  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(theme.colors.ground).catch(() => { /* native root background sync is best-effort */ });
  }, [theme.colors.ground]);

  const createPrefSetter = useCallback(
    <K extends ThemePrefKey>(field: K) =>
      (next: ThemePrefsState[K]) => {
        writeKvString(THEME_PREF_SPECS[field].key, next);
        setPrefs((prev) => ({ ...prev, [field]: next }));
      },
    [],
  );

  const setters = useMemo(
    () => ({
      setSurfacePreference: createPrefSetter("surface"),
      setAccentPreset: createPrefSetter("accent"),
      setPaperMode: createPrefSetter("paper"),
      setReaderFont: createPrefSetter("readerFont"),
      setFontSize: createPrefSetter("fontSize"),
      setTypesetPreset: createPrefSetter("typeset"),
      setMotionProfile: createPrefSetter("motionProfile"),
    }),
    [createPrefSetter],
  );

  const value = useMemo<MobileThemeContextValue>(
    () => ({
      theme,
      systemReduceMotion,
      ...setters,
    }),
    [theme, systemReduceMotion, setters],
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
