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
    const themePreference =
      surfacePref === "system"
        ? "system"
        : surfacePref === "dark" || surfacePref === "dark-dimmed"
          ? "dark"
          : "light";
    const resolvedSurface =
      surfacePref === "system" ? (darkQuery.matches ? "dark" : "light") : surfacePref;
    const effective = applyUiAppearanceToDocument(
      {
        themePreference,
        surfaceTheme: resolvedSurface,
        preferredLightSurface: surfacePref === "light-dimmed" ? "light-dimmed" : "light",
        preferredDarkSurface: surfacePref === "dark-dimmed" ? "dark-dimmed" : "dark",
        accentPreset: preferences?.accentPreset ?? "mono",
        shellStyle: "inset",
        typesetPreset: "standard",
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
