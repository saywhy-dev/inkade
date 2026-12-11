import type {
  AttachmentId,
  DocumentAssetId,
  DocumentId,
  EntityAttachmentId,
  EntityCommentId,
  EntityPropertySchemaId,
  EntityTagId,
  LinkId,
  OutlineNodeId,
  PdfAnnotationId,
  ProjectId,
  ProjectMilestoneId,
  SavedViewId,
  SpaceId,
  TaskId,
  TemplateId,
  WorkflowStateId,
} from "../ids.ts";
import type { UserPreferencesPatch } from "../preferences.ts";
import type { EntityAttachmentRole } from "./attachment.ts";
import type { EntityRef, EntityType } from "./common.ts";
import type { CreateDocumentInput, DocumentStatus, DocumentTriagePatch } from "./document.ts";
import type { CreateEntityCommentInput, UpdateEntityCommentInput } from "./entity-comment.ts";
import type { CreateEntityLinkInput, UpdateEntityLinkInput } from "./entity-link.ts";
import type { OutlineBatchOperation } from "./outline.ts";
import type { CreatePdfAnnotationInput, UpdatePdfAnnotationInput } from "./pdf.ts";
import type {
  CreateMilestoneInput,
  CreateProjectInput,
  UpdateMilestoneInput,
  UpdateProjectInput,
} from "./project.ts";
import type {
  PropertyFieldDefinitionInput,
  PropertySchemaScopeType,
} from "./property-schema.ts";
import type { CreateSavedViewInput, UpdateSavedViewInput } from "./saved-view.ts";
import type { CreateSpaceInput, UpdateSpaceInput } from "./space.ts";
import type { UpsertWorkspaceTagInput } from "./tag.ts";
import type { CreateTaskInput, UpdateTaskInput } from "./task.ts";
import type { CreateDocumentTemplateInput, UpdateDocumentTemplateInput } from "./template.ts";
import type { CreateWorkflowStateInput, UpdateWorkflowStateInput } from "./workflow.ts";

export type SyncOutlineBatchOperation =
  | (Extract<OutlineBatchOperation, { readonly op: "create" }> & {
      readonly id?: OutlineNodeId | undefined;
      readonly explicitOrderKey?: string | undefined;
    })
  | Extract<OutlineBatchOperation, { readonly op: "update" }>
  | (Extract<OutlineBatchOperation, { readonly op: "move" }> & {
      readonly explicitOrderKey?: string | undefined;
    })
  | Extract<OutlineBatchOperation, { readonly op: "delete" }>;

export interface SyncDailyAppendInput {
  readonly contentMarkdown: string;
  readonly noteMarkdown?: string | undefined;
  readonly checked?: boolean | null | undefined;
  readonly collapsed?: boolean | undefined;
  readonly parentNodeId?: OutlineNodeId | null | undefined;
  readonly orderKey?: string | undefined;
  readonly embeddedEntity?: EntityRef | null | undefined;
}

export type SyncUpsertSpaceInput = CreateSpaceInput | UpdateSpaceInput;
export type SyncUpsertTemplateInput = CreateDocumentTemplateInput | UpdateDocumentTemplateInput;
export type SyncUpsertSavedViewInput = CreateSavedViewInput | UpdateSavedViewInput;
export type SyncPdfAnnotationUpsertInput = CreatePdfAnnotationInput | UpdatePdfAnnotationInput;
export type SyncUpsertMilestoneInput = CreateMilestoneInput | UpdateMilestoneInput;
export type SyncUpsertWorkflowStateInput = CreateWorkflowStateInput | UpdateWorkflowStateInput;

