import { CORE_ENTITY_TYPES, type EntityType } from "./domain-constants-pure.ts";
import { defineLiteralSet, defineLiteralSubset } from "./domain-literals.ts";
import { ID_PREFIXES, type IdPrefix } from "./ids-pure.ts";
import {
  isCustomEntityType,
  type CustomEntityType,
} from "./open-objects/custom-entity-type-pure.ts";
import type { ObjectCapability, ObjectEngineTrait, OpenEntityType } from "./open-objects/types.ts";
import {
  PROTOCOL_LITE_ENTITY_TYPES,
  type ProtocolLiteEntityType,
} from "./protocol-lite.ts";
import { sha256Hex } from "./sync/hash.ts";

export { CORE_ENTITY_TYPES, type EntityType };

export const ENTITY_SYNC_CLASSES = /*#__PURE__*/ defineLiteralSet(["A", "B", "derived"]);
export type EntitySyncClass = (typeof ENTITY_SYNC_CLASSES.values)[number];
export type EntityDependencyTier = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface EntityCascadeRule {
  readonly entityType: ProtocolLiteEntityType;
  readonly viaField: string;
}

export interface EntityTagReferenceSite {
  readonly kind: "column" | "json_path";
  readonly table: string;
  readonly path?: string | undefined;
  readonly scope: "row" | "workspace";
}

export interface EntitySyncMetadata {
  readonly entityType: OpenEntityType;
  readonly idPrefix: IdPrefix | null;
  readonly syncClass: EntitySyncClass;
  readonly dependencyTier: EntityDependencyTier;
  readonly cvrRoot: boolean;
  readonly spaceScoped: boolean;
  readonly workspaceScoped: boolean;
  readonly supportsScope: boolean;
  readonly supportsTags: boolean;
  readonly supportsTagScope: boolean;
  readonly supportsLinks: boolean;
  readonly supportsAttachments: boolean;
  readonly supportsComments: boolean;
  readonly supportsCustomProperties: boolean;
  readonly supportsThreads: boolean;
  readonly supportsSearch: boolean;
  readonly supportsTrustTier: boolean;
  readonly supportsReversibleUndo: boolean;
  readonly cascadeOnDelete: readonly EntityCascadeRule[];
  readonly restoreChildScopes: readonly string[];
}

export interface EntityModuleDescriptor<T extends EntityType = EntityType>
  extends EntitySyncMetadata {
  readonly entityType: T;
  readonly labelKey: `entities.${T}`;
  readonly tagReferenceSites: readonly EntityTagReferenceSite[];
  readonly filterDimensions: readonly string[];
  readonly sortableFields: readonly string[];
}

type EntityCapFlag = Exclude<ObjectCapability, ObjectEngineTrait>;
type EntityCapFlags = { readonly [K in EntityCapFlag]?: true };

interface CompactDescriptorOptions {
  readonly workspaceScoped?: boolean | undefined;
  readonly caps?: EntityCapFlags | undefined;
  readonly cascadeOnDelete?: readonly EntityCascadeRule[] | undefined;
  readonly restoreChildScopes?: readonly string[] | undefined;
  readonly tagReferenceSites?: readonly EntityTagReferenceSite[] | undefined;
  readonly filterDimensions?: readonly string[] | undefined;
  readonly sortableFields?: readonly string[] | undefined;
}

const T = CORE_ENTITY_TYPES.byKey;
const P = PROTOCOL_LITE_ENTITY_TYPES.byKey;
const S = ENTITY_SYNC_CLASSES.byKey;

function desc<TEntity extends EntityType>(
  entityType: TEntity,
  idPrefix: IdPrefix | null,
  labelKey: `entities.${TEntity}`,
  syncClass: EntitySyncClass,
  dependencyTier: EntityDependencyTier,
  opts: CompactDescriptorOptions = {},
): EntityModuleDescriptor<TEntity> {
  const caps = opts.caps;
  return {
    entityType, idPrefix, labelKey, syncClass, dependencyTier,
    cvrRoot: caps?.cvrRoot === true,
    spaceScoped: caps?.spaceScoped === true,
    workspaceScoped: opts.workspaceScoped ?? true,
    supportsScope: caps?.scope === true,
    supportsTags: caps?.tags === true,
    supportsTagScope: caps?.tagScope === true,
    supportsLinks: caps?.links === true,
    supportsAttachments: caps?.attachments === true,
    supportsComments: caps?.comments === true,
    supportsCustomProperties: caps?.customProperties === true,
    supportsThreads: caps?.threads === true,
    supportsSearch: caps?.search === true,
    supportsTrustTier: caps?.trustTier === true,
    supportsReversibleUndo: caps?.reversibleUndo === true,
    cascadeOnDelete: opts.cascadeOnDelete ?? [],
    restoreChildScopes: opts.restoreChildScopes ?? [],
    tagReferenceSites: opts.tagReferenceSites ?? [],
    filterDimensions: opts.filterDimensions ?? [],
    sortableFields: opts.sortableFields ?? [],
  };
}

