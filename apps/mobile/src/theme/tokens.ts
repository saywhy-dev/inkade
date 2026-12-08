import {
  CANONICAL_ACCENT_PALETTES,
  CANONICAL_PAPER_SEPIA,
  CANONICAL_SKIN_TOKENS,
  CANONICAL_SURFACE_PALETTES,
  MOBILE_TYPOGRAPHY_SCALE,
  resolveCanonicalSurfaceWithSkin,
  type AdeThreadStatus,
  type CanonicalAccentPalette,
  type CanonicalPaperPalette,
  type CanonicalSkinToken,
  type CanonicalSurfacePalette,
  type HighlightColor,
  type MobileAccentPreset,
  type MobileMotionProfile,
  type MobilePaperMode,
  type MobileReaderFont,
  type MobileReaderFontSize,
  type MobileSurfaceTheme,
  type MobileTextRoleSpec,
  type MobileTypesetPreset,
  type MobileUiSkinId,
} from "@inkade/core";

export type SurfacePreference = "system" | MobileSurfaceTheme;
export type UiSkinId = MobileUiSkinId;

export interface TypesetSpec {
  readonly fontSizePx: number;
  readonly lineHeight: number;
  readonly flowPx: number;
}

export const MOTION_DURATIONS = {
  stagger: 40,
  micro: 80,
  quick: 150,
  fast: 220,
  medium: 320,
  slow: 380,
} as const;

export const TYPESET_SPECS: Readonly<Record<MobileTypesetPreset, TypesetSpec>> = {
  compact: { fontSizePx: 14.5, lineHeight: 1.48, flowPx: 12 },
  standard: { fontSizePx: 15.5, lineHeight: 1.55, flowPx: 15.2 },
  relaxed: { fontSizePx: 16.5, lineHeight: 1.65, flowPx: 18.4 },
};

export type SurfacePalette = CanonicalSurfacePalette;
export type AccentPalette = CanonicalAccentPalette;

