import type { DocumentId } from "@inkade/core";
import type { QueryClient } from "@tanstack/react-query";
import { inkadeInvalidations, type InvalidationSink } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";

type RefetchType = "all" | "none";

interface CollectedInvalidation {
  readonly queryKey: readonly unknown[];
  readonly refetchType: RefetchType;
}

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
    if (!previous || (previous.refetchType === "none" && next.refetchType === "all")) {
      this.entries.set(id, next);
    }
    return Promise.resolve();
  }

  stale(queryKey: readonly unknown[]): void {
    void this.invalidateQueries({ queryKey, refetchType: "none" });
  }

  refetch(queryKey: readonly unknown[]): void {
    void this.invalidateQueries({ queryKey });
  }

  flush(queryClient: QueryClient): void {
    for (const entry of this.entries.values()) {
      void queryClient.invalidateQueries({
        queryKey: entry.queryKey,
        ...(entry.refetchType === "none" ? { refetchType: "none" as const } : {}),
      });
    }
  }
}

const PENDING_DERIVED_INVALIDATION = new WeakSet<QueryClient>();

export interface OnlineDerivedInvalidationInput {
  readonly hasBootstrap: boolean;
  readonly replicaSteady: boolean;
  readonly changedDocumentIds?: readonly DocumentId[] | undefined;
  readonly appliedDocumentIds: ReadonlySet<DocumentId>;
}

function collectReplicaHydratedKeyStaleness(
  collector: InvalidationCollector,
  input: OnlineDerivedInvalidationInput,
): void {
  const hasChangedDocuments = (input.changedDocumentIds?.length ?? 0) > 0;
  if (!hasChangedDocuments) collector.stale(inkadeQueryKeys.documentsPrefix());
  collector.stale(inkadeQueryKeys.spacesPrefix());
  collector.stale(inkadeQueryKeys.projectsPrefix());
  collector.stale(inkadeQueryKeys.workflowStatesPrefix());
  collector.stale(inkadeQueryKeys.propertySchemasPrefix());
  collector.stale(inkadeQueryKeys.savedViews());
  collector.stale(inkadeQueryKeys.templatesPrefix());
  collector.stale(inkadeQueryKeys.dailyPrefix());
  for (const documentId of input.changedDocumentIds ?? []) {
    collector.stale(inkadeQueryKeys.document(documentId));
    collector.stale(inkadeQueryKeys.outlineNodes(documentId));
    collector.stale(inkadeQueryKeys.entityComments({ targetType: "document", targetId: documentId }));
    collector.stale(inkadeQueryKeys.entityCommentThreadsPrefix("document", documentId));
  }
}

function collectDocumentDeltaInvalidations(
  collector: InvalidationCollector,
  documentIds: ReadonlySet<DocumentId>,
): void {
  if (documentIds.size === 0) return;
  collector.refetch(inkadeQueryKeys.documentsPrefix());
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
  if (!sawExplicitPull && (!input.hasBootstrap || !input.replicaSteady)) return;
  if (!PENDING_DERIVED_INVALIDATION.has(queryClient)) return;
  PENDING_DERIVED_INVALIDATION.delete(queryClient);
  inkadeInvalidations.workspaceCounters(collector);
  inkadeInvalidations.searchIndex(collector);
  inkadeInvalidations.graph(collector);
  inkadeInvalidations.taskChanged(collector);
}

/** Marks replica-hydrated caches stale and refetches derived queries on real pull deltas. */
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
