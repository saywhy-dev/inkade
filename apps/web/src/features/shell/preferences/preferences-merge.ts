import {
  isAccentPreset,
  isMotionProfile,
  isShellStyle,
  isSurfaceTheme,
  isThemePreference,
  isTypesetPreset,
  mergeUserPreferences,
  parseUserPreferences,
  SURFACE_THEMES,
  type UserPreferencesPatch,
} from "@inkade/core";
import {
  DEFAULT_INKADE_ICON_PACK_PREFERENCE,
  DEFAULT_INKADE_SKIN_ID,
  isInkadeIconPackPreference,
  isInkadeSkinId,
} from "@inkade/ui";
import { validateHotkey, type Hotkey } from "@tanstack/react-hotkeys";
import { isAppHotkeyId } from "../app-hotkeys.ts";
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
    cardOpenMode: state.cardOpenMode,
    sidebarCollapsed: state.sidebarCollapsed,
    paneWidths: state.paneWidths,
    customHotkeys: state.customHotkeys,
  };
}

const MAX_PERSISTED_HOTKEY_STEPS = 4;

function isValidPersistedHotkeyValue(value: unknown): value is Hotkey | null {
  if (value === null) return true;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed || trimmed === "Shift+/") return false;
    return validateHotkey(trimmed).valid;
  }
  if (Array.isArray(value) && value.length > 0 && value.length <= MAX_PERSISTED_HOTKEY_STEPS) {
    if (!value.every((step) => typeof step === "string" && step.trim().length > 0 && step.trim() !== "Shift+/")) {
      return false;
    }
    return validateHotkey(value as Hotkey).valid;
  }
  return false;
}

function parsePersistedCustomHotkeys(
  raw: unknown,
): Readonly<Record<string, Hotkey | null>> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const record = raw as Record<string, unknown>;
  const out: Record<string, Hotkey | null> = {};
  for (const [id, value] of Object.entries(record)) {
    if (!isAppHotkeyId(id)) continue;
    if (!isValidPersistedHotkeyValue(value)) continue;
    out[id] = value;
  }
  return out;
}

function parsePersistedPaneWidths(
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
    ...mergeSection(current, next, "personalPrompts"),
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
    raw.preferredLightSurface === SURFACE_THEMES.byKey.Light ||
    raw.preferredLightSurface === SURFACE_THEMES.byKey.LightDimmed
      ? raw.preferredLightSurface
      : currentState.preferredLightSurface;
  const preferredDarkSurface =
    raw.preferredDarkSurface === SURFACE_THEMES.byKey.Dark ||
    raw.preferredDarkSurface === SURFACE_THEMES.byKey.DarkDimmed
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
    uiSkinId: isInkadeSkinId(raw.uiSkinId) ? raw.uiSkinId : DEFAULT_INKADE_SKIN_ID,
    iconPackPreference: isInkadeIconPackPreference(raw.iconPackPreference)
      ? raw.iconPackPreference
      : DEFAULT_INKADE_ICON_PACK_PREFERENCE,
    typesetPreset: isTypesetPreset(raw.typesetPreset)
      ? raw.typesetPreset
      : currentState.typesetPreset,
    motionProfile: isMotionProfile(raw.motionProfile)
      ? raw.motionProfile
      : currentState.motionProfile,
    hoverPeek: typeof raw.hoverPeek === "boolean" ? raw.hoverPeek : currentState.hoverPeek,
    cardOpenMode:
      raw.cardOpenMode === "full" || raw.cardOpenMode === "peek"
        ? raw.cardOpenMode
        : currentState.cardOpenMode,
    sidebarCollapsed:
      typeof raw.sidebarCollapsed === "boolean"
        ? raw.sidebarCollapsed
        : currentState.sidebarCollapsed,
    paneWidths:
      raw.paneWidths !== undefined
        ? parsePersistedPaneWidths(raw.paneWidths)
        : currentState.paneWidths,
    customHotkeys:
      raw.customHotkeys !== undefined
        ? parsePersistedCustomHotkeys(raw.customHotkeys)
        : currentState.customHotkeys,
  };
}
