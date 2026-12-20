import { defineLiteralSet, defineLiteralSubset } from "./domain-literals.ts";
import { ID_PREFIXES, type IdPrefix } from "./ids-pure.ts";
import {
  isCustomEntityType,
  type CustomEntityType,
} from "./open-objects/custom-entity-type-pure.ts";
import type { OpenEntityType } from "./open-objects/types.ts";
import {
  PROTOCOL_LITE_CLASS_A_ENTITY_TYPES,
  PROTOCOL_LITE_CLASS_B_ENTITY_TYPES,
  PROTOCOL_LITE_ENTITY_TYPES,
  PROTOCOL_LITE_ID_PREFIXES,
  PROTOCOL_LITE_MANIFEST_HASH,
  PROTOCOL_LITE_SYNC_PROTOCOL_VERSION,
  type ProtocolLiteEntityType,
} from "./protocol-lite.ts";
import { sha256Hex } from "./sync/hash.ts";
import { CORE_ENTITY_TYPES, type EntityType } from "./types/common.ts";
import { SYNC_MAX_PROTOCOL_VERSION } from "./types/sync.ts";
import { OBJECT_CAPABILITIES } from "./open-objects/types.ts";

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

type EntityCapFlag =
  | "cvrRoot" | "spaceScoped" | "scope" | "tags" | "tagScope" | "links"
  | "attachments" | "comments" | "customProperties" | "threads"
  | "search" | "trustTier" | "reversibleUndo";

interface CompactDescriptorOptions {
  readonly workspaceScoped?: boolean | undefined;
  readonly caps?: readonly EntityCapFlag[] | undefined;
  readonly cascadeOnDelete?: readonly EntityCascadeRule[] | undefined;
  readonly restoreChildScopes?: readonly string[] | undefined;
  readonly tagReferenceSites?: readonly EntityTagReferenceSite[] | undefined;
  readonly filterDimensions?: readonly string[] | undefined;
  readonly sortableFields?: readonly string[] | undefined;
}

function desc<T extends EntityType>(
  entityType: T,
  idPrefix: IdPrefix | null,
  labelKey: `entities.${T}`,
  syncClass: EntitySyncClass,
  dependencyTier: EntityDependencyTier,
  opts: CompactDescriptorOptions = {},
): EntityModuleDescriptor<T> {
  const caps = new Set<EntityCapFlag>(opts.caps ?? []);
  return {
    entityType, idPrefix, labelKey, syncClass, dependencyTier,
    cvrRoot: caps.has(OBJECT_CAPABILITIES.byKey.CvrRoot),
    spaceScoped: caps.has(OBJECT_CAPABILITIES.byKey.SpaceScoped),
    workspaceScoped: opts.workspaceScoped ?? true,
    supportsScope: caps.has(OBJECT_CAPABILITIES.byKey.Scope),
    supportsTags: caps.has(OBJECT_CAPABILITIES.byKey.Tags),
    supportsTagScope: caps.has(OBJECT_CAPABILITIES.byKey.TagScope),
    supportsLinks: caps.has(OBJECT_CAPABILITIES.byKey.Links),
    supportsAttachments: caps.has(OBJECT_CAPABILITIES.byKey.Attachments),
    supportsComments: caps.has(OBJECT_CAPABILITIES.byKey.Comments),
    supportsCustomProperties: caps.has(OBJECT_CAPABILITIES.byKey.CustomProperties),
    supportsThreads: caps.has(OBJECT_CAPABILITIES.byKey.Threads),
    supportsSearch: caps.has(OBJECT_CAPABILITIES.byKey.Search),
    supportsTrustTier: caps.has(OBJECT_CAPABILITIES.byKey.TrustTier),
    supportsReversibleUndo: caps.has(OBJECT_CAPABILITIES.byKey.ReversibleUndo),
    cascadeOnDelete: opts.cascadeOnDelete ?? [],
    restoreChildScopes: opts.restoreChildScopes ?? [],
    tagReferenceSites: opts.tagReferenceSites ?? [],
    filterDimensions: opts.filterDimensions ?? [],
    sortableFields: opts.sortableFields ?? [],
  };
}

