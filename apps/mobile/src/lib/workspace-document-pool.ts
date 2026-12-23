import type { DocumentSummary } from "@inkade/core";
import { readReplicaDocuments } from "@inkade/client-runtime";

/**
 * Merges already-loaded `useInfiniteInkadeDocuments` pages with the local sync replica's
 * documents into one `id`-deduplicated workspace pool.
 *
 * `useInfiniteInkadeDocuments` only exposes fetched pages (`DEFAULT_INFINITE_DOCUMENTS_PAGE_SIZE`
 * = 50), so treating that list as "the whole workspace" silently hid documents #51+ from
 * `[[wikilink]]` resolution, Daily calendar dots, tag/link pickers, and Resurfacing. The replica
 * holds every pulled document, so merging it restores the complete pool. Loaded query pages win
 * on conflicts because they reflect the freshest live edits.
 */
export function mergeWorkspaceDocumentPool<T extends { readonly id: string }>(
  pagedDocs: readonly T[],
  replicaDocs: readonly T[],
): readonly T[] {
  if (replicaDocs.length === 0) return pagedDocs;

  const seen = new Set<string>();
  const merged: T[] = [];
  for (const doc of pagedDocs) {
    if (seen.has(doc.id)) continue;
    seen.add(doc.id);
    merged.push(doc);
  }
  for (const doc of replicaDocs) {
    if (seen.has(doc.id)) continue;
    seen.add(doc.id);
    merged.push(doc);
  }
  return merged;
}

/**
 * Reads every non-trashed document summary from the local SQLite sync replica, which is the
 * only complete (offline-capable) source of workspace documents on device.
 */
export async function readReplicaWorkspaceDocuments(): Promise<readonly DocumentSummary[]> {
  // Loaded lazily so this module stays importable from unit tests without pulling the
  // React Native / Expo module graph that `api/client.ts` depends on.
  const { getActiveMobileSyncStores } = await import("../api/client.ts");
  const stores = await getActiveMobileSyncStores();
  return readReplicaDocuments(stores.replicaStore);
}