/**
 * Zod-free canonical entity registry metadata shared across `@inkade/core`,
 * `@inkade/core/pure`, and lightweight sync/SDK runtimes.
 */
export const ENTITY_REGISTRY: { readonly [K in EntityType]: EntityModuleDescriptor<K> } = {
  workspace: desc(T.Workspace, ID_PREFIXES.workspace, "entities.workspace", S.A, 0, {
    tagReferenceSites: [
      { kind: "json_path", table: "api_tokens", path: "$.scope_json.tagAllowlist", scope: "workspace" },
      { kind: "json_path", table: "agent_briefing_jobs", path: "$.target_config_json.tags", scope: "workspace" },
      { kind: "json_path", table: "ingest_webhooks", path: "$.tags_json", scope: "workspace" },
    ],
  }),
  object_type: desc(T.ObjectType, null, "entities.object_type", S.A, 1, {
    caps: { scope: true },
    filterDimensions: ["typeId", "builtIn", "allowAgentWrite"],
    sortableFields: ["name", "updatedAt", "createdAt"],
  }),
  space: desc(T.Space, ID_PREFIXES.space, "entities.space", S.A, 1, {
    caps: { cvrRoot: true, spaceScoped: true, scope: true, reversibleUndo: true },
    cascadeOnDelete: [
      { entityType: P.WorkflowState, viaField: "scopeId" },
      { entityType: P.Project, viaField: "spaceId" },
      { entityType: P.Document, viaField: "spaceId" },
      { entityType: P.Task, viaField: "spaceId" },
      { entityType: P.EntityTag, viaField: "spaceId" },
      { entityType: P.EntityComment, viaField: "spaceId" },
      { entityType: P.EntityLink, viaField: "srcSpaceId" },
      { entityType: P.ObjectBlob, viaField: "spaceId" },
      { entityType: P.EntityPropertySchema, viaField: "spaceId" },
    ],
    restoreChildScopes: [T.WorkflowState, T.Project, T.Document, T.Task, T.EntityPropertySchema],
    sortableFields: ["sortOrder", "name", "updatedAt"],
  }),
  workflow_state: desc(T.WorkflowState, ID_PREFIXES.workflowState, "entities.workflow_state", S.A, 2, {
    caps: { scope: true, reversibleUndo: true },
    filterDimensions: ["scopeType", "scopeId", "category"],
    sortableFields: ["position", "name"],
  }),
  project: desc(T.Project, ID_PREFIXES.project, "entities.project", S.A, 3, {
    caps: {
      cvrRoot: true, spaceScoped: true, scope: true, tags: true, tagScope: true,
      links: true, attachments: true, comments: true, customProperties: true,
      threads: true, search: true, reversibleUndo: true,
    },
    cascadeOnDelete: [
      { entityType: P.ProjectMilestone, viaField: "projectId" },
      { entityType: P.WorkflowState, viaField: "scopeId" },
      { entityType: P.EntityTag, viaField: "entityId" },
      { entityType: P.EntityComment, viaField: "targetId" },
      { entityType: P.EntityLink, viaField: "srcId" },
      { entityType: P.ObjectBlob, viaField: "objectId" },
      { entityType: P.EntityPropertySchema, viaField: "scopeId" },
    ],
    restoreChildScopes: [
      T.ProjectMilestone, T.EntityTag, T.EntityComment,
      T.EntityLink, T.ObjectBlob, T.EntityPropertySchema,
    ],
    filterDimensions: ["spaceId", "status", "leadId", "tag"],
    sortableFields: ["sortOrder", "name", "targetDate", "updatedAt", "createdAt"],
  }),
  project_milestone: desc(T.ProjectMilestone, ID_PREFIXES.projectMilestone, "entities.project_milestone", S.A, 4, {
    caps: { spaceScoped: true, scope: true, reversibleUndo: true },
    filterDimensions: ["projectId", "completedAt"],
    sortableFields: ["sortOrder", "targetDate", "name"],
  }),
  document: desc(T.Document, ID_PREFIXES.document, "entities.document", S.A, 4, {
    caps: {
      cvrRoot: true, spaceScoped: true, scope: true, tags: true, tagScope: true,
      links: true, attachments: true, comments: true, customProperties: true,
      threads: true, search: true, trustTier: true, reversibleUndo: true,
    },
    cascadeOnDelete: [
      { entityType: P.OutlineNode, viaField: "documentId" },
      { entityType: P.EntityTag, viaField: "entityId" },
      { entityType: P.EntityComment, viaField: "targetId" },
      { entityType: P.EntityLink, viaField: "srcId" },
      { entityType: P.ObjectBlob, viaField: "objectId" },
      { entityType: P.DocumentAsset, viaField: "companionDocumentId" },
      { entityType: P.DocumentArtifact, viaField: "documentId" },
      { entityType: P.ThreadBinding, viaField: "targetId" },
    ],
    restoreChildScopes: [
      T.OutlineNode, T.EntityTag, T.EntityComment, T.EntityLink,
      T.ObjectBlob, T.DocumentAsset, T.DocumentArtifact, T.ThreadBinding,
    ],
    filterDimensions: ["spaceId", "kind", "docStatus", "tag", "pinned", "unreadAgentUpdate", "trustTier", "dailyDate"],
    sortableFields: ["updatedAt", "createdAt", "title", "kind"],
  }),
  outline_node: desc(T.OutlineNode, ID_PREFIXES.outlineNode, "entities.outline_node", S.A, 5, {
    caps: {
      spaceScoped: true, scope: true, tags: true, tagScope: true,
      links: true, attachments: true, comments: true, threads: true,
      search: true, reversibleUndo: true,
    },
    cascadeOnDelete: [
      { entityType: P.OutlineNode, viaField: "parentNodeId" },
      { entityType: P.EntityTag, viaField: "entityId" },
      { entityType: P.EntityComment, viaField: "targetId" },
      { entityType: P.EntityLink, viaField: "srcId" },
      { entityType: P.ObjectBlob, viaField: "objectId" },
      { entityType: P.ThreadBinding, viaField: "targetId" },
    ],
    restoreChildScopes: [T.EntityTag, T.EntityComment, T.EntityLink, T.ObjectBlob, T.ThreadBinding],
    sortableFields: ["orderKey", "updatedAt", "createdAt"],
  }),
  task: desc(T.Task, ID_PREFIXES.task, "entities.task", S.A, 5, {
    caps: {
      cvrRoot: true, spaceScoped: true, scope: true, tags: true, tagScope: true,
      links: true, attachments: true, comments: true, customProperties: true,
      threads: true, search: true, trustTier: true, reversibleUndo: true,
    },
    cascadeOnDelete: [
      { entityType: P.Task, viaField: "parentTaskId" },
      { entityType: P.EntityTag, viaField: "entityId" },
      { entityType: P.EntityComment, viaField: "targetId" },
      { entityType: P.EntityLink, viaField: "srcId" },
      { entityType: P.ObjectBlob, viaField: "objectId" },
      { entityType: P.ThreadBinding, viaField: "targetId" },
      { entityType: P.TaskReminder, viaField: "taskId" },
      { entityType: P.FocusSession, viaField: "taskId" },
    ],
    restoreChildScopes: [
      T.EntityTag, T.EntityComment, T.EntityLink, T.ObjectBlob,
      T.ThreadBinding, T.TaskReminder, T.FocusSession,
    ],
    filterDimensions: ["spaceId", "projectId", "milestoneId", "statusId", "statusCategory", "priority", "assigneeId", "delegatedBindingId", "tag", "scheduledDate", "dueDate", "trustTier"],
    sortableFields: ["orderKey", "priority", "dueDate", "scheduledDate", "sequenceNumber", "updatedAt", "createdAt"],
  }),
  entity_tag: desc(T.EntityTag, ID_PREFIXES.entityTag, "entities.entity_tag", S.A, 6, {
    caps: { spaceScoped: true, scope: true, tagScope: true },
    tagReferenceSites: [{ kind: "column", table: "entity_tags", scope: "row" }],
    filterDimensions: ["entityType", "entityId", "tagKey", "spaceId"],
  }),
  entity_comment: desc(T.EntityComment, ID_PREFIXES.entityComment, "entities.entity_comment", S.A, 6, {
    caps: { spaceScoped: true, scope: true, threads: true, search: true, trustTier: true, reversibleUndo: true },
    cascadeOnDelete: [{ entityType: P.EntityComment, viaField: "parentId" }],
    filterDimensions: ["targetType", "targetId", "spaceId", "anchorKind", "color", "status", "trustTier"],
    sortableFields: ["createdAt", "updatedAt"],
  }),
  entity_link: desc(T.EntityLink, ID_PREFIXES.link, "entities.entity_link", S.A, 6, {
    caps: { spaceScoped: true, scope: true, reversibleUndo: true },
    filterDimensions: ["srcType", "srcId", "dstType", "dstId", "relationKind", "reanchorStatus"],
    sortableFields: ["updatedAt", "createdAt"],
  }),
  object_blob: desc(T.ObjectBlob, ID_PREFIXES.entityAttachment, "entities.object_blob", S.A, 6, {
    caps: { spaceScoped: true, scope: true },
    filterDimensions: ["objectType", "objectId", "blobId", "role", "source", "spaceId"],
  }),
  entity_property_schema: desc(T.EntityPropertySchema, ID_PREFIXES.entityPropertySchema, "entities.entity_property_schema", S.A, 2, {
    caps: { scope: true, reversibleUndo: true },
    filterDimensions: ["entityType", "scopeType", "scopeId"],
  }),
  document_template: desc(T.DocumentTemplate, ID_PREFIXES.template, "entities.document_template", S.A, 2, {
    caps: { scope: true },
    sortableFields: ["name", "updatedAt"],
  }),
  saved_view: desc(T.SavedView, ID_PREFIXES.savedView, "entities.saved_view", S.A, 2, {
    caps: { scope: true },
    tagReferenceSites: [{ kind: "json_path", table: "saved_views", path: "$.filter_json", scope: "workspace" }],
    filterDimensions: ["targetEntityType"],
    sortableFields: ["sortOrder", "name", "updatedAt"],
  }),
  workspace_tag: desc(T.WorkspaceTag, null, "entities.workspace_tag", S.A, 2, {
    tagReferenceSites: [{ kind: "column", table: "workspace_tags", scope: "workspace" }],
    sortableFields: ["displayName", "tagKey", "updatedAt"],
  }),
  user_preferences: desc(T.UserPreferences, null, "entities.user_preferences", S.A, 2),
  attachment_meta: desc(T.AttachmentMeta, ID_PREFIXES.attachment, "entities.attachment_meta", S.B, 2, {
    caps: { scope: true },
    cascadeOnDelete: [
      { entityType: P.ObjectBlob, viaField: "blobId" },
      { entityType: P.DocumentAsset, viaField: "attachmentId" },
    ],
    filterDimensions: ["mimeType"],
    sortableFields: ["createdAt", "byteSize", "filename"],
  }),
  document_asset: desc(T.DocumentAsset, ID_PREFIXES.documentAsset, "entities.document_asset", S.B, 5, {
    caps: { spaceScoped: true, scope: true },
    filterDimensions: ["assetKind", "companionDocumentId"],
  }),
  document_artifact: desc(T.DocumentArtifact, ID_PREFIXES.documentArtifact, "entities.document_artifact", S.B, 5, {
    caps: { spaceScoped: true, scope: true },
    filterDimensions: ["documentId"],
    sortableFields: ["updatedAt", "createdAt", "title"],
  }),
  thread_binding: desc(T.ThreadBinding, ID_PREFIXES.threadBinding, "entities.thread_binding", S.B, 6, {
    caps: { spaceScoped: true, scope: true },
    filterDimensions: ["targetType", "targetId", "spaceId", "status", "adeKind"],
    sortableFields: ["lastSyncedAt", "createdAt"],
  }),
  calendar_event: desc(T.CalendarEvent, ID_PREFIXES.calendarEvent, "entities.calendar_event", S.B, 2, {
    filterDimensions: ["subscriptionId", "startAt", "endAt"],
    sortableFields: ["startAt"],
  }),
  context_pack: desc(T.ContextPack, ID_PREFIXES.contextPack, "entities.context_pack", S.B, 2, {
    caps: { scope: true },
    tagReferenceSites: [{ kind: "json_path", table: "context_packs", path: "$.rules_json.tags", scope: "workspace" }],
    sortableFields: ["name", "updatedAt"],
  }),
  task_reminder: desc(T.TaskReminder, ID_PREFIXES.taskReminder, "entities.task_reminder", S.B, 6, {
    caps: { spaceScoped: true, scope: true },
    filterDimensions: ["taskId", "firedAt"],
    sortableFields: ["fireAt"],
  }),
  focus_session: desc(T.FocusSession, ID_PREFIXES.focusSession, "entities.focus_session", S.B, 6, {
    caps: { spaceScoped: true, scope: true },
    filterDimensions: ["taskId", "userId", "completed"],
    sortableFields: ["startedAt"],
  }),
  entity_property_index: desc(T.EntityPropertyIndex, null, "entities.entity_property_index", S.Derived, 6, {
    caps: { spaceScoped: true, scope: true },
    tagReferenceSites: [{ kind: "column", table: "entity_property_index", path: "value_text", scope: "row" }],
    filterDimensions: ["entityType", "fieldKey", "valueText", "valueNumInt", "valueDate", "valueBool"],
  }),
};

