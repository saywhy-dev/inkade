import {
  CORE_ENTITY_TYPES,
  isPlainRecord,
  SYNC_OP_NAMES,
} from "@inkade/core/pure";
import type {
  AttachmentId,
  DocumentArtifactId,
  DocumentAssetId,
  DocumentId,
  DocumentKind,
  EntityCommentId,
  OpenEntityType,
  ProjectId,
  SpaceId,
  SyncMutationOp,
  TaskId,
} from "@inkade/core";
import { isCustomEntityType } from "@inkade/core/contracts";
import type {
  ClientAliasMapping,
  EntityDeleteRef,
  LocalOutboxStore,
  LocalReplicaStore,
  OutboxMutationRecord,
  StoredSyncEntity,
  SyncConflictDetail,
  SyncEngineState,
  SyncLocalProjectionEvent,
} from "@inkade/sync-engine";
import { inkadeInvalidations, type InvalidationSink } from "../query-invalidations.ts";
import { inkadeQueryKeys, queryCollectionKey } from "../query-keys.ts";

export interface ReplicaConflictRecord {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly mutationId?: string | undefined;
  readonly reason: string;
  readonly detectedAt: string;
  readonly detail?: SyncConflictDetail | undefined;
}

export interface ReplicaChangeItem {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly spaceId?: SpaceId | null | undefined;
  readonly scopeRootType?: OpenEntityType | null | undefined;
  readonly scopeRootId?: string | null | undefined;
  readonly data?: unknown;
}

export interface ReplicaChangeDelta {
  readonly upserts?: readonly (StoredSyncEntity | ReplicaChangeItem)[] | undefined;
  readonly deletes?: readonly (EntityDeleteRef | ReplicaChangeItem)[] | undefined;
  readonly reset?: boolean | undefined;
  readonly reason?: string | undefined;
}

export interface ReplicaInvalidationEvent {
  readonly reason: string;
  readonly entityTypes: readonly OpenEntityType[];
  readonly queryKeys: readonly (readonly unknown[])[];
  readonly timestamp: string;
}

export interface ObjectReplicaSnapshot {
  readonly canonicalRedirects: Readonly<Record<string, string>>;
  readonly conflictCount: number;
  readonly conflicts: readonly ReplicaConflictRecord[];
  readonly syncState: SyncEngineState | null;
  readonly lastInvalidatedAt: string | null;
}

export interface ObjectReplicaControllerOptions {
  readonly replicaStore?: LocalReplicaStore | undefined;
  readonly outboxStore?: LocalOutboxStore | undefined;
  readonly invalidationSink?: InvalidationSink | undefined;
  readonly now?: (() => number) | undefined;
  /**
   * When true, `handleSyncEngineState` keeps `syncState` snapshots up to date without firing
   * coarse `sync_engine_state` query invalidations (used when `<SyncEngineProvider>` already
   * owns coalesced `engine.subscribe` hydration and invalidation on the same `QueryClient`).
   */
  readonly suppressSyncEngineStateInvalidation?: boolean | undefined;
}

function compositeKey(entityType: OpenEntityType, entityId: string): string {
  return `${entityType}:${entityId}`;
}

function readStringField(record: Record<string, unknown> | null, key: string): string | undefined {
  const val = record?.[key];
  return typeof val === "string" && val.length > 0 ? val : undefined;
}

function extractMutationEntityRef(
  op: SyncMutationOp,
): { readonly entityType: OpenEntityType; readonly entityId: string } {
  switch (op.op) {
    case SYNC_OP_NAMES.byKey.ObjectUpsert:
    case SYNC_OP_NAMES.byKey.ObjectPatch:
    case SYNC_OP_NAMES.byKey.ObjectLifecycle:
      return { entityType: op.entityType, entityId: op.entityId };
    case SYNC_OP_NAMES.byKey.ProsePatch:
      return { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: op.documentId };
    case SYNC_OP_NAMES.byKey.OutlineBatch:
    case SYNC_OP_NAMES.byKey.DailyAppend:
      return { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: op.entityId };
    case SYNC_OP_NAMES.byKey.RelationMutate:
      return op.relation === CORE_ENTITY_TYPES.byKey.ObjectBlob
        ? { entityType: CORE_ENTITY_TYPES.byKey.ObjectBlob, entityId: op.entityId }
        : { entityType: op.relation, entityId: op.entityId };
  }
}

