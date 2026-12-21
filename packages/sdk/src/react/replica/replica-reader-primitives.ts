import {
  ATTACHMENT_EXTRACTION_STATUSES,
  CONTENT_TRUST_TIERS,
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

function hasExplicitFields(record: Record<string, unknown>, fields: readonly string[]): boolean {
  return fields.every((field) => record[field] !== undefined);
}

const VALID_DOCUMENT_VISIBILITIES: ReadonlySet<string> = new Set(DOCUMENT_VISIBILITIES.values);
const VALID_CONTENT_TRUST_TIERS: ReadonlySet<string> = new Set(CONTENT_TRUST_TIERS.values);
const VALID_EXTRACTION_STATUSES: ReadonlySet<string> = new Set(
  ATTACHMENT_EXTRACTION_STATUSES.values,
);

const DOCUMENT_EXPLICIT_NULLABLE_KEYS = [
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
] as const;

const OUTLINE_NODE_EXPLICIT_NULLABLE_KEYS = [
  "mirrorOfNodeId",
  "mirrorCount",
  "rolledOverToDocId",
  "embeddedEntity",
] as const;

const SPACE_EXPLICIT_NULLABLE_KEYS = [
  "icon",
  "color",
  "defaultKind",
  "guidanceDocId",
] as const;

const ATTACHMENT_META_EXPLICIT_NULLABLE_KEYS = [
  "extractedText",
  "uploadedByActorKey",
  "draftLeaseExpiresAt",
  "deletedAt",
] as const;

function isValidDocumentRow(r: Record<string, unknown>): boolean {
  if (!hasStringFields(r, ["id", "spaceId", "kind", "title"])) return false;
  if (typeof r.visibility !== "string" || !VALID_DOCUMENT_VISIBILITIES.has(r.visibility)) {
    return false;
  }
  if (typeof r.trustTier !== "string" || !VALID_CONTENT_TRUST_TIERS.has(r.trustTier)) {
    return false;
  }
  if (!hasExplicitFields(r, DOCUMENT_EXPLICIT_NULLABLE_KEYS)) return false;
  if (r.triage !== null) {
    if (!isPlainRecord(r.triage) || r.triage.noteMarkdown === undefined) return false;
  }
  return true;
}

const STORED_ENTITY_VALIDATORS: Readonly<Record<StoredReplicaEntityType, EntityFieldValidator>> = {
  document: isValidDocumentRow,
  outline_node: (r) =>
    hasStringFields(r, ["id", "documentId", "orderKey", "noteMarkdown", "noteText"]) &&
    hasExplicitFields(r, OUTLINE_NODE_EXPLICIT_NULLABLE_KEYS),
  task: (r) => hasStringFields(r, ["id", "spaceId", "statusId", "title"]),
  project: (r) => hasStringFields(r, ["id", "spaceId", "name", "keyPrefix"]),
  project_milestone: (r) => hasStringFields(r, ["id", "projectId", "name"]),
  workflow_state: (r) => hasStringFields(r, ["id", "name", "category"]),
  entity_comment: (r) => hasStringFields(r, ["id", "targetType", "targetId", "anchorKind"]),
  entity_link: (r) => hasStringFields(r, ["id", "srcType", "srcId", "dstType"]),
  object_blob: (r) => hasStringFields(r, ["id", "blobId", "objectType", "objectId"]),
  attachment_meta: (r) =>
    hasStringFields(r, ["id", "filename", "mimeType"]) &&
    typeof r.extractionStatus === "string" &&
    VALID_EXTRACTION_STATUSES.has(r.extractionStatus) &&
    hasExplicitFields(r, ATTACHMENT_META_EXPLICIT_NULLABLE_KEYS),
  entity_tag: (r) => hasStringFields(r, ["id", "entityType", "entityId", "tagKey"]),
  entity_property_schema: (r) =>
    hasStringFields(r, ["id", "entityType", "scopeType"]) && Array.isArray(r.fields),
  space: (r) =>
    hasStringFields(r, ["id", "name"]) && hasExplicitFields(r, SPACE_EXPLICIT_NULLABLE_KEYS),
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