export const ENTITY_TYPE_MANIFEST_HASH: string = sha256Hex(
  [...CORE_ENTITY_TYPES.values]
    .sort()
    .map((entityType) => {
      const entry = ENTITY_REGISTRY[entityType];
      return `${entry.entityType}:${entry.idPrefix ?? ""}:${entry.syncClass}:${entry.dependencyTier}:${entry.cvrRoot}`;
    })
    .join("\n"),
);

export const CVR_ROOT_ENTITY_TYPES: readonly ProtocolLiteEntityType[] =
  CORE_ENTITY_TYPES.values.filter(
    (t): t is ProtocolLiteEntityType =>
      ENTITY_REGISTRY[t].cvrRoot && ENTITY_REGISTRY[t].syncClass !== S.Derived,
  );

export const SPACE_SCOPED_ENTITY_TYPES: readonly EntityType[] = CORE_ENTITY_TYPES.values.filter(
  (t) => ENTITY_REGISTRY[t].spaceScoped,
);

export const WORKSPACE_SCOPED_ENTITY_TYPES: readonly EntityType[] = CORE_ENTITY_TYPES.values.filter(
  (t) => ENTITY_REGISTRY[t].workspaceScoped,
);

export const ALL_TAG_REFERENCE_SITES: readonly EntityTagReferenceSite[] =
  CORE_ENTITY_TYPES.values.flatMap((t) => ENTITY_REGISTRY[t].tagReferenceSites);

