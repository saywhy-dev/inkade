export const UI_THEME_PREFERENCES = ["system", "light", "dark"] as const;
export type UiThemePreference = (typeof UI_THEME_PREFERENCES)[number];

export const UI_SURFACE_THEMES = ["light", "light-dimmed", "dark", "dark-dimmed"] as const;
export type UiSurfaceTheme = (typeof UI_SURFACE_THEMES)[number];

export const UI_ACCENT_PRESETS = ["indigo", "sage", "terracotta", "mono"] as const;
export type UiAccentPreset = (typeof UI_ACCENT_PRESETS)[number];

export const UI_SHELL_STYLES = ["inset", "flush"] as const;
export type UiShellStyle = (typeof UI_SHELL_STYLES)[number];

export const UI_MOTION_PROFILES = ["comfort", "reduced-pulse"] as const;
export type UiMotionProfile = (typeof UI_MOTION_PROFILES)[number];

export const UI_TYPESET_PRESETS = ["compact", "standard", "relaxed"] as const;
export type UiTypesetPreset = (typeof UI_TYPESET_PRESETS)[number];

export const UI_READER_PAPERS = ["default", "sepia"] as const;
export type UiReaderPaper = (typeof UI_READER_PAPERS)[number];

export const UI_READER_FONTS = ["sans", "serif", "mono"] as const;
export type UiReaderFont = (typeof UI_READER_FONTS)[number];

export const UI_READER_MEASURES = ["narrow", "default", "wide", "full"] as const;
export type UiReaderMeasure = (typeof UI_READER_MEASURES)[number];

export const PREFERS_DARK_MEDIA_QUERY = "(prefers-color-scheme: dark)";

export interface UiAppearanceDocumentSnapshot {
  readonly themePreference?: UiThemePreference | undefined;
  readonly surfaceTheme: UiSurfaceTheme | "system";
  readonly preferredLightSurface?: "light" | "light-dimmed" | undefined;
  readonly preferredDarkSurface?: "dark" | "dark-dimmed" | undefined;
  readonly accentPreset: UiAccentPreset;
  readonly shellStyle?: UiShellStyle | undefined;
  readonly typesetPreset?: UiTypesetPreset | undefined;
  readonly motionProfile?: UiMotionProfile | undefined;
  readonly readerPaper?: UiReaderPaper | undefined;
  readonly readerFontFamily?: UiReaderFont | undefined;
  readonly readerMeasure?: UiReaderMeasure | undefined;
}

export function getSystemPrefersDark(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean(window.matchMedia?.(PREFERS_DARK_MEDIA_QUERY)?.matches)
  );
}

export function isDarkUiSurface(surface: UiSurfaceTheme): boolean {
  return surface === "dark" || surface === "dark-dimmed";
}

export function resolveUiEffectiveTheme(
  preference: UiThemePreference,
  systemIsDark: boolean,
): "light" | "dark" {
  if (preference === "light") return "light";
  if (preference === "dark") return "dark";
  return systemIsDark ? "dark" : "light";
}

export function resolveUiEffectiveSurface(
  snapshot: Pick<
    UiAppearanceDocumentSnapshot,
    "themePreference" | "surfaceTheme" | "preferredLightSurface" | "preferredDarkSurface"
  >,
  systemIsDark = getSystemPrefersDark(),
): { readonly effectiveTheme: "light" | "dark"; readonly surface: UiSurfaceTheme } {
  if (snapshot.surfaceTheme === "system") {
    const effectiveTheme = systemIsDark ? "dark" : "light";
    return {
      effectiveTheme,
      surface:
        effectiveTheme === "dark"
          ? (snapshot.preferredDarkSurface ?? "dark")
          : (snapshot.preferredLightSurface ?? "light"),
    };
  }

  if (snapshot.themePreference) {
    const effectiveTheme = resolveUiEffectiveTheme(snapshot.themePreference, systemIsDark);
    if (effectiveTheme === "dark" && !isDarkUiSurface(snapshot.surfaceTheme)) {
      return { effectiveTheme, surface: snapshot.preferredDarkSurface ?? "dark" };
    }
    if (effectiveTheme === "light" && isDarkUiSurface(snapshot.surfaceTheme)) {
      return { effectiveTheme, surface: snapshot.preferredLightSurface ?? "light" };
    }
    return { effectiveTheme, surface: snapshot.surfaceTheme };
  }

  return {
    effectiveTheme: isDarkUiSurface(snapshot.surfaceTheme) ? "dark" : "light",
    surface: snapshot.surfaceTheme,
  };
}