export interface PaperPalette {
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

export type MobileFontVariant = "tabular-nums";

export interface MobileNumericTextStyle {
  readonly fontVariant: MobileFontVariant[];
}

export const MOBILE_TABULAR_NUMS_STYLE: MobileNumericTextStyle = Object.freeze<MobileNumericTextStyle>({
  fontVariant: ["tabular-nums"],
});

export interface MobileTypographyTokens {
  readonly pageTitle: MobileTextRoleSpec;
  readonly sectionTitle: MobileTextRoleSpec;
  readonly rowTitle: MobileTextRoleSpec;
  readonly proseBody: MobileTextRoleSpec;
  readonly bodySecondary: MobileTextRoleSpec;
  readonly caption: MobileTextRoleSpec;
  readonly tabularNums: MobileNumericTextStyle;
}

export interface MobileRadiiTokens {
  readonly card: number;
  readonly control: number;
  readonly pill: number;
  readonly sheet: number;
}

export interface MobileSpacingTokens {
  readonly screenX: number;
  readonly sectionGap: number;
  readonly rowMinHeight: number;
  readonly cardRowMinHeight: number;
  readonly touchTarget: number;
}

export interface MobileThemeColors extends SurfacePalette, AccentPalette {
  readonly canvas: string;
  readonly subtleSurface: string;
  readonly elevatedSurface: string;
  readonly surfaceRim: string;
  readonly glassTint: string;
  readonly glassTintStrong: string;
  readonly hairline: string;
  readonly checkboxBorder: string;
  readonly statusIconForeground: string;
  readonly todayFlag: string;
  readonly actionTint: string;
  readonly actionTintOnSolid: string;
  readonly actionTintSubtle: string;
  readonly primarySubtle: string;
  readonly recessedForeground: string;
  readonly destructive: string;
  readonly destructiveSubtle: string;
  readonly info: string;
  readonly infoSubtle: string;
  readonly success: string;
  readonly successSubtle: string;
  readonly warning: string;
  readonly warningSubtle: string;
  readonly paper: PaperPalette;
  readonly ade: Readonly<
    Record<AdeThreadStatus, { readonly dot: string; readonly bg: string; readonly text: string }>
  >;
  readonly highlights: Readonly<
    Record<HighlightColor, { readonly bg: string; readonly border: string }>
  >;
}

export interface MobileTheme {
  readonly preference: SurfacePreference;
  readonly surface: MobileSurfaceTheme;
  readonly accentPreset: MobileAccentPreset;
  readonly uiSkinId: UiSkinId;
  readonly skin: CanonicalSkinToken;
  readonly borderWidth: number;
  readonly paperMode: MobilePaperMode;
  readonly readerFont: MobileReaderFont;
  readonly fontSize: MobileReaderFontSize;
  readonly typesetPreset: MobileTypesetPreset;
  readonly typeset: TypesetSpec;
  readonly motionProfile: MobileMotionProfile;
  readonly effectiveReducedMotion: boolean;
  readonly motion: typeof MOTION_DURATIONS;
  readonly typography: MobileTypographyTokens;
  readonly radii: MobileRadiiTokens;
  readonly spacing: MobileSpacingTokens;
  readonly isDark: boolean;
  readonly colors: MobileThemeColors;
}

export const SURFACE_PALETTES: Readonly<Record<MobileSurfaceTheme, SurfacePalette>> =
  CANONICAL_SURFACE_PALETTES;

export const LIGHT_ACCENTS: Readonly<Record<MobileAccentPreset, AccentPalette>> =
  CANONICAL_ACCENT_PALETTES.light;

export const DARK_ACCENTS: Readonly<Record<MobileAccentPreset, AccentPalette>> =
  CANONICAL_ACCENT_PALETTES.dark;

export const PAPER_SEPIA_LIGHT: CanonicalPaperPalette = CANONICAL_PAPER_SEPIA.light;
export const PAPER_SEPIA_DARK: CanonicalPaperPalette = CANONICAL_PAPER_SEPIA.dark;

export const MOBILE_TYPOGRAPHY: MobileTypographyTokens = Object.freeze({
  pageTitle: MOBILE_TYPOGRAPHY_SCALE.pageTitle,
  sectionTitle: MOBILE_TYPOGRAPHY_SCALE.sectionTitle,
  rowTitle: MOBILE_TYPOGRAPHY_SCALE.rowTitle,
  proseBody: MOBILE_TYPOGRAPHY_SCALE.proseBody,
  bodySecondary: MOBILE_TYPOGRAPHY_SCALE.bodySecondary,
  caption: {
    ...MOBILE_TYPOGRAPHY_SCALE.caption,
    fontSize: Math.max(13, MOBILE_TYPOGRAPHY_SCALE.caption.fontSize),
    lineHeight: Math.max(18, MOBILE_TYPOGRAPHY_SCALE.caption.lineHeight),
  },
  tabularNums: MOBILE_TABULAR_NUMS_STYLE,
});

export const SPACE_COLOR_HEX: Readonly<Record<string, string>> = {
  indigo: "#4f46e5",
  blue: "#2563eb",
  teal: "#0d9488",
  emerald: "#059669",
  amber: "#d97706",
  orange: "#ea580c",
  rose: "#e11d48",
  pink: "#db2777",
  violet: "#7c3aed",
  slate: "#64748b",
};

export function resolveSpaceColor(color?: string): string {
  if (!color) return SPACE_COLOR_HEX["indigo"]!;
  const mapped = SPACE_COLOR_HEX[color.toLowerCase()];
  if (mapped) return mapped;
  if (/^#[0-9a-f]{3,8}$/i.test(color)) return color;
  return SPACE_COLOR_HEX["indigo"]!;
}

function resolvePaperPalette(paperMode: MobilePaperMode, palette: SurfacePalette): PaperPalette {
  if (paperMode === "sepia") {
    return palette.isDark ? PAPER_SEPIA_DARK : PAPER_SEPIA_LIGHT;
  }
  return {
    ground: palette.ground,
    sidebar: palette.sidebar,
    background: palette.background,
    card: palette.card,
    popover: palette.popover,
    foreground: palette.foreground,
    mutedForeground: palette.mutedForeground,
    border: palette.border,
    code: palette.code,
  };
}

function resolveSkinRadii(skin: CanonicalSkinToken): MobileRadiiTokens {
  const scale = Math.max(0, skin.radiusScale);
  return {
    card: Math.round(14 * scale),
    control: Math.round(10 * scale),
    pill: scale === 0 ? 0 : 999,
    sheet: Math.round(26 * scale),
  };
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

const MOBILE_DARK_GROUND_WARM = "#111215";
const MOBILE_RECESSED_FOREGROUND_LIGHT = "#4b5058";
const MOBILE_RECESSED_FOREGROUND_DARK = "#a8adb8";

const STYLE1_CANVAS_BY_SURFACE: Readonly<Record<MobileSurfaceTheme, string>> = {
  light: "#FFFFFF",
  "light-dimmed": "#FBFAF7",
  dark: "#0B0C0E",
  "dark-dimmed": "#111318",
};

const STYLE1_SUBTLE_SURFACE_BY_SURFACE: Readonly<Record<MobileSurfaceTheme, string>> = {
  light: "#F5F6F8",
  "light-dimmed": "#F1EFEA",
  dark: "#14161B",
  "dark-dimmed": "#1A1D24",
};

const STYLE1_ELEVATED_SURFACE_BY_SURFACE: Readonly<Record<MobileSurfaceTheme, string>> = {
  light: "#FFFFFF",
  "light-dimmed": "#FFFFFF",
  dark: "#1D2026",
  "dark-dimmed": "#242831",
};

const STYLE1_SURFACE_RIM_LIGHT = "rgba(15, 23, 42, 0.08)";
const STYLE1_SURFACE_RIM_DARK = "rgba(255, 255, 255, 0.10)";
const STYLE1_GLASS_TINT_LIGHT = "rgba(255, 255, 255, 0.82)";
const STYLE1_GLASS_TINT_DARK = "rgba(22, 24, 30, 0.78)";
const STYLE1_GLASS_TINT_STRONG_LIGHT = "rgba(255, 255, 255, 0.90)";
const STYLE1_GLASS_TINT_STRONG_DARK = "rgba(26, 29, 36, 0.88)";

const STYLE1_HAIRLINE_LIGHT = "#EAECEF";
const STYLE1_HAIRLINE_DARK = "rgba(255, 255, 255, 0.08)";
const STYLE1_CHECKBOX_BORDER_LIGHT = "#9BA3B1";
const STYLE1_CHECKBOX_BORDER_DARK = "#6E7787";
const STYLE1_STATUS_ICON_LIGHT = "#646B75";
const STYLE1_STATUS_ICON_DARK = "#9CA3AF";
const STYLE1_TODAY_FLAG_LIGHT = "#CE4035";
const STYLE1_TODAY_FLAG_DARK = "#F87171";
const STYLE1_MUTED_FOREGROUND_LIGHT = "#5C6370";
const STYLE1_MUTED_FOREGROUND_DARK = "#969FAD";

const STYLE1_MONO_ACTION_LIGHT = {
  actionTint: "#2563EB",
  actionTintOnSolid: "#FFFFFF",
  actionTintSubtle: "rgba(37, 99, 235, 0.10)",
} as const;

const STYLE1_MONO_ACTION_DARK = {
  actionTint: "#60A5FA",
  actionTintOnSolid: "#0B1220",
  actionTintSubtle: "rgba(96, 165, 250, 0.15)",
} as const;

interface MobileBorderlessTokens {
  readonly canvas: string;
  readonly subtleSurface: string;
  readonly elevatedSurface: string;
  readonly surfaceRim: string;
  readonly glassTint: string;
  readonly glassTintStrong: string;
  readonly hairline: string;
  readonly checkboxBorder: string;
  readonly statusIconForeground: string;
  readonly todayFlag: string;
  readonly actionTint: string;
  readonly actionTintOnSolid: string;
  readonly actionTintSubtle: string;
}

function resolveMobileMutedForeground(
  palette: SurfacePalette,
  skin: CanonicalSkinToken,
): string {
  const skinOverride = palette.isDark ? skin.dark : skin.light;
  if (skinOverride?.mutedForeground) {
    return palette.mutedForeground;
  }
  return palette.isDark ? STYLE1_MUTED_FOREGROUND_DARK : STYLE1_MUTED_FOREGROUND_LIGHT;
}

function resolveActionTintTokens(
  isDark: boolean,
  accentPreset: MobileAccentPreset,
  accent: AccentPalette,
): Pick<MobileBorderlessTokens, "actionTint" | "actionTintOnSolid" | "actionTintSubtle"> {
  if (accentPreset === "mono") {
    return isDark ? STYLE1_MONO_ACTION_DARK : STYLE1_MONO_ACTION_LIGHT;
  }
  return {
    actionTint: accent.primary,
    actionTintOnSolid: accent.onPrimary,
    actionTintSubtle: accent.subtle,
  };
}

function resolveMobileBorderlessTokens(
  palette: SurfacePalette,
  skin: CanonicalSkinToken,
  accentPreset: MobileAccentPreset,
  accent: AccentPalette,
): MobileBorderlessTokens {
  const skinOverride = palette.isDark ? skin.dark : skin.light;
  const hasCustomSkinBackground = Boolean(skinOverride?.background);
  const canvas = hasCustomSkinBackground
    ? palette.background
    : STYLE1_CANVAS_BY_SURFACE[palette.surface];
  let subtleSurface = STYLE1_SUBTLE_SURFACE_BY_SURFACE[palette.surface];
  let elevatedSurface = STYLE1_ELEVATED_SURFACE_BY_SURFACE[palette.surface];
  if (hasCustomSkinBackground && palette.isDark) {
    subtleSurface = palette.card;
    elevatedSurface = palette.popover || palette.card;
  }
  const actionTokens = resolveActionTintTokens(palette.isDark, accentPreset, accent);

  return {
    canvas,
    subtleSurface,
    elevatedSurface,
    surfaceRim: palette.isDark ? STYLE1_SURFACE_RIM_DARK : STYLE1_SURFACE_RIM_LIGHT,
    glassTint: palette.isDark ? STYLE1_GLASS_TINT_DARK : STYLE1_GLASS_TINT_LIGHT,
    glassTintStrong: palette.isDark
      ? STYLE1_GLASS_TINT_STRONG_DARK
      : STYLE1_GLASS_TINT_STRONG_LIGHT,
    hairline: palette.isDark ? STYLE1_HAIRLINE_DARK : STYLE1_HAIRLINE_LIGHT,
    checkboxBorder: palette.isDark ? STYLE1_CHECKBOX_BORDER_DARK : STYLE1_CHECKBOX_BORDER_LIGHT,
    statusIconForeground: palette.isDark ? STYLE1_STATUS_ICON_DARK : STYLE1_STATUS_ICON_LIGHT,
    todayFlag: palette.isDark ? STYLE1_TODAY_FLAG_DARK : STYLE1_TODAY_FLAG_LIGHT,
    ...actionTokens,
  };
}

export type NativeColorSchemeOverride = "light" | "dark" | "unspecified";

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

export function buildThemeListExtraData(theme: Pick<MobileTheme, "surface" | "accentPreset" | "uiSkinId">): string {
  return `${theme.surface}:${theme.accentPreset}:${theme.uiSkinId}`;
}

export function buildMobileTheme(input: {
  readonly preference: SurfacePreference;
  readonly systemScheme?: "light" | "dark" | null | undefined;
  readonly accentPreset?: MobileAccentPreset | undefined;
  readonly uiSkinId?: UiSkinId | undefined;
  readonly paperMode?: MobilePaperMode | undefined;
  readonly readerFont?: MobileReaderFont | undefined;
  readonly fontSize?: MobileReaderFontSize | undefined;
  readonly typesetPreset?: MobileTypesetPreset | undefined;
  readonly motionProfile?: MobileMotionProfile | undefined;
  readonly systemReduceMotion?: boolean | undefined;
  readonly preferredLight?: "light" | "light-dimmed" | undefined;
  readonly preferredDark?: "dark" | "dark-dimmed" | undefined;
  readonly platformOs?: string | undefined;
}): MobileTheme {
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
  const paper = resolvePaperPalette(paperMode, palette);
  const radii = resolveSkinRadii(skin);
  const spacing: MobileSpacingTokens = {
    screenX: 18,
    sectionGap: 20,
    rowMinHeight: Math.max(56, MOBILE_TYPOGRAPHY_SCALE.minRowHeight),
    cardRowMinHeight: Math.max(72, MOBILE_TYPOGRAPHY_SCALE.minCardRowHeight),
    touchTarget: getMinTouchTarget(input.platformOs ?? "android"),
  };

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
    radii,
    spacing,
    isDark: palette.isDark,
    colors: {
      ...palette,
      ...accent,
      ...borderless,
      primarySubtle: accent.subtle,
      recessedForeground: palette.isDark
        ? MOBILE_RECESSED_FOREGROUND_DARK
        : MOBILE_RECESSED_FOREGROUND_LIGHT,
      destructive: palette.isDark ? "#fca5a5" : "#b91c1c",
      destructiveSubtle: palette.isDark ? "rgba(248, 113, 113, 0.16)" : "rgba(185, 28, 28, 0.09)",
      info: palette.isDark ? "#60a5fa" : "#1d4ed8",
      infoSubtle: palette.isDark ? "rgba(96, 165, 250, 0.16)" : "rgba(29, 78, 216, 0.1)",
      success: palette.isDark ? "#34d399" : "#047857",
      successSubtle: palette.isDark ? "rgba(52, 211, 153, 0.16)" : "rgba(4, 120, 87, 0.1)",
      warning: palette.isDark ? "#fbbf24" : "#b45309",
      warningSubtle: palette.isDark ? "rgba(251, 191, 36, 0.18)" : "rgba(180, 83, 9, 0.12)",
      paper,
      ade: {
        queued: {
          dot: palette.isDark ? "#9ca3af" : "#6b7280",
          bg: palette.isDark ? "rgba(156,163,175,0.14)" : "rgba(107,114,128,0.1)",
          text: palette.isDark ? "#d1d5db" : "#4b5563",
        },
        running: {
          dot: palette.isDark ? "#60a5fa" : "#2563eb",
          bg: palette.isDark ? "rgba(96,165,250,0.16)" : "rgba(37,99,235,0.1)",
          text: palette.isDark ? "#93c5fd" : "#1d4ed8",
        },
        waiting_input: {
          dot: palette.isDark ? "#fbbf24" : "#d97706",
          bg: palette.isDark ? "rgba(251,191,36,0.18)" : "rgba(217,119,6,0.12)",
          text: palette.isDark ? "#fde68a" : "#b45309",
        },
        completed: {
          dot: palette.isDark ? "#34d399" : "#059669",
          bg: palette.isDark ? "rgba(52,211,153,0.16)" : "rgba(5,150,105,0.1)",
          text: palette.isDark ? "#6ee7b7" : "#047857",
        },
        failed: {
          dot: palette.isDark ? "#f87171" : "#dc2626",
          bg: palette.isDark ? "rgba(248,113,113,0.16)" : "rgba(220,38,38,0.1)",
          text: palette.isDark ? "#fca5a5" : "#b91c1c",
        },
        archived: {
          dot: palette.isDark ? "#71717a" : "#9ca3af",
          bg: palette.isDark ? "rgba(113,113,122,0.14)" : "rgba(156,163,175,0.1)",
          text: palette.isDark ? "#a1a1aa" : "#6b7280",
        },
      },
      highlights: {
        amber: {
          bg: palette.isDark ? "rgba(245, 158, 11, 0.24)" : "rgba(254, 240, 138, 0.65)",
          border: "#f59e0b",
        },
        emerald: {
          bg: palette.isDark ? "rgba(16, 185, 129, 0.22)" : "rgba(167, 243, 208, 0.6)",
          border: "#10b981",
        },
        blue: {
          bg: palette.isDark ? "rgba(59, 130, 246, 0.24)" : "rgba(191, 219, 254, 0.65)",
          border: "#3b82f6",
        },
        rose: {
          bg: palette.isDark ? "rgba(244, 63, 94, 0.22)" : "rgba(254, 205, 211, 0.65)",
          border: "#f43f5e",
        },
      },
    },
  };
}