class KeyCollectorSink implements InvalidationSink {
  private readonly unique = new Map<string, readonly unknown[]>();

  invalidateQueries(filters: { readonly queryKey: readonly unknown[] }): void {
    const id = JSON.stringify(filters.queryKey);
    if (!this.unique.has(id)) {
      this.unique.set(id, filters.queryKey);
    }
  }

  addKey(queryKey: readonly unknown[]): void {
    this.invalidateQueries({ queryKey });
  }

  values(): readonly (readonly unknown[])[] {
    return [...this.unique.values()];
  }
}

function invalidateObjectBlobScope(sink: KeyCollectorSink, item: ReplicaChangeItem): void {
  const rec = isPlainRecord(item.data) ? item.data : null;
  const targetType = (readStringField(rec, "objectType") as OpenEntityType | undefined) ?? item.scopeRootType ?? undefined;
  const targetId = readStringField(rec, "objectId") ?? item.scopeRootId ?? undefined;
  const canonicalBlobId = (readStringField(rec, "blobId") ?? item.entityId) as AttachmentId;
  const targetRef = targetType && targetId ? { entityType: targetType, entityId: targetId } : undefined;
  inkadeInvalidations.attachmentBound(sink, targetRef);
  sink.addKey(inkadeQueryKeys.attachment(canonicalBlobId));
  sink.addKey(
    inkadeQueryKeys.entityAttachments({
      ...(targetType ? { entityType: targetType } : {}),
      ...(targetId ? { entityId: targetId } : {}),
      attachmentId: canonicalBlobId,
    }),
  );
}

function invalidateCustomOrObjectType(sink: KeyCollectorSink, item: ReplicaChangeItem): void {
  const rec = isPlainRecord(item.data) ? item.data : null;
  if (item.entityType === CORE_ENTITY_TYPES.byKey.ObjectType) {
    inkadeInvalidations.objectTypeChanged(sink);
    const typeId = readStringField(rec, "typeId") ?? item.entityId;
    if (isCustomEntityType(typeId)) {
      inkadeInvalidations.customObjectChanged(sink);
      sink.addKey(queryCollectionKey("custom-object", typeId));
    }
    return;
  }
  inkadeInvalidations.customObjectChanged(sink);
  sink.addKey(inkadeQueryKeys.entityTags(item.entityType, item.entityId));
  sink.addKey(queryCollectionKey("custom-object", item.entityType));
  sink.addKey(queryCollectionKey("custom-object", item.entityType, item.entityId));
}

const BUILTIN_CHANGE_INVALIDATORS: Readonly<
  Record<string, (sink: KeyCollectorSink, item: ReplicaChangeItem) => void>
