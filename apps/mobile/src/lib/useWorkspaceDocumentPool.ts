import type { DocumentSummary } from "@inkade/core";
import { useSyncEngineState } from "@inkade/client-runtime";
import { useEffect, useMemo, useState } from "react";
import {
  mergeWorkspaceDocumentPool,
  readReplicaWorkspaceDocuments,
} from "./workspace-document-pool.ts";

export interface UseWorkspaceDocumentPoolOptions {
  readonly enabled?: boolean | undefined;
}

/**
 * Builds the full workspace document pool for a screen: fetched document pages merged with the
 * local sync replica, deduplicated by `id`, refreshed on every sync sequence bump.
 *
 * The replica read is local-only, so the pool stays complete while offline (the paged query is
 * capped at the first page) and always includes documents older than the 50 most recently
 * updated ones.
 */
export function useWorkspaceDocumentPool(
  pagedDocs: readonly DocumentSummary[],
  options: UseWorkspaceDocumentPoolOptions = {},
): readonly DocumentSummary[] {
  const enabled = options.enabled ?? true;
  const syncState = useSyncEngineState();
  const syncSeq = syncState?.lastSeq ?? 0;
  const [replicaDocs, setReplicaDocs] = useState<readonly DocumentSummary[]>([]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void readReplicaWorkspaceDocuments()
      .then((docs) => {
        if (!cancelled) setReplicaDocs(docs);
      })
      .catch(() => {
        // intentional-fallback: an unbootstrapped replica (fresh install / storage unavailable)
        // is not an error — the already-fetched query pages remain a usable pool and the next
        // sync sequence bump retries the replica read.
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, syncSeq]);

  return useMemo(
    () => mergeWorkspaceDocumentPool(pagedDocs, replicaDocs),
    [pagedDocs, replicaDocs],
  );
}
