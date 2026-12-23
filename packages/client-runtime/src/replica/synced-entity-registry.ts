import type {
  AttachmentId,
  DocumentArtifactId,
  DocumentAssetId,
  DocumentId,
  DocumentKind,
  EntityCommentId,
  EntityRef,
  OpenEntityType,
  ProjectId,
  SpaceId,
  SyncEntityType,
  TaskId,
} from "@inkade/core";
import {
  asProjectId,
  asSpaceId,
  asTaskId,
  CORE_ENTITY_TYPES,
  isCustomEntityType,
  isPlainRecord,
} from "@inkade/core/pure";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import type { Query } from "@tanstack/react-query";
import type { InvalidationSink } from "@inkade/sdk";
import { inkadeInvalidations, inkadeQueryKeys, queryCollectionKey } from "@inkade/sdk";

/**
 * Exhaustive Sync V4 entity union replicated into client SQLite and tracked by
 * `SYNCED_ENTITY_CACHE_REGISTRY`.
 */
export type ReplicaFirstSyncedEntityType = SyncEntityType;

export interface SyncReplicaHydrationDelta {
  readonly upserts?: readonly EntityRef[] | undefined;
  readonly deletes?: readonly EntityRef[] | undefined;
  readonly reset?: boolean | undefined;
  readonly replaceKeys?: readonly string[] | undefined;
  readonly authoritativeReplace?: boolean | undefined;
}

export interface ResolvedDirtyDelta {
  readonly reset: boolean;
  readonly isEmpty: boolean;
  readonly dirtyTypes: ReadonlySet<OpenEntityType>;
  readonly typeWideDirty: ReadonlySet<OpenEntityType>;
  readonly idsByType: ReadonlyMap<OpenEntityType, ReadonlySet<string>>;
  readonly deletedIdsByType: ReadonlyMap<OpenEntityType, ReadonlySet<string>>;
  readonly replaceKeys: ReadonlySet<string>;
  readonly authoritativeReplace: boolean;
  readonly documentIds: ReadonlySet<DocumentId>;
  readonly deletedDocumentIds: ReadonlySet<DocumentId>;
  readonly deletedSpaceIds: ReadonlySet<string>;
  readonly deletedProjectIds: ReadonlySet<string>;
  readonly outlineDocIds: ReadonlySet<DocumentId>;
  readonly outlineNodesTypeWide: boolean;
  readonly commentTargetDocIds: ReadonlySet<DocumentId>;
  readonly commentsTypeWide: boolean;
  readonly dailyDirty: boolean;
  readonly dailyDates: ReadonlySet<string>;
  readonly customTypes: ReadonlySet<OpenEntityType>;
}

export interface ReplicaInvalidationItem {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly spaceId?: SpaceId | null | undefined;
  readonly scopeRootType?: OpenEntityType | null | undefined;
  readonly scopeRootId?: string | null | undefined;
  readonly data?: unknown;
}

function readNonEmptyString(record: Record<string, unknown> | null, key: string): string | undefined {
  const val = record?.[key];
  return typeof val === "string" && val.length > 0 ? val : undefined;
}

export interface SyncedEntityCacheDescriptor {
  /** QueryKey collection tokens (`queryKey[1]`) cached/affected by this entity type. */
  readonly collectionTokens: readonly string[];
  /** Whether SSE `entity.changed` events coalesce into `SyncEngine.triggerPoke()` when SyncEngine is active. */
  readonly sseCoalescedViaSyncEngine: boolean;
  /** Whether steady-state online reads for this entity use SQLite Replica-First + dynamic `Infinity` staleTime. */
  readonly replicaFirstPrimaryRead: boolean;
  /** Legacy or event-level entity names sharing this descriptor's replica invalidation contract. */
  readonly replicaAliases?: readonly string[] | undefined;
  /** Child entity domains requiring cascade fan-out when `deleteByRoot` removes this root. */
  readonly cascadeDeleteDependents?: readonly ReplicaFirstSyncedEntityType[] | undefined;
  /** Emits derived/online-only cache invalidations (e.g., `backlinks`, `revisions`, `search`) when settled. */
  readonly invalidateOnlineDerived?: (
    collector: InvalidationSink,
    dirtyIds: ReadonlySet<string>,
  ) => void;
  /** Emits scoped invalidations for a single replica upsert/delete/conflict item. */
  readonly invalidateReplicaItem: (
    sink: InvalidationSink,
    item: ReplicaInvalidationItem,
  ) => void;
}

function invalidateAttachmentReplicaScope(
  sink: InvalidationSink,
  item: ReplicaInvalidationItem,
  targetKeys: readonly [string, string],
  useBlobIdField: boolean,
): void {
  const rec = isPlainRecord(item.data) ? item.data : null;
  const targetType = (readNonEmptyString(rec, targetKeys[0]) as OpenEntityType | undefined) ?? item.scopeRootType ?? undefined;
  const targetId = readNonEmptyString(rec, targetKeys[1]) ?? item.scopeRootId ?? undefined;
  const blobId = (useBlobIdField ? readNonEmptyString(rec, "blobId") ?? item.entityId : item.entityId) as AttachmentId;
  inkadeInvalidations.attachmentBound(
    sink,
    targetType && targetId ? { entityType: targetType, entityId: targetId } : undefined,
  );
  sink.invalidateQueries({ queryKey: inkadeQueryKeys.attachment(blobId) });
  if (useBlobIdField) {
    sink.invalidateQueries({
      queryKey: inkadeQueryKeys.entityAttachments({
        ...(targetType ? { entityType: targetType } : {}),
        ...(targetId ? { entityId: targetId } : {}),
        attachmentId: blobId,
      }),
    });
  }
}

