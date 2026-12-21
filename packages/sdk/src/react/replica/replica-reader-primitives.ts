import {
  ATTACHMENT_EXTRACTION_STATUSES,
  CONTENT_TRUST_TIERS,
  CORE_ENTITY_TYPES,
  DOCUMENT_VISIBILITIES,
  isPlainRecord,
  type AttachmentRecord,
  type DocumentRecord,
  type DocumentTemplate,
  type EntityCommentRecord,
  type EntityLinkRecord,
  type EntityPropertySchema,
  type EntityTagRecord,
  type ObjectBlobRecord,
  type OpenEntityType,
  type OutlineNode,
  type ProjectMilestoneRecord,
  type ProjectRecord,
  type PropertySchemaScopeType,
  type SavedView,
  type Space,
  type TaskRecord,
  type WorkflowStateRecord,
  type WorkspaceTagMeta,
} from "@inkade/core";

export function toReplicaSyncEntityType(
  entityType: OpenEntityType | PropertySchemaScopeType,
): OpenEntityType | null {
  if (entityType === "entity_property_index") return null;
  if (entityType === "template") return "document_template";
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

type EntityFieldValidator = (record: Record<string, unknown>) => boolean;

function hasStringFields(record: Record<string, unknown>, fields: readonly string[]): boolean {
  return fields.every((field) => typeof record[field] === "string");
}

const STORED_ENTITY_VALIDATORS: Readonly<Record<StoredReplicaEntityType, EntityFieldValidator>> = {
  document: (r) => hasStringFields(r, ["id", "spaceId", "kind", "title"]),
  outline_node: (r) => hasStringFields(r, ["id", "documentId", "orderKey"]),
  task: (r) => hasStringFields(r, ["id", "spaceId", "statusId", "title"]),
  project: (r) => hasStringFields(r, ["id", "spaceId", "name", "keyPrefix"]),
  project_milestone: (r) => hasStringFields(r, ["id", "projectId", "name"]),
  workflow_state: (r) => hasStringFields(r, ["id", "name", "category"]),
  entity_comment: (r) => hasStringFields(r, ["id", "targetType", "targetId", "anchorKind"]),
  entity_link: (r) => hasStringFields(r, ["id", "srcType", "srcId", "dstType"]),
  object_blob: (r) => hasStringFields(r, ["id", "blobId", "objectType", "objectId"]),
  attachment_meta: (r) => hasStringFields(r, ["id", "filename", "mimeType"]),
  entity_tag: (r) => hasStringFields(r, ["id", "entityType", "entityId", "tagKey"]),
  entity_property_schema: (r) =>
    hasStringFields(r, ["id", "entityType", "scopeType"]) && Array.isArray(r.fields),
  space: (r) => hasStringFields(r, ["id", "name"]),
  saved_view: (r) => hasStringFields(r, ["id", "name"]),
  document_template: (r) => hasStringFields(r, ["id", "name", "kind"]),
  workspace_tag: (r) => hasStringFields(r, ["tagKey", "workspaceId", "displayName"]),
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

const LEGACY_NULLABLE_KEYS: Partial<Record<StoredReplicaEntityType, readonly string[]>> = {
  document: [
    "ownerAttestedAt",
    "ownerAttestedBy",
    "ownerAttestedHash",
    "triage",
    "icon",
    "docStatus",
    "sourceUrl",
    "sourceMeta",
    "properties",
    "trashGeneration",
  ],
  outline_node: [
    "mirrorOfNodeId",
    "mirrorCount",
    "rolledOverToDocId",
    "embeddedEntity",
  ],
  space: ["icon", "color", "defaultKind", "guidanceDocId"],
  attachment_meta: [
    "extractedText",
    "uploadedByActorKey",
    "draftLeaseExpiresAt",
    "deletedAt",
  ],
};

function normalizeLegacyStoredEntity(
  entityType: StoredReplicaEntityType,
  record: Record<string, unknown>,
): Record<string, unknown> {
  const keys = LEGACY_NULLABLE_KEYS[entityType];
  if (!keys) return record;
  let copy: Record<string, unknown> | null = null;
  for (const key of keys) {
    if (record[key] === undefined) {
      if (copy === null) copy = { ...record };
      copy[key] = null;
    }
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.Document) {
    const target = copy ?? record;
    if (target.visibility === undefined) {
      if (copy === null) copy = { ...record };
      copy.visibility = DOCUMENT_VISIBILITIES.byKey.User;
    }
    if (target.trustTier === undefined) {
      if (copy === null) copy = { ...record };
      copy.trustTier = CONTENT_TRUST_TIERS.byKey.OwnerAuthored;
    }
    if (isPlainRecord(target.triage) && target.triage.noteMarkdown === undefined) {
      if (copy === null) copy = { ...record };
      copy.triage = { ...target.triage, noteMarkdown: null };
    }
  } else if (entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
    const target = copy ?? record;
    if (target.noteMarkdown === undefined) {
      if (copy === null) copy = { ...record };
      copy.noteMarkdown = "";
    }
    if (target.noteText === undefined) {
      if (copy === null) copy = { ...record };
      copy.noteText = "";
    }
  } else if (entityType === CORE_ENTITY_TYPES.byKey.AttachmentMeta) {
    const target = copy ?? record;
    if (target.extractionStatus === undefined) {
      if (copy === null) copy = { ...record };
      copy.extractionStatus = ATTACHMENT_EXTRACTION_STATUSES.byKey.None;
    }
  }
  return copy ?? record;
}

/**
 * Table-driven parser for rebuildable local replica rows.
 * Skips malformed rows (returning `null`) and emits a deduplicated diagnostic per entity/reason.
 * While `LOCAL_SYNC_STORAGE_VERSION` remains `3`, missing keys from legacy v3 replica rows are
 * normalized to explicit `null`/default values so reads stay backward-compatible until `B9e`.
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
  const normalized = normalizeLegacyStoredEntity(entityType, data);
  if (!matchesStoredEntityValidator(entityType, normalized, validator)) {
    emitCorruptReplicaDiagnostic(entityType, data, "missing_or_invalid_fields", onCorrupt);
    return null;
  }
  return normalized;
}
