import type {
  CreateTaskInput,
  CustomObjectLifecycleOp,
  CustomObjectPatchOp,
  CustomObjectUpsertOp,
  DailyAppendOp,
  DocumentId,
  InkadeError,
  mergeMarkdownSafely,
  OpenEntityType,
  OutlineBatchOp,
  ParsedMarkdownDocument,
  SyncDocumentMergeReviewMeta,
  SyncMutationOp,
  SyncMutationStatus,
  SyncPushConflictDetail,
  SyncPushErrorCode,
  WorkspaceId,
} from "@inkade/core";
import type { InkadeDbKernel, SyncClientIdAliasKey } from "@inkade/db";
import type { CommandPipeline } from "../../application/command-pipeline.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { DocumentService } from "../document-service.ts";
import type { EntityCommentService } from "../entity-comment-service.ts";
import type { EntityLinkService } from "../entity-link-service.ts";
import type { PreparedInlineBlobRefs } from "../inline-blob-refs.ts";
import type { ComputeJobRunner } from "../compute/compute-job-runner.ts";
import type { ObjectService } from "../object/object-service.ts";
import type { ObjectTypeService } from "../object/object-type-service.ts";
import type { OutlineService } from "../outline-service.ts";
import type { ProjectService } from "../project-service.ts";
import type { TaskService } from "../task-service.ts";
import type { ThreadBindingService } from "../thread-binding-service.ts";
import type { WorkflowStateService } from "../workflow-state-service.ts";
import type { SyncBlobReader } from "./types.ts";

export type { SyncPushErrorCode };

export class SyncRejectedError extends Error {
  constructor(
    public readonly errorCode: SyncPushErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "SyncRejectedError";
  }
}

export interface SyncOpHandledResult {
  readonly status: Exclude<SyncMutationStatus, "rejected">;
  readonly canonicalEntityId?: string | undefined;
  readonly canonicalDocumentId?: DocumentId | undefined;
  readonly newVersion?: number | undefined;
  readonly entity?: unknown;
  readonly assignedFields?: Readonly<Record<string, string | number | null>> | undefined;
  readonly conflict?: SyncPushConflictDetail | undefined;
  readonly mergeReview?: SyncDocumentMergeReviewMeta | undefined;
  readonly warnings?: readonly string[] | undefined;
  readonly mutated: boolean;
}

export interface PreparedDailyRedirectMarkdown {
  readonly canonicalDocumentId: DocumentId;
  readonly baseVersion: number;
  readonly nextArticleContent: string;
  readonly parsedNext: ParsedMarkdownDocument;
}

export interface PreparedSyncMergeMarkdown {
  readonly documentId: DocumentId;
  readonly baseVersion: number;
  readonly baseContentSha256: string;
  readonly serverVersion: number;
  readonly serverContentSha256: string;
  readonly mergeRes: ReturnType<typeof mergeMarkdownSafely>;
  readonly parsedMerged?: ParsedMarkdownDocument | undefined;
}

export interface PreparedParsedMarkdown {
  readonly markdown: string;
  readonly parsed: ParsedMarkdownDocument;
  readonly dailyRedirect?: PreparedDailyRedirectMarkdown | undefined;
  readonly mergePreview?: PreparedSyncMergeMarkdown | undefined;
}

export interface PreparedSyncTaskOp {
  /** Pre-resolved quick-syntax tags and normalized create input (`parseQuickSyntax: false`). */
  readonly effectiveTags?: readonly string[] | undefined;
  readonly resolvedCreateInput?: CreateTaskInput | undefined;
  /** Deferred schedule-span `VALIDATION_ERROR` thrown after commit-time authorization checks. */
  readonly scheduleSpanError?: InkadeError | undefined;
}

