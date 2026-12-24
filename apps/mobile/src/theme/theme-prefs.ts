import { isEnumValue } from "@inkade/core";
import {
  MOBILE_ACCENT_PRESETS,
  MOBILE_MOTION_PROFILES,
  MOBILE_PAPER_MODES,
  MOBILE_READER_FONT_SIZES,
  MOBILE_READER_FONTS,
  MOBILE_SURFACE_THEMES,
  MOBILE_TYPESET_PRESETS,
  type MobileAccentPreset,
  type MobileMotionProfile,
  type MobilePaperMode,
  type MobileReaderFont,
  type MobileReaderFontSize,
  type MobileTypesetPreset,
} from "@inkade/core/pure";
import { MOBILE_KV_KEYS } from "../storage/keys.ts";
import { readKvString } from "../storage/kv.ts";
import type { SurfacePreference } from "./tokens.ts";

export interface ThemePrefSpec<T extends string> {
  readonly key: string;
  readonly allowed: readonly T[];
  readonly fallback: T;
}

export const THEME_PREF_SPECS = {
  surface: {
    key: MOBILE_KV_KEYS.surface,
    allowed: ["system", ...MOBILE_SURFACE_THEMES.values] as const,
    fallback: "system",
  } satisfies ThemePrefSpec<SurfacePreference>,
  accent: {
    key: MOBILE_KV_KEYS.accent,
    allowed: MOBILE_ACCENT_PRESETS.values,
    fallback: MOBILE_ACCENT_PRESETS.byKey.Mono,
  } satisfies ThemePrefSpec<MobileAccentPreset>,
  paper: {
    key: MOBILE_KV_KEYS.paper,
    allowed: MOBILE_PAPER_MODES.values,
    fallback: MOBILE_PAPER_MODES.byKey.Default,
  } satisfies ThemePrefSpec<MobilePaperMode>,
  readerFont: {
    key: MOBILE_KV_KEYS.readerFont,
    allowed: MOBILE_READER_FONTS.values,
    fallback: MOBILE_READER_FONTS.byKey.Sans,
  } satisfies ThemePrefSpec<MobileReaderFont>,
  fontSize: {
    key: MOBILE_KV_KEYS.readerFontSize,
    allowed: MOBILE_READER_FONT_SIZES.values,
    fallback: MOBILE_READER_FONT_SIZES.byKey.Base,
  } satisfies ThemePrefSpec<MobileReaderFontSize>,
  typeset: {
    key: MOBILE_KV_KEYS.typeset,
    allowed: MOBILE_TYPESET_PRESETS.values,
    fallback: MOBILE_TYPESET_PRESETS.byKey.Standard,
  } satisfies ThemePrefSpec<MobileTypesetPreset>,
  motionProfile: {
    key: MOBILE_KV_KEYS.motionProfile,
    allowed: MOBILE_MOTION_PROFILES.values,
    fallback: MOBILE_MOTION_PROFILES.byKey.Comfort,
  } satisfies ThemePrefSpec<MobileMotionProfile>,
} as const;

export type ThemePrefKey = keyof typeof THEME_PREF_SPECS;

export interface ThemePrefsState {
  readonly surface: SurfacePreference;
  readonly accent: MobileAccentPreset;
  readonly paper: MobilePaperMode;
  readonly readerFont: MobileReaderFont;
  readonly fontSize: MobileReaderFontSize;
  readonly typeset: MobileTypesetPreset;
  readonly motionProfile: MobileMotionProfile;
}

function readValidatedPref<T extends string>(spec: ThemePrefSpec<T>): T {
  const raw = readKvString(spec.key);
  return isEnumValue(spec.allowed, raw) ? raw : spec.fallback;
}

export function readAllThemePrefs(): ThemePrefsState {
  return {
    surface: readValidatedPref(THEME_PREF_SPECS.surface),
    accent: readValidatedPref(THEME_PREF_SPECS.accent),
    paper: readValidatedPref(THEME_PREF_SPECS.paper),
    readerFont: readValidatedPref(THEME_PREF_SPECS.readerFont),
    fontSize: readValidatedPref(THEME_PREF_SPECS.fontSize),
    typeset: readValidatedPref(THEME_PREF_SPECS.typeset),
    motionProfile: readValidatedPref(THEME_PREF_SPECS.motionProfile),
  };
}

const themeResetListeners = new Set<() => void>();

/** Registers a mounted ThemeProvider reset callback invoked when user-scoped KV data is purged. */
export function registerMobileThemeResetListener(listener: () => void): () => void {
  themeResetListeners.add(listener);
  return () => {
    themeResetListeners.delete(listener);
  };
}

/** Notifies mounted ThemeProviders to reload defaults and clear pending preference patches. */
export function notifyMobileThemeResetListeners(): void {
  for (const listener of [...themeResetListeners]) {
    listener();
  }
}
