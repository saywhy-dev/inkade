import {
  SHELL_STYLES,
  THEME_PREFERENCES,
  TYPESET_PRESETS,
  type ThemePreference,
} from "@inkade/core/clipper-lite";
import { applyUiAppearanceToDocument, PREFERS_DARK_MEDIA_QUERY } from "@inkade/ui/appearance";
import type {
  ClipperAccentPreset,
  ClipperSurfaceTheme,
} from "../shared/storage/types.ts";

export interface ClipperThemePreferences {
  readonly surfaceTheme?: ClipperSurfaceTheme | undefined;
  readonly accentPreset?: ClipperAccentPreset | undefined;
}

/**
 * Synchronize `@inkade/ui/appearance` 4-tier surface themes, accent presets,
 * and OS color-scheme / reduced-motion preferences with zero-flicker atomic swaps.
 */
export function syncClipperSystemTheme(preferences?: ClipperThemePreferences): () => void {
  const root = document.documentElement;
  const darkQuery = window.matchMedia(PREFERS_DARK_MEDIA_QUERY);
  const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");

  const applyTheme = (freezeTransitions: boolean): void => {
    const surfacePref = preferences?.surfaceTheme ?? "system";
    let themePreference: ThemePreference = THEME_PREFERENCES.byKey.Light;
    if (surfacePref === "system") themePreference = THEME_PREFERENCES.byKey.System;
    else if (surfacePref === "dark" || surfacePref === "dark-dimmed") {
      themePreference = THEME_PREFERENCES.byKey.Dark;
    }
    let resolvedSurface = surfacePref;
    if (surfacePref === "system") resolvedSurface = darkQuery.matches ? "dark" : "light";
    const effective = applyUiAppearanceToDocument(
      {
        themePreference,
        surfaceTheme: resolvedSurface,
        preferredLightSurface: surfacePref === "light-dimmed" ? "light-dimmed" : "light",
        preferredDarkSurface: surfacePref === "dark-dimmed" ? "dark-dimmed" : "dark",
        accentPreset: preferences?.accentPreset ?? "mono",
        shellStyle: SHELL_STYLES.byKey.Inset,
        typesetPreset: TYPESET_PRESETS.byKey.Standard,
        motionProfile: reducedMotionQuery.matches ? "reduced-pulse" : "comfort",
      },
      { root, freezeTransitions },
    );
    root.style.colorScheme = effective;
  };

  applyTheme(Boolean(root.dataset.surface));

  const onChange = (): void => {
    applyTheme(true);
  };

  darkQuery.addEventListener("change", onChange);
  reducedMotionQuery.addEventListener("change", onChange);
  return () => {
    darkQuery.removeEventListener("change", onChange);
    reducedMotionQuery.removeEventListener("change", onChange);
  };
}
