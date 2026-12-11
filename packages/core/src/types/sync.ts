import type {
  AttachmentId,
  DocumentAssetId,
  DocumentId,
  HighlightCommentId,
  HighlightId,
  OutlineNodeId,
  PdfAnnotationId,
  SavedViewId,
  SpaceId,
  SpacePropertySchemaId,
  TemplateId,
} from "../ids.ts";
import type { UserPreferencesPatch } from "../preferences.ts";
import type { TaskScheduleSlot } from "../schedule.ts";
import type { TaskPriority, TaskRecurrenceRule } from "../task-schemas.ts";
import type { CreateDocumentInput, DocumentStatus, DocumentTriagePatch } from "./document.ts";
import type {
  CreateDocumentHighlightInput,
  UpdateDocumentHighlightInput,
} from "./highlights.ts";
import type { OutlineBatchOperation, UpdateTaskInput } from "./outline.ts";
import type { CreatePdfAnnotationInput, UpdatePdfAnnotationInput } from "./pdf.ts";
import type { PropertyFieldDefinitionInput } from "./property-schema.ts";
import type { CreateSavedViewInput, UpdateSavedViewInput } from "./saved-view.ts";
import type { CreateSpaceInput, UpdateSpaceInput } from "./space.ts";
import type { UpsertWorkspaceTagInput } from "./tag.ts";
import type { CreateDocumentTemplateInput, UpdateDocumentTemplateInput } from "./template.ts";

export const SYNC_MIN_PROTOCOL_VERSION = 1 as const;
export const SYNC_MAX_PROTOCOL_VERSION = 1 as const;

export const SYNC_MAX_PUSH_BATCH_SIZE = 100 as const;
export const SYNC_MAX_BATCH_BYTES = 512 * 1024;
export const SYNC_OVERSIZE_ENTITY_BYTES = 400 * 1024;
export const SYNC_BLOB_CHUNK_MAX_BYTES = 384 * 1024;
export const SYNC_CHECKSUM_BUCKET_COUNT = 64 as const;

export const SYNC_CLASS_A_ENTITY_TYPES = [
  "workspace",
  "space",
  "document",
  "outline_node",
  "document_highlight",
  "highlight_comment",
  "document_template",
  "saved_view",
  "workspace_tag",
  "space_property_schema",
  "user_preferences",
] as const;

export const SYNC_CLASS_B_ENTITY_TYPES = [
  "attachment_meta",
  "document_asset",
  "document_artifact",
  "thread_binding",
  "calendar_event",
  "context_pack",
] as const;

export const SYNC_ENTITY_TYPES = [
  ...SYNC_CLASS_A_ENTITY_TYPES,
  ...SYNC_CLASS_B_ENTITY_TYPES,
] as const;

export type SyncEntityType = (typeof SYNC_ENTITY_TYPES)[number];

export const SYNC_CHANGELOG_OPS = ["put", "del"] as const;
export type SyncChangelogOp = (typeof SYNC_CHANGELOG_OPS)[number];

export const SYNC_MUTATION_STATUSES = [
  "applied",
  "merged",
  "redirected",
  "conflict",
  "rejected",
] as const;
export type SyncMutationStatus = (typeof SYNC_MUTATION_STATUSES)[number];

export const SYNC_PULL_MODES = [
  "bootstrap_hot",
  "bootstrap_full",
  "delta",
  "cvr_reconcile",
] as const;
export type SyncPullMode = (typeof SYNC_PULL_MODES)[number];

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
  readonly priority?: TaskPriority | null | undefined;
  readonly scheduledDate?: string | null | undefined;
  readonly scheduledSlot?: TaskScheduleSlot | null | undefined;
  readonly scheduledStartMin?: number | null | undefined;
  readonly dueDate?: string | null | undefined;
  readonly durationMin?: number | null | undefined;
  readonly recurrenceRule?: TaskRecurrenceRule | null | undefined;
}

export type SyncUpsertSpaceInput = CreateSpaceInput | UpdateSpaceInput;
export type SyncUpsertTemplateInput = CreateDocumentTemplateInput | UpdateDocumentTemplateInput;
export type SyncUpsertSavedViewInput = CreateSavedViewInput | UpdateSavedViewInput;
export type SyncPdfAnnotationUpsertInput = CreatePdfAnnotationInput | UpdatePdfAnnotationInput;

