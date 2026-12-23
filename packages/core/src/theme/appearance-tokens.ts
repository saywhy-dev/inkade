import {
  SURFACE_THEMES,
  UI_SKIN_IDS,
  type AccentPreset,
  type SurfaceTheme,
  type UiSkinIdPref,
} from "../preferences.ts";

/**
 * Canonical zero-DOM surface, accent, sepia paper, Control UI skin, and mobile typography tokens.
 * Values in `CANONICAL_SURFACE_PALETTES`, `CANONICAL_ACCENT_PALETTES`, and `CANONICAL_PAPER_SEPIA`
 * stay 1:1 synchronized with `packages/ui/src/theme/tokens-surfaces.css` (enforced by unit tests).
 */

export interface CanonicalSurfacePalette {
  readonly surface: SurfaceTheme;
  readonly isDark: boolean;
  readonly ground: string;
  readonly sidebar: string;
  readonly background: string;
  readonly card: string;
  readonly popover: string;
  readonly foreground: string;
  readonly mutedForeground: string;
  readonly surfaceActive: string;
  readonly accent: string;
  readonly secondary: string;
  readonly muted: string;
  readonly border: string;
  readonly borderOverlay: string;
  readonly borderFocus: string;
  readonly input: string;
  readonly sidebarBorder: string;
  readonly code: string;
  readonly codeForeground: string;
  readonly codeHighlight: string;
}

export const CANONICAL_SURFACE_PALETTES: Readonly<Record<SurfaceTheme, CanonicalSurfacePalette>> = {
  light: {
    surface: SURFACE_THEMES.byKey.Light,
    isDark: false,
    ground: "#f6f5f2",
    sidebar: "#f6f5f2",
    background: "#ffffff",
    card: "#faf9f6",
    popover: "#ffffff",
    foreground: "#171717",
    mutedForeground: "#666a71",
    surfaceActive: "rgba(0, 0, 0, 0.055)",
    accent: "rgba(0, 0, 0, 0.042)",
    secondary: "rgba(0, 0, 0, 0.045)",
    muted: "rgba(0, 0, 0, 0.038)",
    border: "rgba(0, 0, 0, 0.068)",
    borderOverlay: "rgba(0, 0, 0, 0.09)",
    borderFocus: "rgba(0, 0, 0, 0.48)",
    input: "rgba(0, 0, 0, 0.11)",
    sidebarBorder: "rgba(0, 0, 0, 0.065)",
    code: "#f8f8f9",
    codeForeground: "#171717",
    codeHighlight: "rgba(0, 0, 0, 0.045)",
  },
  "light-dimmed": {
    surface: SURFACE_THEMES.byKey.LightDimmed,
    isDark: false,
    ground: "#f4f3ef",
    sidebar: "#f4f3ef",
    background: "#fbfaf7",
    card: "#f7f5f0",
    popover: "#ffffff",
    foreground: "#1c1b18",
    mutedForeground: "#635f56",
    surfaceActive: "rgba(0, 0, 0, 0.055)",
    accent: "rgba(0, 0, 0, 0.042)",
    secondary: "rgba(0, 0, 0, 0.045)",
    muted: "rgba(0, 0, 0, 0.038)",
    border: "rgba(45, 40, 30, 0.08)",
    borderOverlay: "rgba(45, 40, 30, 0.10)",
    borderFocus: "rgba(0, 0, 0, 0.48)",
    input: "rgba(45, 40, 30, 0.12)",
    sidebarBorder: "rgba(45, 40, 30, 0.075)",
    code: "#f5f3ed",
    codeForeground: "#1c1b18",
    codeHighlight: "rgba(0, 0, 0, 0.045)",
  },
  dark: {
    surface: SURFACE_THEMES.byKey.Dark,
    isDark: true,
    ground: "#0a0b0c",
    sidebar: "#111214",
    background: "#141517",
    card: "#18191c",
    popover: "#1e2024",
    foreground: "#eeeeef",
    mutedForeground: "#9297a0",
    surfaceActive: "rgba(255, 255, 255, 0.08)",
    accent: "rgba(255, 255, 255, 0.055)",
    secondary: "rgba(255, 255, 255, 0.055)",
    muted: "rgba(255, 255, 255, 0.045)",
    border: "rgba(255, 255, 255, 0.075)",
    borderOverlay: "rgba(255, 255, 255, 0.11)",
    borderFocus: "rgba(255, 255, 255, 0.48)",
    input: "rgba(255, 255, 255, 0.11)",
    sidebarBorder: "rgba(255, 255, 255, 0.068)",
    code: "#111214",
    codeForeground: "#eeeeef",
    codeHighlight: "rgba(255, 255, 255, 0.05)",
  },
  "dark-dimmed": {
    surface: SURFACE_THEMES.byKey.DarkDimmed,
    isDark: true,
    ground: "#141518",
    sidebar: "#141518",
    background: "#191b1f",
    card: "#1f2126",
    popover: "#25282e",
    foreground: "#eeeeef",
    mutedForeground: "#969ca6",
    surfaceActive: "rgba(255, 255, 255, 0.08)",
    accent: "rgba(255, 255, 255, 0.055)",
    secondary: "rgba(255, 255, 255, 0.055)",
    muted: "rgba(255, 255, 255, 0.045)",
    border: "rgba(255, 255, 255, 0.085)",
    borderOverlay: "rgba(255, 255, 255, 0.12)",
    borderFocus: "rgba(255, 255, 255, 0.48)",
    input: "rgba(255, 255, 255, 0.12)",
    sidebarBorder: "rgba(255, 255, 255, 0.075)",
    code: "#15171b",
    codeForeground: "#eeeeef",
    codeHighlight: "rgba(255, 255, 255, 0.05)",
  },
};