> = {
  workspace: (s) => {
    inkadeInvalidations.workspacesChanged(s);
    inkadeInvalidations.workspaceCounters(s);
  },
  workspace_member: (s) => inkadeInvalidations.workspaceMembersChanged(s),
  document: (s, item) => {
    const rec = isPlainRecord(item.data) ? item.data : null;
    const kind = readStringField(rec, "kind") as DocumentKind | undefined;
    inkadeInvalidations.documentChanged(s, {
      documentId: item.entityId as DocumentId,
      ...(kind ? { kind } : {}),
    });
  },
  outline_node: (s, item) => {
    const rec = isPlainRecord(item.data) ? item.data : null;
    const docId = (readStringField(rec, "documentId") ?? item.scopeRootId) as DocumentId | undefined;
    inkadeInvalidations.outlineChanged(s, docId);
  },
  task: (s, item) => inkadeInvalidations.taskChanged(s, item.entityId as TaskId),
  task_reminder: (s, item) =>
    inkadeInvalidations.taskChanged(s, (item.scopeRootId ?? undefined) as TaskId | undefined),
  focus_session: (s, item) =>
    inkadeInvalidations.taskChanged(s, (item.scopeRootId ?? undefined) as TaskId | undefined),
  project: (s, item) => inkadeInvalidations.projectChanged(s, item.entityId as ProjectId),
  project_milestone: (s, item) =>
    inkadeInvalidations.projectChanged(s, (item.scopeRootId ?? undefined) as ProjectId | undefined),
  workflow_state: (s) => inkadeInvalidations.workflowStateChanged(s),
  space: (s, item) => inkadeInvalidations.spaceChanged(s, item.entityId as SpaceId),
  entity_tag: (s) => inkadeInvalidations.tagsChanged(s),
  workspace_tag: (s) => inkadeInvalidations.tagsChanged(s),
  entity_comment: (s, item) => {
    const rec = isPlainRecord(item.data) ? item.data : null;
    const targetType = (readStringField(rec, "targetType") as OpenEntityType | undefined) ?? item.scopeRootType ?? undefined;
    const targetId = readStringField(rec, "targetId") ?? item.scopeRootId ?? undefined;
    inkadeInvalidations.entityCommentChanged(s, {
      ...(targetType ? { targetType } : {}),
      ...(targetId ? { targetId } : {}),
      commentId: item.entityId as EntityCommentId,
    });
    inkadeInvalidations.inboxFeedChanged(s);
  },
  entity_link: (s, item) => {
    const rec = isPlainRecord(item.data) ? item.data : null;
    const docId = (readStringField(rec, "sourceId") ?? item.scopeRootId) as DocumentId | undefined;
    inkadeInvalidations.entityLinkChanged(s, docId);
  },
  object_blob: invalidateObjectBlobScope,
  attachment_meta: (s, item) => {
    const rec = isPlainRecord(item.data) ? item.data : null;
    const targetType = (readStringField(rec, "entityType") as OpenEntityType | undefined) ?? item.scopeRootType ?? undefined;
    const targetId = readStringField(rec, "entityId") ?? item.scopeRootId ?? undefined;
    inkadeInvalidations.attachmentBound(
      s,
      targetType && targetId ? { entityType: targetType, entityId: targetId } : undefined,
    );
    s.addKey(inkadeQueryKeys.attachment(item.entityId as AttachmentId));
  },
  entity_property_schema: (s) => inkadeInvalidations.propertySchemaChanged(s),
  entity_property_index: (s) => inkadeInvalidations.propertySchemaChanged(s),
  document_template: (s) => inkadeInvalidations.templateChanged(s),
  template: (s) => inkadeInvalidations.templateChanged(s),
  saved_view: (s) => inkadeInvalidations.savedViewChanged(s),
  user_preferences: (s) => inkadeInvalidations.preferencesChanged(s),
  preferences: (s) => inkadeInvalidations.preferencesChanged(s),
  context_pack: (s) => inkadeInvalidations.contextPackChanged(s),
  calendar_event: (s) => inkadeInvalidations.calendarChanged(s),
  thread_binding: (s) => inkadeInvalidations.threadBindingChanged(s),
  document_asset: (s, item) =>
    inkadeInvalidations.pdfAssetChanged(s, {
      assetId: item.entityId as DocumentAssetId,
      ...(item.scopeRootId ? { documentId: item.scopeRootId as DocumentId } : {}),
    }),
  document_artifact: (s, item) =>
    inkadeInvalidations.artifactChanged(s, {
      artifactId: item.entityId as DocumentArtifactId,
      ...(item.scopeRootId ? { documentId: item.scopeRootId as DocumentId } : {}),
    }),
  artifact: (s, item) =>
    inkadeInvalidations.artifactChanged(s, {
      artifactId: item.entityId as DocumentArtifactId,
      ...(item.scopeRootId ? { documentId: item.scopeRootId as DocumentId } : {}),
    }),
  rss_feed: (s) => inkadeInvalidations.rssFeedChanged(s),
  ingest_webhook: (s) => inkadeInvalidations.ingestWebhookChanged(s),
  briefing_job: (s) => inkadeInvalidations.briefingChanged(s),
  briefing_run: (s) => inkadeInvalidations.briefingChanged(s),
  api_token: (s) => inkadeInvalidations.tokenChanged(s),
  audit_log: (s) => inkadeInvalidations.auditChanged(s),
};

