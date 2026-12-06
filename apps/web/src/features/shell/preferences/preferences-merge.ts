import {
  isAccentPreset,
  isMotionProfile,
  isShellStyle,
  isSurfaceTheme,
  isThemePreference,
  isTypesetPreset,
  mergeUserPreferences,
  parseUserPreferences,
  type UserPreferencesPatch,
} from "@inkade/core";
import { isInkadeIconPackPreference, isInkadeSkinId } from "@inkade/ui";
import type {
  InkadePersistedPreferencesState,
  InkadePreferencesStoreState,
  PersistedPaneId,
} from "./preferences-types.ts";

export { mergeUserPreferences };

export function extractPersistedPreferencesSlice(
  state: InkadePersistedPreferencesState,
): InkadePersistedPreferencesState {
  return {
    preferences: state.preferences,
    updatedAt: state.updatedAt,
    themePreference: state.themePreference,
    surfaceTheme: state.surfaceTheme,
    preferredLightSurface: state.preferredLightSurface,
    preferredDarkSurface: state.preferredDarkSurface,
    shellStyle: state.shellStyle,
    accentPreset: state.accentPreset,
    uiSkinId: state.uiSkinId,
    iconPackPreference: state.iconPackPreference,
    typesetPreset: state.typesetPreset,
    motionProfile: state.motionProfile,
    hoverPeek: state.hoverPeek,
    yjsOfflineEnabled: state.yjsOfflineEnabled,
    sidebarCollapsed: state.sidebarCollapsed,
    paneWidths: state.paneWidths,
  };
}

export function parsePersistedPaneWidths(
  raw: unknown,
): Readonly<Partial<Record<PersistedPaneId, number>>> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const record = raw as Record<string, unknown>;
  const out: Partial<Record<PersistedPaneId, number>> = {};
  for (const key of [
    "sidebar",
    "inspector",
    "libraryList",
    "inboxList",
    "threadsList",
  ] as const) {
    const val = record[key];
    if (typeof val === "number" && Number.isFinite(val)) {
      out[key] = Math.round(val);
    }
  }
  return out;
}

function mergeSection<K extends keyof Omit<UserPreferencesPatch, "library">>(
  current: UserPreferencesPatch,
  next: UserPreferencesPatch,
  key: K,
): Partial<Pick<UserPreferencesPatch, K>> {
  if (!current[key] && !next[key]) return {};
  return { [key]: { ...current[key], ...next[key] } } as Partial<Pick<UserPreferencesPatch, K>>;
}

export function mergePreferencesPatches(
  current: UserPreferencesPatch | null,
  next: UserPreferencesPatch,
): UserPreferencesPatch {
  if (!current) return next;
  return {
    ...mergeSection(current, next, "tasks"),
    ...mergeSection(current, next, "daily"),
    ...mergeSection(current, next, "threads"),
    ...mergeSection(current, next, "inbox"),
    ...mergeSection(current, next, "layout"),
    ...mergeSection(current, next, "reader"),
    ...mergeSection(current, next, "sidebar"),
    ...mergeSection(current, next, "appearance"),
    ...(current.library || next.library
      ? {
          library: {
            ...current.library,
            ...next.library,
            ...(current.library?.displayOptions || next.library?.displayOptions
              ? {
                  displayOptions: {
                    ...current.library?.displayOptions,
                    ...next.library?.displayOptions,
                  },
                }
              : {}),
          },
        }
      : {}),
  };
}

export function mergePersistedPreferencesState(
  persistedState: unknown,
  currentState: InkadePreferencesStoreState,
): InkadePreferencesStoreState {
  if (!persistedState || typeof persistedState !== "object") {
    return currentState;
  }
  const raw = persistedState as Partial<InkadePersistedPreferencesState>;
  const preferredLightSurface =
    raw.preferredLightSurface === "light" || raw.preferredLightSurface === "light-dimmed"
      ? raw.preferredLightSurface
      : currentState.preferredLightSurface;
  const preferredDarkSurface =
    raw.preferredDarkSurface === "dark" || raw.preferredDarkSurface === "dark-dimmed"
      ? raw.preferredDarkSurface
      : currentState.preferredDarkSurface;

  return {
    ...currentState,
    preferences:
      raw.preferences !== undefined
        ? parseUserPreferences(raw.preferences)
        : currentState.preferences,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : null,
    themePreference: isThemePreference(raw.themePreference)
      ? raw.themePreference
      : currentState.themePreference,
    surfaceTheme: isSurfaceTheme(raw.surfaceTheme)
      ? raw.surfaceTheme
      : currentState.surfaceTheme,
    preferredLightSurface,
    preferredDarkSurface,
    shellStyle: isShellStyle(raw.shellStyle) ? raw.shellStyle : currentState.shellStyle,
    accentPreset: isAccentPreset(raw.accentPreset)
      ? raw.accentPreset
      : currentState.accentPreset,
    uiSkinId: isInkadeSkinId(raw.uiSkinId) ? raw.uiSkinId : currentState.uiSkinId,
    iconPackPreference: isInkadeIconPackPreference(raw.iconPackPreference)
      ? raw.iconPackPreference
      : currentState.iconPackPreference,
    typesetPreset: isTypesetPreset(raw.typesetPreset)
      ? raw.typesetPreset
      : currentState.typesetPreset,
    motionProfile: isMotionProfile(raw.motionProfile)
      ? raw.motionProfile
      : currentState.motionProfile,
    hoverPeek: typeof raw.hoverPeek === "boolean" ? raw.hoverPeek : currentState.hoverPeek,
    yjsOfflineEnabled:
      typeof raw.yjsOfflineEnabled === "boolean"
        ? raw.yjsOfflineEnabled
        : currentState.yjsOfflineEnabled,
    sidebarCollapsed:
      typeof raw.sidebarCollapsed === "boolean"
        ? raw.sidebarCollapsed
        : currentState.sidebarCollapsed,
    paneWidths:
      raw.paneWidths !== undefined
        ? parsePersistedPaneWidths(raw.paneWidths)
        : currentState.paneWidths,
  };
}
