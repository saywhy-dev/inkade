import { normalizeTagKey, type DocumentId, type DocumentRecord } from "@inkade/core";
import type { SyncEngine } from "@inkade/sync-engine";
import type { QueryClient } from "@tanstack/react-query";
import { sessionConnectivityStore } from "../../lib/session-connectivity-store.ts";

interface LastMetaMutation {
  readonly mutationId: string;
  readonly baseVersion: number | undefined;
}

const lastMetaMutationByClient = new WeakMap<QueryClient, Map<DocumentId, LastMetaMutation>>();

/**
 * Returns the previous local-first metadata `mutationId` when the cache has not yet advanced
 * past that write's `baseVersion`, so rapid sequential meta patches chain `expectedVersion`
 * instead of triggering a self-inflicted `metadata_version_conflict`.
 */
export function getFollowUpMetaMutationId(
  queryClient: QueryClient,
  docId: DocumentId,
  expectedVersion: number | undefined,
): string | undefined {
  const prev = lastMetaMutationByClient.get(queryClient)?.get(docId);
  if (!prev) return undefined;
  if (
    expectedVersion !== undefined &&
    prev.baseVersion !== undefined &&
    expectedVersion > prev.baseVersion
  ) {
    return undefined;
  }
  return prev.mutationId;
}

export function recordFollowUpMetaMutation(
  queryClient: QueryClient,
  docId: DocumentId,
  baseVersion: number | undefined,
  result: { readonly document: DocumentRecord | null; readonly mutationId?: string | null | undefined },
): void {
  if (result.mutationId) {
    let map = lastMetaMutationByClient.get(queryClient);
    if (!map) {
      map = new Map<DocumentId, LastMetaMutation>();
      lastMetaMutationByClient.set(queryClient, map);
    }
    const effectiveBaseVersion =
      typeof result.document?.version === "number" &&
      (baseVersion === undefined || result.document.version > baseVersion)
        ? result.document.version
        : baseVersion;
    map.set(docId, { mutationId: result.mutationId, baseVersion: effectiveBaseVersion });
    return;
  }
  if (result.document) {
    lastMetaMutationByClient.get(queryClient)?.delete(docId);
  }
}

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