function collectBusinessResetPrefixes(collector: KeyCollectorSink): void {
  collector.addKey(inkadeQueryKeys.documentsPrefix());
  collector.addKey(inkadeQueryKeys.documentPrefix());
  collector.addKey(inkadeQueryKeys.tasksPrefix());
  collector.addKey(inkadeQueryKeys.taskPrefix());
  collector.addKey(inkadeQueryKeys.projectsPrefix());
  collector.addKey(inkadeQueryKeys.projectPrefix());
  collector.addKey(queryCollectionKey("custom-object"));
  collector.addKey(inkadeQueryKeys.entitiesQueryPrefix());
  collector.addKey(inkadeQueryKeys.viewQueryPrefix());
  inkadeInvalidations.workspaceCounters(collector);
  inkadeInvalidations.searchIndex(collector);
}

function dispatchReplicaItemInvalidation(sink: KeyCollectorSink, item: ReplicaChangeItem): void {
  if (item.entityType === CORE_ENTITY_TYPES.byKey.ObjectType || isCustomEntityType(item.entityType)) {
    invalidateCustomOrObjectType(sink, item);
    return;
  }
  const handler = BUILTIN_CHANGE_INVALIDATORS[item.entityType];
  if (handler) {
    handler(sink, item);
    return;
  }
  sink.addKey(inkadeQueryKeys.entitiesQueryPrefix());
  sink.addKey(inkadeQueryKeys.workspaceSummary());
}

export class ObjectReplicaController {
  private readonly replicaStore: LocalReplicaStore | undefined;
  private readonly outboxStore: LocalOutboxStore | undefined;
  private readonly now: () => number;
  private readonly suppressSyncEngineStateInvalidation: boolean;
  private readonly aliases = new Map<string, string>();
  private readonly conflicts = new Map<string, ReplicaConflictRecord>();
  private readonly listeners = new Set<(snapshot: ObjectReplicaSnapshot) => void>();
  private readonly invalidationListeners = new Set<(event: ReplicaInvalidationEvent) => void>();
  private invalidationSink: InvalidationSink | null;
  private syncState: SyncEngineState | null = null;
  private lastInvalidatedAt: string | null = null;
  private cachedSnapshot: ObjectReplicaSnapshot | null = null;
  private pendingBusinessReset = false;

  constructor(options: ObjectReplicaControllerOptions = {}) {
    this.replicaStore = options.replicaStore;
    this.outboxStore = options.outboxStore;
    this.invalidationSink = options.invalidationSink ?? null;
    this.now = options.now ?? (() => Date.now());
    this.suppressSyncEngineStateInvalidation = options.suppressSyncEngineStateInvalidation === true;
  }

  attachInvalidationSink(sink: InvalidationSink | null): () => void {
    this.invalidationSink = sink;
    return () => {
      if (sink !== null && this.invalidationSink === sink) {
        this.invalidationSink = null;
      }
    };
  }

