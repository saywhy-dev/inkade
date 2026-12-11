import type { DocumentId, SyncEntityType } from "@inkade/core";
import type { LocalReplicaStore, ReplicaSyncMeta, StoredSyncEntity } from "@inkade/sync-engine";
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

interface NonDocReplicaWatermarkState {
  readonly lastPushAt: number | null;
  readonly signatures: ReadonlyMap<SyncEntityType, string>;
}

const NON_DOC_WATERMARK_TYPES = [
  "task",
  "project",
  "workflow_state",
  "entity_comment",
  "entity_link",
  "entity_attachment",
  "attachment_meta",
  "entity_property_schema",
  "space",
  "saved_view",
  "document_template",
] as const satisfies readonly SyncEntityType[];

const PENDING_DERIVED_INVALIDATION = new WeakSet<QueryClient>();
const PENDING_NON_DOC_INVALIDATION = new WeakMap<QueryClient, Set<SyncEntityType>>();
const NON_DOC_WATERMARK_STATE = new WeakMap<QueryClient, NonDocReplicaWatermarkState>();
const WAS_PENDING_OUTBOX = new WeakSet<QueryClient>();

export interface OnlineDerivedInvalidationInput {
  readonly hasBootstrap: boolean;
  readonly replicaSteady: boolean;
  readonly changedDocumentIds?: readonly DocumentId[] | undefined;
  readonly appliedDocumentIds: ReadonlySet<DocumentId>;
  readonly changedNonDocEntityTypes?: ReadonlySet<SyncEntityType> | undefined;
  readonly hasPendingOutbox?: boolean | undefined;
}

function buildSyncedEntitySignature(entities: readonly StoredSyncEntity[]): string {
  const parts: string[] = [];
  for (const entity of entities) {
    if (entity.syncSeq <= 0) continue;
    parts.push(`${entity.entityId}:${entity.syncSeq}:${entity.version ?? ""}:${entity.updatedAt}`);
  }
  parts.sort();
  return parts.join("|");
}

/**
 * Compares settled (`syncSeq > 0`) non-document V2 replica entities against the last online
 * hydration watermark so pure non-doc Sync push/pull deltas refresh caches without false loops.
 */
export async function collectChangedNonDocEntityTypes(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore,
  meta: ReplicaSyncMeta | null,
  isOffline: boolean,
  hasPendingOutbox: boolean,
): Promise<ReadonlySet<SyncEntityType>> {
  const changed = new Set<SyncEntityType>();
  if (isOffline) return changed;
  if (hasPendingOutbox) {
    WAS_PENDING_OUTBOX.add(queryClient);
    return changed;
  }

  const perType = await Promise.all(
    NON_DOC_WATERMARK_TYPES.map(async (entityType) => [
      entityType,
      buildSyncedEntitySignature(await replicaStore.listEntities(entityType)),
    ] as const),
  );
  const nextMap = new Map<SyncEntityType, string>(perType);
  const prevState = NON_DOC_WATERMARK_STATE.get(queryClient);

  for (const [entityType, nextSig] of nextMap) {
    const prevSig = prevState?.signatures.get(entityType) ?? "";
    if (!prevState ? nextSig.length > 0 : nextSig !== prevSig) {
      changed.add(entityType);
    }
  }

  NON_DOC_WATERMARK_STATE.set(queryClient, {
    lastPushAt: meta?.lastPushAt ?? null,
    signatures: nextMap,
  });
  WAS_PENDING_OUTBOX.delete(queryClient);
  return changed;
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

function collectNonDocDeltaInvalidations(
  collector: InvalidationCollector,
  entityTypes: ReadonlySet<SyncEntityType>,
): void {
  for (const entityType of entityTypes) {
    if (entityType === "task") inkadeInvalidations.taskChanged(collector);
    else if (entityType === "project") inkadeInvalidations.projectChanged(collector);
    else if (entityType === "workflow_state") inkadeInvalidations.workflowStateChanged(collector);
    else if (entityType === "entity_comment") {
      inkadeInvalidations.entityCommentChanged(collector);
      inkadeInvalidations.inboxFeedChanged(collector);
    }
    else if (entityType === "entity_link") inkadeInvalidations.entityLinkChanged(collector);
    else if (entityType === "entity_attachment" || entityType === "attachment_meta") {
      inkadeInvalidations.attachmentBound(collector);
    } else if (entityType === "entity_property_schema") {
      inkadeInvalidations.propertySchemaChanged(collector);
    } else if (entityType === "space") inkadeInvalidations.spaceChanged(collector);
    else if (entityType === "saved_view") collector.refetch(inkadeQueryKeys.savedViews());
    else if (entityType === "document_template") {
      collector.refetch(inkadeQueryKeys.templatesPrefix());
    }
  }
}

function collectDerivedInvalidations(
  queryClient: QueryClient,
  collector: InvalidationCollector,
  input: OnlineDerivedInvalidationInput,
): void {
  if (input.hasPendingOutbox) return;
  const sawExplicitPull = (input.changedDocumentIds?.length ?? 0) > 0;
  if (sawExplicitPull || input.appliedDocumentIds.size > 0) {
    PENDING_DERIVED_INVALIDATION.add(queryClient);
  }
  const changedNonDoc = input.changedNonDocEntityTypes;
  if (changedNonDoc && changedNonDoc.size > 0) {
    let pendingSet = PENDING_NON_DOC_INVALIDATION.get(queryClient);
    if (!pendingSet) {
      pendingSet = new Set<SyncEntityType>();
      PENDING_NON_DOC_INVALIDATION.set(queryClient, pendingSet);
    }
    for (const entityType of changedNonDoc) pendingSet.add(entityType);
  }
  if (!sawExplicitPull && (!input.hasBootstrap || !input.replicaSteady)) return;

  const hasDocPending = PENDING_DERIVED_INVALIDATION.has(queryClient);
  const pendingNonDoc = PENDING_NON_DOC_INVALIDATION.get(queryClient);
  if (!hasDocPending && (!pendingNonDoc || pendingNonDoc.size === 0)) return;

  if (hasDocPending) {
    PENDING_DERIVED_INVALIDATION.delete(queryClient);
    inkadeInvalidations.workspaceCounters(collector);
    inkadeInvalidations.searchIndex(collector);
    inkadeInvalidations.graph(collector);
    inkadeInvalidations.taskChanged(collector);
    inkadeInvalidations.inboxFeedChanged(collector);
  }
  if (pendingNonDoc && pendingNonDoc.size > 0) {
    PENDING_NON_DOC_INVALIDATION.delete(queryClient);
    collectNonDocDeltaInvalidations(collector, pendingNonDoc);
    inkadeInvalidations.workspaceCounters(collector);
    inkadeInvalidations.searchIndex(collector);
  }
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
