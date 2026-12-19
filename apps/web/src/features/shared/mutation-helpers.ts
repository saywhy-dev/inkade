import { normalizeTagKey } from "@inkade/core";
import type { SyncEngine } from "@inkade/sync-engine";
import { sessionConnectivityStore } from "../../lib/session-connectivity-store.ts";

export function isSyncOfflineNow(engine: SyncEngine | null | undefined): boolean {
  return (
    Boolean(engine && engine.getState().online === false) ||
    !sessionConnectivityStore.getState().navigatorOnline
  );
}

export function buildPropertiesPatch(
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

export function buildTagsDiffPatch(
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
