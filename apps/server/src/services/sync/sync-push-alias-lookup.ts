import {
  asAttachmentId,
  asDocumentAssetId,
  asDocumentId,
  asEntityAttachmentId,
  asEntityCommentId,
  asEntityPropertySchemaId,
  asEntityTagId,
  asLinkId,
  asObjectId,
  asOutlineNodeId,
  asPdfAnnotationId,
  asProjectId,
  asProjectMilestoneId,
  asSavedViewId,
  asSpaceId,
  asTaskId,
  asTemplateId,
  asThreadBindingId,
  asWorkflowStateId,
  isCustomEntityType,
  type DocumentId,
  type EntityCommentId,
  type EntityPropertySchemaId,
  type EntityTagId,
  type OpenEntityType,
  type LinkId,
  type OutlineNodeId,
  type ProjectId,
  type ProjectMilestoneId,
  type SavedViewId,
  type SpaceId,
  type TaskId,
  type TemplateId,
  type WorkflowStateId,
} from "@inkade/core";
import type { SyncClientIdAliasRecord } from "@inkade/db";

export class ClientAliasLookup {
  private readonly byType = new Map<string, Map<string, string>>();

  constructor(records: readonly SyncClientIdAliasRecord[]) {
    for (const rec of records) {
      let typeMap = this.byType.get(rec.entityType);
      if (!typeMap) {
        typeMap = new Map<string, string>();
        this.byType.set(rec.entityType, typeMap);
      }
      typeMap.set(rec.clientEntityId, rec.canonicalEntityId);
    }
  }

  resolve(entityType: string, id: string): string {
    return this.byType.get(entityType)?.get(id) ?? id;
  }

  resolveEntityRefId(entityType: OpenEntityType, id: string): string {
    return this.resolve(entityType, id);
  }

  doc(id: DocumentId): DocumentId {
    return asDocumentId(this.resolve("document", id));
  }

  space(id: SpaceId): SpaceId {
    return asSpaceId(this.resolve("space", id));
  }

  outlineNode(id: string): OutlineNodeId {
    return asOutlineNodeId(this.resolve("outline_node", id));
  }

  task(id: TaskId): TaskId {
    return asTaskId(this.resolve("task", id));
  }

  project(id: ProjectId): ProjectId {
    return asProjectId(this.resolve("project", id));
  }

  milestone(id: ProjectMilestoneId): ProjectMilestoneId {
    return asProjectMilestoneId(this.resolve("project_milestone", id));
  }

  workflowState(id: WorkflowStateId): WorkflowStateId {
    return asWorkflowStateId(this.resolve("workflow_state", id));
  }

  entityComment(id: EntityCommentId): EntityCommentId {
    return asEntityCommentId(this.resolve("entity_comment", id));
  }

  link(id: LinkId): LinkId {
    return asLinkId(this.resolve("entity_link", id));
  }

  entityTag(id: EntityTagId): EntityTagId {
    return asEntityTagId(this.resolve("entity_tag", id));
  }

  entityAttachment(id: string) {
    return asEntityAttachmentId(this.resolve("object_blob", id));
  }

  objectBlob(id: string) {
    return asEntityAttachmentId(this.resolve("object_blob", id));
  }

  attachment(id: string) {
    return asAttachmentId(this.resolve("attachment_meta", id));
  }

  entityPropertySchema(id: EntityPropertySchemaId): EntityPropertySchemaId {
    return asEntityPropertySchemaId(this.resolve("entity_property_schema", id));
  }

  propertySchema(id: EntityPropertySchemaId): EntityPropertySchemaId {
    return asEntityPropertySchemaId(this.resolve("entity_property_schema", id));
  }

  template(id: TemplateId): TemplateId {
    return asTemplateId(this.resolve("document_template", id));
  }

  savedView(id: SavedViewId): SavedViewId {
    return asSavedViewId(this.resolve("saved_view", id));
  }

  asset(id: string) {
    return asDocumentAssetId(this.resolve("document_asset", id));
  }

  documentAsset(id: string) {
    return asDocumentAssetId(this.resolve("document_asset", id));
  }

  pdfAnnotation(id: string) {
    return asPdfAnnotationId(this.resolve("pdf_annotation", id));
  }

  threadBinding(id: string) {
    return asThreadBindingId(this.resolve("thread_binding", id));
  }

  parentObject(entityType: OpenEntityType, id: string) {
    const direct = this.resolve(entityType, id);
    if (direct !== id) return asObjectId(direct);
    for (const [aliasType, entries] of this.byType.entries()) {
      if (!isCustomEntityType(aliasType)) continue;
      const mapped = entries.get(id);
      if (mapped !== undefined) return asObjectId(mapped);
    }
    return asObjectId(id);
  }
}
