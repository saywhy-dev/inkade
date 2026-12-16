import type { InkadeClient } from "@inkade/sdk";
import { applyUiAppearanceToDocument, PREFERS_DARK_MEDIA_QUERY } from "@inkade/ui/appearance";
import { saveClipperSettings } from "../shared/storage/settings.ts";
import type {
  ClipperAccentPreset,
  ClipperSettings,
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

export interface SyncAppearanceFromServerResult {
  readonly synced: boolean;
  readonly settings: ClipperSettings;
}

/**
 * Pulls appearance settings (surface theme, accent, Control UI skin, icon pack)
 * from the connected Inkade server when `followMainAppAppearance` is active.
 */
export async function syncAppearanceFromServer(
  client: InkadeClient,
  current: ClipperSettings,
  options?: { readonly force?: boolean | undefined },
): Promise<SyncAppearanceFromServerResult> {
  if (!options?.force && !current.followMainAppAppearance) {
    return { synced: false, settings: current };
  }
  const record = await client.preferences.get();
  const appearance = record.preferences.appearance;
  if (!appearance) {
    return { synced: false, settings: current };
  }
  const nextSurfaceTheme: ClipperSurfaceTheme =
    appearance.themePreference === "system" ? "system" : appearance.surfaceTheme;

  const changed =
    nextSurfaceTheme !== current.surfaceTheme ||
    appearance.accentPreset !== current.accentPreset ||
    appearance.uiSkinId !== current.uiSkinId ||
    appearance.iconPackPreference !== current.iconPackPreference;

  if (!changed) {
    return { synced: true, settings: current };
  }
  const saved = await saveClipperSettings({
    surfaceTheme: nextSurfaceTheme,
    accentPreset: appearance.accentPreset,
    uiSkinId: appearance.uiSkinId,
    iconPackPreference: appearance.iconPackPreference,
  });
  return { synced: true, settings: saved };
}
