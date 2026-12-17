import {
  isCustomEntityType,
  isPlainRecord,
  type CustomEntityType,
  type DocumentId,
  type OpenEntityType,
} from "@inkade/core";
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

interface NonDocReplicaWatermarkState {
  readonly lastPushAt: number | null;
  readonly signatures: ReadonlyMap<OpenEntityType, string>;
}

const NON_DOC_WATERMARK_TYPES = [
  "task",
  "project",
  "project_milestone",
  "workflow_state",
  "entity_comment",
  "entity_link",
  "object_blob",
  "attachment_meta",
  "object_type",
  "entity_property_schema",
  "space",
  "saved_view",
  "document_template",
  "workspace_tag",
  "entity_tag",
] as const satisfies readonly OpenEntityType[];

const PENDING_DERIVED_INVALIDATION = new WeakSet<QueryClient>();
const PENDING_NON_DOC_INVALIDATION = new WeakMap<QueryClient, Set<OpenEntityType>>();
const PENDING_DOC_DELTA_IDS = new WeakMap<QueryClient, Set<DocumentId>>();
const NON_DOC_WATERMARK_STATE = new WeakMap<QueryClient, NonDocReplicaWatermarkState>();
const WAS_PENDING_OUTBOX = new WeakSet<QueryClient>();

export interface OnlineDerivedInvalidationInput {
  readonly hasBootstrap: boolean;
  readonly replicaSteady: boolean;
  readonly changedDocumentIds?: readonly DocumentId[] | undefined;
  readonly appliedDocumentIds: ReadonlySet<DocumentId>;
  readonly changedNonDocEntityTypes?: ReadonlySet<OpenEntityType> | undefined;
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

function extractCustomEntityTypes(
  objectTypeEntities: readonly StoredSyncEntity[],
  previousSignatures: ReadonlyMap<OpenEntityType, string> | undefined,
): CustomEntityType[] {
  const discovered = new Set<CustomEntityType>();
  for (const entity of objectTypeEntities) {
    if (isCustomEntityType(entity.entityId)) discovered.add(entity.entityId);
    if (isPlainRecord(entity.data) && typeof entity.data.typeId === "string" && isCustomEntityType(entity.data.typeId)) {
      discovered.add(entity.data.typeId);
    }
  }
  if (previousSignatures) {
    for (const key of previousSignatures.keys()) {
      if (isCustomEntityType(key)) discovered.add(key);
    }
  }
  return [...discovered];
}

/**
 * Compares settled (`syncSeq > 0`) non-document V3 replica entities against the last online
 * hydration watermark so pure non-doc Sync push/pull deltas refresh caches without false loops.
 */
export async function collectChangedNonDocEntityTypes(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore,
  meta: ReplicaSyncMeta | null,
  isOffline: boolean,
  hasPendingOutbox: boolean,
): Promise<ReadonlySet<OpenEntityType>> {
  const changed = new Set<OpenEntityType>();
  if (isOffline) return changed;
  if (hasPendingOutbox) {
    WAS_PENDING_OUTBOX.add(queryClient);
    return changed;
  }

  const prevState = NON_DOC_WATERMARK_STATE.get(queryClient);
  const perType = await Promise.all(
    NON_DOC_WATERMARK_TYPES.map(async (entityType) => [
      entityType,
      await replicaStore.listEntities(entityType),
    ] as const),
  );
  const nextMap = new Map<OpenEntityType, string>(
    perType.map(([entityType, rows]) => [entityType, buildSyncedEntitySignature(rows)] as const),
  );
  const objectTypeEntry = perType.find(([entityType]) => entityType === "object_type");
  const customTypes = extractCustomEntityTypes(objectTypeEntry?.[1] ?? [], prevState?.signatures);
  if (customTypes.length > 0) {
    const customPairs = await Promise.all(
      customTypes.map(async (customType) => [
        customType,
        buildSyncedEntitySignature(await replicaStore.listEntities(customType)),
      ] as const),
    );
    for (const [customType, sig] of customPairs) {
      nextMap.set(customType, sig);
    }
  }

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

const NON_DOC_DELTA_INVALIDATORS: Readonly<Record<string, (collector: InvalidationCollector) => void>> = {
  task: (collector) => inkadeInvalidations.taskChanged(collector),
  project: (collector) => inkadeInvalidations.projectChanged(collector),
  project_milestone: (collector) => inkadeInvalidations.projectMilestonesChanged(collector),
  workflow_state: (collector) => inkadeInvalidations.workflowStateChanged(collector),
  entity_comment: (collector) => {
    inkadeInvalidations.entityCommentChanged(collector);
    inkadeInvalidations.inboxFeedChanged(collector);
  },
  entity_link: (collector) => inkadeInvalidations.entityLinkChanged(collector),
  object_blob: (collector) => inkadeInvalidations.attachmentBound(collector),
  attachment_meta: (collector) => inkadeInvalidations.attachmentBound(collector),
  object_type: (collector) => inkadeInvalidations.objectTypeChanged(collector),
  entity_property_schema: (collector) => inkadeInvalidations.propertySchemaChanged(collector),
  space: (collector) => inkadeInvalidations.spaceChanged(collector),
  saved_view: (collector) => collector.refetch(inkadeQueryKeys.savedViews()),
  document_template: (collector) => collector.refetch(inkadeQueryKeys.templatesPrefix()),
  workspace_tag: (collector) => inkadeInvalidations.tagsChanged(collector),
  entity_tag: (collector) => inkadeInvalidations.tagsChanged(collector),
};

function collectNonDocDeltaInvalidations(
  collector: InvalidationCollector,
  entityTypes: ReadonlySet<OpenEntityType>,
): void {
  for (const entityType of entityTypes) {
    if (isCustomEntityType(entityType)) {
      inkadeInvalidations.customObjectChanged(collector);
      continue;
    }
    NON_DOC_DELTA_INVALIDATORS[entityType]?.(collector);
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
  const changedNonDoc = input.changedNonDocEntityTypes;
  if (changedNonDoc && changedNonDoc.size > 0) {
    let pendingSet = PENDING_NON_DOC_INVALIDATION.get(queryClient);
    if (!pendingSet) {
      pendingSet = new Set<OpenEntityType>();
      PENDING_NON_DOC_INVALIDATION.set(queryClient, pendingSet);
    }
    for (const entityType of changedNonDoc) pendingSet.add(entityType);
  }
  if (input.hasPendingOutbox) {
    return;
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
  const sawExplicitPull = (input.changedDocumentIds?.length ?? 0) > 0;
  const canFlushDeltaRefetches =
    !input.hasPendingOutbox && (sawExplicitPull || (input.hasBootstrap && input.replicaSteady));
  if (canFlushDeltaRefetches) {
    const deferredDeltaIds = PENDING_DOC_DELTA_IDS.get(queryClient);
    if (deferredDeltaIds) {
      PENDING_DOC_DELTA_IDS.delete(queryClient);
      for (const documentId of deferredDeltaIds) deltaIds.add(documentId);
    }
    collectDocumentDeltaInvalidations(collector, deltaIds);
  } else if (deltaIds.size > 0) {
    let pendingDocIds = PENDING_DOC_DELTA_IDS.get(queryClient);
    if (!pendingDocIds) {
      pendingDocIds = new Set<DocumentId>();
      PENDING_DOC_DELTA_IDS.set(queryClient, pendingDocIds);
    }
    for (const documentId of deltaIds) pendingDocIds.add(documentId);
  }
  collectDerivedInvalidations(queryClient, collector, input);
  collector.flush(queryClient);
}
