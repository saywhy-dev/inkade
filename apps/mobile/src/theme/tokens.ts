import type { EffectiveTheme } from "@inkade/core";
import {
  MOBILE_TYPOGRAPHY_SCALE,
  THEME_PREFERENCES,
  type PreferredDarkSurface,
  type PreferredLightSurface,
} from "@inkade/core";
import {
  MOBILE_MOTION_PROFILES,
  MOBILE_SURFACE_THEMES,
  type MobileSurfaceTheme,
} from "@inkade/core/pure";
import {
  buildMobileSemanticColors,
  DARK_ACCENTS,
  LIGHT_ACCENTS,
  LIGHT_DIMMED_SWATCH_TOKENS,
  MOBILE_CHIP_DOT_RING_COLORS,
  MOBILE_DARK_GROUND_WARM,
  MOBILE_GLASS_SURFACE_TOKENS,
  MOBILE_SWIPE_ACTION_BG_COLORS,
  MOBILE_TABULAR_NUMS_STYLE,
  MOBILE_TYPOGRAPHY,
  PAPER_SEPIA_DARK,
  PAPER_SEPIA_LIGHT,
  resolveMobileBorderlessTokens,
  resolveMobileMutedForeground,
  resolvePaperPalette,
  SPACE_COLOR_HEX,
  SURFACE_PALETTES,
  SURFACE_SWATCH_BORDER_TOKENS,
  TYPESET_SPECS,
} from "./token-palettes.ts";
import {
  MOTION_DURATIONS,
  type AccentPalette,
  type BuildMobileThemeInput,
  type MobileFontVariant,
  type MobileNumericTextStyle,
  type MobileRadiiTokens,
  type MobileSpacingTokens,
  type MobileTheme,
  type MobileThemeColors,
  type MobileTypographyTokens,
  type NativeColorSchemeOverride,
  type PaperPalette,
  type SurfacePalette,
  type SurfacePreference,
  type TypesetSpec,
} from "./token-types.ts";

export {
  DARK_ACCENTS,
  LIGHT_ACCENTS,
  LIGHT_DIMMED_SWATCH_TOKENS,
  MOBILE_CHIP_DOT_RING_COLORS,
  MOBILE_GLASS_SURFACE_TOKENS,
  MOBILE_SWIPE_ACTION_BG_COLORS,
  MOBILE_TABULAR_NUMS_STYLE,
  MOTION_DURATIONS,
  PAPER_SEPIA_DARK,
  PAPER_SEPIA_LIGHT,
  SPACE_COLOR_HEX,
  SURFACE_PALETTES,
  SURFACE_SWATCH_BORDER_TOKENS,
  TYPESET_SPECS,
  type AccentPalette,
  type BuildMobileThemeInput,
  type MobileFontVariant,
  type MobileNumericTextStyle,
  type MobileRadiiTokens,
  type MobileSpacingTokens,
  type MobileTheme,
  type MobileThemeColors,
  type MobileTypographyTokens,
  type NativeColorSchemeOverride,
  type PaperPalette,
  type SurfacePalette,
  type SurfacePreference,
  type TypesetSpec,
};

