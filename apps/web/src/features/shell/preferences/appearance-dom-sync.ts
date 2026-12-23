import type { EffectiveTheme } from "@inkade/core";
import {
  cloneDefaultAppearancePreferences,
  cloneDefaultUserPreferences,
  resolveEffectiveSurfaceTheme,
  resolveEffectiveTheme,
  THEME_PREFERENCES,
} from "@inkade/core";
import {
  DEFAULT_INKADE_ICON_PACK_PREFERENCE,
  DEFAULT_INKADE_SKIN_ID,
} from "@inkade/ui";
import { freezeTransitionsForThemeSwap } from "@inkade/ui/appearance";
import {
  PREFERS_DARK_QUERY,
  type AppearanceSyncSnapshot,
  type InkadePersistedPreferencesState,
} from "./preferences-types.ts";

export function createInitialPersistedPreferencesState(): InkadePersistedPreferencesState {
  return {
    preferences: cloneDefaultUserPreferences(),
    updatedAt: null,
    ...cloneDefaultAppearancePreferences(),
    uiSkinId: DEFAULT_INKADE_SKIN_ID,
    iconPackPreference: DEFAULT_INKADE_ICON_PACK_PREFERENCE,
    cardOpenMode: "full",
    sidebarCollapsed: false,
    paneWidths: {},
    customHotkeys: {},
  };
}

export function getSystemIsDark(): boolean {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.(PREFERS_DARK_QUERY)?.matches);
}

export function syncAppearanceSnapshotToDocument(
  snapshot: AppearanceSyncSnapshot,
  options?: { readonly freezeTransitions?: boolean | undefined },
): EffectiveTheme {
  const systemIsDark = getSystemIsDark();
  const effective = resolveEffectiveTheme(snapshot.themePreference, systemIsDark);
  const syncedSurface = resolveEffectiveSurfaceTheme(
    snapshot.themePreference,
    snapshot.surfaceTheme,
    {
      preferredLight: snapshot.preferredLightSurface,
      preferredDark: snapshot.preferredDarkSurface,
      systemIsDark,
    },
  );

  if (typeof document !== "undefined" && document.documentElement) {
    const root = document.documentElement;
    if (options?.freezeTransitions) {
      freezeTransitionsForThemeSwap(root);
    }
    root.classList?.toggle?.("dark", effective === THEME_PREFERENCES.byKey.Dark);
    if (root.dataset) {
      root.dataset.themePreference = snapshot.themePreference;
      root.dataset.surface = syncedSurface;
      root.dataset.accent = snapshot.accentPreset;
      root.dataset.shell = snapshot.shellStyle;
      root.dataset.typeset = snapshot.typesetPreset;
      root.dataset.motion = snapshot.motionProfile;
      root.dataset.paper = snapshot.preferences.reader.paper;
      root.dataset.readerFont = snapshot.preferences.reader.fontFamily;
      root.dataset.readerMeasure = snapshot.preferences.reader.measure;
    }
  }

  return effective;
}
