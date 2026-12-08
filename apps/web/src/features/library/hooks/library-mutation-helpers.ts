import { normalizeTagKey } from "@inkade/core";
import { isOfflineOrNetworkFailure } from "@inkade/sdk/react";
import type { SyncEngine } from "@inkade/sync-engine";

export function isLibrarySyncOffline(engine: SyncEngine | null | undefined): boolean {
  return (
    Boolean(engine && engine.getState().online === false) ||
    (typeof navigator !== "undefined" && navigator.onLine === false)
  );
}

/** Runs online SDK write when connected and falls back to local-first SyncEngine mutations when offline. */
export async function runLibraryWriteWithLocalFallback<T>({
  engine,
  runOnline,
  runLocalFirst,
}: {
  readonly engine: SyncEngine | null | undefined;
  readonly runOnline: () => Promise<T>;
  readonly runLocalFirst: () => Promise<T>;
}): Promise<T> {
  if (engine && isLibrarySyncOffline(engine)) {
    return runLocalFirst();
  }
  try {
    return await runOnline();
  } catch (err) {
    if (engine && isOfflineOrNetworkFailure(err, engine)) {
      return runLocalFirst();
    }
    throw err;
  }
}

export function buildLibraryPropertiesPatch(
  prevProps: Readonly<Record<string, unknown>> | null | undefined,
  nextProps: Readonly<Record<string, unknown>> | null,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(prevProps ?? {})) {
    if (!nextProps || !(key in nextProps) || nextProps[key] === null || nextProps[key] === undefined) {
      patch[key] = null;
    }
  }
  if (nextProps) {
    for (const [key, value] of Object.entries(nextProps)) {
      patch[key] = value;
    }
  }
  return patch;
}

export function buildLibraryTagsDiffPatch(
  prevTags: readonly string[],
  nextTags: readonly string[],
): { readonly addTags?: readonly string[] | undefined; readonly removeTags?: readonly string[] | undefined } {
  const prevKeys = new Set(prevTags.map(normalizeTagKey));
  const nextKeys = new Set(nextTags.map(normalizeTagKey));
  const addTags = nextTags.filter((tag) => !prevKeys.has(normalizeTagKey(tag)));
  const removeTags = prevTags.filter((tag) => !nextKeys.has(normalizeTagKey(tag)));
  return {
    ...(addTags.length > 0 ? { addTags } : {}),
    ...(removeTags.length > 0 ? { removeTags } : {}),
  };
}