export type SyncMutationOp =
  | {
      readonly kind: "document.create";
      readonly entityId: DocumentId;
      readonly dailyDate?: string | undefined;
      readonly referencedAttachmentIds?: readonly AttachmentId[] | undefined;
      readonly contentBlobSha256?: string | undefined;
      readonly input: CreateDocumentInput;
    }
  | {
      readonly kind: "document.update_content";
      readonly entityId: DocumentId;
      readonly baseVersion: number;
      readonly contentMarkdown?: string | undefined;
      readonly contentBlobSha256?: string | undefined;
      readonly contentSha256: string;
      readonly referencedAttachmentIds?: readonly AttachmentId[] | undefined;
    }
  | {
      readonly kind: "document.patch_meta";
      readonly entityId: DocumentId;
      readonly patch: {
        readonly title?: string | undefined;
        readonly icon?: string | null | undefined;
        readonly docStatus?: DocumentStatus | null | undefined;
        readonly spaceId?: SpaceId | undefined;
        readonly pinned?: boolean | undefined;
        readonly addTags?: readonly string[] | undefined;
        readonly removeTags?: readonly string[] | undefined;
        readonly propertiesPatch?: Readonly<Record<string, unknown>> | undefined;
        readonly triagePatch?: DocumentTriagePatch | undefined;
        readonly syncBacklinks?: boolean | undefined;
      };
    }
  | { readonly kind: "document.trash"; readonly entityId: DocumentId }
  | { readonly kind: "document.restore"; readonly entityId: DocumentId }
  | {
      readonly kind: "outline.batch";
      readonly entityId: DocumentId;
      readonly dailyDate?: string | undefined;
      readonly operations: readonly SyncOutlineBatchOperation[];
    }
  | {
      readonly kind: "daily.append";
      readonly entityId: string;
      readonly date: string;
      readonly nodeId: OutlineNodeId;
      readonly input: SyncDailyAppendInput;
    }
  | {
      readonly kind: "task.create";
      readonly entityId: TaskId;
      readonly input: CreateTaskInput;
    }
  | {
      readonly kind: "task.update";
      readonly entityId: TaskId;
      readonly baseVersion?: number | undefined;
      readonly patch: UpdateTaskInput;
    }
  | {
      readonly kind: "task.delete";
      readonly entityId: TaskId;
      readonly hard?: boolean | undefined;
    }
  | {
      readonly kind: "project.create";
      readonly entityId: ProjectId;
      readonly input: CreateProjectInput;
    }
  | {
      readonly kind: "project.update";
      readonly entityId: ProjectId;
      readonly baseVersion?: number | undefined;
      readonly patch: UpdateProjectInput;
    }
  | {
      readonly kind: "project.delete";
      readonly entityId: ProjectId;
    }
  | {
      readonly kind: "project_milestone.upsert";
      readonly entityId: ProjectMilestoneId;
      readonly projectId: ProjectId;
      readonly input: SyncUpsertMilestoneInput;
    }
  | {
      readonly kind: "project_milestone.delete";
      readonly entityId: ProjectMilestoneId;
      readonly projectId: ProjectId;
    }
  | {
      readonly kind: "workflow_state.upsert";
      readonly entityId: WorkflowStateId;
      readonly input: SyncUpsertWorkflowStateInput;
    }
  | {
      readonly kind: "workflow_state.delete";
      readonly entityId: WorkflowStateId;
      readonly fallbackStateId: WorkflowStateId;
    }
  | {
      readonly kind: "entity_comment.create";
      readonly entityId: EntityCommentId;
      readonly targetType: EntityType;
      readonly targetId: string;
      readonly spaceId?: SpaceId | undefined;
      readonly input: CreateEntityCommentInput;
    }
  | {
      readonly kind: "entity_comment.update";
      readonly entityId: EntityCommentId;
      readonly baseVersion?: number | undefined;
      readonly patch: UpdateEntityCommentInput;
    }
  | {
      readonly kind: "entity_comment.delete";
      readonly entityId: EntityCommentId;
    }
  | {
      readonly kind: "entity_link.create";
      readonly entityId: LinkId;
      readonly input: CreateEntityLinkInput;
    }
  | {
      readonly kind: "entity_link.update";
      readonly entityId: LinkId;
      readonly baseVersion?: number | undefined;
      readonly patch: UpdateEntityLinkInput;
    }
  | {
      readonly kind: "entity_link.delete";
      readonly entityId: LinkId;
    }
  | {
      readonly kind: "tag.attach";
      readonly entityId: EntityTagId;
      readonly spaceId?: SpaceId | undefined;
      readonly targetType: EntityType;
      readonly targetId: string;
      readonly tagKey: string;
    }
  | {
      readonly kind: "tag.detach";
      readonly entityId: EntityTagId;
      readonly targetType: EntityType;
      readonly targetId: string;
      readonly tagKey: string;
    }
  | {
      readonly kind: "attachment.bind_entity";
      readonly entityId: EntityAttachmentId;
      readonly attachmentId: AttachmentId;
      readonly targetType: EntityType;
      readonly targetId: string;
      readonly role: EntityAttachmentRole;
    }
  | {
      readonly kind: "attachment.unbind_entity";
      readonly entityId: EntityAttachmentId;
      readonly attachmentId: AttachmentId;
      readonly targetType: EntityType;
      readonly targetId: string;
    }
  | {
      readonly kind: "entity_property_schema.upsert";
      readonly entityId: EntityPropertySchemaId;
      readonly entityType: EntityType;
      readonly scopeType: PropertySchemaScopeType;
      readonly scopeId?: string | null | undefined;
      readonly fields: readonly PropertyFieldDefinitionInput[];
    }
  | {
      readonly kind: "entity_property_schema.delete";
      readonly entityId: EntityPropertySchemaId;
    }
  | {
      readonly kind: "space.upsert";
      readonly entityId: SpaceId;
      readonly input: SyncUpsertSpaceInput;
    }
  | {
      readonly kind: "space.archive";
      readonly entityId: SpaceId;
      readonly archived: boolean;
    }
  | { readonly kind: "space.delete"; readonly entityId: SpaceId }
  | {
      readonly kind: "document_template.upsert";
      readonly entityId: TemplateId;
      readonly input: SyncUpsertTemplateInput;
    }
  | { readonly kind: "document_template.delete"; readonly entityId: TemplateId }
  | {
      readonly kind: "saved_view.upsert";
      readonly entityId: SavedViewId;
      readonly input: SyncUpsertSavedViewInput;
    }
  | { readonly kind: "saved_view.delete"; readonly entityId: SavedViewId }
  | {
      readonly kind: "preferences.patch";
      readonly entityId: string;
      readonly patch: UserPreferencesPatch;
    }
  | {
      readonly kind: "pdf_annotation.upsert";
      readonly entityId: PdfAnnotationId;
      readonly assetId: DocumentAssetId;
      readonly documentId: DocumentId;
      readonly noteNodeId?: OutlineNodeId | undefined;
      readonly input: SyncPdfAnnotationUpsertInput;
    }
  | {
      readonly kind: "pdf_annotation.delete";
      readonly entityId: PdfAnnotationId;
      readonly assetId: DocumentAssetId;
      readonly documentId: DocumentId;
    }
  | {
      readonly kind: "tag.upsert_meta";
      readonly entityId: string;
      readonly input: UpsertWorkspaceTagInput;
    };
