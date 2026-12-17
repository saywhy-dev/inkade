import {
  isPlainRecord,
  type AttachmentId,
  type DocumentArtifactId,
  type DocumentAssetId,
  type DocumentId,
  type DocumentKind,
  type EntityCommentId,
  type OpenEntityType,
  type ProjectId,
  type SpaceId,
  type SyncMutationOp,
  type TaskId,
} from "@inkade/core";
import { isCustomEntityType } from "@inkade/core/contracts";
import type {
  ClientAliasMapping,
  DeadLetterRecord,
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

export interface OptimisticCreateInput<T extends Record<string, unknown> = Record<string, unknown>> {
  readonly entityType: OpenEntityType;
  readonly clientEntityId: string;
  readonly spaceId?: SpaceId | null | undefined;
  readonly scopeRootType?: OpenEntityType | null | undefined;
  readonly scopeRootId?: string | null | undefined;
  readonly data: T;
  readonly applyToStore?: boolean | undefined;
}

export interface OptimisticEntityEntry<T extends Record<string, unknown> = Record<string, unknown>> {
  readonly entityType: OpenEntityType;
  readonly clientEntityId: string;
  readonly canonicalEntityId: string | null;
  readonly entity: StoredSyncEntity<T>;
  readonly createdAt: string;
  readonly settled: boolean;
}

export interface SettleCanonicalIdInput<T extends Record<string, unknown> = Record<string, unknown>> {
  readonly entityType: OpenEntityType;
  readonly clientEntityId: string;
  readonly canonicalEntityId: string;
  readonly syncSeq?: number | undefined;
  readonly version?: number | null | undefined;
  readonly canonicalEntity?: StoredSyncEntity<T> | undefined;
  readonly persistToStore?: boolean | undefined;
}

export interface ReplicaConflictRecord {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly mutationId?: string | undefined;
  readonly reason: string;
  readonly detectedAt: string;
  readonly detail?: SyncConflictDetail | undefined;
}

export interface ReplicaEntityView<T extends Record<string, unknown> = Record<string, unknown>> {
  readonly entityType: OpenEntityType;
  readonly requestedEntityId: string;
  readonly resolvedEntityId: string;
  readonly data: T;
  readonly syncSeq: number;
  readonly version: number | null;
  readonly isOptimistic: boolean;
  readonly hasPendingOverlay: boolean;
  readonly hasConflict: boolean;
  readonly conflict: ReplicaConflictRecord | null;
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
  readonly optimisticCount: number;
  readonly optimisticIds: readonly string[];
  readonly canonicalRedirects: Readonly<Record<string, string>>;
  readonly pendingOverlayCount: number;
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

function toPlainPatch(value: unknown): Record<string, unknown> | undefined {
  return isPlainRecord(value) ? { ...value } : undefined;
}

function extractMutationEntityRef(
  op: SyncMutationOp,
): { readonly entityType: OpenEntityType; readonly entityId: string; readonly patch?: Record<string, unknown> | undefined } | null {
  switch (op.op) {
    case "object.upsert": {
      const patch = toPlainPatch(op.payload);
      return { entityType: op.entityType, entityId: op.entityId, ...(patch ? { patch } : {}) };
    }
    case "object.patch": {
      const patch = toPlainPatch(op.patch);
      return { entityType: op.entityType, entityId: op.entityId, ...(patch ? { patch } : {}) };
    }
    case "object.lifecycle":
      return { entityType: op.entityType, entityId: op.entityId, patch: { lifecycle: op.transition } };
    case "prose.patch":
      return {
        entityType: "document",
        entityId: op.documentId,
        patch: op.contentMarkdown !== undefined ? { contentMarkdown: op.contentMarkdown } : {},
      };
    case "outline.batch":
      return { entityType: "document", entityId: op.entityId };
    case "relation.mutate":
      if (op.relation === "object_blob") {
        return {
          entityType: "object_blob",
          entityId: op.entityId,
          patch: {
            blobId: op.blobId,
            objectType: op.targetType,
            objectId: op.targetId,
            action: op.action,
          },
        };
      }
      return { entityType: op.relation, entityId: op.entityId };
    case "daily.append":
      return { entityType: "document", entityId: op.entityId };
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
  if (item.entityType === "object_type") {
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
  if (item.entityType === "object_type" || isCustomEntityType(item.entityType)) {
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
  private readonly optimisticMap = new Map<string, OptimisticEntityEntry<Record<string, unknown>>>();
  private readonly aliases = new Map<string, string>();
  private readonly pendingOverlays = new Map<string, Record<string, unknown>>();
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
        optimisticCount: this.optimisticMap.size,
        optimisticIds: [...this.optimisticMap.keys()],
        canonicalRedirects,
        pendingOverlayCount: this.pendingOverlays.size,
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

  async optimisticCreate<T extends Record<string, unknown>>(
    input: OptimisticCreateInput<T>,
  ): Promise<OptimisticEntityEntry<T>> {
    const nowIso = new Date(this.now()).toISOString();
    const key = compositeKey(input.entityType, input.clientEntityId);
    const entity: StoredSyncEntity<T> = {
      key,
      entityType: input.entityType,
      entityId: input.clientEntityId,
      spaceId: input.spaceId ?? null,
      scopeRootType: input.scopeRootType ?? null,
      scopeRootId: input.scopeRootId ?? null,
      syncSeq: 0,
      version: null,
      updatedAt: nowIso,
      data: input.data,
    };
    const entry: OptimisticEntityEntry<T> = {
      entityType: input.entityType,
      clientEntityId: input.clientEntityId,
      canonicalEntityId: null,
      entity,
      createdAt: nowIso,
      settled: false,
    };
    this.optimisticMap.set(key, entry);
    this.pendingOverlays.set(key, { ...input.data });

    if (this.replicaStore && input.applyToStore !== false) {
      await this.replicaStore.applyEntriesMonotonic([entity]);
    }
    this.handleReplicaChange({
      upserts: [entity],
      reason: "optimistic_create",
    });
    return entry;
  }

  async settleCanonicalId<T extends Record<string, unknown>>(
    input: SettleCanonicalIdInput<T>,
  ): Promise<ReplicaInvalidationEvent> {
    const oldKey = compositeKey(input.entityType, input.clientEntityId);
    const newKey = compositeKey(input.entityType, input.canonicalEntityId);
    const prevOptimistic = this.optimisticMap.get(oldKey);
    const prevOverlay = this.pendingOverlays.get(oldKey);

    if (input.canonicalEntityId !== input.clientEntityId) {
      this.aliases.set(oldKey, input.canonicalEntityId);
    }
    this.optimisticMap.delete(oldKey);
    this.pendingOverlays.delete(oldKey);

    if (prevOverlay && input.canonicalEntityId !== input.clientEntityId && !input.canonicalEntity) {
      this.pendingOverlays.set(newKey, prevOverlay);
    }

    const base = prevOptimistic?.entity;
    const nowIso = new Date(this.now()).toISOString();
    const settledEntity: StoredSyncEntity<Record<string, unknown>> =
      input.canonicalEntity ?? {
        key: newKey,
        entityType: input.entityType,
        entityId: input.canonicalEntityId,
        spaceId: base?.spaceId ?? null,
        scopeRootType: base?.scopeRootType ?? null,
        scopeRootId: base?.scopeRootId ?? null,
        syncSeq: input.syncSeq ?? (base?.syncSeq ?? 0),
        version: input.version ?? base?.version ?? 1,
        updatedAt: nowIso,
        data: base ? { ...base.data, ...(prevOverlay ?? {}) } : (prevOverlay ?? {}),
      };

    if (this.replicaStore && input.persistToStore !== false) {
      if (input.canonicalEntityId !== input.clientEntityId) {
        await this.replicaStore.deleteEntity(input.entityType, input.clientEntityId);
      }
      await this.replicaStore.applyEntriesMonotonic([settledEntity]);
    }

    return this.handleReplicaChange({
      upserts: [settledEntity],
      deletes:
        input.canonicalEntityId !== input.clientEntityId
          ? [{ entityType: input.entityType, entityId: input.clientEntityId, data: settledEntity.data }]
          : [],
      reason: "canonical_id_settled",
    });
  }

  async rollbackOptimistic(
    entityType: OpenEntityType,
    clientEntityId: string,
    options?: { readonly deleteFromStore?: boolean | undefined },
  ): Promise<ReplicaInvalidationEvent> {
    const key = compositeKey(entityType, clientEntityId);
    const prev = this.optimisticMap.get(key);
    this.optimisticMap.delete(key);
    this.pendingOverlays.delete(key);
    this.aliases.delete(key);
    this.conflicts.delete(key);

    if (this.replicaStore && options?.deleteFromStore !== false) {
      await this.replicaStore.deleteEntity(entityType, clientEntityId);
    }

    return this.handleReplicaChange({
      deletes: [{ entityType, entityId: clientEntityId, data: prev?.entity.data }],
      reason: "optimistic_rollback",
    });
  }

  applyPendingOverlay(
    entityType: OpenEntityType,
    entityId: string,
    patch: Record<string, unknown>,
  ): ReplicaInvalidationEvent {
    const resolvedId = this.resolveEntityId(entityType, entityId);
    const key = compositeKey(entityType, resolvedId);
    const existing = this.pendingOverlays.get(key) ?? {};
    const merged = { ...existing, ...patch };
    this.pendingOverlays.set(key, merged);
    return this.handleReplicaChange({
      upserts: [{ entityType, entityId: resolvedId, data: merged }],
      reason: "pending_overlay",
    });
  }

  clearPendingOverlay(entityType: OpenEntityType, entityId: string): boolean {
    const resolvedId = this.resolveEntityId(entityType, entityId);
    const deleted =
      this.pendingOverlays.delete(compositeKey(entityType, resolvedId)) ||
      this.pendingOverlays.delete(compositeKey(entityType, entityId));
    if (deleted) this.emit();
    return deleted;
  }

  getPendingOverlay(entityType: OpenEntityType, entityId: string): Record<string, unknown> | null {
    const resolvedId = this.resolveEntityId(entityType, entityId);
    return (
      this.pendingOverlays.get(compositeKey(entityType, resolvedId)) ??
      this.pendingOverlays.get(compositeKey(entityType, entityId)) ??
      null
    );
  }

  async readEntityWithOverlay<T extends Record<string, unknown>>(
    entityType: OpenEntityType,
    entityId: string,
  ): Promise<ReplicaEntityView<T> | null> {
    const resolvedId = this.resolveEntityId(entityType, entityId);
    const key = compositeKey(entityType, resolvedId);
    const storeEntity = this.replicaStore
      ? await this.replicaStore.getEntity<T>(entityType, resolvedId)
      : null;
    const optimistic =
      this.optimisticMap.get(compositeKey(entityType, entityId)) ?? this.optimisticMap.get(key);
    const overlay = this.getPendingOverlay(entityType, resolvedId);
    const baseEntity = storeEntity ?? optimistic?.entity ?? null;

    if (!baseEntity && !overlay) return null;

    const baseData = isPlainRecord(baseEntity?.data) ? baseEntity.data : {};
    const mergedData = (overlay ? { ...baseData, ...overlay } : { ...baseData }) as T;
    const conflict = this.conflicts.get(key) ?? null;

    return {
      entityType,
      requestedEntityId: entityId,
      resolvedEntityId: resolvedId,
      data: mergedData,
      syncSeq: baseEntity?.syncSeq ?? 0,
      version: baseEntity?.version ?? null,
      isOptimistic: optimistic !== undefined && !optimistic.settled,
      hasPendingOverlay: overlay !== null,
      hasConflict: conflict !== null,
      conflict,
    };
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
    _deadLetters: readonly DeadLetterRecord[] = [],
    aliases: readonly ClientAliasMapping[] = [],
  ): void {
    for (const alias of aliases) {
      if (alias.canonicalEntityId !== alias.clientEntityId) {
        this.aliases.set(compositeKey(alias.entityType, alias.clientEntityId), alias.canonicalEntityId);
      }
    }

    const nextOverlays = new Map<string, Record<string, unknown>>();
    const nextConflicts = new Map<string, ReplicaConflictRecord>();

    for (const mut of mutations) {
      const ref = extractMutationEntityRef(mut.op);
      if (!ref) continue;
      const resolvedId = this.resolveEntityId(ref.entityType, ref.entityId);
      const key = compositeKey(ref.entityType, resolvedId);
      if (ref.patch && (mut.status === "pending" || mut.status === "in_flight" || mut.status === "blocked_by_dependency")) {
        const prev = nextOverlays.get(key) ?? {};
        nextOverlays.set(key, { ...prev, ...ref.patch });
      }
      if (mut.status === "conflict") {
        nextConflicts.set(key, {
          entityType: ref.entityType,
          entityId: resolvedId,
          mutationId: mut.mutationId,
          reason: mut.conflictDetail?.reason ?? mut.lastErrorMessage ?? "Sync conflict",
          detectedAt: mut.conflictDetail?.detectedAt ?? mut.updatedAt,
          ...(mut.conflictDetail ? { detail: mut.conflictDetail } : {}),
        });
      }
    }

    for (const [key, opt] of this.optimisticMap) {
      const resolvedId = this.resolveEntityId(opt.entityType, opt.clientEntityId);
      const resolvedKey = compositeKey(opt.entityType, resolvedId);
      if (resolvedId !== opt.clientEntityId) {
        if (!nextOverlays.has(resolvedKey)) {
          this.optimisticMap.delete(key);
        }
        continue;
      }
      if (!nextOverlays.has(resolvedKey) && isPlainRecord(opt.entity.data)) {
        nextOverlays.set(resolvedKey, opt.entity.data);
      }
    }

    this.pendingOverlays.clear();
    for (const [k, v] of nextOverlays) this.pendingOverlays.set(k, v);
    this.conflicts.clear();
    for (const [k, v] of nextConflicts) this.conflicts.set(k, v);
    this.emit();
  }

  async refreshFromStores(): Promise<void> {
    if (!this.outboxStore) {
      this.emit();
      return;
    }
    const [mutations, deadLetters, aliases] = await Promise.all([
      this.outboxStore.listMutations(),
      this.outboxStore.listDeadLetters(),
      this.outboxStore.listAliases(),
    ]);
    this.syncFromOutboxState(mutations, deadLetters, aliases);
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
        entityType: "document",
        entityId: documentId,
        ...(existing?.spaceId ? { spaceId: existing.spaceId } : {}),
        ...(existing?.data !== undefined ? { data: existing.data } : {}),
      });
    }
    if (event.outlineNode) {
      upserts.push({
        entityType: "outline_node",
        entityId: event.outlineNode.nodeId,
        scopeRootType: "document",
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
