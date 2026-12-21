import type {
  DocumentId,
  EntityRef,
  OpenEntityType,
  SyncEntityType,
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
import type { InvalidationSink } from "../../query-invalidations.ts";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";

/**
 * Exhaustive Sync V3 entity union replicated into client SQLite and tracked by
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

export interface SyncedEntityCacheDescriptor {
  /** QueryKey collection tokens (`queryKey[1]`) cached/affected by this entity type. */
  readonly collectionTokens: readonly string[];
  /** Whether SSE `entity.changed` events coalesce into `SyncEngine.triggerPoke()` when SyncEngine is active. */
  readonly sseCoalescedViaSyncEngine: boolean;
  /** Whether steady-state online reads for this entity use SQLite Replica-First + dynamic `Infinity` staleTime. */
  readonly replicaFirstPrimaryRead: boolean;
  /** Child entity domains requiring cascade fan-out when `deleteByRoot` removes this root. */
  readonly cascadeDeleteDependents?: readonly ReplicaFirstSyncedEntityType[] | undefined;
  /** Emits derived/online-only cache invalidations (e.g., `backlinks`, `revisions`, `search`) when settled. */
  readonly invalidateOnlineDerived?: (
    collector: InvalidationSink,
    dirtyIds: ReadonlySet<string>,
  ) => void;
}