export interface SyncPushServiceDeps {
  readonly kernel: InkadeDbKernel;
  readonly sseHub: SseHub;
  readonly commandPipeline?: CommandPipeline | undefined;
  readonly documentService: DocumentService;
  readonly outlineService: OutlineService;
  readonly taskService?: TaskService | undefined;
  readonly projectService?: ProjectService | undefined;
  readonly workflowStateService?: WorkflowStateService | undefined;
  readonly entityCommentService?: EntityCommentService | undefined;
  readonly entityLinkService?: EntityLinkService | undefined;
  readonly objectService?: ObjectService | undefined;
  readonly objectTypeService?: ObjectTypeService | undefined;
  readonly threadBindingService?: ThreadBindingService | undefined;
  readonly preparedInlineRefs?: ReadonlyMap<string, PreparedInlineBlobRefs> | undefined;
  readonly preparedParsedMarkdown?: PreparedParsedMarkdown | undefined;
  readonly preparedTaskOp?: PreparedSyncTaskOp | undefined;
  readonly computeJobRunner?: ComputeJobRunner | undefined;
  readonly clientAliasKey?: SyncClientIdAliasKey | undefined;
  readonly isDailyRedirectSuperseded?: ((documentId: string) => boolean) | undefined;
  readonly blobReader?: SyncBlobReader | undefined;
  readonly maxGroupPreparedBytes?: number | undefined;
  readonly onDocumentChanged?:
    | ((workspaceId: WorkspaceId, documentId: DocumentId) => void)
    | undefined;
}

export type SyncEntityHandlerDeps = SyncPushServiceDeps;

export type SyncUpsertOp<T extends OpenEntityType = OpenEntityType> = Extract<
  Extract<SyncMutationOp, { op: "object.upsert" }>,
  { entityType: T }
>;

export type SyncPatchOp<T extends OpenEntityType = OpenEntityType> = Extract<
  Extract<SyncMutationOp, { op: "object.patch" }>,
  { entityType: T }
>;

export type SyncLifecycleOp<T extends OpenEntityType = OpenEntityType> = Extract<
  Extract<SyncMutationOp, { op: "object.lifecycle" }>,
  { entityType: T }
>;

export type SyncRelationOp<
  R extends Extract<SyncMutationOp, { op: "relation.mutate" }>["relation"] = Extract<
    SyncMutationOp,
    { op: "relation.mutate" }
  >["relation"],
> = Extract<Extract<SyncMutationOp, { op: "relation.mutate" }>, { relation: R }>;

export type SyncDocumentOp =
  | SyncUpsertOp<"document">
  | SyncPatchOp<"document">
  | SyncLifecycleOp<"document">
  | Extract<SyncMutationOp, { op: "prose.patch" }>;

export type SyncOutlineOp = OutlineBatchOp | DailyAppendOp;

export type SyncTaskOp =
  | SyncUpsertOp<"task">
  | SyncPatchOp<"task">
  | SyncLifecycleOp<"task">;

export type SyncWorkItemOp =
  | SyncUpsertOp<"project">
  | SyncUpsertOp<"project_milestone">
  | SyncUpsertOp<"workflow_state">
  | SyncPatchOp<"project">
  | SyncLifecycleOp<"project">
  | SyncLifecycleOp<"project_milestone">
  | SyncLifecycleOp<"workflow_state">;

export type SyncWorkspaceEntityOp =
  | SyncUpsertOp<"space">
  | SyncUpsertOp<"document_template">
  | SyncUpsertOp<"saved_view">
  | SyncUpsertOp<"workspace_tag">
  | SyncPatchOp<"user_preferences">
  | SyncLifecycleOp<"space">
  | SyncLifecycleOp<"document_template">
  | SyncLifecycleOp<"saved_view">;

export type SyncCommentLinkOp =
  | SyncRelationOp<"entity_comment">
  | SyncRelationOp<"entity_link">;

export type SyncPdfEntityOp =
  | SyncUpsertOp<"document_asset">
  | SyncLifecycleOp<"document_asset">;

export type SyncKernelEntityOp =
  | SyncRelationOp<"entity_tag">
  | SyncRelationOp<"object_blob">
  | SyncRelationOp<"entity_property_schema">
  | SyncRelationOp<"thread_binding">;

export type SyncOpenObjectOp =
  | SyncUpsertOp<"object_type">
  | SyncPatchOp<"object_type">
  | SyncLifecycleOp<"object_type">
  | CustomObjectUpsertOp
  | CustomObjectPatchOp
  | CustomObjectLifecycleOp;

export type SyncEntityOp =
  | SyncTaskOp
  | SyncWorkItemOp
  | SyncWorkspaceEntityOp
  | SyncCommentLinkOp
  | SyncPdfEntityOp
  | SyncKernelEntityOp;
