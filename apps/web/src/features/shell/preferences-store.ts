import {
  resolveEffectiveSurfaceTheme,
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
import type { InkadeIconPackPreference, InkadeSkinId } from "@inkade/ui";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { createSafeWebStorage } from "../../lib/storage.ts";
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
  type InkadePersistedPreferencesState,
  type InkadePreferencesStoreState,
  type PersistedPaneId,
} from "./preferences/preferences-types.ts";
import { createPreferencesServerSyncBridge } from "./preferences/PreferencesServerSyncBridge.tsx";
import { createPreferencesHooks } from "./preferences/use-preferences-hooks.ts";

export { USER_PREFERENCES_STORAGE_KEY };
export type {
  InkadePersistedPreferencesState,
  InkadePreferencesStoreState,
  PersistedPaneId,
};

export const usePreferencesStore = create<InkadePreferencesStoreState>()(
  persist(
    (set, get) => {
      const withAppearanceServerPatch = (
        state: InkadePreferencesStoreState,
        appearancePatch: NonNullable<UserPreferencesPatch["appearance"]>,
      ): Pick<InkadePreferencesStoreState, "preferences" | "updatedAt" | "pendingServerPatch"> => {
        const patch: UserPreferencesPatch = { appearance: appearancePatch };
        return {
          preferences: mergeUserPreferences(state.preferences, patch),
          updatedAt: new Date().toISOString(),
          pendingServerPatch: mergePreferencesPatches(state.pendingServerPatch, patch),
        };
      };

      const setAppearanceField = <K extends AppearanceSyncFieldKey>(
        key: K,
        next: InkadePreferencesStoreState[K],
      ) => {
        set((state) => {
          const serverSync =
            key === "accentPreset"
              ? withAppearanceServerPatch(state, { accentPreset: next as AccentPreset })
              : {};
          const nextState: InkadePreferencesStoreState = { ...state, ...serverSync, [key]: next };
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
          let effective: "light" | "dark" = "light";
          set((state) => {
            const systemIsDark = getSystemIsDark();
            const syncedSurface = resolveEffectiveSurfaceTheme(next, state.surfaceTheme, {
              preferredLight: state.preferredLightSurface,
              preferredDark: state.preferredDarkSurface,
              systemIsDark,
            });
            const nextState: InkadePreferencesStoreState = {
              ...state,
              ...withAppearanceServerPatch(state, {
                themePreference: next,
                surfaceTheme: syncedSurface,
              }),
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
            const isDark = next === "dark" || next === "dark-dimmed";
            const nextState: InkadePreferencesStoreState = {
              ...state,
              ...withAppearanceServerPatch(state, {
                themePreference: isDark ? "dark" : "light",
                surfaceTheme: next,
              }),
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
              ...withAppearanceServerPatch(state, { uiSkinId: next }),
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
            ...withAppearanceServerPatch(state, { iconPackPreference: next }),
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
        setYjsOfflineEnabled: (enabled: boolean) => set({ yjsOfflineEnabled: enabled }),

        setPaperMode: (next: ReaderPaperModePref) => get().updatePreferences({ reader: { paper: next } }),
        setReaderFont: (next: ReaderFontFamilyPref) =>
          get().updatePreferences({ reader: { fontFamily: next } }),
        setReaderMeasure: (next: ReaderMeasurePref) =>
          get().updatePreferences({ reader: { measure: next } }),
        setReaderTypography: (patch: Partial<ReaderTypographyPrefs>) =>
          get().updatePreferences({ reader: patch }),

        applyServerRecord: (record: UserPreferencesRecord) => {
          set((state) => {
            const serverAppearance = record.preferences.appearance;
            const nextState: InkadePreferencesStoreState = {
              ...state,
              preferences: record.preferences,
              updatedAt: record.updatedAt,
              ...(record.updatedAt && serverAppearance
                ? {
                    themePreference: serverAppearance.themePreference,
                    surfaceTheme: serverAppearance.surfaceTheme,
                    accentPreset: serverAppearance.accentPreset,
                    uiSkinId: serverAppearance.uiSkinId,
                    iconPackPreference: serverAppearance.iconPackPreference,
                  }
                : {}),
            };
            syncAppearanceSnapshotToDocument(nextState);
            return nextState;
          });
        },

        clearPendingServerPatch: () => set({ pendingServerPatch: null }),
        setSyncing: (syncing: boolean) => set({ isSyncing: syncing }),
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
): "light" | "dark" {
  return syncAppearanceSnapshotToDocument(state ?? usePreferencesStore.getState(), options);
}

export const PreferencesServerSyncBridge = createPreferencesServerSyncBridge(usePreferencesStore);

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
export const useYjsOfflineEnabled = preferencesHooks.useYjsOfflineEnabled;
export const useResolvedColorScheme = preferencesHooks.useResolvedColorScheme;
export const useSidebarCollapsed = preferencesHooks.useSidebarCollapsed;

/**
 * Test-only state reset helper. Kept off the persisted state slice so production UI
 * cannot accidentally wipe `updatedAt` and trigger server-vs-local split-brain hydration.
 */
export function resetPreferencesStoreForTests(): void {
  const nextState = {
    ...createInitialPersistedPreferencesState(),
    previewUiSkinId: null,
    previewIconPackPreference: null,
    isSyncing: false,
    pendingServerPatch: null,
  };
  usePreferencesStore.setState(nextState);
  syncAppearanceSnapshotToDocument(nextState);
}
