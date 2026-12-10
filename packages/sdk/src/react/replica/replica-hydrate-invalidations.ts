import type { DocumentId } from "@inkade/core";
import type { QueryClient } from "@tanstack/react-query";
import { inkadeInvalidations, type InvalidationSink } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";

type RefetchType = "all" | "none";

interface CollectedInvalidation {
  readonly queryKey: readonly unknown[];
  readonly refetchType: RefetchType;
}

/**
 * Collects invalidations and folds repeats of the same query key into a single entry.
 *
 * `hydrateQueryClientFromReplica` used to fan out through `inkadeInvalidations.workspaceCounters`
 * *and* `inkadeInvalidations.taskChanged` (both own `workspace-summary`) plus one copy per changed
 * document, so a single pass fired the same key several times and a cold-boot burst of three
 * passes issued 5–6 `GET /workspace/summary` in ~120 ms. Collapsing per key keeps the shared
 * invalidation contract as the single source of truth while issuing one request per key per pass.
 */
class InvalidationCollector implements InvalidationSink {
  private readonly entries = new Map<string, CollectedInvalidation>();

  invalidateQueries(filters: {
    readonly queryKey: readonly unknown[];
    readonly refetchType?: RefetchType | undefined;
  }): Promise<void> {
    const id = JSON.stringify(filters.queryKey);
    const next: CollectedInvalidation = {
      queryKey: filters.queryKey,
      refetchType: filters.refetchType ?? "all",
    };
    const previous = this.entries.get(id);
    // A mounted-query refetch outranks a stale-only mark for the same key.
    if (!previous || (previous.refetchType === "none" && next.refetchType === "all")) {
      this.entries.set(id, next);
    }
    return Promise.resolve();
  }

  /** Marks a key stale without refetching it: the replica already hydrated its data. */
  stale(queryKey: readonly unknown[]): void {
    void this.invalidateQueries({ queryKey, refetchType: "none" });
  }

  /** Marks a key stale *and* refetches it on the next tick. */
  refetch(queryKey: readonly unknown[]): void {
    void this.invalidateQueries({ queryKey });
  }

  flush(queryClient: QueryClient): void {
    for (const entry of this.entries.values()) {
      // `refetchType: "all"` is the TanStack default for mounted queries; omitting it keeps the
      // long-standing invalidation filter shape callers and tests already assert on.
      void queryClient.invalidateQueries({
        queryKey: entry.queryKey,
        ...(entry.refetchType === "none" ? { refetchType: "none" as const } : {}),
      });
    }
  }
}

/**
 * Remembers whether a pass that could not fire derived invalidations yet (bootstrap still in a
 * `hot`/`full` phase) saw a real delta, so the first steady-state pass fires them exactly once.
 */
const PENDING_DERIVED_INVALIDATION = new WeakSet<QueryClient>();

export interface OnlineDerivedInvalidationInput {
  readonly hasBootstrap: boolean;
  /** Bootstrap reached its final phase; intermediate passes must not churn derived caches. */
  readonly replicaSteady: boolean;
  /** Documents the just-finished pull explicitly reported as changed. */
  readonly changedDocumentIds?: readonly DocumentId[] | undefined;
  /** Documents whose cached copy actually differed from the replica during this pass. */
  readonly appliedDocumentIds: ReadonlySet<DocumentId>;
}

function collectReplicaHydratedKeyStaleness(
  collector: InvalidationCollector,
  input: OnlineDerivedInvalidationInput,
): void {
  const hasChangedDocuments = (input.changedDocumentIds?.length ?? 0) > 0;
  if (!hasChangedDocuments) collector.stale(inkadeQueryKeys.documentsPrefix());
  collector.stale(inkadeQueryKeys.spacesPrefix());
  collector.stale(inkadeQueryKeys.savedViews());
  collector.stale(inkadeQueryKeys.templatesPrefix());
  collector.stale(inkadeQueryKeys.dailyPrefix());
  for (const documentId of input.changedDocumentIds ?? []) {
    collector.stale(inkadeQueryKeys.document(documentId));
    collector.stale(inkadeQueryKeys.outlineNodes(documentId));
    collector.stale(inkadeQueryKeys.highlights(documentId));
  }
}

function collectDocumentDeltaInvalidations(
  collector: InvalidationCollector,
  documentIds: ReadonlySet<DocumentId>,
): void {
  if (documentIds.size === 0) return;
  collector.refetch(inkadeQueryKeys.documentsPrefix());
  // Task lists and saved-view results rank documents, so a document delta invalidates them.
  // `inkadeInvalidations.taskChanged` is intentionally not used here: it also owns
  // `workspace-summary`, which only the steady-state derived pass may refetch (once per pass).
  collector.refetch(inkadeQueryKeys.tasksPrefix());
  collector.refetch(inkadeQueryKeys.viewQueryPrefix());
  for (const documentId of documentIds) {
    inkadeInvalidations.graph(collector, documentId);
    collector.refetch(inkadeQueryKeys.revisions(documentId));
    collector.refetch(inkadeQueryKeys.backlinks(documentId));
  }
}

function collectDerivedInvalidations(
  queryClient: QueryClient,
  collector: InvalidationCollector,
  input: OnlineDerivedInvalidationInput,
): void {
  const sawExplicitPull = (input.changedDocumentIds?.length ?? 0) > 0;
  if (sawExplicitPull || input.appliedDocumentIds.size > 0) {
    PENDING_DERIVED_INVALIDATION.add(queryClient);
  }
  // An explicit pull delta is authoritative server news and may always converge the counters.
  // Bootstrap-phase churn without one stays quiet until the final phase, because firing them on
  // every intermediate `hot`/`full` pass is exactly the cold-boot refetch burst.
  if (!sawExplicitPull && (!input.hasBootstrap || !input.replicaSteady)) return;
  if (!PENDING_DERIVED_INVALIDATION.has(queryClient)) return;
  PENDING_DERIVED_INVALIDATION.delete(queryClient);
  inkadeInvalidations.workspaceCounters(collector);
  inkadeInvalidations.searchIndex(collector);
  inkadeInvalidations.graph(collector);
  inkadeInvalidations.taskChanged(collector);
}

/**
 * Marks every replica-hydrated cache entry stale and refetches only what a real delta requires.
 *
 * `documents`, `backlinks`, `revisions` and `workspace-summary` are refetched only when the
 * replica carried a document change the QueryCache does not already hold — a local title save
 * that already wrote `setQueryData` for the same version and then poked the sync engine no longer
 * triggers a second refetch round.
 */
export function invalidateOnlineDerivedCaches(
  queryClient: QueryClient,
  input: OnlineDerivedInvalidationInput,
): void {
  const collector = new InvalidationCollector();
  collectReplicaHydratedKeyStaleness(collector, input);
  const deltaIds = new Set<DocumentId>(input.changedDocumentIds ?? []);
  for (const documentId of input.appliedDocumentIds) deltaIds.add(documentId);
  collectDocumentDeltaInvalidations(collector, deltaIds);
  collectDerivedInvalidations(queryClient, collector, input);
  collector.flush(queryClient);
}
