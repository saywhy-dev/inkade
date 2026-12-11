import {
  isPlainRecord,
  type AttachmentRecord,
  type DocumentRecord,
  type DocumentTemplate,
  type EntityAttachmentRecord,
  type EntityCommentRecord,
  type EntityLinkRecord,
  type EntityPropertySchema,
  type EntityTagRecord,
  type EntityType,
  type OutlineNode,
  type ProjectMilestoneRecord,
  type ProjectRecord,
  type PropertySchemaScopeType,
  type SavedView,
  type Space,
  type SyncEntityType,
  type TaskRecord,
  type WorkflowStateRecord,
  type WorkspaceTagMeta,
} from "@inkade/core";

export function toReplicaSyncEntityType(
  entityType: EntityType | PropertySchemaScopeType,
): SyncEntityType | null {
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

export function isStoredDocumentRecord(data: unknown): data is DocumentRecord {
  if (!isPlainRecord(data)) return false;
  return (
    typeof data.id === "string" &&
    typeof data.spaceId === "string" &&
    typeof data.kind === "string" &&
    typeof data.title === "string"
  );
}

export function isStoredOutlineNode(data: unknown): data is OutlineNode {
  if (!isPlainRecord(data)) return false;
  return (
    typeof data.id === "string" &&
    typeof data.documentId === "string" &&
    typeof data.orderKey === "string"
  );
}

export function isStoredTaskRecord(data: unknown): data is TaskRecord {
  if (!isPlainRecord(data)) return false;
  return (
    typeof data.id === "string" &&
    typeof data.spaceId === "string" &&
    typeof data.statusId === "string" &&
    typeof data.title === "string"
  );
}

export function isStoredProjectRecord(data: unknown): data is ProjectRecord {
  if (!isPlainRecord(data)) return false;
  return (
    typeof data.id === "string" &&
    typeof data.spaceId === "string" &&
    typeof data.name === "string" &&
    typeof data.keyPrefix === "string"
  );
}

export function isStoredProjectMilestoneRecord(data: unknown): data is ProjectMilestoneRecord {
  if (!isPlainRecord(data)) return false;
  return (
    typeof data.id === "string" &&
    typeof data.projectId === "string" &&
    typeof data.name === "string"
  );
}

export function isStoredWorkflowStateRecord(data: unknown): data is WorkflowStateRecord {
  if (!isPlainRecord(data)) return false;
  return (
    typeof data.id === "string" &&
    typeof data.name === "string" &&
    typeof data.category === "string"
  );
}

export function isStoredEntityCommentRecord(data: unknown): data is EntityCommentRecord {
  if (!isPlainRecord(data)) return false;
  return (
    typeof data.id === "string" &&
    typeof data.targetType === "string" &&
    typeof data.targetId === "string" &&
    typeof data.anchorKind === "string"
  );
}

export function isStoredEntityLinkRecord(data: unknown): data is EntityLinkRecord {
  if (!isPlainRecord(data)) return false;
  return (
    typeof data.id === "string" &&
    typeof data.srcType === "string" &&
    typeof data.srcId === "string" &&
    typeof data.dstType === "string"
  );
}

export function isStoredEntityAttachmentRecord(data: unknown): data is EntityAttachmentRecord {
  if (!isPlainRecord(data)) return false;
  return (
    typeof data.id === "string" &&
    typeof data.attachmentId === "string" &&
    typeof data.entityType === "string" &&
    typeof data.entityId === "string"
  );
}

export function isStoredAttachmentRecord(data: unknown): data is AttachmentRecord {
  if (!isPlainRecord(data)) return false;
  return (
    typeof data.id === "string" &&
    typeof data.filename === "string" &&
    typeof data.mimeType === "string"
  );
}

export function isStoredEntityTagRecord(data: unknown): data is EntityTagRecord {
  if (!isPlainRecord(data)) return false;
  return (
    typeof data.id === "string" &&
    typeof data.entityType === "string" &&
    typeof data.entityId === "string" &&
    typeof data.tagKey === "string"
  );
}

export function isStoredEntityPropertySchemaRecord(data: unknown): data is EntityPropertySchema {
  if (!isPlainRecord(data)) return false;
  return (
    typeof data.id === "string" &&
    typeof data.entityType === "string" &&
    typeof data.scopeType === "string" &&
    Array.isArray(data.fields)
  );
}

export function isStoredSpace(data: unknown): data is Space {
  if (!isPlainRecord(data)) return false;
  return typeof data.id === "string" && typeof data.name === "string";
}

export function isStoredSavedView(data: unknown): data is SavedView {
  if (!isPlainRecord(data)) return false;
  return typeof data.id === "string" && typeof data.name === "string";
}

export function isStoredTemplate(data: unknown): data is DocumentTemplate {
  if (!isPlainRecord(data)) return false;
  return (
    typeof data.id === "string" &&
    typeof data.name === "string" &&
    typeof data.kind === "string"
  );
}

export function isStoredWorkspaceTagMeta(data: unknown): data is WorkspaceTagMeta {
  return (
    isPlainRecord(data) &&
    typeof data.tagKey === "string" &&
    typeof data.workspaceId === "string" &&
    typeof data.displayName === "string"
  );
}
