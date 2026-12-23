export interface ReplicaContentFreshness {
  /** Offline hydration is the only data source, so it always wins. */
  readonly isOffline: boolean;
  /** The just-finished pull explicitly reported this document as changed. */
  readonly pulledNow: boolean;
  /** Server-fetched entity currently held by QueryCache, when any. */
  readonly cachedDocument: { readonly version: number } | undefined;
  readonly replicaVersion: number;
  /** The replica row set itself came from a server pull (`syncSeq > 0`), not an optimistic write. */
  readonly replicaServerAuthoritative: boolean;
  /** The replica has completed at least one server pull (`bootstrapPhase` hot/full or complete). */
  readonly replicaBootstrapped: boolean;
  readonly cachedNodeCount: number;
  readonly replicaNodeCount: number;
  /** Newest `updatedAt` in each node set, so an in-place edit is detectable at an equal version. */
  readonly cachedLatestNodeUpdate: string;
  readonly replicaLatestNodeUpdate: string;
}

/**
 * Decides whether the replica copy of a document's outline may replace the QueryCache copy.
 *
 * `version` alone cannot answer this: a remote outline edit (node deleted, node text rewritten)
 * leaves the document version equal to the one a tab already cached, so a `nodes.length > cached`
 * tie-break kept phantom deleted nodes and stale text alive until a hard reload. The node set is
 * instead compared through the replica's own provenance:
 *
 * - a strictly newer document version always wins;
 * - an equal version wins when the node rows were pulled from the server, because that set *is*
 *   the server tree for that version (smaller after a remote delete, different after an in-place
 *   edit) — or when the pull that just ran reported the document as changed;
 * - an equal version still grows a purely optimistic replica set monotonically, so a locally
 *   queued write that is not pushed yet is never rolled back by an un-pulled snapshot.
 */
export function shouldAcceptReplicaContent(freshness: ReplicaContentFreshness): boolean {
  if (freshness.isOffline || freshness.pulledNow) return true;
  const cached = freshness.cachedDocument;
  if (!cached) return true;
  if (freshness.replicaVersion > cached.version) return true;
  if (freshness.replicaVersion < cached.version) return false;
  if (freshness.replicaServerAuthoritative || freshness.replicaBootstrapped) return true;
  if (freshness.replicaLatestNodeUpdate > freshness.cachedLatestNodeUpdate) return true;
  return freshness.replicaNodeCount > freshness.cachedNodeCount;
}

/**
 * Monotonic entity guard shared by document detail, document lists, inbox feed, and tasks.
 *
 * Unlike outline node-sets (which may shrink at an equal version), single-entity caches must
 * never be rolled back to a strictly lower version even when `pulledNow` or `isOffline` is true
 * unless `forceReplace` explicitly authorizes rollback. Equal versions delegate to
 * `shouldAcceptReplicaContent`.
 */
export function shouldAcceptMonotonicEntity(
  freshness: ReplicaContentFreshness & { readonly forceReplace?: boolean | undefined },
): boolean {
  if (freshness.forceReplace) return true;
  const cached = freshness.cachedDocument;
  if (cached && freshness.replicaVersion < cached.version) return false;
  return shouldAcceptReplicaContent(freshness);
}
