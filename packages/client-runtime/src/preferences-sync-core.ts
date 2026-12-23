import type {
  UserPreferences,
  UserPreferencesPatch,
  UserPreferencesRecord,
} from "@inkade/core";
import {
  cloneDefaultUserPreferences,
  mergeUserPreferences,
} from "@inkade/core/pure";

export interface PreferencesLocalSnapshot {
  readonly preferences: UserPreferences;
  readonly updatedAt: string | null;
  readonly pendingPatch: UserPreferencesPatch | null;
}

export interface PreferencesStorageAdapter {
  readonly readLocal: () =>
    | Promise<PreferencesLocalSnapshot | null>
    | PreferencesLocalSnapshot
    | null;
  readonly writeLocal: (snapshot: PreferencesLocalSnapshot) => Promise<void> | void;
  readonly applyLocal?: ((snapshot: PreferencesLocalSnapshot) => void) | undefined;
}

function mergeOptionalSection<T extends Record<string, unknown>>(
  base: T | undefined,
  incoming: T | undefined,
): T | undefined {
  if (!base) return incoming ? { ...incoming } : undefined;
  if (!incoming) return { ...base };
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(incoming)) {
    if (value !== undefined) merged[key] = value;
  }
  return merged as T;
}

/**
 * Coalesces two partial `UserPreferencesPatch` objects without dropping earlier offline edits.
 */
export function mergePreferencesPatches(
  existing: UserPreferencesPatch | null,
  incoming: UserPreferencesPatch,
): UserPreferencesPatch {
  if (!existing) return incoming;
  const tasks = mergeOptionalSection(existing.tasks, incoming.tasks);
  const daily = mergeOptionalSection(existing.daily, incoming.daily);
  const threads = mergeOptionalSection(existing.threads, incoming.threads);
  const inbox = mergeOptionalSection(existing.inbox, incoming.inbox);
  const layout = mergeOptionalSection(existing.layout, incoming.layout);
  const reader = mergeOptionalSection(existing.reader, incoming.reader);
  const sidebar = mergeOptionalSection(existing.sidebar, incoming.sidebar);
  const appearance = mergeOptionalSection(existing.appearance, incoming.appearance);
  const personalPrompts = mergeOptionalSection(existing.personalPrompts, incoming.personalPrompts);

  const displayOptions = mergeOptionalSection(
    existing.library?.displayOptions,
    incoming.library?.displayOptions,
  );
  const libraryBase = mergeOptionalSection(existing.library, incoming.library);
  const library =
    libraryBase || displayOptions
      ? {
          ...(libraryBase ?? {}),
          ...(displayOptions ? { displayOptions } : {}),
        }
      : undefined;

  return {
    ...(tasks ? { tasks } : {}),
    ...(daily ? { daily } : {}),
    ...(library ? { library } : {}),
    ...(threads ? { threads } : {}),
    ...(inbox ? { inbox } : {}),
    ...(layout ? { layout } : {}),
    ...(reader ? { reader } : {}),
    ...(sidebar ? { sidebar } : {}),
    ...(appearance ? { appearance } : {}),
    ...(personalPrompts ? { personalPrompts } : {}),
  };
}

/**
 * Returns `true` when an incoming remote `updatedAt` should supersede the local snapshot.
 * Uncommitted local `pendingPatch` edits always win until flushed to the server.
 */
export function shouldApplyRemotePreferences(
  localUpdatedAt: string | null,
  remoteUpdatedAt: string | null,
  hasPendingPatch: boolean,
): boolean {
  if (hasPendingPatch || !remoteUpdatedAt) return false;
  const remoteMs = Date.parse(remoteUpdatedAt);
  if (!Number.isFinite(remoteMs)) return false;
  if (!localUpdatedAt) return true;
  const localMs = Date.parse(localUpdatedAt);
  if (!Number.isFinite(localMs)) return true;
  return remoteMs > localMs;
}

/** Pure reconciler merging a fetched server record against local snapshot state. */
export function reconcileRemotePreferences(
  local: PreferencesLocalSnapshot,
  remote: UserPreferencesRecord,
): { readonly next: PreferencesLocalSnapshot; readonly changed: boolean } {
  if (!shouldApplyRemotePreferences(local.updatedAt, remote.updatedAt, local.pendingPatch !== null)) {
    return { next: local, changed: false };
  }
  return {
    next: {
      preferences: mergeUserPreferences(cloneDefaultUserPreferences(), remote.preferences),
      updatedAt: remote.updatedAt,
      pendingPatch: null,
    },
    changed: true,
  };
}

/** Builds a default empty local snapshot for cold starts before local hydration resolves. */
export function createDefaultPreferencesLocalSnapshot(): PreferencesLocalSnapshot {
  return {
    preferences: cloneDefaultUserPreferences(),
    updatedAt: null,
    pendingPatch: null,
  };
}

/** Applies a local user edit onto a snapshot, updating `preferences`, `pendingPatch`, and `updatedAt`. */
export function applyLocalPreferencesPatch(
  current: PreferencesLocalSnapshot,
  patch: UserPreferencesPatch,
  nowIso: string = new Date().toISOString(),
): PreferencesLocalSnapshot {
  return {
    preferences: mergeUserPreferences(current.preferences, patch),
    updatedAt: nowIso,
    pendingPatch: mergePreferencesPatches(current.pendingPatch, patch),
  };
}
