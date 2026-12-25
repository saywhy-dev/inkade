/**
 * The eight cohesive domain stores that make up `InkadeDbKernel`, plus the concrete option/record
 * shapes they accept and return.
 *
 * V3.1 physically deleted the legacy `repositories/ports/**` mirror layer, so these store types are
 * now the single source of truth for every caller of `@inkade/db`. The barrel stays explicit (never
 * `export *`), and `sync-audit/types.ts` is the sole canonical definition of `SyncChangeRecordInput`
 * and `SyncWorkspaceStateRecord`.
 */
export { createObjectStore, type ObjectStore } from "./object.store.ts";
export { createWorkStore, type WorkStore } from "./work.store.ts";
export { createProseTreeStore, type ProseTreeStore } from "./prose-tree.store.ts";
export { createBlobStore, type BlobStore } from "./blob.store.ts";
export { createSearchRagStore, type SearchRagStore } from "./search-rag.store.ts";
export { createSyncAuditStore, type SyncAuditStore } from "./sync-audit.store.ts";
export { createWorkerJobsStore, type WorkerJobsStore } from "./worker-jobs.store.ts";
export {
  createWorkspaceAuthStore,
  type CreateWorkspaceAuthStoreOptions,
  type WorkspaceAuthStore,
} from "./workspace-auth.store.ts";
export { type BatchLoadedEntityTarget } from "./object/batch-targets.ts";

export type {
  BindEntityAttachmentInput,
  CreateAttachmentInput,
  CreateDocumentArtifactRepoInput,
  CreateDocumentAssetInput,
  FindOrphanCandidatesOptions,
  GetAttachmentOptions,
  ListAttachmentsOptions,
  ReconcileInlineBlobRefsInput,
  ReconcileInlineBlobRefsResult,
  UpdateDocumentArtifactRepoPatch,
  UpdateDocumentAssetPatch,
} from "./blob.store.ts";

export type {
  BriefingJobCreationAudit,
  ClaimUnownedWakeEventsInput,
  CoalescedWakeFields,
  CreateBriefingRunInput,
  CreateEntityCommentRepoInput,
  CreateEntityLinkRepoInput,
  EnqueueWakeEventRepoInput,
  EntityLinkEdge,
  EntityRootRecord,
  ListBriefingRunsOptions,
  ListEntityCommentsOptions,
  ListEntityLinksOptions,
  ListEntityTagsOptions,
  ListInboxCommentRepliesOptions,
  ListPendingWakeEventsOptions,
  ListSavedViewsOptions,
  ListThreadBindingsOptions,
  QueryEntityPropertyFilter,
  RegisterEntityRootInput,
  UpdateBriefingRunInput,
  UpdateEntityLinkRepoInput,
  UpsertEntityPropertySchemaRepoInput,
  WorkspaceTagDeleteResult,
  WorkspaceTagMetaPatchInput,
  WorkspaceTagMutationResult,
} from "./object.store.ts";

export type {
  CreateDocumentOptions,
  CreatePublicSiteRecordInput,
  CreateRevisionRecordInput,
  CreateShareLinkRecordInput,
  DocumentSeedFingerprint,
  DocumentSeedIdentity,
  FindDocumentBySourceUrlOptions,
  InboxCandidateDocumentCounts,
  InboxDocumentStream,
  InboxFeedKeysetCursor,
  ListDocumentsOptions,
  ListInboxCandidateDocumentsOptions,
  ListOutlineNodesOptions,
  ListRevisionsOptions,
  OutlineCreateNodeOptions,
  OutlineNodeMutationOptions,
  OutlineRevisionRestoreResult,
  RecordOutlinePostMutationRevisionInput,
  RevisionWithOutlineSnapshot,
  SearchOutlineNodesOptions,
  UpdateDocumentOptions,
  WorkspaceMirrorNodePair,
  WorkspaceOutlineNodeMatch,
} from "./prose-tree/types.ts";
export {
  DEFAULT_REVISIONS_LIMIT,
  MAX_CONFIGURABLE_RETAINED_REVISIONS,
  MAX_RETAINED_REVISIONS_PER_DOCUMENT,
  MAX_REVISIONS_LIMIT,
  MIN_CONFIGURABLE_RETAINED_REVISIONS,
} from "./prose-tree/types.ts";

export type {
  ClaimDuePendingIndexJobsInput,
  CompletePendingIndexJobLeaseInput,
  CompletePendingIndexJobOutcome,
  EntityChunkVectorRow,
  FailPendingIndexJobLeaseInput,
  ListDocumentIdsMissingChunksOrEmbeddingsOptions,
  ListEntityChunkVectorsFilter,
  ListEntityChunksOptions,
  MarkPendingIndexJobFailedOutcome,
  PendingIndexJobDocumentPayload,
  PendingIndexJobRow,
  PendingRyowDocumentRow,
  ReleaseUnstartedFtsJobLeaseInput,
  SearchFtsOptions,
  SearchFtsPageResult,
  UpsertSearchIndexFtsInput,
} from "./search-rag.store.ts";

export type {
  ClaimIdempotencyKeyInput,
  ClaimIdempotencyKeyResult,
  CompleteIdempotencyKeyInput,
  CreateAuditLogInput,
  EnsureMutationBatchInput,
  GetStorageBucketsOptions,
  IdempotencyKeyRecord,
  IdempotencyKeyStatus,
  IdempotencyScope,
  ListAuditLogsOptions,
  SaveSyncAppliedMutationInput,
  SyncAppliedMutationRecord,
  SyncBootstrapCandidate,
  SyncBootstrapSnapshotResult,
  SyncChangeRecordInput,
  SyncChangelogRow,
  SyncClientIdAliasKey,
  SyncClientIdAliasRecord,
  SyncHydratedEntityItem,
  SyncScopeFilter,
  SyncVisibleRootIds,
  SyncWorkspaceStateRecord,
  UpsertSyncClientAliasInput,
  WorkspaceAttentionItemRow,
  WorkspaceSummaryDocFilter,
  WorkspaceSummaryDocRow,
} from "./sync-audit/types.ts";
export { IDEMPOTENCY_KEY_STATUSES } from "./sync-audit/types.ts";

export type {
  ClaimedDueReminderRecord,
  CreateTaskRepoOptions,
  ListProjectsOptions,
  ListTasksOptions,
  ListWorkflowStatesOptions,
  RecordTaskAssignmentInput,
  TaskSequenceAllocation,
  UpdateTaskRepoOptions,
} from "./work.store.ts";

export type {
  ClaimDueWorkerJobsInput,
  CompleteWorkerJobOutcome,
  EnqueueWorkerJobInput,
  EnqueueWorkerJobResult,
  FailWorkerJobLeaseInput,
  FailWorkerJobOutcome,
  WorkerJobLeaseRef,
  WorkerJobRow,
  WorkerJobStatus,
} from "./worker-jobs.store.ts";

export type {
  AiSettingsSecretRecord,
  ApiTokenWithHash,
  CreateApiTokenRecordInput,
  CreateWorkspaceInvitationRepoInput,
  CreateWorkspaceRecordInput,
  ListSpacesOptions,
  UpdateWorkspaceInput,
} from "./workspace-auth.store.ts";