export interface CanonicalAccentPalette {
  readonly primary: string;
  readonly onPrimary: string;
  readonly subtle: string;
  readonly subtleText: string;
}

export const CANONICAL_ACCENT_PALETTES: Readonly<{
  readonly light: Readonly<Record<AccentPreset, CanonicalAccentPalette>>;
  readonly dark: Readonly<Record<AccentPreset, CanonicalAccentPalette>>;
}> = {
  light: {
    indigo: {
      primary: "#4f46e5",
      onPrimary: "#ffffff",
      subtle: "rgba(79, 70, 229, 0.1)",
      subtleText: "#4338ca",
    },
    sage: {
      primary: "#15803d",
      onPrimary: "#ffffff",
      subtle: "rgba(21, 128, 61, 0.1)",
      subtleText: "#166534",
    },
    terracotta: {
      primary: "#c2410c",
      onPrimary: "#ffffff",
      subtle: "rgba(194, 65, 12, 0.1)",
      subtleText: "#9a3412",
    },
    mono: {
      primary: "#262626",
      onPrimary: "#fafafa",
      subtle: "rgba(0, 0, 0, 0.06)",
      subtleText: "#262626",
    },
  },
  dark: {
    indigo: {
      primary: "#818cf8",
      onPrimary: "#0e1015",
      subtle: "rgba(129, 140, 248, 0.14)",
      subtleText: "#a5b4fc",
    },
    sage: {
      primary: "#4ade80",
      onPrimary: "#0e1015",
      subtle: "rgba(74, 222, 128, 0.14)",
      subtleText: "#86efac",
    },
    terracotta: {
      primary: "#fb923c",
      onPrimary: "#0e1015",
      subtle: "rgba(251, 146, 60, 0.14)",
      subtleText: "#fdba74",
    },
    mono: {
      primary: "#f5f5f5",
      onPrimary: "#171717",
      subtle: "rgba(255, 255, 255, 0.09)",
      subtleText: "#f5f5f5",
    },
  },
};

export interface CanonicalPaperPalette {
  readonly ground: string;
  readonly sidebar: string;
  readonly background: string;
  readonly card: string;
  readonly popover: string;
  readonly foreground: string;
  readonly mutedForeground: string;
  readonly border: string;
  readonly code: string;
}

export const CANONICAL_PAPER_SEPIA: Readonly<{
  readonly light: CanonicalPaperPalette;
  readonly dark: CanonicalPaperPalette;
}> = {
  light: {
    ground: "#f1eadc",
    sidebar: "#f3ecdf",
    background: "#fbf8f1",
    card: "#fdfaf3",
    popover: "#fefcf7",
    foreground: "#2b251e",
    mutedForeground: "#6e6254",
    border: "rgba(120, 96, 62, 0.14)",
    code: "#f4efe4",
  },
  dark: {
    ground: "#100e0c",
    sidebar: "#13110e",
    background: "#161411",
    card: "#1b1814",
    popover: "#221e19",
    foreground: "#e6dec8",
    mutedForeground: "#a99e86",
    border: "rgba(230, 222, 200, 0.11)",
    code: "#1e1b16",
  },
};

export interface CanonicalSkinSurfaceOverride {
  readonly ground?: string | undefined;
  readonly background?: string | undefined;
  readonly card?: string | undefined;
  readonly popover?: string | undefined;
  readonly foreground?: string | undefined;
  readonly mutedForeground?: string | undefined;
  readonly border?: string | undefined;
}

