import {
  CANONICAL_SKIN_TOKENS,
  MOBILE_TYPOGRAPHY_SCALE,
  resolveCanonicalSurfaceWithSkin,
  type MobileSurfaceTheme,
} from "@inkade/core";
import {
  buildMobileSemanticColors,
  DARK_ACCENTS,
  LIGHT_ACCENTS,
  MOBILE_DARK_GROUND_WARM,
  MOBILE_TABULAR_NUMS_STYLE,
  MOBILE_TYPOGRAPHY,
  PAPER_SEPIA_DARK,
  PAPER_SEPIA_LIGHT,
  resolveMobileBorderlessTokens,
  resolveMobileMutedForeground,
  resolvePaperPalette,
  resolveSkinRadii,
  SPACE_COLOR_HEX,
  SURFACE_PALETTES,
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
  type UiSkinId,
} from "./token-types.ts";

export {
  DARK_ACCENTS,
  LIGHT_ACCENTS,
  MOBILE_TABULAR_NUMS_STYLE,
  MOBILE_TYPOGRAPHY,
  MOTION_DURATIONS,
  PAPER_SEPIA_DARK,
  PAPER_SEPIA_LIGHT,
  SPACE_COLOR_HEX,
  SURFACE_PALETTES,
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
  type UiSkinId,
};

export function resolveSpaceColor(color?: string): string {
  if (!color) return SPACE_COLOR_HEX["indigo"]!;
  const mapped = SPACE_COLOR_HEX[color.toLowerCase()];
  if (mapped) return mapped;
  if (/^#[0-9a-f]{3,8}$/i.test(color)) return color;
  return SPACE_COLOR_HEX["indigo"]!;
}

export function resolveEffectiveSurface(
  preference: SurfacePreference,
  systemScheme: "light" | "dark" | null | undefined,
  options?: {
    readonly preferredLight?: "light" | "light-dimmed" | undefined;
    readonly preferredDark?: "dark" | "dark-dimmed" | undefined;
  },
): MobileSurfaceTheme {
  if (preference !== "system") return preference;
  if (systemScheme === "dark") {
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
  theme: Pick<MobileTheme, "preference" | "isDark" | "skin">,
): NativeColorSchemeOverride {
  if (theme.preference === "system" && !theme.skin.forceLightMode) {
    return "unspecified";
  }
  return theme.isDark ? "dark" : "light";
}

export function buildThemeListExtraData(
  theme: Pick<MobileTheme, "surface" | "accentPreset" | "uiSkinId">,
): string {
  return `${theme.surface}:${theme.accentPreset}:${theme.uiSkinId}`;
}

export function buildMobileTheme(input: BuildMobileThemeInput): MobileTheme {
  const requestedSurface = resolveEffectiveSurface(input.preference, input.systemScheme, {
    preferredLight: input.preferredLight,
    preferredDark: input.preferredDark,
  });
  const uiSkinId: UiSkinId = input.uiSkinId ?? "inkade";
  const skin = CANONICAL_SKIN_TOKENS[uiSkinId];
  const rawPalette = resolveCanonicalSurfaceWithSkin(requestedSurface, uiSkinId);
  const warmGround =
    rawPalette.surface === "dark" && rawPalette.ground.toLowerCase() === "#0a0b0c"
      ? MOBILE_DARK_GROUND_WARM
      : rawPalette.ground;
  const palette: SurfacePalette = {
    ...rawPalette,
    ground: warmGround,
    mutedForeground: resolveMobileMutedForeground(rawPalette, skin),
  };
  const accentPreset = input.accentPreset ?? "mono";
  const accent = palette.isDark ? DARK_ACCENTS[accentPreset] : LIGHT_ACCENTS[accentPreset];
  const borderless = resolveMobileBorderlessTokens(palette, skin, accentPreset, accent);
  const paperMode = input.paperMode ?? "default";
  const typesetPreset = input.typesetPreset ?? "standard";
  const motionProfile = input.motionProfile ?? "comfort";
  const effectiveReducedMotion =
    motionProfile === "reduced-pulse" || Boolean(input.systemReduceMotion);

  return {
    preference: input.preference,
    surface: palette.surface,
    accentPreset,
    uiSkinId,
    skin,
    borderWidth: skin.borderWidth,
    paperMode,
    readerFont: input.readerFont ?? "sans",
    fontSize: input.fontSize ?? "base",
    typesetPreset,
    typeset: TYPESET_SPECS[typesetPreset],
    motionProfile,
    effectiveReducedMotion,
    motion: MOTION_DURATIONS,
    typography: MOBILE_TYPOGRAPHY,
    radii: resolveSkinRadii(skin),
    spacing: {
      screenX: 18,
      sectionGap: 20,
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
