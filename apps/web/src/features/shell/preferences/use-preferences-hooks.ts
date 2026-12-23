import type { EffectiveTheme } from "@inkade/core";
import {
  READER_PAPER_MODES,
  resolveEffectiveSurfaceTheme,
  resolveEffectiveTheme,
  resolveToggledSurfaceTheme,
  THEME_PREFERENCES,
} from "@inkade/core";
import {
  resolveEffectiveIconPackId,
  SKIN_DEFAULT_ICON_PACKS,
} from "@inkade/ui";
import { useCallback } from "react";
import { useMediaQuery } from "usehooks-ts";
import type { StoreApi, UseBoundStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { PREFERS_DARK_QUERY, type InkadePreferencesStoreState } from "./preferences-types.ts";

type PreferencesStoreHook = UseBoundStore<StoreApi<InkadePreferencesStoreState>>;

function createAppearancePreferencesHooks(useStore: PreferencesStoreHook) {
  function useThemePreference() {
    const canMatchMedia =
      typeof window !== "undefined" && typeof window.matchMedia === "function";
    const systemIsDark = useMediaQuery(PREFERS_DARK_QUERY, {
      initializeWithValue: canMatchMedia,
    });
    const { preference, setPreference } = useStore(
      useShallow((s) => ({
        preference: s.themePreference,
        setPreference: s.setThemePreference,
      })),
    );
    const effectiveTheme = resolveEffectiveTheme(preference, systemIsDark);
    const toggleLightDark = useCallback(() => {
      setPreference(
        effectiveTheme === THEME_PREFERENCES.byKey.Dark
          ? THEME_PREFERENCES.byKey.Light
          : THEME_PREFERENCES.byKey.Dark,
      );
    }, [effectiveTheme, setPreference]);
    return { preference, effectiveTheme, setPreference, toggleLightDark };
  }

  function useSurfaceTheme() {
    const canMatchMedia =
      typeof window !== "undefined" && typeof window.matchMedia === "function";
    const systemIsDark = useMediaQuery(PREFERS_DARK_QUERY, {
      initializeWithValue: canMatchMedia,
    });
    const { themePreference, storedSurface, preferredLight, preferredDark, setSurfaceTheme } =
      useStore(
        useShallow((s) => ({
          themePreference: s.themePreference,
          storedSurface: s.surfaceTheme,
          preferredLight: s.preferredLightSurface,
          preferredDark: s.preferredDarkSurface,
          setSurfaceTheme: s.setSurfaceTheme,
        })),
      );
    const surfaceTheme = resolveEffectiveSurfaceTheme(themePreference, storedSurface, {
      preferredLight,
      preferredDark,
      systemIsDark,
    });
    const toggledSurfaceTheme = resolveToggledSurfaceTheme(surfaceTheme, {
      preferredLight,
      preferredDark,
    });
    return { surfaceTheme, toggledSurfaceTheme, setSurfaceTheme };
  }

  function useShellStyle() {
    return useStore(useShallow((s) => ({ shellStyle: s.shellStyle, setShellStyle: s.setShellStyle })));
  }

  function useUiSkinId() {
    return useStore(
      useShallow((s) => ({
        uiSkinId: s.uiSkinId,
        previewUiSkinId: s.previewUiSkinId,
        effectiveUiSkinId: s.previewUiSkinId ?? s.uiSkinId,
        setUiSkinId: s.setUiSkinId,
        setPreviewUiSkinId: s.setPreviewUiSkinId,
      })),
    );
  }

  function useIconPackPreference() {
    return useStore(
      useShallow((s) => {
        const effectiveUiSkinId = s.previewUiSkinId ?? s.uiSkinId;
        const effectiveIconPackPreference = s.previewIconPackPreference ?? s.iconPackPreference;
        const recommendedIconPackId = SKIN_DEFAULT_ICON_PACKS[effectiveUiSkinId];
        const effectiveIconPackId = resolveEffectiveIconPackId(
          effectiveIconPackPreference,
          effectiveUiSkinId,
        );
        return {
          iconPackPreference: s.iconPackPreference,
          previewIconPackPreference: s.previewIconPackPreference,
          effectiveIconPackPreference,
          recommendedIconPackId,
          effectiveIconPackId,
          setIconPackPreference: s.setIconPackPreference,
          setPreviewIconPackPreference: s.setPreviewIconPackPreference,
        };
      }),
    );
  }

  function useAccentPreset() {
    return useStore(useShallow((s) => ({ accent: s.accentPreset, setAccent: s.setAccentPreset })));
  }

  function useTypesetPreset() {
    return useStore(
      useShallow((s) => ({ typesetPreset: s.typesetPreset, setTypesetPreset: s.setTypesetPreset })),
    );
  }

  function useMotionProfile() {
    return useStore(
      useShallow((s) => ({ motionProfile: s.motionProfile, setMotionProfile: s.setMotionProfile })),
    );
  }

  function useResolvedColorScheme(explicitTheme?: EffectiveTheme): EffectiveTheme {
    const { effectiveTheme } = useThemePreference();
    return explicitTheme ?? effectiveTheme;
  }

  return {
    useThemePreference,
    useSurfaceTheme,
    useShellStyle,
    useUiSkinId,
    useIconPackPreference,
    useAccentPreset,
    useTypesetPreset,
    useMotionProfile,
    useResolvedColorScheme,
  };
}

function createWorkspacePreferencesHooks(useStore: PreferencesStoreHook) {
  function useUserPreferences() {
    return useStore(
      useShallow((s) => ({
        preferences: s.preferences,
        updatedAt: s.updatedAt,
        isSyncing: s.isSyncing,
        updatePreferences: s.updatePreferences,
        resetPreferences: s.resetPreferences,
      })),
    );
  }

  function useHoverPeekPreference() {
    return useStore(useShallow((s) => ({ hoverPeek: s.hoverPeek, setHoverPeek: s.setHoverPeek })));
  }

  function usePaperMode() {
    const { paperMode, setPaperMode } = useStore(
      useShallow((s) => ({
        paperMode: s.preferences.reader.paper,
        setPaperMode: s.setPaperMode,
      })),
    );
    const togglePaperMode = useCallback(() => {
      setPaperMode(
        paperMode === READER_PAPER_MODES.byKey.Sepia
          ? READER_PAPER_MODES.byKey.Default
          : READER_PAPER_MODES.byKey.Sepia,
      );
    }, [paperMode, setPaperMode]);
    return { paperMode, setPaperMode, togglePaperMode };
  }

  function useReaderFont() {
    return useStore(
      useShallow((s) => ({
        readerFont: s.preferences.reader.fontFamily,
        setReaderFont: s.setReaderFont,
      })),
    );
  }

  function useReaderMeasure() {
    return useStore(
      useShallow((s) => ({
        readerMeasure: s.preferences.reader.measure,
        setReaderMeasure: s.setReaderMeasure,
      })),
    );
  }

  function useReaderTypography() {
    return useStore(
      useShallow((s) => ({ typography: s.preferences.reader, setTypography: s.setReaderTypography })),
    );
  }

  function useSidebarCollapsed() {
    return useStore(useShallow((s) => [s.sidebarCollapsed, s.setSidebarCollapsed] as const));
  }

  function useCustomHotkeysPreference() {
    return useStore(
      useShallow((s) => [s.customHotkeys, s.setCustomHotkeys, s.resetCustomHotkeys] as const),
    );
  }

  return {
    useUserPreferences,
    useHoverPeekPreference,
    usePaperMode,
    useReaderFont,
    useReaderMeasure,
    useReaderTypography,
    useSidebarCollapsed,
    useCustomHotkeysPreference,
  };
}

export function createPreferencesHooks(useStore: PreferencesStoreHook) {
  return {
    ...createAppearancePreferencesHooks(useStore),
    ...createWorkspacePreferencesHooks(useStore),
  };
}