export interface CanonicalSkinToken {
  readonly id: UiSkinIdPref;
  /** Multiplier applied to base control/card corner radii (`0` = crisp square, `1` = Inkade default). */
  readonly radiusScale: number;
  /** Hairline/structural border width in logical points. */
  readonly borderWidth: number;
  /** True when the skin uses a fixed classic light polarity regardless of OS/app dark mode. */
  readonly forceLightMode?: boolean | undefined;
  /** Optional light-surface overrides derived from `packages/ui/src/vendor/skins/<id>/theme.css`. */
  readonly light?: CanonicalSkinSurfaceOverride | undefined;
  /** Optional dark-surface overrides derived from `packages/ui/src/vendor/skins/<id>/theme.css`. */
  readonly dark?: CanonicalSkinSurfaceOverride | undefined;
}

export const CANONICAL_SKIN_TOKENS: Readonly<Record<UiSkinIdPref, CanonicalSkinToken>> = {
  inkade: {
    id: UI_SKIN_IDS.byKey.Inkade,
    radiusScale: 1,
    borderWidth: 1,
  },
  minimal: {
    id: UI_SKIN_IDS.byKey.Minimal,
    radiusScale: 0.65,
    borderWidth: 1,
  },
  "modern-apple": {
    id: UI_SKIN_IDS.byKey.ModernApple,
    radiusScale: 1.15,
    borderWidth: 1,
    light: {
      ground: "#f6f6f6",
      background: "#ffffff",
      card: "#ffffff",
      foreground: "#272727",
      mutedForeground: "#636363",
      border: "rgba(0, 0, 0, 0.1)",
    },
    dark: {
      ground: "#181818",
      background: "#1e1e1e",
      card: "#252525",
      foreground: "#dcdcdc",
      mutedForeground: "#a6a6a6",
      border: "rgba(255, 255, 255, 0.1)",
    },
  },
  linear: {
    id: UI_SKIN_IDS.byKey.Linear,
    radiusScale: 0.8,
    borderWidth: 1,
    light: {
      ground: "#efeff0",
      background: "#f9f9fa",
      card: "#ffffff",
      foreground: "#1b1b1b",
      mutedForeground: "#5c5c5e",
      border: "#e2e2e2",
    },
    dark: {
      ground: "#09090a",
      background: "#121213",
      card: "#1a1a1b",
      foreground: "#ffffff",
      mutedForeground: "#999a9c",
      border: "#2d2e30",
    },
  },
  sketch: {
    id: UI_SKIN_IDS.byKey.Sketch,
    radiusScale: 0.55,
    borderWidth: 1.5,
    light: {
      ground: "#f8f8f8",
      background: "#fcfcfc",
      card: "#ffffff",
      foreground: "#2b2b2b",
      mutedForeground: "#636363",
      border: "#5b5b5b",
    },
    dark: {
      ground: "#141414",
      background: "#171717",
      card: "#1d1d1d",
      foreground: "#ebebeb",
      mutedForeground: "#a4a4a4",
      border: "rgba(180, 180, 180, 0.45)",
    },
  },
  cuicui: {
    id: UI_SKIN_IDS.byKey.Cuicui,
    radiusScale: 1.1,
    borderWidth: 1,
    light: {
      ground: "#fafafa",
      background: "#fafafa",
      card: "#ffffff",
      foreground: "#262626",
      mutedForeground: "#666666",
      border: "rgba(161, 161, 161, 0.22)",
    },
    dark: {
      ground: "#0a0a0a",
      background: "#0a0a0a",
      card: "#171717",
      foreground: "#fafafa",
      mutedForeground: "#a1a1a1",
      border: "rgba(161, 161, 161, 0.16)",
    },
  },
  mastra: {
    id: UI_SKIN_IDS.byKey.Mastra,
    radiusScale: 1,
    borderWidth: 1,
    light: {
      ground: "#f3f3f3",
      background: "#fafafa",
      card: "#ffffff",
      foreground: "#070707",
      mutedForeground: "#545454",
      border: "rgba(23, 23, 23, 0.09)",
    },
    dark: {
      ground: "#090909",
      background: "#0d0d0d",
      card: "#141414",
      foreground: "#fafafa",
      mutedForeground: "#8f8f8f",
      border: "rgba(255, 255, 255, 0.09)",
    },
  },
  rig: {
    id: UI_SKIN_IDS.byKey.Rig,
    radiusScale: 0,
    borderWidth: 1.5,
    light: {
      ground: "#f6f1ec",
      background: "#faf8f5",
      card: "#fdfdfc",
      foreground: "#1e1915",
      mutedForeground: "#695f53",
      border: "#ded8d0",
    },
    dark: {
      ground: "#0e0c0b",
      background: "#141110",
      card: "#191615",
      foreground: "#ede8de",
      mutedForeground: "#b1aa9f",
      border: "#352f28",
    },
  },
  xp: {
    id: UI_SKIN_IDS.byKey.Xp,
    radiusScale: 0.3,
    borderWidth: 1,
    light: {
      ground: "#ece9d8",
      background: "#ffffff",
      card: "#ffffff",
      foreground: "#1a1a1a",
      mutedForeground: "#5e5b4c",
      border: "#919b9c",
    },
    dark: {
      ground: "#0f1113",
      background: "#1e2124",
      card: "#26292d",
      foreground: "#e6e4df",
      mutedForeground: "#9aa0a6",
      border: "#3f444b",
    },
  },
  "windows-98": {
    id: UI_SKIN_IDS.byKey.Windows98,
    radiusScale: 0,
    borderWidth: 1,
    forceLightMode: true,
    light: {
      ground: "#c0c0c0",
      background: "#ffffff",
      card: "#c0c0c0",
      popover: "#c0c0c0",
      foreground: "#222222",
      mutedForeground: "#2e2e2e",
      border: "#808080",
    },
  },
};

