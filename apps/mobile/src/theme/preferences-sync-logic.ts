import {
  isEnumValue,
  MOBILE_PAPER_MODES,
  MOBILE_READER_FONT_SIZES,
  MOBILE_READER_FONTS,
  type UserPreferencesRecord,
} from "@inkade/core";
import type { ThemePrefKey, ThemePrefsState } from "./theme-prefs.ts";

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

/**
 * Pure reconciler translating synced reader fields from a server `UserPreferencesRecord` into a
 * minimal `ThemePrefsState` patch without clobbering local overrides or device-local appearance.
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
  const { reader } = remoteRecord.preferences;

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