export type SyncMutationOp =
  | {
      readonly kind: "document.create";
      readonly entityId: DocumentId;
      readonly dailyDate?: string | undefined;
      readonly singletonKind?: "tasks_inbox" | undefined;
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
      readonly kind: "markdown_task.patch";
      readonly entityId: DocumentId;
      readonly selector: {
        readonly blockKey: string;
        readonly title: string;
        readonly lineIndex?: number | undefined;
      };
      readonly patch: UpdateTaskInput;
    }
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
      readonly kind: "highlight.create";
      readonly entityId: HighlightId;
      readonly documentId: DocumentId;
      readonly baseDocVersion: number;
      readonly input: CreateDocumentHighlightInput;
    }
  | {
      readonly kind: "highlight.patch";
      readonly entityId: HighlightId;
      readonly documentId: DocumentId;
      readonly patch: UpdateDocumentHighlightInput;
    }
  | {
      readonly kind: "highlight.delete";
      readonly entityId: HighlightId;
      readonly documentId: DocumentId;
    }
  | {
      readonly kind: "highlight_comment.create";
      readonly entityId: HighlightCommentId;
      readonly highlightId: HighlightId;
      readonly documentId: DocumentId;
      readonly bodyMarkdown: string;
    }
  | {
      readonly kind: "highlight_comment.delete";
      readonly entityId: HighlightCommentId;
      readonly highlightId: HighlightId;
      readonly documentId: DocumentId;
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
      readonly kind: "space_property_schema.upsert";
      readonly entityId: SpacePropertySchemaId;
      readonly spaceId?: SpaceId | undefined;
      readonly templateId?: TemplateId | undefined;
      readonly fields: readonly PropertyFieldDefinitionInput[];
    }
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
    }
  | {
      readonly kind: "attachment.bind_document";
      readonly entityId: AttachmentId;
      readonly documentId: DocumentId;
    };

export interface SyncMutationEnvelope {
  readonly mutationId: string;
  readonly clientId: string;
  readonly clientSeq: number;
  readonly partitionKey: string;
  readonly derivedFromMutationId?: string | undefined;
  readonly dependsOn?: readonly string[] | undefined;
  readonly createdAt: string;
  readonly op: SyncMutationOp;
}

export interface SyncPushRequest {
  readonly clientId: string;
  readonly protocolVersion?: number | undefined;
  readonly mutations: readonly SyncMutationEnvelope[];
}

export interface SyncPushConflictDetail {
  readonly reason: string;
  readonly baseVersion: number;
  readonly serverVersion: number;
  readonly ancestorMarkdown: string | null;
  readonly serverMarkdown: string;
  readonly localMarkdown: string;
  readonly serverUpdatedAt?: string | undefined;
  readonly serverLastEditedByType?: "human" | "agent" | undefined;
}

export interface SyncDocumentMergeReviewMeta {
  readonly documentId: DocumentId;
  readonly baseVersion: number;
  readonly mergedVersion: number;
  readonly preMergeServerRevisionId?: string | undefined;
  readonly mergedRevisionId?: string | undefined;
  readonly mergedByAgentOrMultiSection: boolean;
  readonly autoMergedSections: number;
  readonly orphanedHighlightIds: readonly HighlightId[];
  readonly serverLastEditedByType?: "human" | "agent" | undefined;
  readonly mergedAt: string;
}

export interface SyncPushMutationResult {
  readonly mutationId: string;
  readonly status: SyncMutationStatus;
  readonly entityType?: SyncEntityType | undefined;
  readonly entityId?: string | undefined;
  readonly canonicalEntityId?: string | undefined;
  readonly canonicalDocumentId?: DocumentId | undefined;
  readonly newVersion?: number | undefined;
  readonly syncSeq?: number | undefined;
  readonly idempotentReplay?: boolean | undefined;
  readonly entity?: unknown;
  readonly conflict?: SyncPushConflictDetail | undefined;
  readonly mergeReview?: SyncDocumentMergeReviewMeta | undefined;
  readonly warnings?: readonly string[] | undefined;
  readonly errorCode?: string | undefined;
  readonly errorMessage?: string | undefined;
}

export interface SyncPushResponse {
  readonly protocolVersion: number;
  readonly syncEpoch: string;
  readonly serverCurrentSeq: number;
  readonly results: readonly SyncPushMutationResult[];
}

