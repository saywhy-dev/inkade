import {
  CANONICAL_ACCENT_PALETTES,
  CANONICAL_PAPER_SEPIA,
  CANONICAL_SURFACE_PALETTES,
  MOBILE_TYPOGRAPHY_SCALE,
  type CanonicalPaperPalette,
} from "@inkade/core";
import {
  MOBILE_ACCENT_PRESETS,
  MOBILE_PAPER_MODES,
  type MobileAccentPreset,
  type MobilePaperMode,
  type MobileSurfaceTheme,
  type MobileTypesetPreset,
} from "@inkade/core/pure";
import type {
  AccentPalette,
  MobileBorderlessTokens,
  MobileNumericTextStyle,
  MobileThemeColors,
  MobileToastThemeTokens,
  MobileTypographyTokens,
  PaperPalette,
  SurfacePalette,
  TypesetSpec,
} from "./token-types.ts";

export const TYPESET_SPECS: Readonly<Record<MobileTypesetPreset, TypesetSpec>> = {
  compact: { fontSizePx: 14.5, lineHeight: 1.48, flowPx: 12 },
  standard: { fontSizePx: 15.5, lineHeight: 1.55, flowPx: 15.2 },
  relaxed: { fontSizePx: 16.5, lineHeight: 1.65, flowPx: 18.4 },
};

export const MOBILE_TABULAR_NUMS_STYLE: MobileNumericTextStyle = Object.freeze<MobileNumericTextStyle>({
  fontVariant: ["tabular-nums"],
});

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

export const LIGHT_DIMMED_SWATCH_TOKENS = {
  primary: CANONICAL_SURFACE_PALETTES["light-dimmed"].ground,
  card: CANONICAL_SURFACE_PALETTES["light-dimmed"].card,
  border: CANONICAL_SURFACE_PALETTES["light-dimmed"].border,
} as const;

export const SURFACE_SWATCH_BORDER_TOKENS = {
  system: "rgba(128, 128, 128, 0.45)",
  light: "rgba(0, 0, 0, 0.24)",
  dark: "rgba(255, 255, 255, 0.32)",
  "dark-dimmed": "rgba(255, 255, 255, 0.30)",
} as const;

export const MOBILE_GLASS_SURFACE_TOKENS = {
  dark: {
    scrimRegular: "rgba(18, 20, 26, 0.20)",
    scrimStrong: "rgba(18, 20, 26, 0.26)",
    blurBorder: "rgba(255, 255, 255, 0.12)",
    androidFallbackBg: "#181A20",
    androidFallbackBorder: "rgba(255, 255, 255, 0.12)",
    iosSpecularTopBorder: "rgba(255, 255, 255, 0.28)",
    androidShadow: "rgba(0, 0, 0, 0.34)",
  },
  light: {
    scrimRegular: "rgba(244, 246, 250, 0.22)",
    scrimStrong: "rgba(244, 246, 250, 0.28)",
    blurBorder: "rgba(15, 23, 42, 0.11)",
    androidFallbackBg: "#F6F7FA",
    androidFallbackBorder: "rgba(15, 23, 42, 0.10)",
    iosSpecularTopBorder: "rgba(255, 255, 255, 0.7)",
    androidShadow: "rgba(15, 23, 42, 0.085)",
  },
  shadowColor: "#000000",
} as const;

export const MOBILE_CHIP_DOT_RING_COLORS = {
  lightIdle: "rgba(15, 23, 42, 0.18)",
  darkIdle: "rgba(255, 255, 255, 0.28)",
  lightSelected: "rgba(15, 23, 42, 0.20)",
  darkSelected: "rgba(255, 255, 255, 0.36)",
} as const;

export const MOBILE_SWIPE_ACTION_BG_COLORS = {
  primaryLight: "rgba(59, 114, 222, 0.16)",
  primaryDark: "rgba(96, 165, 250, 0.16)",
  success: "rgba(16, 185, 129, 0.16)",
  warning: "rgba(245, 158, 11, 0.16)",
  destructive: "rgba(239, 68, 68, 0.16)",
  defaultLight: "rgba(15, 23, 42, 0.07)",
  defaultDark: "rgba(255, 255, 255, 0.09)",
} as const;

export const MOBILE_DARK_GROUND_WARM = "#111215";
const MOBILE_RECESSED_FOREGROUND_LIGHT = "#4b5058";
const MOBILE_RECESSED_FOREGROUND_DARK = "#a8adb8";

const STYLE1_CANVAS_BY_SURFACE: Readonly<Record<MobileSurfaceTheme, string>> = {
  light: "#FFFFFF",
  "light-dimmed": "#FBFAF7",
  dark: "#141518",
  "dark-dimmed": "#191B1F",
};

