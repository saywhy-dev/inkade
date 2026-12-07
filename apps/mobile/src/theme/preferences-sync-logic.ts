import {
  isEnumValue,
  MOBILE_ACCENT_PRESETS,
  MOBILE_MOTION_PROFILES,
  MOBILE_PAPER_MODES,
  MOBILE_READER_FONT_SIZES,
  MOBILE_READER_FONTS,
  MOBILE_SURFACE_THEMES,
  MOBILE_TYPESET_PRESETS,
  MOBILE_UI_SKIN_IDS,
  type UserPreferencesRecord,
} from "@inkade/core";
import type { ThemePrefKey, ThemePrefsState } from "./theme-prefs.ts";
import type { SurfacePreference } from "./tokens.ts";

export type MutableThemePrefPatch = {
  -readonly [K in ThemePrefKey]?: ThemePrefsState[K];
};

export interface ComputeRemoteThemePrefPatchInput {
  readonly isConnected: boolean;
  readonly isOnline: boolean;
  readonly remoteRecord: UserPreferencesRecord | undefined;
  readonly currentPrefs: ThemePrefsState;
  readonly lastAppliedUpdatedAt: string | null;
  readonly locallyOverriddenKeys?: ReadonlySet<ThemePrefKey> | undefined;
}

export interface ComputeRemoteThemePrefPatchResult {
  readonly patch: Readonly<MutableThemePrefPatch>;
  readonly nextAppliedUpdatedAt: string | null;
  readonly shouldApply: boolean;
}

function resolveRemoteSurfacePreference(record: UserPreferencesRecord): SurfacePreference | null {
  const { themePreference, surfaceTheme } = record.preferences.appearance;
  if (themePreference === "system") {
    return "system";
  }
  if (isEnumValue(MOBILE_SURFACE_THEMES, surfaceTheme)) {
    return surfaceTheme;
  }
  return null;
}

function readOptionalExtendedAppearanceField(
  appearance: UserPreferencesRecord["preferences"]["appearance"],
  field: "typesetPreset" | "motionProfile",
): unknown {
  return (appearance as Readonly<Record<string, unknown>>)[field];
}

/**
 * Pure reconciler translating a server `UserPreferencesRecord` into a minimal `ThemePrefsState`
 * patch without clobbering local overrides during offline cold start or re-renders.
 */
export function computeRemoteThemePrefPatch(
  input: ComputeRemoteThemePrefPatchInput,
): ComputeRemoteThemePrefPatchResult {
  const {
    isConnected,
    isOnline,
    remoteRecord,
    currentPrefs,
    lastAppliedUpdatedAt,
    locallyOverriddenKeys,
  } = input;

  if (!isConnected || !isOnline || !remoteRecord || remoteRecord.updatedAt === null) {
    return {
      patch: {},
      nextAppliedUpdatedAt: lastAppliedUpdatedAt,
      shouldApply: false,
    };
  }

  // Never re-apply an already processed remote snapshot so subsequent local edits stick.
  if (lastAppliedUpdatedAt !== null && remoteRecord.updatedAt === lastAppliedUpdatedAt) {
    return {
      patch: {},
      nextAppliedUpdatedAt: lastAppliedUpdatedAt,
      shouldApply: false,
    };
  }

  const isColdStartSync = lastAppliedUpdatedAt === null;
  const skipLocalOverride = (key: ThemePrefKey): boolean =>
    isColdStartSync && Boolean(locallyOverriddenKeys?.has(key));

  const patch: MutableThemePrefPatch = {};
  const { appearance, reader } = remoteRecord.preferences;

  const remoteSurface = resolveRemoteSurfacePreference(remoteRecord);
  if (remoteSurface && !skipLocalOverride("surface") && remoteSurface !== currentPrefs.surface) {
    patch.surface = remoteSurface;
  }

  if (
    isEnumValue(MOBILE_ACCENT_PRESETS, appearance.accentPreset) &&
    !skipLocalOverride("accent") &&
    appearance.accentPreset !== currentPrefs.accent
  ) {
    patch.accent = appearance.accentPreset;
  }

  if (
    isEnumValue(MOBILE_UI_SKIN_IDS, appearance.uiSkinId) &&
    !skipLocalOverride("uiSkinId") &&
    appearance.uiSkinId !== currentPrefs.uiSkinId
  ) {
    patch.uiSkinId = appearance.uiSkinId;
  }

  if (
    isEnumValue(MOBILE_READER_FONTS, reader.fontFamily) &&
    !skipLocalOverride("readerFont") &&
    reader.fontFamily !== currentPrefs.readerFont
  ) {
    patch.readerFont = reader.fontFamily;
  }

  if (
    isEnumValue(MOBILE_READER_FONT_SIZES, reader.fontSize) &&
    !skipLocalOverride("fontSize") &&
    reader.fontSize !== currentPrefs.fontSize
  ) {
    patch.fontSize = reader.fontSize;
  }

  if (
    isEnumValue(MOBILE_PAPER_MODES, reader.paper) &&
    !skipLocalOverride("paper") &&
    reader.paper !== currentPrefs.paper
  ) {
    patch.paper = reader.paper;
  }

  const remoteTypeset = readOptionalExtendedAppearanceField(appearance, "typesetPreset");
  if (
    isEnumValue(MOBILE_TYPESET_PRESETS, remoteTypeset) &&
    !skipLocalOverride("typeset") &&
    remoteTypeset !== currentPrefs.typeset
  ) {
    patch.typeset = remoteTypeset;
  }

  const remoteMotion = readOptionalExtendedAppearanceField(appearance, "motionProfile");
  if (
    isEnumValue(MOBILE_MOTION_PROFILES, remoteMotion) &&
    !skipLocalOverride("motionProfile") &&
    remoteMotion !== currentPrefs.motionProfile
  ) {
    patch.motionProfile = remoteMotion;
  }

  const hasChanges = Object.keys(patch).length > 0;
  return {
    patch,
    nextAppliedUpdatedAt: remoteRecord.updatedAt,
    shouldApply: hasChanges,
  };
}

export interface PreferencesSyncPrincipalInput {
  readonly baseUrl: string;
  readonly authMode: string;
  readonly token: string | null;
  readonly workspaceId?: string | null | undefined;
  readonly principalId?: string | null | undefined;
}

/**
 * Computes a stable identity key for the active connection principal so preferences sync
 * resets local override tracking whenever the user switches servers, auth modes, or tokens.
 */
export function buildPreferencesSyncPrincipalKey(
  input: PreferencesSyncPrincipalInput | null,
): string | null {
  if (!input) return null;
  return [
    input.baseUrl,
    input.authMode,
    input.token ?? "",
    input.workspaceId ?? "",
    input.principalId ?? "",
  ].join("|");
}

/**
 * Determines whether local preference override guards should be cleared — either because the
 * connected principal changed or because a newer remote preferences revision reconciled cleanly.
 */
export function shouldResetLocalPrefOverrides(input: {
  readonly prevPrincipalKey: string | null;
  readonly nextPrincipalKey: string | null;
  readonly prevAppliedUpdatedAt: string | null;
  readonly nextAppliedUpdatedAt: string | null;
}): boolean {
  if (input.prevPrincipalKey !== input.nextPrincipalKey) {
    return true;
  }
  return (
    input.nextAppliedUpdatedAt !== null &&
    input.nextAppliedUpdatedAt !== input.prevAppliedUpdatedAt
  );
}