export const ENTITY_REGISTRY: { readonly [K in EntityType]: EntityModuleDescriptor<K> } = {
  workspace: desc("workspace", ID_PREFIXES.workspace, "entities.workspace", "A", 0, {
    tagReferenceSites: [
      { kind: "json_path", table: "api_tokens", path: "$.scope_json.tagAllowlist", scope: "workspace" },
      { kind: "json_path", table: "agent_briefing_jobs", path: "$.target_config_json.tags", scope: "workspace" },
      { kind: "json_path", table: "ingest_webhooks", path: "$.tags_json", scope: "workspace" },
    ],
  }),
  object_type: desc("object_type", null, "entities.object_type", "A", 1, {
    caps: ["scope"],
    filterDimensions: ["typeId", "builtIn", "allowAgentWrite"],
    sortableFields: ["name", "updatedAt", "createdAt"],
  }),
  space: desc("space", ID_PREFIXES.space, "entities.space", "A", 1, {
    caps: ["cvrRoot", "spaceScoped", "scope", "reversibleUndo"],
    cascadeOnDelete: [
      { entityType: "workflow_state", viaField: "scopeId" },
      { entityType: "project", viaField: "spaceId" },
      { entityType: "document", viaField: "spaceId" },
      { entityType: "task", viaField: "spaceId" },
      { entityType: "entity_tag", viaField: "spaceId" },
      { entityType: "entity_comment", viaField: "spaceId" },
      { entityType: "entity_link", viaField: "srcSpaceId" },
      { entityType: "object_blob", viaField: "spaceId" },
      { entityType: "entity_property_schema", viaField: "spaceId" },
    ],
    restoreChildScopes: ["workflow_state", "project", "document", "task", "entity_property_schema"],
    sortableFields: ["sortOrder", "name", "updatedAt"],
  }),
  workflow_state: desc("workflow_state", ID_PREFIXES.workflowState, "entities.workflow_state", "A", 2, {
    caps: ["scope", "reversibleUndo"],
    filterDimensions: ["scopeType", "scopeId", "category"],
    sortableFields: ["position", "name"],
  }),
  project: desc("project", ID_PREFIXES.project, "entities.project", "A", 3, {
    caps: ["cvrRoot", "spaceScoped", "scope", "tags", "tagScope", "links", "attachments", "comments", "customProperties", "threads", "search", "reversibleUndo"],
    cascadeOnDelete: [
      { entityType: "project_milestone", viaField: "projectId" },
      { entityType: "workflow_state", viaField: "scopeId" },
      { entityType: "entity_tag", viaField: "entityId" },
      { entityType: "entity_comment", viaField: "targetId" },
      { entityType: "entity_link", viaField: "srcId" },
      { entityType: "object_blob", viaField: "objectId" },
      { entityType: "entity_property_schema", viaField: "scopeId" },
    ],
    restoreChildScopes: ["project_milestone", "entity_tag", "entity_comment", "entity_link", "object_blob", "entity_property_schema"],
    filterDimensions: ["spaceId", "status", "leadId", "tag"],
    sortableFields: ["sortOrder", "name", "targetDate", "updatedAt", "createdAt"],
  }),
  project_milestone: desc("project_milestone", ID_PREFIXES.projectMilestone, "entities.project_milestone", "A", 4, {
    caps: ["spaceScoped", "scope", "reversibleUndo"],
    filterDimensions: ["projectId", "completedAt"],
    sortableFields: ["sortOrder", "targetDate", "name"],
  }),
  document: desc("document", ID_PREFIXES.document, "entities.document", "A", 4, {
    caps: ["cvrRoot", "spaceScoped", "scope", "tags", "tagScope", "links", "attachments", "comments", "customProperties", "threads", "search", "trustTier", "reversibleUndo"],
    cascadeOnDelete: [
      { entityType: "outline_node", viaField: "documentId" },
      { entityType: "entity_tag", viaField: "entityId" },
      { entityType: "entity_comment", viaField: "targetId" },
      { entityType: "entity_link", viaField: "srcId" },
      { entityType: "object_blob", viaField: "objectId" },
      { entityType: "document_asset", viaField: "companionDocumentId" },
      { entityType: "document_artifact", viaField: "documentId" },
      { entityType: "thread_binding", viaField: "targetId" },
    ],
    restoreChildScopes: ["outline_node", "entity_tag", "entity_comment", "entity_link", "object_blob", "document_asset", "document_artifact", "thread_binding"],
    filterDimensions: ["spaceId", "kind", "docStatus", "tag", "pinned", "unreadAgentUpdate", "trustTier", "dailyDate"],
    sortableFields: ["updatedAt", "createdAt", "title", "kind"],
  }),
  outline_node: desc("outline_node", ID_PREFIXES.outlineNode, "entities.outline_node", "A", 5, {
    caps: ["spaceScoped", "scope", "tags", "tagScope", "links", "attachments", "comments", "threads", "search", "reversibleUndo"],
    cascadeOnDelete: [
      { entityType: "outline_node", viaField: "parentNodeId" },
      { entityType: "entity_tag", viaField: "entityId" },
      { entityType: "entity_comment", viaField: "targetId" },
      { entityType: "entity_link", viaField: "srcId" },
      { entityType: "object_blob", viaField: "objectId" },
      { entityType: "thread_binding", viaField: "targetId" },
    ],
    restoreChildScopes: ["entity_tag", "entity_comment", "entity_link", "object_blob", "thread_binding"],
    sortableFields: ["orderKey", "updatedAt", "createdAt"],
  }),
  task: desc("task", ID_PREFIXES.task, "entities.task", "A", 5, {
    caps: ["cvrRoot", "spaceScoped", "scope", "tags", "tagScope", "links", "attachments", "comments", "customProperties", "threads", "search", "trustTier", "reversibleUndo"],
    cascadeOnDelete: [
      { entityType: "task", viaField: "parentTaskId" },
      { entityType: "entity_tag", viaField: "entityId" },
      { entityType: "entity_comment", viaField: "targetId" },
      { entityType: "entity_link", viaField: "srcId" },
      { entityType: "object_blob", viaField: "objectId" },
      { entityType: "thread_binding", viaField: "targetId" },
      { entityType: "task_reminder", viaField: "taskId" },
      { entityType: "focus_session", viaField: "taskId" },
    ],
    restoreChildScopes: ["entity_tag", "entity_comment", "entity_link", "object_blob", "thread_binding", "task_reminder", "focus_session"],
    filterDimensions: ["spaceId", "projectId", "milestoneId", "statusId", "statusCategory", "priority", "assigneeId", "delegatedBindingId", "tag", "scheduledDate", "dueDate", "trustTier"],
    sortableFields: ["orderKey", "priority", "dueDate", "scheduledDate", "sequenceNumber", "updatedAt", "createdAt"],
  }),
  entity_tag: desc("entity_tag", ID_PREFIXES.entityTag, "entities.entity_tag", "A", 6, {
    caps: ["spaceScoped", "scope", "tagScope"],
    tagReferenceSites: [{ kind: "column", table: "entity_tags", scope: "row" }],
    filterDimensions: ["entityType", "entityId", "tagKey", "spaceId"],
  }),
  entity_comment: desc("entity_comment", ID_PREFIXES.entityComment, "entities.entity_comment", "A", 6, {
    caps: ["spaceScoped", "scope", "threads", "search", "trustTier", "reversibleUndo"],
    cascadeOnDelete: [{ entityType: "entity_comment", viaField: "parentId" }],
    filterDimensions: ["targetType", "targetId", "spaceId", "anchorKind", "color", "status", "trustTier"],
    sortableFields: ["createdAt", "updatedAt"],
  }),
  entity_link: desc("entity_link", ID_PREFIXES.link, "entities.entity_link", "A", 6, {
    caps: ["spaceScoped", "scope", "reversibleUndo"],
    filterDimensions: ["srcType", "srcId", "dstType", "dstId", "relationKind", "reanchorStatus"],
    sortableFields: ["updatedAt", "createdAt"],
  }),
  object_blob: desc("object_blob", ID_PREFIXES.entityAttachment, "entities.object_blob", "A", 6, {
    caps: ["spaceScoped", "scope"],
    filterDimensions: ["objectType", "objectId", "blobId", "role", "source", "spaceId"],
  }),
  entity_property_schema: desc("entity_property_schema", ID_PREFIXES.entityPropertySchema, "entities.entity_property_schema", "A", 2, {
    caps: ["scope", "reversibleUndo"],
    filterDimensions: ["entityType", "scopeType", "scopeId"],
  }),
  document_template: desc("document_template", ID_PREFIXES.template, "entities.document_template", "A", 2, {
    caps: ["scope"],
    sortableFields: ["name", "updatedAt"],
  }),
  saved_view: desc("saved_view", ID_PREFIXES.savedView, "entities.saved_view", "A", 2, {
    caps: ["scope"],
    tagReferenceSites: [{ kind: "json_path", table: "saved_views", path: "$.filter_json", scope: "workspace" }],
    filterDimensions: ["targetEntityType"],
    sortableFields: ["sortOrder", "name", "updatedAt"],
  }),
  workspace_tag: desc("workspace_tag", null, "entities.workspace_tag", "A", 2, {
    tagReferenceSites: [{ kind: "column", table: "workspace_tags", scope: "workspace" }],
    sortableFields: ["displayName", "tagKey", "updatedAt"],
  }),
  user_preferences: desc("user_preferences", null, "entities.user_preferences", "A", 2),
  attachment_meta: desc("attachment_meta", ID_PREFIXES.attachment, "entities.attachment_meta", "B", 2, {
    caps: ["scope"],
    cascadeOnDelete: [
      { entityType: "object_blob", viaField: "blobId" },
      { entityType: "document_asset", viaField: "attachmentId" },
    ],
    filterDimensions: ["mimeType"],
    sortableFields: ["createdAt", "byteSize", "filename"],
  }),
  document_asset: desc("document_asset", ID_PREFIXES.documentAsset, "entities.document_asset", "B", 5, {
    caps: ["spaceScoped", "scope"],
    filterDimensions: ["assetKind", "companionDocumentId"],
  }),
  document_artifact: desc("document_artifact", ID_PREFIXES.documentArtifact, "entities.document_artifact", "B", 5, {
    caps: ["spaceScoped", "scope"],
    filterDimensions: ["documentId"],
    sortableFields: ["updatedAt", "createdAt", "title"],
  }),
  thread_binding: desc("thread_binding", ID_PREFIXES.threadBinding, "entities.thread_binding", "B", 6, {
    caps: ["spaceScoped", "scope"],
    filterDimensions: ["targetType", "targetId", "spaceId", "status", "adeKind"],
    sortableFields: ["lastSyncedAt", "createdAt"],
  }),
  calendar_event: desc("calendar_event", ID_PREFIXES.calendarEvent, "entities.calendar_event", "B", 2, {
    filterDimensions: ["subscriptionId", "startAt", "endAt"],
    sortableFields: ["startAt"],
  }),
  context_pack: desc("context_pack", ID_PREFIXES.contextPack, "entities.context_pack", "B", 2, {
    caps: ["scope"],
    tagReferenceSites: [{ kind: "json_path", table: "context_packs", path: "$.rules_json.tags", scope: "workspace" }],
    sortableFields: ["name", "updatedAt"],
  }),
  task_reminder: desc("task_reminder", ID_PREFIXES.taskReminder, "entities.task_reminder", "B", 6, {
    caps: ["spaceScoped", "scope"],
    filterDimensions: ["taskId", "firedAt"],
    sortableFields: ["fireAt"],
  }),
  focus_session: desc("focus_session", ID_PREFIXES.focusSession, "entities.focus_session", "B", 6, {
    caps: ["spaceScoped", "scope"],
    filterDimensions: ["taskId", "userId", "completed"],
    sortableFields: ["startedAt"],
  }),
  entity_property_index: desc("entity_property_index", null, "entities.entity_property_index", "derived", 6, {
    caps: ["spaceScoped", "scope"],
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
      ENTITY_REGISTRY[t].cvrRoot && ENTITY_REGISTRY[t].syncClass !== ENTITY_SYNC_CLASSES.byKey.Derived,
  );

export const SPACE_SCOPED_ENTITY_TYPES: readonly EntityType[] = CORE_ENTITY_TYPES.values.filter(
  (t) => ENTITY_REGISTRY[t].spaceScoped,
);

export const WORKSPACE_SCOPED_ENTITY_TYPES: readonly EntityType[] = CORE_ENTITY_TYPES.values.filter(
  (t) => ENTITY_REGISTRY[t].workspaceScoped,
);

export const ALL_TAG_REFERENCE_SITES: readonly EntityTagReferenceSite[] =
  CORE_ENTITY_TYPES.values.flatMap((t) => ENTITY_REGISTRY[t].tagReferenceSites);

export function getEntityDescriptor<T extends EntityType>(entityType: T): EntityModuleDescriptor<T> {
  return ENTITY_REGISTRY[entityType];
}

const ENTITY_DESCRIPTOR_BY_TYPE: ReadonlyMap<string, EntityModuleDescriptor> = new Map(
  CORE_ENTITY_TYPES.values.map((t) => [t, ENTITY_REGISTRY[t]]),
);

const CUSTOM_ENTITY_CASCADE_ON_DELETE: readonly EntityCascadeRule[] = [
  { entityType: "entity_tag", viaField: "entityId" },
  { entityType: "entity_comment", viaField: "targetId" },
  { entityType: "entity_link", viaField: "srcId" },
  { entityType: "object_blob", viaField: "objectId" },
  { entityType: "thread_binding", viaField: "targetId" },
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
    syncClass: "A",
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

export interface ProtocolLiteParitySnapshot {
  readonly syncProtocolVersion: number;
  readonly classAEntityTypes: readonly string[];
  readonly classBEntityTypes: readonly string[];
  readonly entityTypes: readonly string[];
  readonly idPrefixes: Readonly<Record<string, string>>;
  readonly manifestHash: string;
}

export interface ValidateEntityRegistryInput {
  readonly registry: Readonly<Record<string, EntityModuleDescriptor>>;
  readonly protocolLite: ProtocolLiteParitySnapshot;
  readonly idPrefixes: Readonly<Record<string, string>>;
  readonly manifestHash: string;
}

function assertDescriptorIntegrity(
  registry: Readonly<Record<string, EntityModuleDescriptor>>,
  syncableSet: ReadonlySet<string>,
  validPrefixes: ReadonlySet<string>,
): void {
  const seenPrefixes = new Set<string>();
  const registeredKeys = Object.keys(registry);
  if (registeredKeys.length !== CORE_ENTITY_TYPES.values.length) {
    throw new Error(`ENTITY_REGISTRY key count ${registeredKeys.length} !== CORE_ENTITY_TYPES ${CORE_ENTITY_TYPES.values.length}`);
  }
  for (const entityType of CORE_ENTITY_TYPES.values) {
    const entry = registry[entityType];
    if (!entry) throw new Error(`Missing ENTITY_REGISTRY descriptor for "${entityType}"`);
    if (entry.entityType !== entityType) throw new Error(`Mismatched entityType on "${entityType}"`);
    if (entry.labelKey !== `entities.${entityType}`) throw new Error(`Mismatched labelKey on "${entityType}"`);
    if (entry.idPrefix !== null) {
      if (!validPrefixes.has(entry.idPrefix)) throw new Error(`Unknown idPrefix "${entry.idPrefix}" on "${entityType}"`);
      if (seenPrefixes.has(entry.idPrefix)) throw new Error(`Duplicate idPrefix "${entry.idPrefix}" on "${entityType}"`);
      seenPrefixes.add(entry.idPrefix);
    }
    for (const cascade of entry.cascadeOnDelete) {
      if (!syncableSet.has(cascade.entityType)) throw new Error(`Cascade target "${cascade.entityType}" on "${entityType}" is not syncable`);
    }
  }
}

function assertProtocolLiteParity(input: ValidateEntityRegistryInput): void {
  const { registry, protocolLite, idPrefixes, manifestHash } = input;
  if (protocolLite.syncProtocolVersion !== SYNC_MAX_PROTOCOL_VERSION) {
    throw new Error(
      `Expected protocol-lite version ${SYNC_MAX_PROTOCOL_VERSION}, got ${String(protocolLite.syncProtocolVersion)}`,
    );
  }
  const classA = CORE_ENTITY_TYPES.values.filter((t) => registry[t]?.syncClass === ENTITY_SYNC_CLASSES.byKey.A);
  const classB = CORE_ENTITY_TYPES.values.filter((t) => registry[t]?.syncClass === ENTITY_SYNC_CLASSES.byKey.B);
  if (classA.join(",") !== protocolLite.classAEntityTypes.join(",")) throw new Error("protocol-lite classA entity list drifted from ENTITY_REGISTRY");
  if (classB.join(",") !== protocolLite.classBEntityTypes.join(",")) throw new Error("protocol-lite classB entity list drifted from ENTITY_REGISTRY");
  if ([...classA, ...classB].join(",") !== protocolLite.entityTypes.join(",")) throw new Error("protocol-lite combined entity list drifted from ENTITY_REGISTRY");
  for (const [key, prefix] of Object.entries(protocolLite.idPrefixes)) {
    if (idPrefixes[key] !== prefix) throw new Error(`protocol-lite ID prefix "${key}" (${prefix}) drifted from ID_PREFIXES`);
  }
  if (protocolLite.manifestHash !== manifestHash) throw new Error(`PROTOCOL_LITE_MANIFEST_HASH (${protocolLite.manifestHash}) !== ENTITY_TYPE_MANIFEST_HASH (${manifestHash})`);
}

export function validateEntityRegistry(input: ValidateEntityRegistryInput): void {
  assertDescriptorIntegrity(input.registry, new Set<string>(input.protocolLite.entityTypes), new Set<string>(Object.values(input.idPrefixes)));
  assertProtocolLiteParity(input);
}

export function assertRegistryComplete(): void {
  validateEntityRegistry({
    registry: ENTITY_REGISTRY,
    protocolLite: {
      syncProtocolVersion: PROTOCOL_LITE_SYNC_PROTOCOL_VERSION,
      classAEntityTypes: PROTOCOL_LITE_CLASS_A_ENTITY_TYPES.values,
      classBEntityTypes: PROTOCOL_LITE_CLASS_B_ENTITY_TYPES.values,
      entityTypes: PROTOCOL_LITE_ENTITY_TYPES.values,
      idPrefixes: PROTOCOL_LITE_ID_PREFIXES,
      manifestHash: PROTOCOL_LITE_MANIFEST_HASH,
    },
    idPrefixes: ID_PREFIXES,
    manifestHash: ENTITY_TYPE_MANIFEST_HASH,
  });
}
