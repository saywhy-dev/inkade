import type {
  AdeThreadStatus,
  CanonicalAccentPalette,
  CanonicalSurfacePalette,
  CommentColor,
  HighlightColor,
  MobileAccentPreset,
  MobileMotionProfile,
  MobilePaperMode,
  MobileReaderFont,
  MobileReaderFontSize,
  MobileSurfaceTheme,
  MobileTextRoleSpec,
  MobileTypesetPreset,
} from "@inkade/core";

export type SurfacePreference = "system" | MobileSurfaceTheme;
export type NativeColorSchemeOverride = "light" | "dark" | "unspecified";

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
  readonly group: number;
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

export interface MobileBorderlessTokens {
  readonly canvas: string;
  readonly groupedCanvas: string;
  readonly subtleSurface: string;
  readonly elevatedSurface: string;
  readonly trough: string;
  readonly elevated: string;
  readonly glass: string;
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
  readonly shadowColor: string;
  readonly scrimBackdrop: string;
  readonly pressWash: string;
  readonly pressWashStrong: string;
  readonly rowPressWash: string;
  readonly sheetGrabber: string;
  readonly sheetTopRim: string;
  readonly closeWellBg: string;
  readonly segmentedThumbBg: string;
  readonly switchOffThumb: string;
  readonly switchOffTrack: string;
  readonly blockquoteForeground: string;
  readonly blockquoteSepiaForeground: string;
  readonly activeTabPillBg: string;
  readonly ringTrack: string;
  readonly warningWash: string;
  readonly warningBorder: string;
  readonly diffDeleteBg: string;
  readonly diffInsertBg: string;
}

export interface MobileToastThemeTokens {
  readonly surface: string;
  readonly foreground: string;
  readonly actionText: string;
  readonly border: string;
  readonly buttonBg: string;
  readonly buttonPressedBg: string;
}

export interface MobileThemeColors extends SurfacePalette, AccentPalette, MobileBorderlessTokens {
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
  readonly toast: MobileToastThemeTokens;
  readonly paper: PaperPalette;
  readonly ade: Readonly<
    Record<AdeThreadStatus, { readonly dot: string; readonly bg: string; readonly text: string }>
  >;
  readonly highlights: Readonly<
    Record<HighlightColor, { readonly bg: string; readonly border: string }>
  >;
  readonly commentColors: Readonly<
    Record<CommentColor, { readonly bg: string; readonly border: string }>
  >;
}

export interface MobileTheme {
  readonly preference: SurfacePreference;
  readonly surface: MobileSurfaceTheme;
  readonly accentPreset: MobileAccentPreset;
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

export interface BuildMobileThemeInput {
  readonly preference: SurfacePreference;
  readonly systemScheme?: "light" | "dark" | null | undefined;
  readonly accentPreset?: MobileAccentPreset | undefined;
  readonly paperMode?: MobilePaperMode | undefined;
  readonly readerFont?: MobileReaderFont | undefined;
  readonly fontSize?: MobileReaderFontSize | undefined;
  readonly typesetPreset?: MobileTypesetPreset | undefined;
  readonly motionProfile?: MobileMotionProfile | undefined;
  readonly systemReduceMotion?: boolean | undefined;
  readonly preferredLight?: "light" | "light-dimmed" | undefined;
  readonly preferredDark?: "dark" | "dark-dimmed" | undefined;
  readonly platformOs?: string | undefined;
}