const STYLE1_GROUPED_CANVAS_BY_SURFACE: Readonly<Record<MobileSurfaceTheme, string>> = {
  light: "#F4F5F7",
  "light-dimmed": "#F2EFE8",
  dark: "#111215",
  "dark-dimmed": "#141518",
};

const STYLE1_SUBTLE_SURFACE_BY_SURFACE: Readonly<Record<MobileSurfaceTheme, string>> = {
  light: "#F4F5F7",
  "light-dimmed": "#F1EFEA",
  dark: "#1C1E24",
  "dark-dimmed": "#21242B",
};

const STYLE1_ELEVATED_SURFACE_BY_SURFACE: Readonly<Record<MobileSurfaceTheme, string>> = {
  light: "#FFFFFF",
  "light-dimmed": "#FFFFFF",
  dark: "#252830",
  "dark-dimmed": "#2A2E37",
};

const STYLE1_SURFACE_RIM_LIGHT = "rgba(15, 23, 42, 0.08)";
const STYLE1_SURFACE_RIM_DARK = "rgba(255, 255, 255, 0.10)";
const STYLE1_GLASS_TINT_LIGHT = "rgba(255, 255, 255, 0.82)";
const STYLE1_GLASS_TINT_DARK = "rgba(22, 24, 30, 0.78)";
const STYLE1_GLASS_TINT_STRONG_LIGHT = "rgba(255, 255, 255, 0.90)";
const STYLE1_GLASS_TINT_STRONG_DARK = "rgba(26, 29, 36, 0.88)";
const STYLE1_HAIRLINE_LIGHT = "#E8EAEF";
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
  actionTint: "#1F2937",
  actionTintOnSolid: "#FFFFFF",
  actionTintSubtle: "rgba(31, 41, 55, 0.08)",
} as const;

const STYLE1_MONO_ACTION_DARK = {
  actionTint: "#F3F4F6",
  actionTintOnSolid: "#141518",
  actionTintSubtle: "rgba(243, 244, 246, 0.12)",
} as const;

