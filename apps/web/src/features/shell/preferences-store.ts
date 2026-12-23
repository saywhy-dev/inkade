import type { EffectiveTheme } from "@inkade/core";
import {
  cloneDefaultAppearancePreferences,
  resolveEffectiveSurfaceTheme,
  SURFACE_THEMES,
  type AccentPreset,
  type MotionProfile,
  type ReaderFontFamilyPref,
  type ReaderMeasurePref,
  type ReaderPaperModePref,
  type ReaderTypographyPrefs,
  type ShellStyle,
  type SurfaceTheme,
  type ThemePreference,
  type TypesetPreset,
  type UserPreferences,
  type UserPreferencesPatch,
  type UserPreferencesRecord,
} from "@inkade/core";
import {
  DEFAULT_INKADE_ICON_PACK_PREFERENCE,
  DEFAULT_INKADE_SKIN_ID,
  type InkadeIconPackPreference,
  type InkadeSkinId,
} from "@inkade/ui";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { createSafeWebStorage } from "../../lib/storage.ts";
import { registerScopedClientState } from "../../lib/user-scoped-storage.ts";
import {
  createInitialPersistedPreferencesState,
  getSystemIsDark,
  syncAppearanceSnapshotToDocument,
} from "./preferences/appearance-dom-sync.ts";
import {
  extractPersistedPreferencesSlice,
  mergePersistedPreferencesState,
  mergePreferencesPatches,
  mergeUserPreferences,
} from "./preferences/preferences-merge.ts";
import {
  USER_PREFERENCES_STORAGE_KEY,
  type AppearanceSyncFieldKey,
  type AppearanceSyncSnapshot,
  type CardOpenMode,
  type InkadePersistedPreferencesState,
  type InkadePreferencesStoreState,
  type PersistedPaneId,
} from "./preferences/preferences-types.ts";
import { createPreferencesServerSyncBridge } from "./preferences/PreferencesServerSyncBridge.tsx";
import { createPreferencesHooks } from "./preferences/use-preferences-hooks.ts";

export { USER_PREFERENCES_STORAGE_KEY };
export type {
  CardOpenMode,
  InkadePersistedPreferencesState,
  InkadePreferencesStoreState,
  PersistedPaneId,
};

export const usePreferencesStore = create<InkadePreferencesStoreState>()(
  persist(
    (set, get) => {
      const setAppearanceField = <K extends AppearanceSyncFieldKey>(
        key: K,
        next: InkadePreferencesStoreState[K],
      ) => {
        set((state) => {
          const nextState: InkadePreferencesStoreState = { ...state, [key]: next };
          syncAppearanceSnapshotToDocument(nextState);
          return nextState;
        });
      };

      return {
        ...createInitialPersistedPreferencesState(),
        previewUiSkinId: null,
        previewIconPackPreference: null,
        isSyncing: false,
        pendingServerPatch: null,

        updatePreferences: (patch) => {
          set((state) => {
            const nextPreferences = mergeUserPreferences(state.preferences, patch);
            const nextState: InkadePreferencesStoreState = {
              ...state,
              preferences: nextPreferences,
              updatedAt: new Date().toISOString(),
              pendingServerPatch: mergePreferencesPatches(state.pendingServerPatch, patch),
            };
            syncAppearanceSnapshotToDocument(nextState);
            return nextState;
          });
        },

        resetPreferences: () => {
          get().updatePreferences(createInitialPersistedPreferencesState().preferences);
        },

        resetAppearancePreferences: () => {
          set((state) => {
            const nextState: InkadePreferencesStoreState = {
              ...state,
              ...cloneDefaultAppearancePreferences(),
              uiSkinId: DEFAULT_INKADE_SKIN_ID,
              iconPackPreference: DEFAULT_INKADE_ICON_PACK_PREFERENCE,
              previewUiSkinId: null,
              previewIconPackPreference: null,
            };
            syncAppearanceSnapshotToDocument(nextState);
            return nextState;
          });
        },

        setSidebarCollapsed: (next) => {
          set((state) => ({
            sidebarCollapsed: typeof next === "function" ? next(state.sidebarCollapsed) : next,
          }));
        },

        setPaneWidth: (pane, width) => {
          if (!Number.isFinite(width)) return;
          set((state) => ({
            paneWidths: {
              ...state.paneWidths,
              [pane]: Math.round(width),
            },
          }));
        },

        setThemePreference: (next: ThemePreference, options) => {
          let effective: EffectiveTheme = "light";
          set((state) => {
            const systemIsDark = getSystemIsDark();
            const syncedSurface = resolveEffectiveSurfaceTheme(next, state.surfaceTheme, {
              preferredLight: state.preferredLightSurface,
              preferredDark: state.preferredDarkSurface,
              systemIsDark,
            });
            const nextState: InkadePreferencesStoreState = {
              ...state,
              themePreference: next,
              surfaceTheme: syncedSurface,
            };
            effective = syncAppearanceSnapshotToDocument(nextState, {
              freezeTransitions: options?.freezeTransitions ?? true,
            });
            return nextState;
          });
          return effective;
        },

        setSurfaceTheme: (next: SurfaceTheme, options) => {
          set((state) => {
            const isDark =
              next === SURFACE_THEMES.byKey.Dark || next === SURFACE_THEMES.byKey.DarkDimmed;
            const nextState: InkadePreferencesStoreState = {
              ...state,
              surfaceTheme: next,
              themePreference: isDark ? "dark" : "light",
              preferredLightSurface: isDark ? state.preferredLightSurface : next,
              preferredDarkSurface: isDark ? next : state.preferredDarkSurface,
            };
            syncAppearanceSnapshotToDocument(nextState, {
              freezeTransitions: options?.freezeTransitions ?? true,
            });
            return nextState;
          });
          return next;
        },

        setShellStyle: (next: ShellStyle) => setAppearanceField("shellStyle", next),
        setAccentPreset: (next: AccentPreset) => setAppearanceField("accentPreset", next),
        setTypesetPreset: (next: TypesetPreset) => setAppearanceField("typesetPreset", next),
        setMotionProfile: (next: MotionProfile) => setAppearanceField("motionProfile", next),

        setUiSkinId: (next: InkadeSkinId) => {
          set((state) => {
            const nextState: InkadePreferencesStoreState = {
              ...state,
              uiSkinId: next,
              previewUiSkinId: null,
            };
            syncAppearanceSnapshotToDocument(nextState);
            return nextState;
          });
        },

        setPreviewUiSkinId: (next: InkadeSkinId | null) => {
          set((state) =>
            state.previewUiSkinId === next ? state : { ...state, previewUiSkinId: next },
          );
        },

        setIconPackPreference: (next: InkadeIconPackPreference) => {
          set((state) => ({
            ...state,
            iconPackPreference: next,
            previewIconPackPreference: null,
          }));
        },

        setPreviewIconPackPreference: (next: InkadeIconPackPreference | null) => {
          set((state) =>
            state.previewIconPackPreference === next
              ? state
              : { ...state, previewIconPackPreference: next },
          );
        },

        setHoverPeek: (enabled: boolean) => set({ hoverPeek: enabled }),
        setCardOpenMode: (cardOpenMode: CardOpenMode) => set({ cardOpenMode }),

        setPaperMode: (next: ReaderPaperModePref) => get().updatePreferences({ reader: { paper: next } }),
        setReaderFont: (next: ReaderFontFamilyPref) =>
          get().updatePreferences({ reader: { fontFamily: next } }),
        setReaderMeasure: (next: ReaderMeasurePref) =>
          get().updatePreferences({ reader: { measure: next } }),
        setReaderTypography: (patch: Partial<ReaderTypographyPrefs>) =>
          get().updatePreferences({ reader: patch }),

        applyServerRecord: (record: UserPreferencesRecord) => {
          set((state) => {
            const nextState: InkadePreferencesStoreState = {
              ...state,
              preferences: record.preferences,
              updatedAt: record.updatedAt,
            };
            syncAppearanceSnapshotToDocument(nextState);
            return nextState;
          });
        },

        clearPendingServerPatch: () => set({ pendingServerPatch: null }),
        setSyncing: (syncing: boolean) => set({ isSyncing: syncing }),
        setCustomHotkeys: (next) => set({ customHotkeys: next }),
        resetCustomHotkeys: () => set({ customHotkeys: {} }),
      };
    },
    {
      name: USER_PREFERENCES_STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() => createSafeWebStorage()),
      partialize: extractPersistedPreferencesSlice,
      merge: mergePersistedPreferencesState,
      onRehydrateStorage: () => (rehydratedState) => {
        if (rehydratedState) {
          syncAppearanceSnapshotToDocument(rehydratedState);
        }
      },
    },
  ),
);