export function resolveSpaceColor(color?: string | null): string {
  if (!color) return SPACE_COLOR_HEX["indigo"]!;
  const mapped = SPACE_COLOR_HEX[color.toLowerCase()];
  if (mapped) return mapped;
  if (/^#[0-9a-f]{3,8}$/i.test(color)) return color;
  return SPACE_COLOR_HEX["indigo"]!;
}

export function resolveEffectiveSurface(
  preference: SurfacePreference,
  systemScheme: EffectiveTheme | null | undefined,
  options?: {
    readonly preferredLight?: PreferredLightSurface | undefined;
    readonly preferredDark?: PreferredDarkSurface | undefined;
  },
): MobileSurfaceTheme {
  if (preference !== "system") return preference;
  if (systemScheme === THEME_PREFERENCES.byKey.Dark) {
    return options?.preferredDark ?? "dark";
  }
  return options?.preferredLight ?? "light";
}

export function getMinTouchTarget(os: string): number {
  return os === "android"
    ? Math.max(48, MOBILE_TYPOGRAPHY_SCALE.minTouchTargetAndroid)
    : Math.max(44, MOBILE_TYPOGRAPHY_SCALE.minTouchTargetIos);
}

/**
 * Resolves the React Native `Appearance.setColorScheme` override so Android 15 system IME
 * (Gboard) and OS chrome stay synchronized with in-app Dark/Light mode without latching
 * `"system"` preference when the user switches back to follow-OS mode.
 */
export function resolveNativeColorSchemeOverride(
  theme: Pick<MobileTheme, "preference" | "isDark">,
): NativeColorSchemeOverride {
  if (theme.preference === "system") {
    return "unspecified";
  }
  return theme.isDark ? "dark" : "light";
}

export function buildThemeListExtraData(
  theme: Pick<MobileTheme, "surface" | "accentPreset">,
): string {
  return `${theme.surface}:${theme.accentPreset}`;
}

const LOCKED_MOBILE_RADII: MobileRadiiTokens = Object.freeze({
  control: 10,
  card: 14,
  group: 16,
  sheet: 24,
  pill: 999,
});

export function buildMobileTheme(input: BuildMobileThemeInput): MobileTheme {
  const requestedSurface = resolveEffectiveSurface(input.preference, input.systemScheme, {
    preferredLight: input.preferredLight,
    preferredDark: input.preferredDark,
  });
  const rawPalette = SURFACE_PALETTES[requestedSurface];
  const warmGround =
    rawPalette.surface === MOBILE_SURFACE_THEMES.byKey.Dark &&
    rawPalette.ground.toLowerCase() === "#0a0b0c"
      ? MOBILE_DARK_GROUND_WARM
      : rawPalette.ground;
  const palette: SurfacePalette = {
    ...rawPalette,
    ground: warmGround,
    mutedForeground: resolveMobileMutedForeground(rawPalette),
  };
  const accentPreset = input.accentPreset ?? "mono";
  const accent = palette.isDark ? DARK_ACCENTS[accentPreset] : LIGHT_ACCENTS[accentPreset];
  const borderless = resolveMobileBorderlessTokens(palette, accentPreset, accent);
  const paperMode = input.paperMode ?? "default";
  const typesetPreset = input.typesetPreset ?? "standard";
  const motionProfile = input.motionProfile ?? "comfort";
  const effectiveReducedMotion =
    motionProfile === MOBILE_MOTION_PROFILES.byKey.ReducedPulse ||
    Boolean(input.systemReduceMotion);

  return {
    preference: input.preference,
    surface: palette.surface,
    accentPreset,
    borderWidth: 1,
    paperMode,
    readerFont: input.readerFont ?? "sans",
    fontSize: input.fontSize ?? "base",
    typesetPreset,
    typeset: TYPESET_SPECS[typesetPreset],
    motionProfile,
    effectiveReducedMotion,
    motion: MOTION_DURATIONS,
    typography: MOBILE_TYPOGRAPHY,
    radii: LOCKED_MOBILE_RADII,
    spacing: {
      screenX: 18,
      sectionGap: 28,
      rowMinHeight: Math.max(56, MOBILE_TYPOGRAPHY_SCALE.minRowHeight),
      cardRowMinHeight: Math.max(72, MOBILE_TYPOGRAPHY_SCALE.minCardRowHeight),
      touchTarget: getMinTouchTarget(input.platformOs ?? "android"),
    },
    isDark: palette.isDark,
    colors: {
      ...palette,
      ...accent,
      ...borderless,
      primarySubtle: accent.subtle,
      paper: resolvePaperPalette(paperMode, palette),
      ...buildMobileSemanticColors(palette.isDark),
    },
  };
}