export function resolvePaperPalette(
  paperMode: MobilePaperMode,
  palette: SurfacePalette,
): PaperPalette {
  if (paperMode === MOBILE_PAPER_MODES.byKey.Sepia) {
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

export function resolveMobileMutedForeground(palette: SurfacePalette): string {
  return palette.isDark ? STYLE1_MUTED_FOREGROUND_DARK : STYLE1_MUTED_FOREGROUND_LIGHT;
}

function resolveActionTintTokens(
  isDark: boolean,
  accentPreset: MobileAccentPreset,
  accent: AccentPalette,
): Pick<MobileBorderlessTokens, "actionTint" | "actionTintOnSolid" | "actionTintSubtle"> {
  if (accentPreset === MOBILE_ACCENT_PRESETS.byKey.Mono) {
    return isDark ? STYLE1_MONO_ACTION_DARK : STYLE1_MONO_ACTION_LIGHT;
  }
  return {
    actionTint: accent.primary,
    actionTintOnSolid: accent.onPrimary,
    actionTintSubtle: accent.subtle,
  };
}

export function resolveMobileBorderlessTokens(
  palette: SurfacePalette,
  accentPreset: MobileAccentPreset,
  accent: AccentPalette,
): MobileBorderlessTokens {
  const canvas = STYLE1_CANVAS_BY_SURFACE[palette.surface];
  const groupedCanvas = STYLE1_GROUPED_CANVAS_BY_SURFACE[palette.surface];
  const subtleSurface = STYLE1_SUBTLE_SURFACE_BY_SURFACE[palette.surface];
  const elevatedSurface = STYLE1_ELEVATED_SURFACE_BY_SURFACE[palette.surface];
  const glassTint = palette.isDark ? STYLE1_GLASS_TINT_DARK : STYLE1_GLASS_TINT_LIGHT;

  return {
    canvas,
    groupedCanvas,
    subtleSurface,
    elevatedSurface,
    trough: subtleSurface,
    elevated: elevatedSurface,
    glass: glassTint,
    surfaceRim: palette.isDark ? STYLE1_SURFACE_RIM_DARK : STYLE1_SURFACE_RIM_LIGHT,
    glassTint,
    glassTintStrong: palette.isDark
      ? STYLE1_GLASS_TINT_STRONG_DARK
      : STYLE1_GLASS_TINT_STRONG_LIGHT,
    hairline: palette.isDark ? STYLE1_HAIRLINE_DARK : STYLE1_HAIRLINE_LIGHT,
    checkboxBorder: palette.isDark ? STYLE1_CHECKBOX_BORDER_DARK : STYLE1_CHECKBOX_BORDER_LIGHT,
    statusIconForeground: palette.isDark ? STYLE1_STATUS_ICON_DARK : STYLE1_STATUS_ICON_LIGHT,
    todayFlag: palette.isDark ? STYLE1_TODAY_FLAG_DARK : STYLE1_TODAY_FLAG_LIGHT,
    shadowColor: "#000000",
    scrimBackdrop: "#000000",
    pressWash: palette.isDark ? "rgba(255, 255, 255, 0.08)" : "rgba(15, 23, 42, 0.06)",
    pressWashStrong: palette.isDark ? "rgba(255, 255, 255, 0.09)" : "rgba(15, 23, 42, 0.06)",
    rowPressWash: palette.isDark ? "rgba(255, 255, 255, 0.045)" : "rgba(15, 23, 42, 0.035)",
    sheetGrabber: palette.isDark ? "rgba(255, 255, 255, 0.22)" : "rgba(15, 23, 42, 0.16)",
    sheetTopRim: palette.isDark ? "rgba(255, 255, 255, 0.14)" : STYLE1_SURFACE_RIM_LIGHT,
    closeWellBg: palette.isDark ? "rgba(255, 255, 255, 0.09)" : "#EFEFF3",
    segmentedThumbBg: palette.isDark ? elevatedSurface : "#FFFFFF",
    switchOffThumb: palette.isDark ? "#E4E6EC" : "#FFFFFF",
    switchOffTrack: palette.isDark ? "#4B5162" : "#D4D7DE",
    blockquoteForeground: palette.isDark ? "#c2c6ce" : "#45484f",
    blockquoteSepiaForeground: palette.isDark ? "#cfc6b2" : "#4a4035",
    activeTabPillBg: palette.isDark ? "rgba(255, 255, 255, 0.12)" : "rgba(15, 23, 42, 0.07)",
    ringTrack: palette.isDark ? "rgba(255, 255, 255, 0.28)" : "rgba(15, 23, 42, 0.10)",
    warningWash: palette.isDark ? "rgba(251, 191, 36, 0.09)" : "rgba(217, 119, 6, 0.07)",
    warningBorder: palette.isDark ? "rgba(251, 191, 36, 0.20)" : "rgba(217, 119, 6, 0.18)",
    diffDeleteBg: palette.isDark ? "rgba(248, 113, 113, 0.12)" : "rgba(220, 38, 38, 0.075)",
    diffInsertBg: palette.isDark ? "rgba(52, 211, 153, 0.12)" : "rgba(5, 150, 105, 0.085)",
    ...resolveActionTintTokens(palette.isDark, accentPreset, accent),
  };
}

const MOBILE_TOAST_TOKENS_DARK: MobileToastThemeTokens = {
  surface: "#23252B",
  foreground: "#F4F5F7",
  actionText: "#93C5FD",
  border: "rgba(255, 255, 255, 0.10)",
  buttonBg: "rgba(255, 255, 255, 0.08)",
  buttonPressedBg: "rgba(255, 255, 255, 0.14)",
};

const MOBILE_TOAST_TOKENS_LIGHT: MobileToastThemeTokens = {
  ...MOBILE_TOAST_TOKENS_DARK,
  surface: "#1C1E23",
};

type MobileSemanticColorTokens = Pick<
  MobileThemeColors,
  | "recessedForeground"
  | "destructive"
  | "destructiveSubtle"
  | "info"
  | "infoSubtle"
  | "success"
  | "successSubtle"
  | "warning"
  | "warningSubtle"
  | "toast"
  | "ade"
  | "highlights"
  | "commentColors"
>;

export const MOBILE_SEMANTIC_COLORS_DARK: MobileSemanticColorTokens = {
  recessedForeground: MOBILE_RECESSED_FOREGROUND_DARK,
  destructive: "#fca5a5",
  destructiveSubtle: "rgba(248, 113, 113, 0.16)",
  info: "#60a5fa",
  infoSubtle: "rgba(96, 165, 250, 0.16)",
  success: "#34d399",
  successSubtle: "rgba(52, 211, 153, 0.16)",
  warning: "#fbbf24",
  warningSubtle: "rgba(251, 191, 36, 0.18)",
  toast: MOBILE_TOAST_TOKENS_DARK,
  ade: {
    queued: { dot: "#9ca3af", bg: "rgba(156,163,175,0.14)", text: "#d1d5db" },
    running: { dot: "#60a5fa", bg: "rgba(96,165,250,0.16)", text: "#93c5fd" },
    waiting_input: { dot: "#fbbf24", bg: "rgba(251,191,36,0.18)", text: "#fde68a" },
    completed: { dot: "#34d399", bg: "rgba(52,211,153,0.16)", text: "#6ee7b7" },
    failed: { dot: "#f87171", bg: "rgba(248,113,113,0.16)", text: "#fca5a5" },
    archived: { dot: "#71717a", bg: "rgba(113,113,122,0.14)", text: "#a1a1aa" },
    canceled: { dot: "#9ca3af", bg: "rgba(156,163,175,0.14)", text: "#a1a1aa" },
    expired: { dot: "#f59e0b", bg: "rgba(245,158,11,0.16)", text: "#fbbf24" },
  },
  highlights: {
    amber: { bg: "rgba(245, 158, 11, 0.24)", border: "#f59e0b" },
    emerald: { bg: "rgba(16, 185, 129, 0.22)", border: "#10b981" },
    blue: { bg: "rgba(59, 130, 246, 0.24)", border: "#3b82f6" },
    rose: { bg: "rgba(244, 63, 94, 0.22)", border: "#f43f5e" },
  },
  commentColors: {
    amber: { bg: "rgba(245, 158, 11, 0.24)", border: "#f59e0b" },
    rose: { bg: "rgba(244, 63, 94, 0.22)", border: "#f43f5e" },
    emerald: { bg: "rgba(16, 185, 129, 0.22)", border: "#10b981" },
    sky: { bg: "rgba(14, 165, 233, 0.22)", border: "#0ea5e9" },
    violet: { bg: "rgba(139, 92, 246, 0.22)", border: "#8b5cf6" },
    slate: { bg: "rgba(100, 116, 139, 0.24)", border: "#64748b" },
  },
};

const MOBILE_SEMANTIC_COLORS_LIGHT: MobileSemanticColorTokens = {
  recessedForeground: MOBILE_RECESSED_FOREGROUND_LIGHT,
  destructive: "#b91c1c",
  destructiveSubtle: "rgba(185, 28, 28, 0.09)",
  info: "#1d4ed8",
  infoSubtle: "rgba(29, 78, 216, 0.1)",
  success: "#047857",
  successSubtle: "rgba(4, 120, 87, 0.1)",
  warning: "#92400e",
  warningSubtle: "rgba(180, 83, 9, 0.12)",
  toast: MOBILE_TOAST_TOKENS_LIGHT,
  ade: {
    queued: { dot: "#6b7280", bg: "rgba(107,114,128,0.1)", text: "#4b5563" },
    running: { dot: "#2563eb", bg: "rgba(37,99,235,0.1)", text: "#1d4ed8" },
    waiting_input: { dot: "#d97706", bg: "rgba(217,119,6,0.12)", text: "#92400e" },
    completed: { dot: "#059669", bg: "rgba(5,150,105,0.1)", text: "#047857" },
    failed: { dot: "#dc2626", bg: "rgba(220,38,38,0.1)", text: "#b91c1c" },
    archived: { dot: "#9ca3af", bg: "rgba(156,163,175,0.1)", text: "#6b7280" },
    canceled: { dot: "#6b7280", bg: "rgba(107,114,128,0.1)", text: "#6b7280" },
    expired: { dot: "#d97706", bg: "rgba(217,119,6,0.1)", text: "#92400e" },
  },
  highlights: {
    amber: { bg: "rgba(254, 240, 138, 0.65)", border: "#f59e0b" },
    emerald: { bg: "rgba(167, 243, 208, 0.6)", border: "#10b981" },
    blue: { bg: "rgba(191, 219, 254, 0.65)", border: "#3b82f6" },
    rose: { bg: "rgba(254, 205, 211, 0.65)", border: "#f43f5e" },
  },
  commentColors: {
    amber: { bg: "rgba(254, 240, 138, 0.65)", border: "#f59e0b" },
    rose: { bg: "rgba(254, 205, 211, 0.65)", border: "#f43f5e" },
    emerald: { bg: "rgba(167, 243, 208, 0.6)", border: "#10b981" },
    sky: { bg: "rgba(186, 230, 253, 0.65)", border: "#0ea5e9" },
    violet: { bg: "rgba(221, 214, 254, 0.65)", border: "#8b5cf6" },
    slate: { bg: "rgba(226, 232, 240, 0.7)", border: "#64748b" },
  },
};

export function buildMobileSemanticColors(isDark: boolean): MobileSemanticColorTokens {
  return isDark ? MOBILE_SEMANTIC_COLORS_DARK : MOBILE_SEMANTIC_COLORS_LIGHT;
}