export function syncAppearanceToDocument(
  state?: AppearanceSyncSnapshot,
  options?: { readonly freezeTransitions?: boolean | undefined },
): EffectiveTheme {
  return syncAppearanceSnapshotToDocument(state ?? usePreferencesStore.getState(), options);
}

export const PreferencesServerSyncBridge = createPreferencesServerSyncBridge(usePreferencesStore);

registerScopedClientState("preferences-store", {
  scope: "identity",
  storageKey: USER_PREFERENCES_STORAGE_KEY,
  reset: () => {
    const initial = createInitialPersistedPreferencesState();
    usePreferencesStore.setState({
      ...initial,
      previewUiSkinId: null,
      previewIconPackPreference: null,
      isSyncing: false,
      pendingServerPatch: null,
    });
    syncAppearanceSnapshotToDocument(usePreferencesStore.getState());
  },
});

const preferencesHooks = createPreferencesHooks(usePreferencesStore);

export const useUserPreferences: () => {
  readonly preferences: UserPreferences;
  readonly updatedAt: string | null;
  readonly isSyncing: boolean;
  readonly updatePreferences: (patch: UserPreferencesPatch) => void;
  readonly resetPreferences: () => void;
} = preferencesHooks.useUserPreferences;

export const useThemePreference = preferencesHooks.useThemePreference;
export const useSurfaceTheme = preferencesHooks.useSurfaceTheme;
export const useShellStyle = preferencesHooks.useShellStyle;
export const useUiSkinId = preferencesHooks.useUiSkinId;
export const useIconPackPreference = preferencesHooks.useIconPackPreference;
export const useAccentPreset = preferencesHooks.useAccentPreset;
export const useHoverPeekPreference = preferencesHooks.useHoverPeekPreference;
export const useTypesetPreset = preferencesHooks.useTypesetPreset;
export const useMotionProfile = preferencesHooks.useMotionProfile;
export const usePaperMode = preferencesHooks.usePaperMode;
export const useReaderFont = preferencesHooks.useReaderFont;
export const useReaderMeasure = preferencesHooks.useReaderMeasure;
export const useReaderTypography = preferencesHooks.useReaderTypography;
export const useResolvedColorScheme = preferencesHooks.useResolvedColorScheme;
export const useSidebarCollapsed = preferencesHooks.useSidebarCollapsed;
export const useCustomHotkeysPreference = preferencesHooks.useCustomHotkeysPreference;