export const SYNCED_ENTITY_CACHE_REGISTRY = {
  workspace: {
    collectionTokens: ["workspace-summary", "bootstrap"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: false,
    invalidateOnlineDerived: (collector) => {
      inkadeInvalidations.workspaceCounters(collector);
    },
  },
  object_type: {
    collectionTokens: ["schema-discover", "entities-query", "property-schemas"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: false,
    invalidateOnlineDerived: (collector) => {
      inkadeInvalidations.customObjectChanged(collector);
    },
  },
  space: {
    collectionTokens: ["spaces", "space", "space-summary", "workspace-summary"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    cascadeDeleteDependents: [
      "document",
      "outline_node",
      "task",
      "project",
      "project_milestone",
      "workflow_state",
      "entity_tag",
      "entity_comment",
      "entity_link",
      "entity_property_schema",
      "object_blob",
      "attachment_meta",
      "document_template",
      "saved_view",
      "workspace_tag",
    ],
    invalidateOnlineDerived: (collector, dirtyIds) => {
      for (const spaceId of dirtyIds) {
        inkadeInvalidations.spaceChanged(collector, asSpaceId(spaceId));
      }
      if (dirtyIds.size === 0) {
        inkadeInvalidations.spaceChanged(collector);
      }
      inkadeInvalidations.workspaceCounters(collector);
    },
  },
  workflow_state: {
    collectionTokens: ["workflow-states", "workflow-state"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    invalidateOnlineDerived: (collector) => {
      inkadeInvalidations.workflowStateChanged(collector);
    },
  },
  project: {
    collectionTokens: ["projects", "project", "project-milestones", "project-guidance", "workspace-summary"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    cascadeDeleteDependents: ["project_milestone", "task"],
    invalidateOnlineDerived: (collector, dirtyIds) => {
      for (const projectId of dirtyIds) {
        inkadeInvalidations.projectChanged(collector, asProjectId(projectId));
      }
      if (dirtyIds.size === 0) {
        inkadeInvalidations.projectChanged(collector);
      }
      inkadeInvalidations.workspaceCounters(collector);
    },
  },
  project_milestone: {
    collectionTokens: ["project-milestones", "projects", "project"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    invalidateOnlineDerived: (collector) => {
      inkadeInvalidations.projectMilestonesChanged(collector);
    },
  },
  document: {
    collectionTokens: [
      "document",
      "documents",
      "daily",
      "outline-nodes",
      "inbox-feed",
      "workspace-summary",
      "revisions",
      "revision-diff",
      "backlinks",
      "related-documents",
      "document-graph",
      "unlinked-mentions",
      "share-links",
      "artifacts",
      "pdf-asset-doc",
      "entity-tags",
      "tags",
      "view-query",
      "search",
      "unified-search",
      "semantic-search",
    ],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    cascadeDeleteDependents: [
      "outline_node",
      "entity_comment",
      "task",
      "entity_link",
      "entity_tag",
      "object_blob",
      "attachment_meta",
    ],
    invalidateOnlineDerived: (collector, dirtyIds) => {
      inkadeInvalidations.documentChanged(collector);
      inkadeInvalidations.inboxFeedChanged(collector);
      inkadeInvalidations.workspaceCounters(collector);
      inkadeInvalidations.searchIndex(collector);
      collector.invalidateQueries({ queryKey: inkadeQueryKeys.viewQueryPrefix() });
      collector.invalidateQueries({ queryKey: inkadeQueryKeys.relatedDocumentsPrefix() });
      collector.invalidateQueries({ queryKey: inkadeQueryKeys.documentGraphPrefix() });
      collector.invalidateQueries({ queryKey: inkadeQueryKeys.unlinkedMentionsPrefix() });
      collector.invalidateQueries({ queryKey: inkadeQueryKeys.shareLinksPrefix() });
      for (const documentId of dirtyIds) {
        inkadeInvalidations.graph(collector, documentId as DocumentId);
        collector.invalidateQueries({ queryKey: inkadeQueryKeys.revisions(documentId as DocumentId) });
        collector.invalidateQueries({ queryKey: inkadeQueryKeys.backlinks(documentId as DocumentId) });
        collector.invalidateQueries({ queryKey: inkadeQueryKeys.artifacts(documentId as DocumentId) });
        collector.invalidateQueries({
          queryKey: inkadeQueryKeys.pdfAssetByDocument(documentId as DocumentId),
        });
      }
    },
  },
  outline_node: {
    collectionTokens: ["outline-nodes", "daily", "inbox-feed", "workspace-summary", "search", "unified-search", "semantic-search"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    invalidateOnlineDerived: (collector) => {
      inkadeInvalidations.searchIndex(collector);
      inkadeInvalidations.workspaceCounters(collector);
    },
  },
  task: {
    collectionTokens: [
      "tasks",
      "task",
      "task-subtasks",
      "task-reminders",
      "task-focus-sessions",
      "task-assignments",
      "projects",
      "project",
      "inbox-feed",
      "calendar-events",
      "workspace-summary",
      "view-query",
    ],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    invalidateOnlineDerived: (collector, dirtyIds) => {
      for (const taskId of dirtyIds) {
        inkadeInvalidations.taskChanged(collector, asTaskId(taskId));
      }
      if (dirtyIds.size === 0) {
        inkadeInvalidations.taskChanged(collector);
      }
      inkadeInvalidations.inboxFeedChanged(collector);
      inkadeInvalidations.workspaceCounters(collector);
    },
  },
  entity_tag: {
    collectionTokens: ["tags", "entity-tags", "documents", "tasks", "workspace-summary"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    invalidateOnlineDerived: (collector) => {
      inkadeInvalidations.tagsChanged(collector);
      inkadeInvalidations.workspaceCounters(collector);
    },
  },
  entity_comment: {
    collectionTokens: ["entity-comments", "entity-comment", "entity-comment-threads", "inbox-feed"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    invalidateOnlineDerived: (collector) => {
      inkadeInvalidations.entityCommentChanged(collector);
      inkadeInvalidations.inboxFeedChanged(collector);
    },
  },
  entity_link: {
    collectionTokens: ["entity-links", "backlinks", "document-graph", "related-documents"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    invalidateOnlineDerived: (collector) => {
      inkadeInvalidations.entityLinkChanged(collector);
    },
  },
  object_blob: {
    collectionTokens: ["attachments", "attachment", "entity-attachments", "documents", "document"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: false,
    invalidateOnlineDerived: (collector) => {
      inkadeInvalidations.attachmentBound(collector);
    },
  },
  entity_property_schema: {
    collectionTokens: ["property-schemas", "schema-discover", "entities-query", "view-query"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    invalidateOnlineDerived: (collector) => {
      inkadeInvalidations.propertySchemaChanged(collector);
    },
  },
  document_template: {
    collectionTokens: ["templates"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    invalidateOnlineDerived: (collector) => {
      collector.invalidateQueries({ queryKey: inkadeQueryKeys.templatesPrefix() });
    },
  },
  saved_view: {
    collectionTokens: ["saved-views", "view-query"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    invalidateOnlineDerived: (collector) => {
      collector.invalidateQueries({ queryKey: inkadeQueryKeys.savedViews() });
      collector.invalidateQueries({ queryKey: inkadeQueryKeys.viewQueryPrefix() });
    },
  },
  workspace_tag: {
    collectionTokens: ["tags", "entity-tags"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: true,
    invalidateOnlineDerived: (collector) => {
      inkadeInvalidations.tagsChanged(collector);
    },
  },
  user_preferences: {
    collectionTokens: ["preferences"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: false,
    invalidateOnlineDerived: (collector) => {
      collector.invalidateQueries({ queryKey: inkadeQueryKeys.preferences() });
    },
  },
  attachment_meta: {
    collectionTokens: ["attachments", "attachment", "entity-attachments"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: false,
    invalidateOnlineDerived: (collector) => {
      inkadeInvalidations.attachmentBound(collector);
    },
  },
  document_asset: {
    collectionTokens: ["attachments", "entity-attachments", "pdf-assets", "pdf-asset-doc", "pdf-asset"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: false,
    invalidateOnlineDerived: (collector) => {
      inkadeInvalidations.attachmentBound(collector);
      collector.invalidateQueries({ queryKey: inkadeQueryKeys.pdfAssets() });
      collector.invalidateQueries({ queryKey: inkadeQueryKeys.pdfAssetByDocumentPrefix() });
    },
  },
  document_artifact: {
    collectionTokens: ["artifacts", "artifact"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: false,
    invalidateOnlineDerived: (collector) => {
      collector.invalidateQueries({ queryKey: inkadeQueryKeys.artifactsPrefix() });
      collector.invalidateQueries({ queryKey: inkadeQueryKeys.artifactPrefix() });
    },
  },
  thread_binding: {
    collectionTokens: ["thread-bindings"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: false,
    invalidateOnlineDerived: (collector) => {
      collector.invalidateQueries({ queryKey: inkadeQueryKeys.threadBindingsPrefix() });
    },
  },
  calendar_event: {
    collectionTokens: ["calendar-events", "calendar-subscriptions"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: false,
    invalidateOnlineDerived: (collector) => {
      collector.invalidateQueries({ queryKey: inkadeQueryKeys.calendarEventsPrefix() });
      collector.invalidateQueries({ queryKey: inkadeQueryKeys.calendarSubscriptions() });
    },
  },
  context_pack: {
    collectionTokens: ["context-packs", "context-pack"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: false,
    invalidateOnlineDerived: (collector) => {
      collector.invalidateQueries({ queryKey: inkadeQueryKeys.contextPacks() });
      collector.invalidateQueries({ queryKey: inkadeQueryKeys.contextPackPrefix() });
    },
  },
  task_reminder: {
    collectionTokens: ["task-reminders", "tasks", "task"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: false,
    invalidateOnlineDerived: (collector) => {
      inkadeInvalidations.taskChanged(collector);
    },
  },
  focus_session: {
    collectionTokens: ["task-focus-sessions", "tasks", "task"],
    sseCoalescedViaSyncEngine: true,
    replicaFirstPrimaryRead: false,
    invalidateOnlineDerived: (collector) => {
      inkadeInvalidations.taskChanged(collector);
    },
  },
} as const satisfies Record<ReplicaFirstSyncedEntityType, SyncedEntityCacheDescriptor>;

const ALL_SYNCED_COLLECTION_TOKENS: ReadonlySet<string> = new Set([
  ...Object.values(SYNCED_ENTITY_CACHE_REGISTRY).flatMap((entry) => entry.collectionTokens),
]);

/**
 * Returns `true` when `entityType` is covered by Sync V3 replication (either a registered built-in
 * `ReplicaFirstSyncedEntityType` or a `custom:*` open object type).
 */
export function isSyncV3CoveredEntityKind(entityType: string): boolean {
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
