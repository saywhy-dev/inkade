import type {
  AttachmentId,
  DocumentId,
  EntityType,
  SyncDocumentMergeReviewMeta,
  SyncMutationOp,
  SyncPushConflictDetail,
  SyncPushErrorCode,
  WorkspaceId,
} from "@inkade/core";
import type {
  AttachmentRepo,
  DocumentRepo,
  EntityAttachmentRepo,
  EntityCommentRepo,
  EntityLinkRepo,
  EntityPropertyRepo,
  EntityTagRepo,
  OutlineRepo,
  PreferencesRepo,
  ProjectRepo,
  RevisionRepo,
  SavedViewRepo,
  SearchFtsRepo,
  SpaceRepo,
  SyncRepo,
  TagRepo,
  TaskRepo,
  TransactionRunner,
  WorkflowStateRepo,
  WorkspaceRepo,
} from "@inkade/db";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { DocumentService } from "../document-service.ts";
import type { EntityCommentService } from "../entity-comment-service.ts";
import type { EntityLinkService } from "../entity-link-service.ts";
import type { OutlineService } from "../outline-service.ts";
import type { ProjectService } from "../project-service.ts";
import type { TaskService } from "../task-service.ts";
import type { WorkflowStateService } from "../workflow-state-service.ts";
import type { SyncBlobReader } from "./types.ts";

export type { SyncPushErrorCode };

export class SyncRejectedError extends Error {
  readonly errorCode: SyncPushErrorCode;

  constructor(errorCode: SyncPushErrorCode, message: string) {
    super(message);
    this.name = "SyncRejectedError";
    this.errorCode = errorCode;
  }
}

export interface SyncOpHandledResult {
  readonly status: "applied" | "merged" | "redirected" | "conflict";
  readonly canonicalEntityId?: string;
  readonly canonicalDocumentId?: DocumentId;
  readonly newVersion?: number;
  readonly assignedFields?: Readonly<Record<string, string | number | null>>;
  readonly conflict?: SyncPushConflictDetail;
  readonly mergeReview?: SyncDocumentMergeReviewMeta;
  readonly entity?: unknown;
  readonly warnings?: readonly string[];
  readonly mutated: boolean;
}

export interface SyncPushServiceDeps {
  readonly tx: TransactionRunner;
  readonly syncRepo: SyncRepo;
  readonly spaceRepo: SpaceRepo;
  readonly documentRepo: DocumentRepo;
  readonly outlineRepo: OutlineRepo;
  readonly revisionRepo: RevisionRepo;
  readonly taskRepo: TaskRepo;
  readonly projectRepo: ProjectRepo;
  readonly workflowStateRepo: WorkflowStateRepo;
  readonly entityCommentRepo: EntityCommentRepo;
  readonly entityLinkRepo: EntityLinkRepo;
  readonly entityTagRepo: EntityTagRepo;
  readonly entityAttachmentRepo: EntityAttachmentRepo;
  readonly entityPropertyRepo: EntityPropertyRepo;
  readonly savedViewRepo: SavedViewRepo;
  readonly workspaceRepo: WorkspaceRepo;
  readonly preferencesRepo: PreferencesRepo;
  readonly attachmentRepo: AttachmentRepo;
  readonly tagRepo: TagRepo;
  readonly sseHub: SseHub;
  readonly documentService: DocumentService;
  readonly outlineService: OutlineService;
  readonly taskService?: TaskService | undefined;
  readonly projectService?: ProjectService | undefined;
  readonly workflowStateService?: WorkflowStateService | undefined;
  readonly entityCommentService?: EntityCommentService | undefined;
  readonly entityLinkService?: EntityLinkService | undefined;
  readonly blobReader?: SyncBlobReader | undefined;
  readonly searchFtsRepo?: SearchFtsRepo | undefined;
  readonly onAttachmentUnbound?: (
    workspaceId: WorkspaceId,
    attachmentId: AttachmentId,
    entityType: EntityType,
    entityId: string,
  ) => Promise<void>;
}

export type SyncEntityHandlerDeps = SyncPushServiceDeps;

export type SyncEntityOp = Extract<
  SyncMutationOp,
  {
    kind:
      | "space.upsert"
      | "space.archive"
      | "space.delete"
      | "document_template.upsert"
      | "document_template.delete"
      | "saved_view.upsert"
      | "saved_view.delete"
      | "preferences.patch"
      | "pdf_annotation.upsert"
      | "pdf_annotation.delete"
      | "tag.upsert_meta"
      | "task.create"
      | "task.update"
      | "task.delete"
      | "project.create"
      | "project.update"
      | "project.delete"
      | "project_milestone.upsert"
      | "project_milestone.delete"
      | "workflow_state.upsert"
      | "workflow_state.delete"
      | "entity_comment.create"
      | "entity_comment.update"
      | "entity_comment.delete"
      | "entity_link.create"
      | "entity_link.update"
      | "entity_link.delete"
      | "tag.attach"
      | "tag.detach"
      | "attachment.bind_entity"
      | "attachment.unbind_entity"
      | "entity_property_schema.upsert"
      | "entity_property_schema.delete";
  }
>;