export interface SyncPullCvrRoots {
  readonly spaceIds: readonly SpaceId[];
  readonly documentIds: readonly DocumentId[];
}

export interface SyncPullBucketFilter {
  readonly entityType: SyncEntityType;
  readonly buckets: readonly number[];
}

export interface SyncPullRequest {
  readonly clientId: string;
  readonly minProtocolVersion: number;
  readonly maxProtocolVersion: number;
  readonly mode: SyncPullMode;
  readonly lastSyncSeq: number;
  readonly lastSyncEpoch?: string | undefined;
  readonly lastScopeHash?: string | undefined;
  readonly cursor?: string | null | undefined;
  readonly cvrRoots?: SyncPullCvrRoots | undefined;
  readonly maxBytes?: number | undefined;
  readonly bucketFilter?: SyncPullBucketFilter | undefined;
}

export interface SyncPullOversizeMeta {
  readonly title?: string | undefined;
  readonly version?: number | undefined;
  readonly updatedAt?: string | undefined;
  readonly kind?: string | undefined;
}

export type SyncPullEntityRecord =
  | {
      readonly entityType: SyncEntityType;
      readonly entityId: string;
      readonly op: "put";
      readonly syncSeq: number;
      readonly spaceId?: SpaceId | null | undefined;
      readonly documentId?: DocumentId | null | undefined;
      readonly oversize?: false | undefined;
      readonly data: unknown;
    }
  | {
      readonly entityType: SyncEntityType;
      readonly entityId: string;
      readonly op: "put";
      readonly syncSeq: number;
      readonly spaceId?: SpaceId | null | undefined;
      readonly documentId?: DocumentId | null | undefined;
      readonly oversize: true;
      readonly contentUrl: string;
      readonly contentSha256: string;
      readonly byteSize: number;
      readonly meta?: SyncPullOversizeMeta | undefined;
    }
  | {
      readonly entityType: SyncEntityType;
      readonly entityId: string;
      readonly op: "del";
      readonly syncSeq: number;
      readonly spaceId?: SpaceId | null | undefined;
      readonly documentId?: DocumentId | null | undefined;
    };

export interface SyncPullResponse {
  readonly protocolVersion: number;
  readonly serverInstanceId: string;
  readonly syncEpoch: string;
  readonly serverCurrentSeq: number;
  readonly bootstrapStartSeq?: number | undefined;
  readonly scopeHash: string;
  readonly rebootstrapRequired?: boolean | undefined;
  readonly rebootstrapReason?:
    | "epoch_mismatch"
    | "seq_ahead_of_server"
    | "seq_pruned"
    | undefined;
  readonly entries: readonly SyncPullEntityRecord[];
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
  readonly appliedSeq: number;
}

export interface SyncChecksumBucket {
  readonly entityType: SyncEntityType;
  readonly bucket: number;
  readonly count: number;
  readonly hashHiSum: number;
  readonly hashLoSum: number;
}

export interface SyncChecksumsRequest {
  readonly clientId: string;
  readonly clientSyncSeq: number;
  readonly syncEpoch: string;
  readonly entityTypes?: readonly SyncEntityType[] | undefined;
}

export interface SyncChecksumsResponse {
  readonly syncEpoch: string;
  readonly serverCurrentSeq: number;
  readonly stale: boolean;
  readonly buckets: readonly SyncChecksumBucket[];
}

export interface SyncBlobChunkUploadResult {
  readonly sha256: string;
  readonly chunkIndex: number;
  readonly totalChunks: number;
  readonly receivedChunks: number;
  readonly complete: boolean;
  readonly byteSize: number;
}

export interface MarkdownMergeConflictRegion {
  readonly baseLines: readonly string[];
  readonly localLines: readonly string[];
  readonly serverLines: readonly string[];
}

export type MarkdownMerge3Result =
  | {
      readonly status: "merged";
      readonly mergedMarkdown: string;
      readonly autoMergedSections: number;
      readonly changedByLocal: boolean;
      readonly changedByServer: boolean;
    }
  | {
      readonly status: "conflict";
      readonly reason:
        | "frontmatter_both_modified"
        | "typed_fence_both_modified"
        | "overlapping_changes"
        | "ast_integrity_failed";
      readonly ancestorMarkdown: string;
      readonly localMarkdown: string;
      readonly serverMarkdown: string;
      readonly conflictRegions: readonly MarkdownMergeConflictRegion[];
    };