export function getEntityDescriptor<TEntity extends EntityType>(
  entityType: TEntity,
): EntityModuleDescriptor<TEntity> {
  return ENTITY_REGISTRY[entityType];
}

const ENTITY_DESCRIPTOR_BY_TYPE: ReadonlyMap<string, EntityModuleDescriptor> = new Map(
  CORE_ENTITY_TYPES.values.map((t) => [t, ENTITY_REGISTRY[t]]),
);

const CUSTOM_ENTITY_CASCADE_ON_DELETE: readonly EntityCascadeRule[] = [
  { entityType: P.EntityTag, viaField: "entityId" },
  { entityType: P.EntityComment, viaField: "targetId" },
  { entityType: P.EntityLink, viaField: "srcId" },
  { entityType: P.ObjectBlob, viaField: "objectId" },
  { entityType: P.ThreadBinding, viaField: "targetId" },
];

const CUSTOM_ENTITY_RESTORE_CHILD_SCOPES = /*#__PURE__*/ defineLiteralSubset(CORE_ENTITY_TYPES, [
  "entity_tag",
  "entity_comment",
  "entity_link",
  "object_blob",
  "thread_binding",
]);

function buildCustomEntitySyncMetadata(entityType: CustomEntityType): EntitySyncMetadata {
  return {
    entityType,
    idPrefix: ID_PREFIXES.object,
    syncClass: S.A,
    dependencyTier: 4,
    cvrRoot: true,
    spaceScoped: true,
    workspaceScoped: true,
    supportsScope: true,
    supportsTags: true,
    supportsTagScope: true,
    supportsLinks: true,
    supportsAttachments: true,
    supportsComments: true,
    supportsCustomProperties: true,
    supportsThreads: true,
    supportsSearch: true,
    supportsTrustTier: true,
    supportsReversibleUndo: true,
    cascadeOnDelete: CUSTOM_ENTITY_CASCADE_ON_DELETE,
    restoreChildScopes: CUSTOM_ENTITY_RESTORE_CHILD_SCOPES.values,
  };
}

/**
 * Returns `true` for the 26 static syncable built-in types and any valid `custom:<slug>` type.
 * Fails closed on derived types (`entity_property_index`), retired V2 wire names (`entity_attachment`),
 * prototype keys, and malformed strings.
 */
export function isKnownSyncEntityType(entityType: string): entityType is OpenEntityType {
  return PROTOCOL_LITE_ENTITY_TYPES.is(entityType) || isCustomEntityType(entityType);
}

/**
 * Unified sync metadata lookup covering all 27 built-in types and dynamic `custom:*` open types.
 * Fails closed (`null`) on unknown or malformed entity type strings.
 */
export function getEntitySyncMetadata(entityType: string): EntitySyncMetadata | null {
  const builtIn = ENTITY_DESCRIPTOR_BY_TYPE.get(entityType);
  if (builtIn) return builtIn;
  if (isCustomEntityType(entityType)) return buildCustomEntitySyncMetadata(entityType);
  return null;
}
