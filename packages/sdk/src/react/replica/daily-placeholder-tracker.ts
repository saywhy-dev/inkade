import type { QueryClient } from "@tanstack/react-query";
import type { DocumentId } from "@inkade/core";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import type { DailyOutlineResponse } from "../../client.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { readReplicaDailyOutline } from "./replica-readers.ts";

const trackedDailyPlaceholders = new WeakMap<QueryClient, Map<DocumentId, string>>();

/** Records an optimistic offline daily placeholder document ID so cache hydration evicts it cleanly. */
export function registerDailyPlaceholder(
  queryClient: QueryClient,
  placeholderId: DocumentId,
  date: string,
): void {
  let map = trackedDailyPlaceholders.get(queryClient);
  if (!map) {
    map = new Map<DocumentId, string>();
    trackedDailyPlaceholders.set(queryClient, map);
  }
  map.set(placeholderId, date);
}

/** Evicts or aliases tracked offline daily placeholder cache entries once removed or promoted in replica. */
export async function reconcileTrackedDailyPlaceholders(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore,
  setDataOpts?: { readonly updatedAt: number },
): Promise<void> {
  const map = trackedDailyPlaceholders.get(queryClient);
  if (!map || map.size === 0) return;

  for (const [placeholderId, date] of [...map.entries()]) {
    const existing = await replicaStore.getEntity("document", placeholderId);
    if (existing && existing.syncSeq === 0) continue;

    map.delete(placeholderId);
    if (existing !== null) continue;

    queryClient.removeQueries({ queryKey: inkadeQueryKeys.document(placeholderId), exact: true });
    queryClient.removeQueries({ queryKey: inkadeQueryKeys.outlineNodes(placeholderId), exact: true });

    const dailyKey = inkadeQueryKeys.dailyOutline(date);
    const cachedDaily = queryClient.getQueryData<DailyOutlineResponse>(dailyKey);
    const canonicalDaily = await readReplicaDailyOutline(replicaStore, date);
    if (canonicalDaily) {
      if (!cachedDaily || cachedDaily.document.id === placeholderId) {
        queryClient.setQueryData(
          dailyKey,
          { document: canonicalDaily.document, nodes: canonicalDaily.nodes, created: true },
          setDataOpts,
        );
        queryClient.setQueryData(
          inkadeQueryKeys.document(canonicalDaily.document.id),
          canonicalDaily.document,
          setDataOpts,
        );
        queryClient.setQueryData(
          inkadeQueryKeys.outlineNodes(canonicalDaily.document.id),
          canonicalDaily.nodes,
          setDataOpts,
        );
      }
      continue;
    }

    if (cachedDaily?.document.id === placeholderId) {
      queryClient.removeQueries({ queryKey: dailyKey, exact: true });
    }
  }
}
