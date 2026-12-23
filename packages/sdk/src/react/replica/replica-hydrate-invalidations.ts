import type { DocumentId, OpenEntityType } from "@inkade/core";
import { CORE_ENTITY_TYPES, isCustomEntityType } from "@inkade/core/pure";
import type { QueryClient } from "@tanstack/react-query";
import { inkadeInvalidations, type InvalidationSink } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import {
  SYNCED_ENTITY_CACHE_REGISTRY,
  type ReplicaFirstSyncedEntityType,
  type ResolvedDirtyDelta,
} from "./synced-entity-registry.ts";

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

  flush(queryClient: QueryClient, activeOnlyMode = false): void {
    for (const entry of this.entries.values()) {
      if (activeOnlyMode && entry.refetchType !== "none") {
        // In Delta mode, inactive queries were ALREADY invalidated synchronously via
        // `invalidateQueries({ queryKey, exact: true, refetchType: "none" })`. Only emit live
        // refetches when at least one active query exists under `entry.queryKey` so inactive
        // caches never receive redundant refetch-eligible invalidation calls.
        const hasActive =
          queryClient.getQueryCache().findAll({ queryKey: entry.queryKey, type: "active" }).length >
          0;
        if (!hasActive) {
          continue;
        }
      }
      void queryClient.invalidateQueries(
        {
          queryKey: entry.queryKey,
          ...(entry.refetchType === "none" ? { refetchType: "none" as const } : {}),
        },
        // Background replica hydration/deltas must never cancel an active pagination fetchNextPage/fetchPreviousPage.
        { cancelRefetch: false },
      );
    }
  }
}

const PENDING_DERIVED_INVALIDATION = new WeakSet<QueryClient>();
const PENDING_NON_DOC_INVALIDATION = new WeakMap<QueryClient, Set<OpenEntityType>>();
const PENDING_DOC_DELTA_IDS = new WeakMap<QueryClient, Set<DocumentId>>();
const WAS_PENDING_OUTBOX = new WeakSet<QueryClient>();

/** Returns `true` when `queryClient` has deferred online derived invalidations waiting to flush. */
export function hasPendingOnlineDerivedInvalidations(queryClient: QueryClient): boolean {
  return (
    WAS_PENDING_OUTBOX.has(queryClient) ||
    PENDING_DERIVED_INVALIDATION.has(queryClient) ||
    (PENDING_DOC_DELTA_IDS.get(queryClient)?.size ?? 0) > 0 ||
    (PENDING_NON_DOC_INVALIDATION.get(queryClient)?.size ?? 0) > 0
  );
}

export interface OnlineDerivedInvalidationInput {
  readonly hasBootstrap: boolean;
  readonly replicaSteady: boolean;
  readonly changedDocumentIds?: readonly DocumentId[] | undefined;
  readonly appliedDocumentIds: ReadonlySet<DocumentId>;
  readonly changedNonDocEntityTypes?: ReadonlySet<OpenEntityType> | undefined;
  readonly dirty?: ResolvedDirtyDelta | undefined;
  readonly hasPendingOutbox?: boolean | undefined;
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
    collector.stale(
      inkadeQueryKeys.entityComments({ targetType: CORE_ENTITY_TYPES.byKey.Document, targetId: documentId }),
    );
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
  collector.refetch(inkadeQueryKeys.relatedDocumentsPrefix());
  collector.refetch(inkadeQueryKeys.documentGraphPrefix());
  collector.refetch(inkadeQueryKeys.unlinkedMentionsPrefix());
  collector.refetch(inkadeQueryKeys.shareLinksPrefix());
  for (const documentId of documentIds) {
    inkadeInvalidations.graph(collector, documentId);
    collector.refetch(inkadeQueryKeys.outlineNodes(documentId));
    collector.refetch(inkadeQueryKeys.revisions(documentId));
    collector.refetch(inkadeQueryKeys.backlinks(documentId));
    collector.refetch(inkadeQueryKeys.artifacts(documentId));
    collector.refetch(inkadeQueryKeys.pdfAssetByDocument(documentId));
  }
}

function collectEntityTypeDerivedInvalidations(
  collector: InvalidationCollector,
  entityTypes: ReadonlySet<OpenEntityType>,
  dirty?: ResolvedDirtyDelta,
): void {
  for (const entityType of entityTypes) {
    if (isCustomEntityType(entityType)) {
      inkadeInvalidations.customObjectChanged(collector);
      continue;
    }
    const descriptor = (
      SYNCED_ENTITY_CACHE_REGISTRY as Readonly<
        Record<string, (typeof SYNCED_ENTITY_CACHE_REGISTRY)[ReplicaFirstSyncedEntityType]>
      >
    )[entityType];
    const dirtyIds = dirty?.idsByType.get(entityType) ?? new Set<string>();
    descriptor?.invalidateOnlineDerived?.(collector, dirtyIds);
  }
}