/**
 * Applies a Control UI skin's semantic surface overrides onto a canonical surface palette
 * while preserving dimmed surface warmth for default/minimal skins and light lock for `windows-98`.
 */
export function resolveCanonicalSurfaceWithSkin(
  surface: SurfaceTheme,
  skinId: UiSkinIdPref = UI_SKIN_IDS.byKey.Inkade,
): CanonicalSurfacePalette {
  const skin = CANONICAL_SKIN_TOKENS[skinId];
  const baseSurface: SurfaceTheme = skin.forceLightMode ? "light" : surface;
  const base = CANONICAL_SURFACE_PALETTES[baseSurface];
  const override = base.isDark ? skin.dark : skin.light;
  if (!override) return base;
  return {
    ...base,
    ground: override.ground ?? base.ground,
    background: override.background ?? base.background,
    card: override.card ?? base.card,
    popover: override.popover ?? base.popover,
    foreground: override.foreground ?? base.foreground,
    mutedForeground: override.mutedForeground ?? base.mutedForeground,
    border: override.border ?? base.border,
  };
}

export interface MobileTextRoleSpec {
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly fontWeight: "400" | "500" | "600" | "700";
  readonly maxFontSizeMultiplier: number;
}

/**
 * Native-first mobile typography ladder and ergonomics floor (iOS HIG & Android Material 3).
 * Body/interactive text never drops below 13pt; touch targets honor 44pt (iOS) / 48dp (Android).
 */
export const MOBILE_TYPOGRAPHY_SCALE = {
  pageTitle: {
    fontSize: 28,
    lineHeight: 34,
    fontWeight: "700",
    maxFontSizeMultiplier: 1.25,
  },
  sectionTitle: {
    fontSize: 20,
    lineHeight: 26,
    fontWeight: "600",
    maxFontSizeMultiplier: 1.3,
  },
  rowTitle: {
    fontSize: 16,
    lineHeight: 22,
    fontWeight: "600",
    maxFontSizeMultiplier: 1.35,
  },
  proseBody: {
    fontSize: 16.5,
    lineHeight: 27,
    fontWeight: "400",
    maxFontSizeMultiplier: 1.5,
  },
  bodySecondary: {
    fontSize: 14.5,
    lineHeight: 20,
    fontWeight: "400",
    maxFontSizeMultiplier: 1.35,
  },
  caption: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "500",
    maxFontSizeMultiplier: 1.25,
  },
  minRowHeight: 52,
  minCardRowHeight: 68,
  minTouchTargetIos: 44,
  minTouchTargetAndroid: 48,
} as const satisfies {
  readonly pageTitle: MobileTextRoleSpec;
  readonly sectionTitle: MobileTextRoleSpec;
  readonly rowTitle: MobileTextRoleSpec;
  readonly proseBody: MobileTextRoleSpec;
  readonly bodySecondary: MobileTextRoleSpec;
  readonly caption: MobileTextRoleSpec;
  readonly minRowHeight: number;
  readonly minCardRowHeight: number;
  readonly minTouchTargetIos: number;
  readonly minTouchTargetAndroid: number;
};
