import type {
  AccentPreset,
  MotionProfile,
  PreferredDarkSurface,
  PreferredLightSurface,
  ReaderFontFamilyPref,
  ReaderMeasurePref,
  ReaderPaperModePref,
  ReaderTypographyPrefs,
  ShellStyle,
  SurfaceTheme,
  ThemePreference,
  TypesetPreset,
  UserPreferences,
  UserPreferencesPatch,
  UserPreferencesRecord, EffectiveTheme
} from "@inkade/core";
import type { InkadeIconPackPreference, InkadeSkinId } from "@inkade/ui";
import type { Hotkey } from "@tanstack/react-hotkeys";
import type { StoreApi, UseBoundStore } from "zustand";

export const USER_PREFERENCES_STORAGE_KEY = "inkade:preferences:v1";
export const PREFERS_DARK_QUERY = "(prefers-color-scheme: dark)";

export type PersistedPaneId =
  | "sidebar"
  | "inspector"
  | "libraryList"
  | "inboxList";

export type CardOpenMode = "full" | "peek";

export type AppearanceSyncFieldKey =
  | "shellStyle"
  | "accentPreset"
  | "typesetPreset"
  | "motionProfile";

export interface InkadePersistedPreferencesState {
  readonly preferences: UserPreferences;
  readonly updatedAt: string | null;
  readonly themePreference: ThemePreference;
  readonly surfaceTheme: SurfaceTheme;
  readonly preferredLightSurface: PreferredLightSurface;
  readonly preferredDarkSurface: PreferredDarkSurface;
  readonly shellStyle: ShellStyle;
  readonly accentPreset: AccentPreset;
  readonly uiSkinId: InkadeSkinId;
  readonly iconPackPreference: InkadeIconPackPreference;
  readonly typesetPreset: TypesetPreset;
  readonly motionProfile: MotionProfile;
  readonly hoverPeek: boolean;
  readonly cardOpenMode: CardOpenMode;
  readonly sidebarCollapsed: boolean;
  readonly paneWidths: Readonly<Partial<Record<PersistedPaneId, number>>>;
  readonly customHotkeys: Readonly<Record<string, Hotkey | null>>;
}

export interface InkadePreferencesStoreState extends InkadePersistedPreferencesState {
  readonly isSyncing: boolean;
  readonly pendingServerPatch: UserPreferencesPatch | null;
  readonly updatePreferences: (patch: UserPreferencesPatch) => void;
  readonly resetPreferences: () => void;
  readonly resetAppearancePreferences: () => void;
  readonly setSidebarCollapsed: (next: boolean | ((prev: boolean) => boolean)) => void;
  readonly setPaneWidth: (pane: PersistedPaneId, width: number) => void;
  readonly setThemePreference: (
    next: ThemePreference,
    options?: { readonly freezeTransitions?: boolean | undefined },
  ) => EffectiveTheme;
  readonly setSurfaceTheme: (
    next: SurfaceTheme,
    options?: { readonly freezeTransitions?: boolean | undefined },
  ) => SurfaceTheme;
  readonly setShellStyle: (next: ShellStyle) => void;
  readonly setAccentPreset: (next: AccentPreset) => void;
  readonly previewUiSkinId: InkadeSkinId | null;
  readonly setUiSkinId: (next: InkadeSkinId) => void;
  readonly setPreviewUiSkinId: (next: InkadeSkinId | null) => void;
  readonly previewIconPackPreference: InkadeIconPackPreference | null;
  readonly setIconPackPreference: (next: InkadeIconPackPreference) => void;
  readonly setPreviewIconPackPreference: (next: InkadeIconPackPreference | null) => void;
  readonly setTypesetPreset: (next: TypesetPreset) => void;
  readonly setMotionProfile: (next: MotionProfile) => void;
  readonly setHoverPeek: (enabled: boolean) => void;
  readonly setCardOpenMode: (mode: CardOpenMode) => void;
  readonly setPaperMode: (next: ReaderPaperModePref) => void;
  readonly setReaderFont: (next: ReaderFontFamilyPref) => void;
  readonly setReaderMeasure: (next: ReaderMeasurePref) => void;
  readonly setReaderTypography: (patch: Partial<ReaderTypographyPrefs>) => void;
  readonly applyServerRecord: (record: UserPreferencesRecord) => void;
  readonly clearPendingServerPatch: () => void;
  readonly setSyncing: (syncing: boolean) => void;
  readonly setCustomHotkeys: (next: Readonly<Record<string, Hotkey | null>>) => void;
  readonly resetCustomHotkeys: () => void;
}

export type PreferencesStoreHook = UseBoundStore<StoreApi<InkadePreferencesStoreState>> & {
  readonly persist: {
    readonly rehydrate: () => Promise<void> | void;
  };
};

export type AppearanceSyncSnapshot = Pick<
  InkadePersistedPreferencesState,
  | "themePreference"
  | "surfaceTheme"
  | "preferredLightSurface"
  | "preferredDarkSurface"
  | "shellStyle"
  | "accentPreset"
  | "typesetPreset"
  | "motionProfile"
  | "preferences"
>;