function flushDeferredDeltaQueues(
  queryClient: QueryClient,
  collector: InvalidationCollector,
  input: OnlineDerivedInvalidationInput,
): void {
  const isDeltaMode = input.dirty !== undefined;
  const canFlush = !input.hasPendingOutbox && (input.hasBootstrap || isDeltaMode);
  if (!canFlush) {
    return;
  }

  const hadPendingOutbox = WAS_PENDING_OUTBOX.has(queryClient);
  const needsDerivedFlush = PENDING_DERIVED_INVALIDATION.has(queryClient);
  const deferredDocIds = PENDING_DOC_DELTA_IDS.get(queryClient);
  const deferredNonDoc = PENDING_NON_DOC_INVALIDATION.get(queryClient);

  if (hadPendingOutbox || needsDerivedFlush) {
    WAS_PENDING_OUTBOX.delete(queryClient);
    PENDING_DERIVED_INVALIDATION.delete(queryClient);
  }
  if (deferredDocIds && deferredDocIds.size > 0) {
    PENDING_DOC_DELTA_IDS.delete(queryClient);
    collectDocumentDeltaInvalidations(collector, deferredDocIds);
    if (!deferredNonDoc?.size) {
      inkadeInvalidations.workspaceCounters(collector);
      inkadeInvalidations.searchIndex(collector);
      inkadeInvalidations.inboxFeedChanged(collector);
    }
  }
  if (deferredNonDoc && deferredNonDoc.size > 0) {
    PENDING_NON_DOC_INVALIDATION.delete(queryClient);
    collectEntityTypeDerivedInvalidations(collector, deferredNonDoc, input.dirty);
    inkadeInvalidations.workspaceCounters(collector);
    inkadeInvalidations.searchIndex(collector);
  }
  const hasPendingDocOrTask =
    (deferredDocIds?.size ?? 0) > 0 || (deferredNonDoc?.size ?? 0) > 0;
  if (needsDerivedFlush && !isDeltaMode && !hasPendingDocOrTask) {
    inkadeInvalidations.workspaceCounters(collector);
    inkadeInvalidations.searchIndex(collector);
    inkadeInvalidations.documentChanged(collector);
    inkadeInvalidations.graph(collector);
    inkadeInvalidations.taskChanged(collector);
    inkadeInvalidations.inboxFeedChanged(collector);
  } else if (needsDerivedFlush && isDeltaMode && !hasPendingDocOrTask) {
    inkadeInvalidations.workspaceCounters(collector);
    inkadeInvalidations.searchIndex(collector);
    inkadeInvalidations.taskChanged(collector);
    inkadeInvalidations.inboxFeedChanged(collector);
  }
}

function deferOnlineInvalidations(
  queryClient: QueryClient,
  deltaDocIds: ReadonlySet<DocumentId>,
  nonDocTypes: ReadonlySet<OpenEntityType>,
): void {
  WAS_PENDING_OUTBOX.add(queryClient);
  PENDING_DERIVED_INVALIDATION.add(queryClient);
  if (deltaDocIds.size > 0) {
    let pending = PENDING_DOC_DELTA_IDS.get(queryClient);
    if (!pending) {
      pending = new Set<DocumentId>();
      PENDING_DOC_DELTA_IDS.set(queryClient, pending);
    }
    for (const id of deltaDocIds) pending.add(id);
  }
  if (nonDocTypes.size > 0) {
    let pendingNonDoc = PENDING_NON_DOC_INVALIDATION.get(queryClient);
    if (!pendingNonDoc) {
      pendingNonDoc = new Set<OpenEntityType>();
      PENDING_NON_DOC_INVALIDATION.set(queryClient, pendingNonDoc);
    }
    for (const entityType of nonDocTypes) pendingNonDoc.add(entityType);
  }
}

/**
 * Invalidates derived/online-only caches from replica delta changes without scanning non-doc replica tables.
 * In Delta mode (`input.dirty !== undefined`), inactive caches were already synchronously marked stale with
 * `refetchType: "none"`, so only active derived queries trigger network refetches.
 */
export function invalidateOnlineDerivedCaches(
  queryClient: QueryClient,
  input: OnlineDerivedInvalidationInput,
): void {
  const collector = new InvalidationCollector();
  const isDeltaMode = input.dirty !== undefined;

  if (!isDeltaMode) {
    collectReplicaHydratedKeyStaleness(collector, input);
  }

  const deltaDocIds = new Set<DocumentId>(input.changedDocumentIds ?? []);
  for (const documentId of input.appliedDocumentIds) {
    deltaDocIds.add(documentId);
  }
  if (input.dirty) {
    for (const docId of input.dirty.documentIds) {
      deltaDocIds.add(docId);
    }
  }

  const nonDocTypes = new Set<OpenEntityType>(input.changedNonDocEntityTypes ?? []);
  if (input.dirty) {
    for (const entityType of input.dirty.dirtyTypes) {
      if (entityType !== CORE_ENTITY_TYPES.byKey.Document) {
        nonDocTypes.add(entityType);
      }
    }
  }

  if (input.hasPendingOutbox) {
    deferOnlineInvalidations(queryClient, deltaDocIds, nonDocTypes);
    collector.flush(queryClient, isDeltaMode);
    return;
  }

  const sawExplicitPull = (input.changedDocumentIds?.length ?? 0) > 0 || isDeltaMode;
  const canFlushDeltaRefetches = sawExplicitPull || (input.hasBootstrap && input.replicaSteady);

  if (canFlushDeltaRefetches) {
    flushDeferredDeltaQueues(queryClient, collector, input);
    if (deltaDocIds.size > 0) {
      collectDocumentDeltaInvalidations(collector, deltaDocIds);
    }
    if (nonDocTypes.size > 0) {
      collectEntityTypeDerivedInvalidations(collector, nonDocTypes, input.dirty);
      inkadeInvalidations.workspaceCounters(collector);
      inkadeInvalidations.searchIndex(collector);
    }
    if (deltaDocIds.size > 0 && nonDocTypes.size === 0) {
      inkadeInvalidations.workspaceCounters(collector);
      inkadeInvalidations.searchIndex(collector);
      inkadeInvalidations.inboxFeedChanged(collector);
    }
    if (input.dirty?.reset) {
      inkadeInvalidations.documentChanged(collector);
      inkadeInvalidations.spaceChanged(collector);
      inkadeInvalidations.taskChanged(collector);
      inkadeInvalidations.workspaceCounters(collector);
    }
  } else {
    deferOnlineInvalidations(queryClient, deltaDocIds, nonDocTypes);
  }

  collector.flush(queryClient, isDeltaMode);
}