export const SYNCED_ENTITY_CACHE_REGISTRY = {
  workspace: {
    collectionTokens: ["workspace-summary", "bootstrap"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: false,
    invalidateOnlineDerived: (c) => inkadeInvalidations.workspaceCounters(c),
    invalidateReplicaItem: (s) => {
      inkadeInvalidations.workspacesChanged(s);
      inkadeInvalidations.workspaceCounters(s);
    },
  },
  object_type: {
    collectionTokens: ["schema-discover", "entities-query", "property-schemas"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: false,
    invalidateOnlineDerived: (c) => inkadeInvalidations.customObjectChanged(c),
    invalidateReplicaItem: (s, item) => {
      inkadeInvalidations.objectTypeChanged(s);
      const rec = isPlainRecord(item.data) ? item.data : null;
      const typeId = readNonEmptyString(rec, "typeId") ?? item.entityId;
      if (isCustomEntityType(typeId)) {
        inkadeInvalidations.customObjectChanged(s);
        s.invalidateQueries({ queryKey: queryCollectionKey("custom-object", typeId) });
      }
    },
  },
  space: {
    collectionTokens: ["spaces", "space", "space-summary", "workspace-summary"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    cascadeDeleteDependents: [
      "document", "outline_node", "task", "project", "project_milestone",
      "workflow_state", "entity_tag", "entity_comment", "entity_link", "entity_property_schema",
      "object_blob", "attachment_meta", "document_template", "saved_view", "workspace_tag",
    ],
    invalidateOnlineDerived: (c, dirtyIds) => {
      for (const spaceId of dirtyIds) inkadeInvalidations.spaceChanged(c, asSpaceId(spaceId));
      if (dirtyIds.size === 0) inkadeInvalidations.spaceChanged(c);
      inkadeInvalidations.workspaceCounters(c);
    },
    invalidateReplicaItem: (s, item) => inkadeInvalidations.spaceChanged(s, item.entityId as SpaceId),
  },
  workflow_state: {
    collectionTokens: ["workflow-states", "workflow-state"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    invalidateOnlineDerived: (c) => inkadeInvalidations.workflowStateChanged(c),
    invalidateReplicaItem: (s) => inkadeInvalidations.workflowStateChanged(s),
  },
  project: {
    collectionTokens: ["projects", "project", "project-milestones", "project-guidance", "workspace-summary"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    cascadeDeleteDependents: ["project_milestone", "task"],
    invalidateOnlineDerived: (c, dirtyIds) => {
      for (const projectId of dirtyIds) inkadeInvalidations.projectChanged(c, asProjectId(projectId));
      if (dirtyIds.size === 0) inkadeInvalidations.projectChanged(c);
      inkadeInvalidations.workspaceCounters(c);
    },
    invalidateReplicaItem: (s, item) => inkadeInvalidations.projectChanged(s, item.entityId as ProjectId),
  },
  project_milestone: {
    collectionTokens: ["project-milestones", "projects", "project"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    invalidateOnlineDerived: (c) => inkadeInvalidations.projectMilestonesChanged(c),
    invalidateReplicaItem: (s, item) =>
      inkadeInvalidations.projectChanged(s, (item.scopeRootId ?? undefined) as ProjectId | undefined),
  },
  document: {
    collectionTokens: [
      "document", "documents", "daily", "outline-nodes", "inbox-feed", "workspace-summary",
      "revisions", "revision-diff", "backlinks", "related-documents", "document-graph",
      "unlinked-mentions", "share-links", "artifacts", "pdf-asset-doc", "entity-tags",
      "tags", "view-query", "search", "unified-search", "semantic-search",
    ],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    cascadeDeleteDependents: [
      "outline_node", "entity_comment", "task", "entity_link", "entity_tag",
      "object_blob", "attachment_meta",
    ],
    invalidateOnlineDerived: (c, dirtyIds) => {
      inkadeInvalidations.documentChanged(c);
      inkadeInvalidations.inboxFeedChanged(c);
      inkadeInvalidations.workspaceCounters(c);
      inkadeInvalidations.searchIndex(c);
      c.invalidateQueries({ queryKey: inkadeQueryKeys.viewQueryPrefix() });
      c.invalidateQueries({ queryKey: inkadeQueryKeys.relatedDocumentsPrefix() });
      c.invalidateQueries({ queryKey: inkadeQueryKeys.documentGraphPrefix() });
      c.invalidateQueries({ queryKey: inkadeQueryKeys.unlinkedMentionsPrefix() });
      c.invalidateQueries({ queryKey: inkadeQueryKeys.shareLinksPrefix() });
      for (const documentId of dirtyIds) {
        inkadeInvalidations.graph(c, documentId as DocumentId);
        c.invalidateQueries({ queryKey: inkadeQueryKeys.revisions(documentId as DocumentId) });
        c.invalidateQueries({ queryKey: inkadeQueryKeys.backlinks(documentId as DocumentId) });
        c.invalidateQueries({ queryKey: inkadeQueryKeys.artifacts(documentId as DocumentId) });
        c.invalidateQueries({ queryKey: inkadeQueryKeys.pdfAssetByDocument(documentId as DocumentId) });
      }
    },
    invalidateReplicaItem: (s, item) => {
      const kind = readNonEmptyString(isPlainRecord(item.data) ? item.data : null, "kind") as DocumentKind | undefined;
      inkadeInvalidations.documentChanged(s, { documentId: item.entityId as DocumentId, ...(kind ? { kind } : {}) });
    },
  },
  outline_node: {
    collectionTokens: ["outline-nodes", "daily", "inbox-feed", "workspace-summary", "search", "unified-search", "semantic-search"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    invalidateOnlineDerived: (c) => {
      inkadeInvalidations.searchIndex(c);
      inkadeInvalidations.workspaceCounters(c);
    },
    invalidateReplicaItem: (s, item) => {
      const docId = (readNonEmptyString(isPlainRecord(item.data) ? item.data : null, "documentId") ?? item.scopeRootId) as DocumentId | undefined;
      inkadeInvalidations.outlineChanged(s, docId);
    },
  },
  task: {
    collectionTokens: [
      "tasks", "task", "task-subtasks", "task-reminders", "task-focus-sessions", "task-assignments",
      "projects", "project", "inbox-feed", "calendar-events", "workspace-summary", "view-query",
    ],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    invalidateOnlineDerived: (c, dirtyIds) => {
      for (const taskId of dirtyIds) inkadeInvalidations.taskChanged(c, asTaskId(taskId));
      if (dirtyIds.size === 0) inkadeInvalidations.taskChanged(c);
      inkadeInvalidations.inboxFeedChanged(c);
      inkadeInvalidations.workspaceCounters(c);
    },
    invalidateReplicaItem: (s, item) => inkadeInvalidations.taskChanged(s, item.entityId as TaskId),
  },
  entity_tag: {
    collectionTokens: ["tags", "entity-tags", "documents", "tasks", "workspace-summary"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    invalidateOnlineDerived: (c) => {
      inkadeInvalidations.tagsChanged(c);
      inkadeInvalidations.workspaceCounters(c);
    },
    invalidateReplicaItem: (s) => inkadeInvalidations.tagsChanged(s),
  },
  entity_comment: {
    collectionTokens: ["entity-comments", "entity-comment", "entity-comment-threads", "inbox-feed"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    invalidateOnlineDerived: (c) => {
      inkadeInvalidations.entityCommentChanged(c);
      inkadeInvalidations.inboxFeedChanged(c);
    },
    invalidateReplicaItem: (s, item) => {
      const rec = isPlainRecord(item.data) ? item.data : null;
      const targetType = (readNonEmptyString(rec, "targetType") as OpenEntityType | undefined) ?? item.scopeRootType ?? undefined;
      const targetId = readNonEmptyString(rec, "targetId") ?? item.scopeRootId ?? undefined;
      inkadeInvalidations.entityCommentChanged(s, {
        ...(targetType ? { targetType } : {}),
        ...(targetId ? { targetId } : {}),
        commentId: item.entityId as EntityCommentId,
      });
    },
  },
  entity_link: {
    collectionTokens: ["entity-links", "backlinks", "document-graph", "related-documents"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    invalidateOnlineDerived: (c) => inkadeInvalidations.entityLinkChanged(c),
    invalidateReplicaItem: (s, item) => {
      const docId = (readNonEmptyString(isPlainRecord(item.data) ? item.data : null, "sourceId") ?? item.scopeRootId) as DocumentId | undefined;
      inkadeInvalidations.entityLinkChanged(s, docId);
    },
  },
  object_blob: {
    collectionTokens: ["attachments", "attachment", "entity-attachments", "documents", "document"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: false,
    invalidateOnlineDerived: (c) => inkadeInvalidations.attachmentBound(c),
    invalidateReplicaItem: (s, item) => invalidateAttachmentReplicaScope(s, item, ["objectType", "objectId"], true),
  },
  entity_property_schema: {
    collectionTokens: ["property-schemas", "schema-discover", "entities-query", "view-query"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    replicaAliases: ["entity_property_index"],
    invalidateOnlineDerived: (c) => inkadeInvalidations.propertySchemaChanged(c),
    invalidateReplicaItem: (s) => inkadeInvalidations.propertySchemaChanged(s),
  },
  document_template: {
    collectionTokens: ["templates"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    replicaAliases: ["template"],
    invalidateOnlineDerived: (c) => c.invalidateQueries({ queryKey: inkadeQueryKeys.templatesPrefix() }),
    invalidateReplicaItem: (s) => inkadeInvalidations.templateChanged(s),
  },
  saved_view: {
    collectionTokens: ["saved-views", "view-query"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    invalidateOnlineDerived: (c) => {
      c.invalidateQueries({ queryKey: inkadeQueryKeys.savedViews() });
      c.invalidateQueries({ queryKey: inkadeQueryKeys.viewQueryPrefix() });
    },
    invalidateReplicaItem: (s) => inkadeInvalidations.savedViewChanged(s),
  },
  workspace_tag: {
    collectionTokens: ["tags", "entity-tags"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    invalidateOnlineDerived: (c) => inkadeInvalidations.tagsChanged(c),
    invalidateReplicaItem: (s) => inkadeInvalidations.tagsChanged(s),
  },
  user_preferences: {
    collectionTokens: ["preferences"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: false,
    replicaAliases: ["preferences"],
    invalidateOnlineDerived: (c) => c.invalidateQueries({ queryKey: inkadeQueryKeys.preferences() }),
    invalidateReplicaItem: (s) => inkadeInvalidations.preferencesChanged(s),
  },
  attachment_meta: {
    collectionTokens: ["attachments", "attachment", "entity-attachments"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: false,
    invalidateOnlineDerived: (c) => inkadeInvalidations.attachmentBound(c),
    invalidateReplicaItem: (s, item) => invalidateAttachmentReplicaScope(s, item, ["entityType", "entityId"], false),
  },
  document_asset: {
    collectionTokens: ["attachments", "entity-attachments", "pdf-assets", "pdf-asset-doc", "pdf-asset"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: false,
    invalidateOnlineDerived: (c) => {
      inkadeInvalidations.attachmentBound(c);
      c.invalidateQueries({ queryKey: inkadeQueryKeys.pdfAssets() });
      c.invalidateQueries({ queryKey: inkadeQueryKeys.pdfAssetByDocumentPrefix() });
    },
    invalidateReplicaItem: (s, item) =>
      inkadeInvalidations.pdfAssetChanged(s, {
        assetId: item.entityId as DocumentAssetId,
        ...(item.scopeRootId ? { documentId: item.scopeRootId as DocumentId } : {}),
      }),
  },
  document_artifact: {
    collectionTokens: ["artifacts", "artifact"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: false,
    replicaAliases: ["artifact"],
    invalidateOnlineDerived: (c) => {
      c.invalidateQueries({ queryKey: inkadeQueryKeys.artifactsPrefix() });
      c.invalidateQueries({ queryKey: inkadeQueryKeys.artifactPrefix() });
    },
    invalidateReplicaItem: (s, item) =>
      inkadeInvalidations.artifactChanged(s, {
        artifactId: item.entityId as DocumentArtifactId,
        ...(item.scopeRootId ? { documentId: item.scopeRootId as DocumentId } : {}),
      }),
  },
  thread_binding: {
    collectionTokens: ["thread-bindings"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: false,
    invalidateOnlineDerived: (c) => c.invalidateQueries({ queryKey: inkadeQueryKeys.threadBindingsPrefix() }),
    invalidateReplicaItem: (s) => inkadeInvalidations.threadBindingChanged(s),
  },
  calendar_event: {
    collectionTokens: ["calendar-events", "calendar-subscriptions"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: false,
    invalidateOnlineDerived: (c) => {
      c.invalidateQueries({ queryKey: inkadeQueryKeys.calendarEventsPrefix() });
      c.invalidateQueries({ queryKey: inkadeQueryKeys.calendarSubscriptions() });
    },
    invalidateReplicaItem: (s) => inkadeInvalidations.calendarChanged(s),
  },
  context_pack: {
    collectionTokens: ["context-packs", "context-pack"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: false,
    invalidateOnlineDerived: (c) => {
      c.invalidateQueries({ queryKey: inkadeQueryKeys.contextPacks() });
      c.invalidateQueries({ queryKey: inkadeQueryKeys.contextPackPrefix() });
    },
    invalidateReplicaItem: (s) => inkadeInvalidations.contextPackChanged(s),
  },
  task_reminder: {
    collectionTokens: ["task-reminders", "tasks", "task"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: false,
    invalidateOnlineDerived: (c) => inkadeInvalidations.taskChanged(c),
    invalidateReplicaItem: (s, item) =>
      inkadeInvalidations.taskChanged(s, (item.scopeRootId ?? undefined) as TaskId | undefined),
  },
  focus_session: {
    collectionTokens: ["task-focus-sessions", "tasks", "task"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: false,
    invalidateOnlineDerived: (c) => inkadeInvalidations.taskChanged(c),
    invalidateReplicaItem: (s, item) =>
      inkadeInvalidations.taskChanged(s, (item.scopeRootId ?? undefined) as TaskId | undefined),
  },
} as const satisfies Record<ReplicaFirstSyncedEntityType, SyncedEntityCacheDescriptor>;

const ALL_SYNCED_COLLECTION_TOKENS: ReadonlySet<string> = new Set([
  ...Object.values(SYNCED_ENTITY_CACHE_REGISTRY).flatMap((entry) => entry.collectionTokens),
]);

/**
 * Returns `true` when `entityType` is covered by Sync V4 replication (either a registered built-in
 * `ReplicaFirstSyncedEntityType` or a `custom:*` open object type).
 */
export function isSyncCoveredEntityKind(entityType: string): boolean {
  if (isCustomEntityType(entityType)) {
    return true;
  }
  const entry = (SYNCED_ENTITY_CACHE_REGISTRY as Readonly<Record<string, SyncedEntityCacheDescriptor>>)[
    entityType
  ];
  return entry?.sseCoalescedViaSyncEngine === true;
}

/**
 * Single source of truth whitelist for core synced entities eligible for steady-state online
 * SQLite Replica-First reads and dynamic `Infinity` staleTime. Non-synced/derived endpoints
 * (`workspaceSummary`, `calendarEvents`, `backlinks`, `relatedDocuments`, `revisions`, `audit`)
 * are explicitly excluded and always return `false`.
 */
export function isReplicaFirstSyncedEntity(entityType: string): boolean {
  const entry = (SYNCED_ENTITY_CACHE_REGISTRY as Readonly<Record<string, SyncedEntityCacheDescriptor>>)[
    entityType
  ];
  return entry?.replicaFirstPrimaryRead === true;
}

function addIdToMap(map: Map<OpenEntityType, Set<string>>, type: OpenEntityType, id: string): void {
  let set = map.get(type);
  if (!set) {
    set = new Set<string>();
    map.set(type, set);
  }
  set.add(id);
}

interface DirtyAccumulator {
  readonly dirtyTypes: Set<OpenEntityType>;
  readonly typeWideDirty: Set<OpenEntityType>;
  readonly idsByType: Map<OpenEntityType, Set<string>>;
  readonly deletedIdsByType: Map<OpenEntityType, Set<string>>;
  readonly documentIds: Set<DocumentId>;
  readonly deletedDocumentIds: Set<DocumentId>;
  readonly deletedSpaceIds: Set<string>;
  readonly deletedProjectIds: Set<string>;
  readonly outlineDocIds: Set<DocumentId>;
  readonly commentTargetDocIds: Set<DocumentId>;
  readonly customTypes: Set<OpenEntityType>;
  readonly upsertedOutlineNodeIds: Set<string>;
  readonly deletedOutlineNodeIds: Set<string>;
}

function collectUpsertsAndDeletes(
  delta: SyncReplicaHydrationDelta,
  acc: DirtyAccumulator,
): void {
  for (const ref of delta.upserts ?? []) {
    acc.dirtyTypes.add(ref.entityType);
    addIdToMap(acc.idsByType, ref.entityType, ref.entityId);
    if (isCustomEntityType(ref.entityType)) acc.customTypes.add(ref.entityType);
    if (ref.entityType === CORE_ENTITY_TYPES.byKey.Document) {
      acc.documentIds.add(ref.entityId as DocumentId);
      acc.outlineDocIds.add(ref.entityId as DocumentId);
      acc.commentTargetDocIds.add(ref.entityId as DocumentId);
    } else if (ref.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
      acc.upsertedOutlineNodeIds.add(ref.entityId);
    }
  }

  for (const ref of delta.deletes ?? []) {
    acc.dirtyTypes.add(ref.entityType);
    addIdToMap(acc.idsByType, ref.entityType, ref.entityId);
    addIdToMap(acc.deletedIdsByType, ref.entityType, ref.entityId);
    if (isCustomEntityType(ref.entityType)) acc.customTypes.add(ref.entityType);
    if (ref.entityType === CORE_ENTITY_TYPES.byKey.Document) {
      acc.documentIds.add(ref.entityId as DocumentId);
      acc.deletedDocumentIds.add(ref.entityId as DocumentId);
      acc.outlineDocIds.add(ref.entityId as DocumentId);
      acc.commentTargetDocIds.add(ref.entityId as DocumentId);
    } else if (ref.entityType === CORE_ENTITY_TYPES.byKey.Space) {
      acc.deletedSpaceIds.add(ref.entityId);
    } else if (ref.entityType === CORE_ENTITY_TYPES.byKey.Project) {
      acc.deletedProjectIds.add(ref.entityId);
    } else if (ref.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
      acc.deletedOutlineNodeIds.add(ref.entityId);
    }
  }
}

function applyCascadeDeleteFanOut(acc: DirtyAccumulator): void {
  // Cascade-delete fan-out: `deleteByRoot("space"|"document"|"project", id)` only emits the root ref.
  if (acc.deletedSpaceIds.size > 0) {
    acc.typeWideDirty.add("space");
    for (const dep of SYNCED_ENTITY_CACHE_REGISTRY.space.cascadeDeleteDependents) {
      acc.dirtyTypes.add(dep);
      acc.typeWideDirty.add(dep);
    }
  }
  if (acc.deletedDocumentIds.size > 0) {
    for (const dep of SYNCED_ENTITY_CACHE_REGISTRY.document.cascadeDeleteDependents) {
      acc.dirtyTypes.add(dep);
      if (dep !== CORE_ENTITY_TYPES.byKey.OutlineNode && dep !== CORE_ENTITY_TYPES.byKey.EntityComment) {
        acc.typeWideDirty.add(dep);
      }
    }
  }
  if (acc.deletedProjectIds.size > 0) {
    for (const dep of SYNCED_ENTITY_CACHE_REGISTRY.project.cascadeDeleteDependents) {
      acc.dirtyTypes.add(dep);
      if (dep !== CORE_ENTITY_TYPES.byKey.Task) {
        acc.typeWideDirty.add(dep);
      }
    }
  }
}

async function resolveDirtyOutlineParents(
  replicaStore: LocalReplicaStore,
  upsertedOutlineNodeIds: ReadonlySet<string>,
  outlineDocIds: Set<DocumentId>,
): Promise<void> {
  if (upsertedOutlineNodeIds.size === 0) return;
  if (replicaStore.getEntitiesByKeys) {
    const keys = [...upsertedOutlineNodeIds].map((id) => `outline_node:${id}`);
    const entities = await replicaStore.getEntitiesByKeys(keys);
    for (const ent of entities) {
      if (typeof ent.scopeRootId === "string" && ent.scopeRootId.length > 0) {
        outlineDocIds.add(ent.scopeRootId as DocumentId);
      }
    }
    return;
  }
  const resolved = await Promise.all(
    [...upsertedOutlineNodeIds].map((id) => replicaStore.getEntity("outline_node", id)),
  );
  for (const ent of resolved) {
    if (ent && typeof ent.scopeRootId === "string" && ent.scopeRootId.length > 0) {
      outlineDocIds.add(ent.scopeRootId as DocumentId);
    }
  }
}

async function resolveDirtyDailyDates(
  replicaStore: LocalReplicaStore,
  docIds: ReadonlySet<DocumentId>,
): Promise<Set<string>> {
  const dates = new Set<string>();
  if (docIds.size === 0) return dates;
  const entities = replicaStore.getEntitiesByKeys
    ? await replicaStore.getEntitiesByKeys([...docIds].map((id) => `document:${id}`))
    : (await Promise.all([...docIds].map((id) => replicaStore.getEntity("document", id)))).filter(
        (ent): ent is NonNullable<typeof ent> => ent !== null,
      );
  for (const ent of entities) {
    if (
      isPlainRecord(ent.data) &&
      typeof ent.data.dailyDate === "string" &&
      ent.data.dailyDate.length > 0
    ) {
      dates.add(ent.data.dailyDate);
    }
  }
  return dates;
}

/**
 * Resolves a raw `SyncReplicaHydrationDelta` into normalized entity buckets, resolving dirty
 * `outline_node` upserts to parent `documentId` (without scanning replica tables) and expanding
 * `cascadeDeleteDependents` when root entities (`space`, `document`, `project`) are deleted.
 */
export async function resolveDirtyDelta(params: {
  readonly delta: SyncReplicaHydrationDelta;
  readonly changedDocumentIds?: readonly DocumentId[] | undefined;
  readonly replicaStore: LocalReplicaStore;
  readonly hasOutlineOrDailyQueries: boolean;
}): Promise<ResolvedDirtyDelta> {
  const { delta, changedDocumentIds, replicaStore, hasOutlineOrDailyQueries } = params;
  const reset = delta.reset === true;
  const acc: DirtyAccumulator = {
    dirtyTypes: new Set<OpenEntityType>(),
    typeWideDirty: new Set<OpenEntityType>(),
    idsByType: new Map<OpenEntityType, Set<string>>(),
    deletedIdsByType: new Map<OpenEntityType, Set<string>>(),
    documentIds: new Set<DocumentId>(changedDocumentIds ?? []),
    deletedDocumentIds: new Set<DocumentId>(),
    deletedSpaceIds: new Set<string>(),
    deletedProjectIds: new Set<string>(),
    outlineDocIds: new Set<DocumentId>(changedDocumentIds ?? []),
    commentTargetDocIds: new Set<DocumentId>(changedDocumentIds ?? []),
    customTypes: new Set<OpenEntityType>(),
    upsertedOutlineNodeIds: new Set<string>(),
    deletedOutlineNodeIds: new Set<string>(),
  };

  if (changedDocumentIds && changedDocumentIds.length > 0) {
    acc.dirtyTypes.add("document");
    for (const id of changedDocumentIds) {
      addIdToMap(acc.idsByType, "document", id);
    }
  }

  collectUpsertsAndDeletes(delta, acc);
  applyCascadeDeleteFanOut(acc);

  let dailyDates = new Set<string>();
  if (hasOutlineOrDailyQueries) {
    await resolveDirtyOutlineParents(replicaStore, acc.upsertedOutlineNodeIds, acc.outlineDocIds);
    dailyDates = await resolveDirtyDailyDates(replicaStore, acc.outlineDocIds);
  }

  const outlineNodesTypeWide =
    reset ||
    acc.typeWideDirty.has(CORE_ENTITY_TYPES.byKey.OutlineNode) ||
    acc.typeWideDirty.has(CORE_ENTITY_TYPES.byKey.Document) ||
    (acc.deletedOutlineNodeIds.size > 0 &&
      acc.deletedDocumentIds.size === 0 &&
      acc.outlineDocIds.size === 0);

  const commentsTypeWide =
    reset || acc.typeWideDirty.has(CORE_ENTITY_TYPES.byKey.EntityComment) || acc.idsByType.has("entity_comment");

  const dailyDirty =
    reset ||
    outlineNodesTypeWide ||
    acc.dirtyTypes.has(CORE_ENTITY_TYPES.byKey.OutlineNode) ||
    acc.dirtyTypes.has(CORE_ENTITY_TYPES.byKey.Document) ||
    acc.dirtyTypes.has(CORE_ENTITY_TYPES.byKey.Space);

  return {
    reset,
    isEmpty: !reset && acc.dirtyTypes.size === 0,
    dirtyTypes: acc.dirtyTypes,
    typeWideDirty: acc.typeWideDirty,
    idsByType: acc.idsByType,
    deletedIdsByType: acc.deletedIdsByType,
    replaceKeys: delta.replaceKeys ? new Set(delta.replaceKeys) : new Set<string>(),
    authoritativeReplace: delta.authoritativeReplace === true,
    documentIds: acc.documentIds,
    deletedDocumentIds: acc.deletedDocumentIds,
    deletedSpaceIds: acc.deletedSpaceIds,
    deletedProjectIds: acc.deletedProjectIds,
    outlineDocIds: acc.outlineDocIds,
    outlineNodesTypeWide,
    commentTargetDocIds: acc.commentTargetDocIds,
    commentsTypeWide,
    dailyDirty,
    dailyDates,
    customTypes: acc.customTypes,
  };
}

function getCollectionToken(queryKey: readonly unknown[]): string | null {
  return Array.isArray(queryKey) && queryKey[0] === "inkade" && typeof queryKey[1] === "string"
    ? queryKey[1]
    : null;
}

type DirtyQueryMatcher = (
  query: Query,
  dirty: ResolvedDirtyDelta,
  key: readonly unknown[],
) => boolean;

const matchDocumentDetail: DirtyQueryMatcher = (_q, dirty, key) => {
  if (dirty.typeWideDirty.has(CORE_ENTITY_TYPES.byKey.Document)) return true;
  const docId = typeof key[2] === "string" ? (key[2] as DocumentId) : null;
  return docId ? dirty.documentIds.has(docId) : dirty.dirtyTypes.has(CORE_ENTITY_TYPES.byKey.Document);
};

const matchDocumentDerived: DirtyQueryMatcher = (_q, dirty, key) => {
  const token = key[1];
  if (dirty.typeWideDirty.has(CORE_ENTITY_TYPES.byKey.Document) || dirty.dirtyTypes.has(CORE_ENTITY_TYPES.byKey.EntityLink)) return true;
  if (token === "artifacts" && dirty.dirtyTypes.has(CORE_ENTITY_TYPES.byKey.DocumentArtifact)) return true;
  if (token === "pdf-asset-doc" && dirty.dirtyTypes.has(CORE_ENTITY_TYPES.byKey.DocumentAsset)) return true;
  const docId = typeof key[2] === "string" ? (key[2] as DocumentId) : null;
  return docId ? dirty.documentIds.has(docId) : dirty.dirtyTypes.has(CORE_ENTITY_TYPES.byKey.Document);
};

const matchDailyOutline: DirtyQueryMatcher = (query, dirty, key) => {
  if (!dirty.dailyDirty) return false;
  if (dirty.outlineNodesTypeWide || dirty.typeWideDirty.has(CORE_ENTITY_TYPES.byKey.Document)) return true;
  const dateKey = typeof key[2] === "string" ? key[2] : null;
  if (dateKey && dirty.dailyDates.has(dateKey)) return true;
  const cached = query.state.data;
  if (isPlainRecord(cached) && isPlainRecord(cached.document) && typeof cached.document.id === "string") {
    const cachedDocId = cached.document.id as DocumentId;
    return dirty.documentIds.has(cachedDocId) || dirty.outlineDocIds.has(cachedDocId);
  }
  return dirty.documentIds.size > 0 || dirty.outlineDocIds.size > 0;
};

const matchTaskDetailOrSubresource: DirtyQueryMatcher = (query, dirty, key) => {
  if (dirty.deletedSpaceIds.size > 0 || dirty.deletedDocumentIds.size > 0) return true;
  const token = key[1];
  if (token === "task-reminders" && dirty.dirtyTypes.has(CORE_ENTITY_TYPES.byKey.TaskReminder)) return true;
  if (token === "task-focus-sessions" && dirty.dirtyTypes.has(CORE_ENTITY_TYPES.byKey.FocusSession)) return true;
  const taskId = typeof key[2] === "string" ? key[2] : null;
  if (taskId && dirty.idsByType.get("task")?.has(taskId)) return true;
  if (dirty.deletedProjectIds.size > 0) {
    const cached = query.state.data;
    if (isPlainRecord(cached) && typeof cached.projectId === "string") {
      return dirty.deletedProjectIds.has(cached.projectId);
    }
    return true;
  }
  return dirty.typeWideDirty.has(CORE_ENTITY_TYPES.byKey.Task);
};

const matchEntityCommentsList: DirtyQueryMatcher = (_q, dirty, key) => {
  if (dirty.commentsTypeWide) return true;
  const filter = isPlainRecord(key[2]) ? key[2] : null;
  if (filter && typeof filter.targetId === "string") {
    return dirty.commentTargetDocIds.has(filter.targetId as DocumentId);
  }
  return dirty.deletedDocumentIds.size > 0;
};

const matchSpaceScoped: DirtyQueryMatcher = (_q, dirty, key) => {
  if (dirty.typeWideDirty.has(CORE_ENTITY_TYPES.byKey.Space)) return true;
  if (key[1] === "space-summary" && (dirty.dirtyTypes.has(CORE_ENTITY_TYPES.byKey.Document) || dirty.dirtyTypes.has(CORE_ENTITY_TYPES.byKey.Task))) {
    return true;
  }
  const spaceId = typeof key[2] === "string" ? key[2] : null;
  return spaceId ? (dirty.idsByType.get("space")?.has(spaceId) ?? false) : false;
};

const matchProjectDetail: DirtyQueryMatcher = (_q, dirty, key) => {
  if (dirty.typeWideDirty.has(CORE_ENTITY_TYPES.byKey.Project) || dirty.dirtyTypes.has(CORE_ENTITY_TYPES.byKey.Task) || dirty.dirtyTypes.has(CORE_ENTITY_TYPES.byKey.ProjectMilestone)) {
    return true;
  }
  const projectId = typeof key[2] === "string" ? key[2] : null;
  return projectId ? (dirty.idsByType.get("project")?.has(projectId) ?? false) : false;
};

const hasAnyDirtyType =
  (types: readonly OpenEntityType[]): DirtyQueryMatcher =>
  (_q, dirty) =>
    types.some((t) => dirty.dirtyTypes.has(t) || dirty.typeWideDirty.has(t));

const DIRTY_TOKEN_MATCHERS: Readonly<Record<string, DirtyQueryMatcher>> = {
  document: matchDocumentDetail,
  revisions: matchDocumentDerived,
  backlinks: matchDocumentDerived,
  "related-documents": matchDocumentDerived,
  "document-graph": matchDocumentDerived,
  "unlinked-mentions": matchDocumentDerived,
  "pdf-asset-doc": matchDocumentDerived,
  artifacts: matchDocumentDerived,
  "outline-nodes": (_q, dirty, key) => {
    if (dirty.outlineNodesTypeWide) return true;
    const docId = typeof key[2] === "string" ? (key[2] as DocumentId) : null;
    return docId ? dirty.outlineDocIds.has(docId) : dirty.dirtyTypes.has(CORE_ENTITY_TYPES.byKey.OutlineNode);
  },
  daily: matchDailyOutline,
  documents: hasAnyDirtyType(["document", "entity_tag", "object_blob"]),
  "inbox-feed": hasAnyDirtyType(["document", "task", "entity_comment"]),
  task: matchTaskDetailOrSubresource,
  "task-subtasks": matchTaskDetailOrSubresource,
  "task-reminders": matchTaskDetailOrSubresource,
  "task-focus-sessions": matchTaskDetailOrSubresource,
  "task-assignments": matchTaskDetailOrSubresource,
  tasks: (_q, dirty) =>
    dirty.deletedDocumentIds.size > 0 ||
    dirty.deletedProjectIds.size > 0 ||
    hasAnyDirtyType(["task", "task_reminder", "focus_session"])(_q, dirty, []),
  projects: hasAnyDirtyType(["project", "project_milestone", "task"]),
  "project-milestones": hasAnyDirtyType(["project", "project_milestone", "task"]),
  "project-guidance": hasAnyDirtyType(["project", "project_milestone", "task"]),
  project: matchProjectDetail,
  spaces: hasAnyDirtyType(["space"]),
  space: matchSpaceScoped,
  "space-summary": matchSpaceScoped,
  "workflow-states": hasAnyDirtyType(["workflow_state"]),
  "workflow-state": hasAnyDirtyType(["workflow_state"]),
  "entity-comments": matchEntityCommentsList,
  "entity-comment": (_q, dirty, key) => {
    if (dirty.typeWideDirty.has(CORE_ENTITY_TYPES.byKey.EntityComment) || dirty.deletedDocumentIds.size > 0) return true;
    const id = typeof key[2] === "string" ? key[2] : null;
    return id ? (dirty.idsByType.get("entity_comment")?.has(id) ?? false) : false;
  },
  "entity-comment-threads": (_q, dirty, key) => {
    if (dirty.commentsTypeWide) return true;
    const targetId = typeof key[3] === "string" ? key[3] : null;
    return targetId ? dirty.commentTargetDocIds.has(targetId as DocumentId) : dirty.deletedDocumentIds.size > 0;
  },
  "entity-links": hasAnyDirtyType(["entity_link"]),
  tags: hasAnyDirtyType(["workspace_tag", "entity_tag", "document"]),
  "entity-tags": hasAnyDirtyType(["workspace_tag", "entity_tag"]),
  attachments: hasAnyDirtyType(["attachment_meta", "object_blob", "document_asset"]),
  attachment: hasAnyDirtyType(["attachment_meta", "object_blob", "document_asset"]),
  "entity-attachments": hasAnyDirtyType(["attachment_meta", "object_blob", "document_asset"]),
  "property-schemas": hasAnyDirtyType(["entity_property_schema", "object_type"]),
  templates: hasAnyDirtyType(["document_template"]),
  "saved-views": hasAnyDirtyType(["saved_view"]),
  "workspace-summary": (_q, dirty) => dirty.dirtyTypes.size > 0,
  "entities-query": (_q, dirty) =>
    dirty.deletedSpaceIds.size > 0 ||
    dirty.customTypes.size > 0 ||
    dirty.dirtyTypes.has(CORE_ENTITY_TYPES.byKey.ObjectType) ||
    dirty.dirtyTypes.has(CORE_ENTITY_TYPES.byKey.EntityPropertySchema),
  "schema-discover": (_q, dirty) =>
    dirty.deletedSpaceIds.size > 0 ||
    dirty.customTypes.size > 0 ||
    dirty.dirtyTypes.has(CORE_ENTITY_TYPES.byKey.ObjectType) ||
    dirty.dirtyTypes.has(CORE_ENTITY_TYPES.byKey.EntityPropertySchema),
  "view-query": (_q, dirty) =>
    dirty.deletedSpaceIds.size > 0 ||
    dirty.customTypes.size > 0 ||
    hasAnyDirtyType(["saved_view", "document", "task", "entity_property_schema"])(_q, dirty, []),
  "thread-bindings": (_q, dirty) =>
    dirty.dirtyTypes.has(CORE_ENTITY_TYPES.byKey.ThreadBinding) ||
    dirty.deletedSpaceIds.size > 0 ||
    dirty.deletedDocumentIds.size > 0,
  "calendar-events": (_q, dirty) =>
    dirty.dirtyTypes.has(CORE_ENTITY_TYPES.byKey.CalendarEvent) ||
    dirty.dirtyTypes.has(CORE_ENTITY_TYPES.byKey.Task) ||
    dirty.deletedSpaceIds.size > 0 ||
    dirty.deletedDocumentIds.size > 0 ||
    dirty.deletedProjectIds.size > 0,
  "calendar-subscriptions": (_q, dirty) => dirty.dirtyTypes.has(CORE_ENTITY_TYPES.byKey.CalendarEvent),
  "context-packs": (_q, dirty) => dirty.dirtyTypes.has(CORE_ENTITY_TYPES.byKey.ContextPack),
  "context-pack": (_q, dirty) => dirty.dirtyTypes.has(CORE_ENTITY_TYPES.byKey.ContextPack),
};

/**
 * Returns the read-only list of query collection tokens (`queryKey[1]`) covered by
 * `DIRTY_TOKEN_MATCHERS` for incremental delta invalidation and reconciliation.
 */
export function getRegisteredDirtyMatcherTokens(): readonly string[] {
  return Object.keys(DIRTY_TOKEN_MATCHERS);
}

/**
 * Determines whether a cached TanStack `Query` matches `dirty` for active reconciliation or
 * synchronous `refetchType: "none"` inactive staleness marking.
 */
export function matchesDirtySyncedQuery(query: Query, dirty: ResolvedDirtyDelta): boolean {
  const key = query.queryKey;
  const token = getCollectionToken(key);
  if (!token) {
    return false;
  }
  if (dirty.reset) {
    return (
      ALL_SYNCED_COLLECTION_TOKENS.has(token) ||
      token === "entities-query" ||
      token === "schema-discover"
    );
  }
  const matcher = DIRTY_TOKEN_MATCHERS[token];
  return matcher ? matcher(query, dirty, key) : false;
}
