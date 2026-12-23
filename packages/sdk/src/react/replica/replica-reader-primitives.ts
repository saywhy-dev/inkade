import type {
  AttachmentRecord,
  DocumentRecord,
  DocumentTemplate,
  EntityCommentRecord,
  EntityLinkRecord,
  EntityPropertySchema,
  EntityTagRecord,
  ObjectBlobRecord,
  OpenEntityType,
  OutlineNode,
  ProjectMilestoneRecord,
  ProjectRecord,
  PropertySchemaScopeType,
  SavedView,
  Space,
  TaskRecord,
  WorkflowStateRecord,
  WorkspaceTagMeta,
} from "@inkade/core";
import {
  ATTACHMENT_EXTRACTION_STATUSES,
  CONTENT_TRUST_TIERS,
  CORE_ENTITY_TYPES,
  DOCUMENT_VISIBILITIES,
  isPlainRecord,
} from "@inkade/core/pure";

export function toReplicaSyncEntityType(
  entityType: OpenEntityType | PropertySchemaScopeType,
): OpenEntityType | null {
  if (entityType === "entity_property_index") return null;
  if (entityType === "template") return CORE_ENTITY_TYPES.byKey.DocumentTemplate;
  return entityType;
}

export function compareLexicalAsc(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function compareLexicalDesc(a: string, b: string): number {
  if (a > b) return -1;
  if (a < b) return 1;
  return 0;
}

export function hasBootstrappedReplica(
  meta: { readonly bootstrapComplete?: boolean; readonly bootstrapPhase?: string } | null,
): boolean {
  return (
    meta?.bootstrapComplete === true ||
    meta?.bootstrapPhase === "hot" ||
    meta?.bootstrapPhase === "full"
  );
}

export interface StoredReplicaEntityMap {
  readonly document: DocumentRecord;
  readonly outline_node: OutlineNode;
  readonly task: TaskRecord;
  readonly project: ProjectRecord;
  readonly project_milestone: ProjectMilestoneRecord;
  readonly workflow_state: WorkflowStateRecord;
  readonly entity_comment: EntityCommentRecord;
  readonly entity_link: EntityLinkRecord;
  readonly object_blob: ObjectBlobRecord;
  readonly attachment_meta: AttachmentRecord;
  readonly entity_tag: EntityTagRecord;
  readonly entity_property_schema: EntityPropertySchema;
  readonly space: Space;
  readonly saved_view: SavedView;
  readonly document_template: DocumentTemplate;
  readonly workspace_tag: WorkspaceTagMeta;
}

export type StoredReplicaEntityType = keyof StoredReplicaEntityMap;

export type CorruptReplicaEntityReason =
  | "not_object"
  | "missing_or_invalid_fields"
  | "unknown_entity_type";

export interface CorruptReplicaEntityDiagnostic {
  readonly entityType: string;
  readonly entityId: string | null;
  readonly reason: CorruptReplicaEntityReason;
}

export type CorruptReplicaEntityHandler = (diagnostic: CorruptReplicaEntityDiagnostic) => void;

export type ReplicaFieldValidationKind =
  | "string"
  | "explicit"
  | "array"
  | "checked"
  | "unvalidated";

export type EntityFieldValidationSpec<TRecord extends object> = {
  readonly [K in keyof Required<TRecord>]: ReplicaFieldValidationKind;
};

type StoredEntityFieldMatrixShape = {
  readonly [K in StoredReplicaEntityType]: EntityFieldValidationSpec<StoredReplicaEntityMap[K]>;
};

/**
 * Compile-time exhaustive field registration across all 16 `StoredReplicaEntityMap` records.
 * Uses pure `type`-only `keyof Required<TRecord>` checks with zero runtime dependency on
 * `@inkade/core/parity` so adding or removing a field on any core record fails compilation here.
 */
export const STORED_ENTITY_FIELD_SPECS = {
  document: {
    id: "string",
    workspaceId: "unvalidated",
    spaceId: "string",
    kind: "string",
    visibility: "checked",
    trustTier: "checked",
    ownerAttestedAt: "explicit",
    ownerAttestedBy: "explicit",
    ownerAttestedHash: "explicit",
    triage: "checked",
    title: "string",
    icon: "explicit",
    docStatus: "explicit",
    slug: "unvalidated",
    dailyDate: "unvalidated",
    excerpt: "unvalidated",
    tags: "unvalidated",
    sourceUrl: "explicit",
    sourceMeta: "explicit",
    properties: "explicit",
    readingMinutes: "unvalidated",
    version: "unvalidated",
    pinned: "unvalidated",
    unreadAgentUpdate: "unvalidated",
    lastEditedByType: "unvalidated",
    trashedAt: "unvalidated",
    trashGeneration: "explicit",
    createdAt: "unvalidated",
    updatedAt: "unvalidated",
    contentMarkdown: "unvalidated",
    contentText: "unvalidated",
  },
  outline_node: {
    id: "string",
    documentId: "string",
    parentNodeId: "unvalidated",
    orderKey: "string",
    contentMarkdown: "unvalidated",
    contentText: "unvalidated",
    noteMarkdown: "string",
    noteText: "string",
    checked: "unvalidated",
    collapsed: "unvalidated",
    authorType: "unvalidated",
    authorId: "unvalidated",
    sourceBindingId: "unvalidated",
    mirrorOfNodeId: "explicit",
    mirrorCount: "explicit",
    rolledOverToDocId: "explicit",
    embeddedEntity: "explicit",
    createdAt: "unvalidated",
    updatedAt: "unvalidated",
    deletedAt: "unvalidated",
  },
  task: {
    id: "string",
    workspaceId: "unvalidated",
    spaceId: "string",
    projectId: "unvalidated",
    milestoneId: "unvalidated",
    parentTaskId: "unvalidated",
    treeDepth: "unvalidated",
    sequenceNumber: "unvalidated",
    taskKey: "unvalidated",
    orderKey: "unvalidated",
    title: "string",
    descriptionMarkdown: "unvalidated",
    descriptionText: "unvalidated",
    statusId: "string",
    cancelRevertStatusId: "unvalidated",
    priority: "unvalidated",
    assigneeId: "unvalidated",
    delegatedBindingId: "unvalidated",
    reporterId: "unvalidated",
    estimate: "unvalidated",
    scheduledDate: "unvalidated",
    scheduledEndDate: "unvalidated",
    scheduledSlot: "unvalidated",
    scheduledStartMin: "unvalidated",
    durationMin: "unvalidated",
    dueDate: "unvalidated",
    dueTimeMin: "unvalidated",
    timezone: "unvalidated",
    recurrenceRule: "unvalidated",
    recurrenceMode: "unvalidated",
    spawnedNextTaskId: "unvalidated",
    sourceKind: "unvalidated",
    trustTier: "unvalidated",
    properties: "unvalidated",
    tags: "unvalidated",
    version: "unvalidated",
    completedAt: "unvalidated",
    canceledAt: "unvalidated",
    trashedAt: "unvalidated",
    createdAt: "unvalidated",
    updatedAt: "unvalidated",
  },
  project: {
    id: "string",
    workspaceId: "unvalidated",
    spaceId: "string",
    slug: "unvalidated",
    keyPrefix: "string",
    name: "string",
    summary: "unvalidated",
    icon: "unvalidated",
    color: "unvalidated",
    status: "unvalidated",
    leadId: "unvalidated",
    descriptionDocId: "unvalidated",
    guidanceDocId: "unvalidated",
    startDate: "unvalidated",
    targetDate: "unvalidated",
    properties: "unvalidated",
    sortOrder: "unvalidated",
    version: "unvalidated",
    archivedAt: "unvalidated",
    createdAt: "unvalidated",
    updatedAt: "unvalidated",
  },
  project_milestone: {
    id: "string",
    workspaceId: "unvalidated",
    projectId: "string",
    name: "string",
    description: "unvalidated",
    targetDate: "unvalidated",
    sortOrder: "unvalidated",
    completedAt: "unvalidated",
    version: "unvalidated",
    createdAt: "unvalidated",
    updatedAt: "unvalidated",
  },
  workflow_state: {
    id: "string",
    workspaceId: "unvalidated",
    scopeType: "unvalidated",
    scopeId: "unvalidated",
    name: "string",
    category: "string",
    color: "unvalidated",
    position: "unvalidated",
    isDefault: "unvalidated",
    createdAt: "unvalidated",
    updatedAt: "unvalidated",
  },
  entity_comment: {
    id: "string",
    workspaceId: "unvalidated",
    spaceId: "unvalidated",
    targetType: "string",
    targetId: "string",
    parentId: "unvalidated",
    anchorKind: "string",
    color: "unvalidated",
    anchor: "unvalidated",
    bodyMarkdown: "unvalidated",
    status: "unvalidated",
    trustTier: "unvalidated",
    authorType: "unvalidated",
    authorId: "unvalidated",
    authorName: "unvalidated",
    bindingId: "unvalidated",
    wakeEventId: "unvalidated",
    sentToAgentAt: "unvalidated",
    resolvedAt: "unvalidated",
    resolvedByType: "unvalidated",
    version: "unvalidated",
    createdAt: "unvalidated",
    updatedAt: "unvalidated",
    deletedAt: "unvalidated",
  },
  entity_link: {
    id: "string",
    workspaceId: "unvalidated",
    srcType: "string",
    srcId: "string",
    srcSpaceId: "unvalidated",
    dstType: "string",
    dstId: "unvalidated",
    dstSpaceId: "unvalidated",
    dstUnresolvedKey: "unvalidated",
    relationKind: "unvalidated",
    anchor: "unvalidated",
    reanchorStatus: "unvalidated",
    version: "unvalidated",
    createdAt: "unvalidated",
    updatedAt: "unvalidated",
  },
  object_blob: {
    id: "string",
    workspaceId: "unvalidated",
    spaceId: "unvalidated",
    objectType: "string",
    objectId: "string",
    blobId: "string",
    role: "unvalidated",
    source: "unvalidated",
    sourceRefId: "unvalidated",
    createdAt: "unvalidated",
    deletedAt: "unvalidated",
  },
  attachment_meta: {
    id: "string",
    workspaceId: "unvalidated",
    mimeType: "string",
    byteSize: "unvalidated",
    sha256: "unvalidated",
    storageKey: "unvalidated",
    filename: "string",
    extractedText: "explicit",
    extractionStatus: "checked",
    uploadedByActorKey: "explicit",
    createdAt: "unvalidated",
    draftLeaseExpiresAt: "explicit",
    deletedAt: "explicit",
  },
  entity_tag: {
    id: "string",
    workspaceId: "unvalidated",
    spaceId: "unvalidated",
    entityType: "string",
    entityId: "string",
    tagKey: "string",
    createdAt: "unvalidated",
    deletedAt: "unvalidated",
  },
  entity_property_schema: {
    id: "string",
    workspaceId: "unvalidated",
    spaceId: "unvalidated",
    entityType: "string",
    scopeType: "string",
    scopeId: "unvalidated",
    fields: "array",
    schemaVersion: "unvalidated",
    updatedAt: "unvalidated",
  },
  space: {
    id: "string",
    workspaceId: "unvalidated",
    parentId: "unvalidated",
    slug: "unvalidated",
    name: "string",
    icon: "explicit",
    color: "explicit",
    defaultKind: "explicit",
    guidanceDocId: "explicit",
    sortOrder: "unvalidated",
    archivedAt: "unvalidated",
    createdAt: "unvalidated",
    updatedAt: "unvalidated",
  },
  saved_view: {
    id: "string",
    workspaceId: "unvalidated",
    targetEntityType: "unvalidated",
    name: "string",
    icon: "unvalidated",
    color: "unvalidated",
    filter: "unvalidated",
    displayMode: "unvalidated",
    groupByField: "unvalidated",
    visibleColumns: "unvalidated",
    columnWidths: "unvalidated",
    sortRules: "unvalidated",
    sortOrder: "unvalidated",
    createdAt: "unvalidated",
    updatedAt: "unvalidated",
  },
  document_template: {
    id: "string",
    workspaceId: "unvalidated",
    name: "string",
    kind: "string",
    description: "unvalidated",
    contentMarkdown: "unvalidated",
    isDefaultDaily: "unvalidated",
    createdAt: "unvalidated",
    updatedAt: "unvalidated",
  },
  workspace_tag: {
    workspaceId: "string",
    tagKey: "string",
    displayName: "string",
    color: "unvalidated",
    icon: "unvalidated",
    description: "unvalidated",
    createdAt: "unvalidated",
    updatedAt: "unvalidated",
  },
} as const satisfies StoredEntityFieldMatrixShape;

type EntityFieldValidator = (record: Record<string, unknown>) => boolean;

const VALID_DOCUMENT_VISIBILITIES: ReadonlySet<string> = new Set(DOCUMENT_VISIBILITIES.values);
const VALID_CONTENT_TRUST_TIERS: ReadonlySet<string> = new Set(CONTENT_TRUST_TIERS.values);
const VALID_EXTRACTION_STATUSES: ReadonlySet<string> = new Set(
  ATTACHMENT_EXTRACTION_STATUSES.values,
);

function buildSpecValidator(
  spec: Readonly<Record<string, ReplicaFieldValidationKind>>,
  extraCheck?: EntityFieldValidator,
): EntityFieldValidator {
  const entries = Object.entries(spec);
  return (record: Record<string, unknown>): boolean => {
    for (const [field, kind] of entries) {
      if (kind === "string" && typeof record[field] !== "string") return false;
      if (kind === "explicit" && record[field] === undefined) return false;
      if (kind === "array" && !Array.isArray(record[field])) return false;
    }
    return extraCheck ? extraCheck(record) : true;
  };
}

function checkDocumentDomainFields(r: Record<string, unknown>): boolean {
  if (typeof r.visibility !== "string" || !VALID_DOCUMENT_VISIBILITIES.has(r.visibility)) {
    return false;
  }
  if (typeof r.trustTier !== "string" || !VALID_CONTENT_TRUST_TIERS.has(r.trustTier)) {
    return false;
  }
  if (r.triage === undefined) return false;
  if (r.triage !== null && (!isPlainRecord(r.triage) || r.triage.noteMarkdown === undefined)) {
    return false;
  }
  return true;
}

function checkAttachmentMetaDomainFields(r: Record<string, unknown>): boolean {
  return (
    typeof r.extractionStatus === "string" &&
    VALID_EXTRACTION_STATUSES.has(r.extractionStatus)
  );
}

const STORED_ENTITY_VALIDATORS: Readonly<Record<StoredReplicaEntityType, EntityFieldValidator>> = {
  document: buildSpecValidator(STORED_ENTITY_FIELD_SPECS.document, checkDocumentDomainFields),
  outline_node: buildSpecValidator(STORED_ENTITY_FIELD_SPECS.outline_node),
  task: buildSpecValidator(STORED_ENTITY_FIELD_SPECS.task),
  project: buildSpecValidator(STORED_ENTITY_FIELD_SPECS.project),
  project_milestone: buildSpecValidator(STORED_ENTITY_FIELD_SPECS.project_milestone),
  workflow_state: buildSpecValidator(STORED_ENTITY_FIELD_SPECS.workflow_state),
  entity_comment: buildSpecValidator(STORED_ENTITY_FIELD_SPECS.entity_comment),
  entity_link: buildSpecValidator(STORED_ENTITY_FIELD_SPECS.entity_link),
  object_blob: buildSpecValidator(STORED_ENTITY_FIELD_SPECS.object_blob),
  attachment_meta: buildSpecValidator(
    STORED_ENTITY_FIELD_SPECS.attachment_meta,
    checkAttachmentMetaDomainFields,
  ),
  entity_tag: buildSpecValidator(STORED_ENTITY_FIELD_SPECS.entity_tag),
  entity_property_schema: buildSpecValidator(STORED_ENTITY_FIELD_SPECS.entity_property_schema),
  space: buildSpecValidator(STORED_ENTITY_FIELD_SPECS.space),
  saved_view: buildSpecValidator(STORED_ENTITY_FIELD_SPECS.saved_view),
  document_template: buildSpecValidator(STORED_ENTITY_FIELD_SPECS.document_template),
  workspace_tag: buildSpecValidator(STORED_ENTITY_FIELD_SPECS.workspace_tag),
};

const MAX_REPORTED_CORRUPT_KEYS = 512;
const reportedCorruptEntityKeys = new Set<string>();

function emitCorruptReplicaDiagnostic(
  entityType: string,
  data: unknown,
  reason: CorruptReplicaEntityReason,
  onCorrupt?: CorruptReplicaEntityHandler,
): void {
  const entityId =
    isPlainRecord(data) && typeof data.id === "string"
      ? data.id
      : isPlainRecord(data) && typeof data.tagKey === "string"
        ? data.tagKey
        : null;
  const dedupeKey = `${entityType}:${entityId ?? "unknown"}:${reason}`;
  if (reportedCorruptEntityKeys.has(dedupeKey)) {
    return;
  }
  if (reportedCorruptEntityKeys.size >= MAX_REPORTED_CORRUPT_KEYS) {
    reportedCorruptEntityKeys.clear();
  }
  reportedCorruptEntityKeys.add(dedupeKey);
  const diagnostic: CorruptReplicaEntityDiagnostic = { entityType, entityId, reason };
  if (onCorrupt) {
    onCorrupt(diagnostic);
  } else {
    console.warn("[sdk-replica] skipping corrupt rebuildable replica entity", diagnostic);
  }
}

export function resetCorruptReplicaDiagnosticsForTests(): void {
  reportedCorruptEntityKeys.clear();
}

function matchesStoredEntityValidator<K extends StoredReplicaEntityType>(
  entityType: K,
  record: unknown,
  validator: EntityFieldValidator,
): record is StoredReplicaEntityMap[K] {
  void entityType;
  return isPlainRecord(record) && validator(record);
}

/**
 * Strict table-driven parser for rebuildable local v4 replica rows.
 * Skips malformed or unmigrated rows (returning `null`) and emits a deduplicated diagnostic per
 * entity/reason without throwing or fabricating defaults.
 */
export function parseStoredEntity<K extends StoredReplicaEntityType>(
  entityType: K,
  data: unknown,
  onCorrupt?: CorruptReplicaEntityHandler,
): StoredReplicaEntityMap[K] | null {
  if (!isPlainRecord(data)) {
    emitCorruptReplicaDiagnostic(entityType, data, "not_object", onCorrupt);
    return null;
  }
  const validator = Object.prototype.hasOwnProperty.call(STORED_ENTITY_VALIDATORS, entityType)
    ? STORED_ENTITY_VALIDATORS[entityType]
    : undefined;
  if (!validator) {
    emitCorruptReplicaDiagnostic(entityType, data, "unknown_entity_type", onCorrupt);
    return null;
  }
  if (!matchesStoredEntityValidator(entityType, data, validator)) {
    emitCorruptReplicaDiagnostic(entityType, data, "missing_or_invalid_fields", onCorrupt);
    return null;
  }
  return data;
}
