import {
  CANONICAL_ACCENT_PALETTES,
  CANONICAL_PAPER_SEPIA,
  CANONICAL_SURFACE_PALETTES,
  MOBILE_TYPOGRAPHY_SCALE,
  type CanonicalPaperPalette,
  type CanonicalSkinToken,
  type MobileAccentPreset,
  type MobilePaperMode,
  type MobileSurfaceTheme,
  type MobileTypesetPreset,
} from "@inkade/core";
import type {
  AccentPalette,
  MobileBorderlessTokens,
  MobileNumericTextStyle,
  MobileRadiiTokens,
  MobileThemeColors,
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

export function resolveSkinRadii(skin: CanonicalSkinToken): MobileRadiiTokens {
  const scale = Math.max(0, skin.radiusScale);
  return {
    card: Math.round(14 * scale),
    control: Math.round(10 * scale),
    pill: scale === 0 ? 0 : 999,
    sheet: Math.round(26 * scale),
  };
}

export function resolveMobileMutedForeground(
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

export function resolveMobileBorderlessTokens(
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
  const groupedCanvas = hasCustomSkinBackground
    ? palette.ground
    : STYLE1_GROUPED_CANVAS_BY_SURFACE[palette.surface];
  let subtleSurface = STYLE1_SUBTLE_SURFACE_BY_SURFACE[palette.surface];
  let elevatedSurface = STYLE1_ELEVATED_SURFACE_BY_SURFACE[palette.surface];
  if (hasCustomSkinBackground && palette.isDark) {
    subtleSurface = palette.card;
    elevatedSurface = palette.popover || palette.card;
  }

  return {
    canvas,
    groupedCanvas,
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
    ...resolveActionTintTokens(palette.isDark, accentPreset, accent),
  };
}

export function buildMobileSemanticColors(isDark: boolean): Pick<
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
  | "ade"
  | "highlights"
  | "commentColors"
> {
  return {
    recessedForeground: isDark ? MOBILE_RECESSED_FOREGROUND_DARK : MOBILE_RECESSED_FOREGROUND_LIGHT,
    destructive: isDark ? "#fca5a5" : "#b91c1c",
    destructiveSubtle: isDark ? "rgba(248, 113, 113, 0.16)" : "rgba(185, 28, 28, 0.09)",
    info: isDark ? "#60a5fa" : "#1d4ed8",
    infoSubtle: isDark ? "rgba(96, 165, 250, 0.16)" : "rgba(29, 78, 216, 0.1)",
    success: isDark ? "#34d399" : "#047857",
    successSubtle: isDark ? "rgba(52, 211, 153, 0.16)" : "rgba(4, 120, 87, 0.1)",
    warning: isDark ? "#fbbf24" : "#b45309",
    warningSubtle: isDark ? "rgba(251, 191, 36, 0.18)" : "rgba(180, 83, 9, 0.12)",
    ade: {
      queued: {
        dot: isDark ? "#9ca3af" : "#6b7280",
        bg: isDark ? "rgba(156,163,175,0.14)" : "rgba(107,114,128,0.1)",
        text: isDark ? "#d1d5db" : "#4b5563",
      },
      running: {
        dot: isDark ? "#60a5fa" : "#2563eb",
        bg: isDark ? "rgba(96,165,250,0.16)" : "rgba(37,99,235,0.1)",
        text: isDark ? "#93c5fd" : "#1d4ed8",
      },
      waiting_input: {
        dot: isDark ? "#fbbf24" : "#d97706",
        bg: isDark ? "rgba(251,191,36,0.18)" : "rgba(217,119,6,0.12)",
        text: isDark ? "#fde68a" : "#b45309",
      },
      completed: {
        dot: isDark ? "#34d399" : "#059669",
        bg: isDark ? "rgba(52,211,153,0.16)" : "rgba(5,150,105,0.1)",
        text: isDark ? "#6ee7b7" : "#047857",
      },
      failed: {
        dot: isDark ? "#f87171" : "#dc2626",
        bg: isDark ? "rgba(248,113,113,0.16)" : "rgba(220,38,38,0.1)",
        text: isDark ? "#fca5a5" : "#b91c1c",
      },
      archived: {
        dot: isDark ? "#71717a" : "#9ca3af",
        bg: isDark ? "rgba(113,113,122,0.14)" : "rgba(156,163,175,0.1)",
        text: isDark ? "#a1a1aa" : "#6b7280",
      },
      canceled: {
        dot: isDark ? "#9ca3af" : "#6b7280",
        bg: isDark ? "rgba(156,163,175,0.14)" : "rgba(107,114,128,0.1)",
        text: isDark ? "#a1a1aa" : "#6b7280",
      },
      expired: {
        dot: isDark ? "#f59e0b" : "#d97706",
        bg: isDark ? "rgba(245,158,11,0.16)" : "rgba(217,119,6,0.1)",
        text: isDark ? "#fbbf24" : "#b45309",
      },
    },
    highlights: {
      amber: {
        bg: isDark ? "rgba(245, 158, 11, 0.24)" : "rgba(254, 240, 138, 0.65)",
        border: "#f59e0b",
      },
      emerald: {
        bg: isDark ? "rgba(16, 185, 129, 0.22)" : "rgba(167, 243, 208, 0.6)",
        border: "#10b981",
      },
      blue: {
        bg: isDark ? "rgba(59, 130, 246, 0.24)" : "rgba(191, 219, 254, 0.65)",
        border: "#3b82f6",
      },
      rose: {
        bg: isDark ? "rgba(244, 63, 94, 0.22)" : "rgba(254, 205, 211, 0.65)",
        border: "#f43f5e",
      },
    },
    commentColors: {
      amber: {
        bg: isDark ? "rgba(245, 158, 11, 0.24)" : "rgba(254, 240, 138, 0.65)",
        border: "#f59e0b",
      },
      rose: {
        bg: isDark ? "rgba(244, 63, 94, 0.22)" : "rgba(254, 205, 211, 0.65)",
        border: "#f43f5e",
      },
      emerald: {
        bg: isDark ? "rgba(16, 185, 129, 0.22)" : "rgba(167, 243, 208, 0.6)",
        border: "#10b981",
      },
      sky: {
        bg: isDark ? "rgba(14, 165, 233, 0.22)" : "rgba(186, 230, 253, 0.65)",
        border: "#0ea5e9",
      },
      violet: {
        bg: isDark ? "rgba(139, 92, 246, 0.22)" : "rgba(221, 214, 254, 0.65)",
        border: "#8b5cf6",
      },
      slate: {
        bg: isDark ? "rgba(100, 116, 139, 0.24)" : "rgba(226, 232, 240, 0.7)",
        border: "#64748b",
      },
    },
  };
}