  subscribe(listener: (snapshot: ObjectReplicaSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  subscribeInvalidations(listener: (event: ReplicaInvalidationEvent) => void): () => void {
    this.invalidationListeners.add(listener);
    return () => {
      this.invalidationListeners.delete(listener);
    };
  }

  getSnapshot(): ObjectReplicaSnapshot {
    if (this.cachedSnapshot === null) {
      const canonicalRedirects: Record<string, string> = {};
      for (const [k, v] of this.aliases) {
        canonicalRedirects[k] = v;
      }
      this.cachedSnapshot = {
        canonicalRedirects,
        conflictCount: this.conflicts.size,
        conflicts: [...this.conflicts.values()],
        syncState: this.syncState,
        lastInvalidatedAt: this.lastInvalidatedAt,
      };
    }
    return this.cachedSnapshot;
  }

  private emit(): void {
    this.cachedSnapshot = null;
    const snap = this.getSnapshot();
    for (const listener of [...this.listeners]) {
      listener(snap);
    }
  }

  resolveEntityId(entityType: OpenEntityType, maybeClientEntityId: string): string {
    let cursor = maybeClientEntityId;
    const seen = new Set<string>();
    while (!seen.has(cursor)) {
      seen.add(cursor);
      const next = this.aliases.get(compositeKey(entityType, cursor));
      if (!next || next === cursor) return cursor;
      cursor = next;
    }
    return cursor;
  }

  recordConflict(conflict: ReplicaConflictRecord): ReplicaInvalidationEvent {
    const resolvedId = this.resolveEntityId(conflict.entityType, conflict.entityId);
    const normalized: ReplicaConflictRecord = { ...conflict, entityId: resolvedId };
    this.conflicts.set(compositeKey(conflict.entityType, resolvedId), normalized);
    return this.handleReplicaChange({
      upserts: [{ entityType: conflict.entityType, entityId: resolvedId }],
      reason: "conflict_detected",
    });
  }

  resolveConflict(entityType: OpenEntityType, entityId: string): boolean {
    const resolvedId = this.resolveEntityId(entityType, entityId);
    const removed =
      this.conflicts.delete(compositeKey(entityType, resolvedId)) ||
      this.conflicts.delete(compositeKey(entityType, entityId));
    if (removed) this.emit();
    return removed;
  }

  listConflicts(entityType?: OpenEntityType): readonly ReplicaConflictRecord[] {
    const items = [...this.conflicts.values()];
    return entityType ? items.filter((c) => c.entityType === entityType) : items;
  }

  syncFromOutboxState(
    mutations: readonly OutboxMutationRecord[],
    aliases: readonly ClientAliasMapping[] = [],
  ): void {
    for (const alias of aliases) {
      if (alias.canonicalEntityId !== alias.clientEntityId) {
        this.aliases.set(compositeKey(alias.entityType, alias.clientEntityId), alias.canonicalEntityId);
      }
    }

    const nextConflicts = new Map<string, ReplicaConflictRecord>();
    for (const mut of mutations) {
      if (mut.status !== "conflict") continue;
      const ref = extractMutationEntityRef(mut.op);
      const resolvedId = this.resolveEntityId(ref.entityType, ref.entityId);
      nextConflicts.set(compositeKey(ref.entityType, resolvedId), {
        entityType: ref.entityType,
        entityId: resolvedId,
        mutationId: mut.mutationId,
        reason: mut.conflictDetail?.reason ?? mut.lastErrorMessage ?? "Sync conflict",
        detectedAt: mut.conflictDetail?.detectedAt ?? mut.updatedAt,
        ...(mut.conflictDetail ? { detail: mut.conflictDetail } : {}),
      });
    }

    this.conflicts.clear();
    for (const [key, conflict] of nextConflicts) this.conflicts.set(key, conflict);
    this.emit();
  }

  async refreshFromStores(): Promise<void> {
    if (!this.outboxStore) {
      this.emit();
      return;
    }
    const [mutations, aliases] = await Promise.all([
      this.outboxStore.listMutations(),
      this.outboxStore.listAliases(),
    ]);
    this.syncFromOutboxState(mutations, aliases);
  }

  handleSyncEngineState(
    nextState: SyncEngineState,
    previousState?: SyncEngineState | null,
  ): ReplicaInvalidationEvent | null {
    const prev = previousState ?? this.syncState;
    this.syncState = nextState;

    const prevOutstanding = prev !== null ? prev.pendingCount + prev.inFlightCount : 0;
    const nextOutstanding = nextState.pendingCount + nextState.inFlightCount;
    const hasOutstanding = nextOutstanding > 0;
    const seqAdvanced =
      prev !== null && nextState.bootstrapComplete && nextState.lastSeq > prev.lastSeq && !hasOutstanding;
    const becameReady = prev !== null && !prev.bootstrapComplete && nextState.bootstrapComplete;
    const outboxDrained = prev !== null && prevOutstanding > 0 && !hasOutstanding;
    const conflictChanged = prev !== null && prev.conflictCount !== nextState.conflictCount;
    const resetOccurred =
      prev !== null &&
      ((prev.phase === "bootstrapping" && nextState.phase === "idle" && nextState.bootstrapComplete) ||
        nextState.lastSeq < prev.lastSeq);

    if ((becameReady || resetOccurred) && hasOutstanding) {
      this.pendingBusinessReset = true;
    }
    const shouldBusinessReset =
      !hasOutstanding && (becameReady || resetOccurred || (outboxDrained && this.pendingBusinessReset));

    if (
      this.suppressSyncEngineStateInvalidation ||
      (!seqAdvanced && !shouldBusinessReset && !outboxDrained && !conflictChanged)
    ) {
      if (shouldBusinessReset) {
        this.pendingBusinessReset = false;
      }
      this.emit();
      return null;
    }

    const collector = new KeyCollectorSink();
    if (shouldBusinessReset) {
      this.pendingBusinessReset = false;
      collectBusinessResetPrefixes(collector);
    } else {
      inkadeInvalidations.workspaceCounters(collector);
      inkadeInvalidations.searchIndex(collector);
      collector.addKey(inkadeQueryKeys.entitiesQueryPrefix());
      collector.addKey(inkadeQueryKeys.viewQueryPrefix());
    }
    return this.publishInvalidations(collector, [], "sync_engine_state");
  }

  handleReplicaChange(
    delta: ReplicaChangeDelta,
    sink?: InvalidationSink,
  ): ReplicaInvalidationEvent {
    const collector = new KeyCollectorSink();
    const touchedTypes = new Set<OpenEntityType>();

    if (delta.reset) {
      collectBusinessResetPrefixes(collector);
    }
    for (const item of delta.upserts ?? []) {
      touchedTypes.add(item.entityType);
      dispatchReplicaItemInvalidation(collector, item);
    }
    for (const item of delta.deletes ?? []) {
      touchedTypes.add(item.entityType);
      dispatchReplicaItemInvalidation(collector, item);
    }

    return this.publishInvalidations(
      collector,
      [...touchedTypes],
      delta.reason ?? "replica_delta",
      sink,
    );
  }

  /**
   * Projects first-class local SyncEngine mutations (conflict resolution, merge-review rollback)
   * directly into scoped query invalidations for both Web and Mobile runtimes.
   */
  async handleLocalProjection(
    event: SyncLocalProjectionEvent,
    sink?: InvalidationSink,
  ): Promise<ReplicaInvalidationEvent | null> {
    const upserts: ReplicaChangeItem[] = [];
    for (const documentId of event.documentIds) {
      let existing: StoredSyncEntity | null = null;
      if (this.replicaStore) {
        try {
          existing = await this.replicaStore.getEntity("document", documentId);
        } catch {
          existing = null;
        }
      }
      upserts.push({
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        entityId: documentId,
        ...(existing?.spaceId ? { spaceId: existing.spaceId } : {}),
        ...(existing?.data !== undefined ? { data: existing.data } : {}),
      });
    }
    if (event.outlineNode) {
      upserts.push({
        entityType: CORE_ENTITY_TYPES.byKey.OutlineNode,
        entityId: event.outlineNode.nodeId,
        scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
        scopeRootId: event.outlineNode.documentId,
      });
    }
    if (upserts.length === 0) return null;
    return this.handleReplicaChange({ upserts, reason: event.kind }, sink);
  }

  private publishInvalidations(
    collector: KeyCollectorSink,
    entityTypes: readonly OpenEntityType[],
    reason: string,
    overrideSink?: InvalidationSink,
  ): ReplicaInvalidationEvent {
    const queryKeys = collector.values();
    const targetSink = overrideSink ?? this.invalidationSink;
    if (targetSink) {
      for (const queryKey of queryKeys) {
        targetSink.invalidateQueries({ queryKey });
      }
    }
    const timestamp = new Date(this.now()).toISOString();
    this.lastInvalidatedAt = timestamp;
    const event: ReplicaInvalidationEvent = { reason, entityTypes, queryKeys, timestamp };
    for (const listener of [...this.invalidationListeners]) {
      listener(event);
    }
    this.emit();
    return event;
  }
}
