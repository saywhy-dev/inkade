/**
 * Zod-free endpoint descriptors for Domain Slice C.
 * Runtime values contain only `{ method, path, statuses }`.
 */
import { defineEndpointDescriptor } from "./endpoint.ts";
import type {
  ApiTokenId,
  AttachmentId,
  AuditBatchId,
  AuditLogId,
  BriefingJobId,
  BriefingRunId,
  ContextPackId,
  DocumentAssetId,
  DocumentId,
  IngestWebhookId,
  ProjectId,
  ProjectMilestoneId,
  ProjectRuleId,
  PublicSiteId,
  RssFeedId,
  SavedViewId,
  SpaceId,
  TemplateId,
  UserId,
  WorkspaceId,
  WorkspaceInvitationId,
} from "../ids.ts";
import type { OpenEntityType } from "../open-objects/types.ts";
import type { ContentTrustTier } from "../types/trust.ts";
import type {
  WhoAmIResponse,
  UpdateWorkspaceMemberRoleInput,
} from "../types/workspace-saas.ts";
import type {
  ApiTokenRecord,
  CreateApiTokenInput,
  ProjectScopeRule,
  ProjectScopeRuleInput,
  UpdateApiTokenInput,
} from "../types/scope.ts";
import type { MatchProjectScopeRulesInput, MatchProjectScopeRulesResponse } from "../scope-rules.ts";
import type { AuditLogRecord } from "../types/audit.ts";
import type {
  AuditBatchDigestSummary,
  AuditRollbackResult,
  BatchRollbackInput,
  BatchRollbackPreviewResult,
  BatchRollbackResult,
  StorageBucketsResponse,
} from "../agent-control.ts";
import type {
  AiSettingsRecord,
  AiRewriteStreamInput,
  AskRequestInput,
  TestEmbeddingInput,
  TestEmbeddingResult,
  UpdateAiSettingsInput,
} from "../ai.ts";
import type { ObjectBlobRole } from "../open-objects/types.ts";
import type {
  AttachmentRecord,
  BindEntityAttachmentInput,
  EntityAttachmentRecord,
  UnbindEntityAttachmentInput,
} from "../types/attachment.ts";
import type {
  AudioTranscribeJsonInput,
  AudioTranscribeResult,
  CreateIngestWebhookInput,
  CreateIngestWebhookResponse,
  CreateRssFeedInput,
  IngestWebhookRecord,
  RssFeedRecord,
  RssSyncResult,
  UpdateIngestWebhookInput,
  UpdateRssFeedInput,
  WebhookIngestPayload,
  WebhookIngestResult,
} from "../types/ingest.ts";
import type {
  BootstrapResponse,
  CreateWorkspaceRequest,
  SessionBootResponse,
  SetupOwnerRequest,
} from "./shared.ts";
import type {
  EmbedCommandInput,
  EmbedShellEventInput,
  EmbedTicketExchangeInput,
  EmbedTicketExchangeResponse,
  EmbedTicketResponse,
} from "../embed-bridge.ts";
import type {
  ContextualRelatedInput,
  ContextualRelatedResponse,
  ReindexSearchResult,
  SearchHit,
  SearchIndexStatus,
  SearchQueryInput,
  SemanticSearchHit,
  SemanticSearchRequestInput,
  SemanticSearchResult,
  WorkspaceSummary,
} from "../types/search.ts";
import type { WorkspaceGraph, WorkspaceGraphQuery } from "../types/graph.ts";
import type {
  AgentBriefingJobRecord,
  AgentBriefingRunRecord,
  CreateBriefingJobInput,
  RunBriefingJobInput,
  UpdateBriefingJobInput,
} from "../types/briefing.ts";
import type {
  AdhocContextPackRender,
  ContextPack,
  CreateContextPackInput,
  RenderAdhocContextPackInput,
  RenderedContextPack,
  UpdateContextPackInput,
} from "../context-packs.ts";
import type { ConnectPingStatus } from "../host-connect.ts";
import type {
  ImportCommitInput,
  ImportCommitResult,
  ImportPreviewInput,
  ImportPreviewResult,
} from "../types/import.ts";
import type {
  WorkspaceHealthApplyInput,
  WorkspaceHealthApplyResult,
  WorkspaceHealthScanInput,
  WorkspaceHealthScanResult,
} from "../types/maintenance.ts";
import type {
  MigrationTargetPreflight,
  PurgePristineSeedsRequest,
  PurgePristineSeedsResult,
} from "../types/migration.ts";
import type {
  CreatePdfAnnotationInput,
  DocumentAsset,
  PdfAnnotationMutationResult,
  PdfDistillPageInput,
  PdfDistillPageResult,
  UpdatePdfAnnotationInput,
  UploadPdfWorkspaceResult,
} from "../types/pdf.ts";
import type { UserPreferencesPatch, UserPreferencesRecord } from "../preferences.ts";
import type {
  CreateMilestoneInput,
  CreateProjectInput,
  ProjectMilestoneRecord,
  ProjectRecord,
  UpdateMilestoneInput,
  UpdateProjectInput,
} from "../types/project.ts";
import type { ProjectWithTaskStats } from "../project-task-stats.ts";
import type { ResolvedHierarchicalGuidance } from "../guidance.ts";
import type {
  DocumentRecord,
  GetViewerContextResult,
  UpdateViewerContextInput,
  ViewerContextSnapshot,
} from "../types/document.ts";
import type { OutlineNode } from "../types/outline.ts";
import type { DocumentKind } from "../types/common.ts";
import type {
  CreateSpaceInput,
  Space,
  SpaceSummaryResponse,
  UpdateSpaceInput,
} from "../types/space.ts";
import type {
  ApplyDocumentTemplateInput,
  CreateDocumentTemplateInput,
  DocumentTemplate,
  UpdateDocumentTemplateInput,
} from "../types/template.ts";
import type {
  CreateSavedViewInput,
  SavedView,
  UpdateSavedViewInput,
} from "../types/saved-view.ts";
import type { ViewQueryRequestInput, ViewQueryResponse } from "../types/property-schema.ts";
import type {
  CreatePublicSiteInput,
  PreviewPublicSiteInput,
  PublicSite,
  PublicSiteDocumentPayload,
  PublicSitePayload,
  PublicSiteScopePreview,
  UpdatePublicSiteInput,
} from "../types/garden.ts";
import type { PublicSharedDocument } from "../types/share.ts";
import type {
  SyncBlobChunkUploadResult,
  SyncChecksumsRequest,
  SyncChecksumsResponse,
  SyncPullRequestInput,
  SyncPullResponse,
  SyncPushRequest,
  SyncPushResponse,
} from "../types/sync.ts";
import type {
  AcceptWorkspaceInvitationResponse,
  AttachmentsListQuery,
  AuditLogListQuery,
  BriefingRunsListQuery,
  ChangePasswordRequestInput,
  ChangePasswordResponse,
  CleanupOrphanAttachmentsResponse,
  ContextPackReadQuery,
  CreateTokenResponse,
  CreateWorkspaceInvitationRequestInput,
  CreateWorkspaceInvitationResponse,
  CreateWorkspaceResponse,
  DeleteWorkspaceResponse,
  EmbedChannelAckResponse,
  HealthResponse,
  ListAccountSessionsResponse,
  ListBriefingJobsResponse,
  ListWorkspaceInvitationsResponse,
  ListWorkspaceMembersResponse,
  ListWorkspacesResponse,
  PreviewWorkspaceInvitationResponse,
  ProjectScopeRulePatchInput,
  ProjectsListQuery,
  RemoveWorkspaceMemberResponse,
  RevokeAccountSessionResponse,
  RevokeWorkspaceInvitationResponse,
  ServerMemoryDiagnosticsSnapshot,
  SetupOwnerResponse,
  SpacesListQuery,
  SyncOversizeEntityResponse,
  UpdateWorkspaceInput,
  UpdateWorkspaceMemberRoleResponse,
  UpdateWorkspaceResponse,
  UploadAttachmentResponse,
} from "./workspace-system.ts";

type Empty = Record<never, never>;
type Ok = readonly [200];
type Created = readonly [201];
type OkOrCreated = readonly [200, 201];
type OkOrUnavailable = readonly [200, 503];
type OkOrNotModified = readonly [200, 304];
type OkOrPartial = readonly [200, 206];

interface AttachmentUploadJsonBody {
  readonly id?: AttachmentId | undefined;
  readonly sha256?: string | undefined;
  readonly entityType?: OpenEntityType | undefined;
  readonly entityId?: string | undefined;
  readonly role?: ObjectBlobRole | undefined;
  readonly documentId?: DocumentId | null | undefined;
  readonly filename: string;
  readonly mimeType?: string | undefined;
  readonly contentBase64: string;
  readonly extractedText?: string | undefined;
}

interface AttachmentExtractTextBody {
  readonly extractedText: string;
}

interface CleanupOrphansBody {
  readonly attachmentIds?: readonly AttachmentId[] | undefined;
}

interface PdfUploadJsonBody {
  readonly filename?: string | undefined;
  readonly contentBase64: string;
  readonly spaceId?: SpaceId | undefined;
  readonly title?: string | undefined;
  readonly documentId?: DocumentId | undefined;
  readonly tags?: readonly string[] | undefined;
}

interface RevokeSelfTokenResponse {
  readonly revoked: true;
  readonly tokenId: ApiTokenId;
}

interface SearchRouteResponse {
  readonly hits: readonly (SearchHit & {
    readonly trustTier: ContentTrustTier;
    readonly untrustedDataNotice?: string | undefined;
  })[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
  readonly trustTier: ContentTrustTier;
  readonly untrustedDataNotice?: string | undefined;
}

type SemanticSearchResponse = Omit<SemanticSearchResult, "hits"> & {
  readonly hits: readonly (SemanticSearchHit & {
    readonly documentId: DocumentId | null;
    readonly trustTier: ContentTrustTier;
    readonly untrustedDataNotice?: string | undefined;
  })[];
  readonly trustTier: ContentTrustTier;
  readonly untrustedDataNotice?: string | undefined;
};

interface UpdateViewerContextResponse {
  readonly cleared: boolean;
  readonly context: ViewerContextSnapshot | null;
}

// account.ts
export const POST_TOKEN_SELF_REVOKE_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/tokens/self/revoke", Empty, Empty, undefined, RevokeSelfTokenResponse, Ok>({ method: "POST", path: "/api/v1/tokens/self/revoke", statuses: [200] as const });

export const GET_ACCOUNT_SESSIONS_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/account/sessions", Empty, Empty, undefined, ListAccountSessionsResponse, Ok>({ method: "GET", path: "/api/v1/account/sessions", statuses: [200] as const });

export const DELETE_ACCOUNT_SESSION_ENDPOINT = defineEndpointDescriptor<"DELETE", "/api/v1/account/sessions/:sessionId", { readonly sessionId: string }, Empty, undefined, RevokeAccountSessionResponse, Ok>({ method: "DELETE", path: "/api/v1/account/sessions/:sessionId", statuses: [200] as const });

export const POST_ACCOUNT_CHANGE_PASSWORD_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/account/change-password", Empty, Empty, ChangePasswordRequestInput, ChangePasswordResponse, Ok>({ method: "POST", path: "/api/v1/account/change-password", statuses: [200] as const });

// admin.ts
export const GET_API_TOKENS_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/tokens", Empty, Empty, undefined, { readonly tokens: readonly ApiTokenRecord[] }, Ok>({ method: "GET", path: "/api/v1/tokens", statuses: [200] as const });

export const POST_API_TOKENS_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/tokens", Empty, Empty, CreateApiTokenInput, CreateTokenResponse, Created>({ method: "POST", path: "/api/v1/tokens", statuses: [201] as const });

export const PATCH_API_TOKEN_ENDPOINT = defineEndpointDescriptor<"PATCH", "/api/v1/tokens/:id", { readonly id: ApiTokenId }, Empty, UpdateApiTokenInput, { readonly token: ApiTokenRecord }, Ok>({ method: "PATCH", path: "/api/v1/tokens/:id", statuses: [200] as const });

export const POST_API_TOKEN_REVOKE_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/tokens/:id/revoke", { readonly id: ApiTokenId }, Empty, undefined, { readonly token: ApiTokenRecord }, Ok>({ method: "POST", path: "/api/v1/tokens/:id/revoke", statuses: [200] as const });

export const GET_SCOPE_RULES_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/scope-rules", Empty, Empty, undefined, { readonly rules: readonly ProjectScopeRule[] }, Ok>({ method: "GET", path: "/api/v1/scope-rules", statuses: [200] as const });

export const POST_SCOPE_RULES_MATCH_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/scope-rules/match", Empty, Empty, MatchProjectScopeRulesInput, MatchProjectScopeRulesResponse, Ok>({ method: "POST", path: "/api/v1/scope-rules/match", statuses: [200] as const });

export const POST_SCOPE_RULES_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/scope-rules", Empty, Empty, ProjectScopeRuleInput, { readonly rule: ProjectScopeRule }, Created>({ method: "POST", path: "/api/v1/scope-rules", statuses: [201] as const });

export const PATCH_SCOPE_RULE_ENDPOINT = defineEndpointDescriptor<"PATCH", "/api/v1/scope-rules/:id", { readonly id: ProjectRuleId }, Empty, ProjectScopeRulePatchInput, { readonly rule: ProjectScopeRule }, Ok>({ method: "PATCH", path: "/api/v1/scope-rules/:id", statuses: [200] as const });

export const DELETE_SCOPE_RULE_ENDPOINT = defineEndpointDescriptor<"DELETE", "/api/v1/scope-rules/:id", { readonly id: ProjectRuleId }, Empty, undefined, { readonly deleted: true; readonly id: ProjectRuleId }, Ok>({ method: "DELETE", path: "/api/v1/scope-rules/:id", statuses: [200] as const });

export const GET_AUDIT_LOGS_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/audit-logs", Empty, AuditLogListQuery, undefined, { readonly auditLogs: readonly AuditLogRecord[] }, Ok>({ method: "GET", path: "/api/v1/audit-logs", statuses: [200] as const });

export const POST_AUDIT_LOG_ROLLBACK_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/audit-logs/:id/rollback", { readonly id: AuditLogId }, Empty, undefined, AuditRollbackResult, Ok>({ method: "POST", path: "/api/v1/audit-logs/:id/rollback", statuses: [200] as const });

export const GET_AUDIT_BATCHES_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/audit-batches", Empty, { readonly limit?: number | undefined }, undefined, { readonly batches: readonly AuditBatchDigestSummary[] }, Ok>({ method: "GET", path: "/api/v1/audit-batches", statuses: [200] as const });

export const GET_AUDIT_BATCH_ROLLBACK_PREVIEW_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/audit/batches/:batchId/rollback-preview", { readonly batchId: AuditBatchId }, Empty, undefined, BatchRollbackPreviewResult, Ok>({ method: "GET", path: "/api/v1/audit/batches/:batchId/rollback-preview", statuses: [200] as const });

export const POST_AUDIT_BATCH_ROLLBACK_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/audit/batches/:batchId/rollback", { readonly batchId: AuditBatchId }, Empty, BatchRollbackInput, BatchRollbackResult, Ok>({ method: "POST", path: "/api/v1/audit/batches/:batchId/rollback", statuses: [200] as const });

export const GET_ADMIN_MEMORY_DIAGNOSTICS_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/admin/memory-diagnostics", Empty, Empty, undefined, ServerMemoryDiagnosticsSnapshot, Ok>({ method: "GET", path: "/api/v1/admin/memory-diagnostics", statuses: [200] as const });

// ai.ts
export const GET_AI_SETTINGS_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/ai/settings", Empty, Empty, undefined, { readonly settings: AiSettingsRecord }, Ok>({ method: "GET", path: "/api/v1/ai/settings", statuses: [200] as const });

export const PUT_AI_SETTINGS_ENDPOINT = defineEndpointDescriptor<"PUT", "/api/v1/ai/settings", Empty, Empty, UpdateAiSettingsInput, { readonly settings: AiSettingsRecord }, Ok>({ method: "PUT", path: "/api/v1/ai/settings", statuses: [200] as const });

export const POST_AI_TEST_EMBEDDING_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/ai/test-embedding", Empty, Empty, TestEmbeddingInput, TestEmbeddingResult, Ok>({ method: "POST", path: "/api/v1/ai/test-embedding", statuses: [200] as const });

export const POST_AI_REWRITE_STREAM_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/ai/rewrite/stream", Empty, Empty, AiRewriteStreamInput, unknown, Ok>({ method: "POST", path: "/api/v1/ai/rewrite/stream", statuses: [200] as const });

export const POST_ASK_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/ask", Empty, Empty, AskRequestInput, unknown, Ok>({ method: "POST", path: "/api/v1/ask", statuses: [200] as const });

// attachments.ts
export const GET_ATTACHMENTS_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/attachments", Empty, AttachmentsListQuery, undefined, { readonly attachments: readonly AttachmentRecord[] }, Ok>({ method: "GET", path: "/api/v1/attachments", statuses: [200] as const });

export const POST_ATTACHMENTS_CLEANUP_ORPHANS_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/attachments/cleanup-orphans", Empty, Empty, CleanupOrphansBody, CleanupOrphanAttachmentsResponse, Ok>({ method: "POST", path: "/api/v1/attachments/cleanup-orphans", statuses: [200] as const });

export const POST_ATTACHMENTS_UPLOAD_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/attachments", Empty, Empty, AttachmentUploadJsonBody, UploadAttachmentResponse, OkOrCreated>({ method: "POST", path: "/api/v1/attachments", statuses: [200, 201] as const });

export const GET_ATTACHMENT_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/attachments/:id", { readonly id: AttachmentId }, Empty, undefined, { readonly attachment: AttachmentRecord }, Ok>({ method: "GET", path: "/api/v1/attachments/:id", statuses: [200] as const });

export const POST_ATTACHMENT_BIND_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/attachments/:id/bind", { readonly id: AttachmentId }, Empty, BindEntityAttachmentInput, { readonly binding: EntityAttachmentRecord }, Ok>({ method: "POST", path: "/api/v1/attachments/:id/bind", statuses: [200] as const });

export const POST_ATTACHMENT_UNBIND_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/attachments/:id/unbind", { readonly id: AttachmentId }, Empty, UnbindEntityAttachmentInput, { readonly deleted: true; readonly unbound: true }, Ok>({ method: "POST", path: "/api/v1/attachments/:id/unbind", statuses: [200] as const });

export const POST_ATTACHMENT_EXTRACT_TEXT_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/attachments/:id/extract-text", { readonly id: AttachmentId }, Empty, AttachmentExtractTextBody, { readonly attachment: AttachmentRecord }, Ok>({ method: "POST", path: "/api/v1/attachments/:id/extract-text", statuses: [200] as const });

export const GET_ATTACHMENT_DOWNLOAD_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/attachments/:id/download", { readonly id: AttachmentId }, Empty, undefined, Uint8Array, OkOrPartial>({ method: "GET", path: "/api/v1/attachments/:id/download", statuses: [200, 206] as const });

// audio-ingest.ts
export const POST_INGEST_AUDIO_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/ingest/audio", Empty, Empty, AudioTranscribeJsonInput, AudioTranscribeResult, Created>({ method: "POST", path: "/api/v1/ingest/audio", statuses: [201] as const });

// bootstrap.ts
export const GET_HEALTH_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/health", Empty, Empty, undefined, HealthResponse, OkOrUnavailable>({ method: "GET", path: "/api/v1/health", statuses: [200, 503] as const });

export const GET_BOOTSTRAP_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/bootstrap", Empty, Empty, undefined, BootstrapResponse, Ok>({ method: "GET", path: "/api/v1/bootstrap", statuses: [200] as const });

export const GET_SESSION_BOOT_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/session/boot", Empty, Empty, undefined, SessionBootResponse, Ok>({ method: "GET", path: "/api/v1/session/boot", statuses: [200] as const });

export const POST_BOOTSTRAP_SETUP_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/bootstrap/setup", Empty, Empty, SetupOwnerRequest, SetupOwnerResponse, Created>({ method: "POST", path: "/api/v1/bootstrap/setup", statuses: [201] as const });

export const GET_PUBLIC_SHARE_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/public/shares/:token", { readonly token: string }, Empty, undefined, PublicSharedDocument, Ok>({ method: "GET", path: "/api/v1/public/shares/:token", statuses: [200] as const });

export const GET_PUBLIC_SHARE_ATTACHMENT_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/public/shares/:token/attachments/:id", { readonly token: string; readonly id: AttachmentId }, Empty, undefined, Uint8Array, OkOrPartial>({ method: "GET", path: "/api/v1/public/shares/:token/attachments/:id", statuses: [200, 206] as const, });

export const GET_PUBLIC_SITE_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/public/sites/:slug", { readonly slug: string }, Empty, undefined, PublicSitePayload, OkOrNotModified>({ method: "GET", path: "/api/v1/public/sites/:slug", statuses: [200, 304] as const });

export const GET_PUBLIC_SITE_DOC_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/public/sites/:slug/docs/:docSlug", { readonly slug: string; readonly docSlug: string }, Empty, undefined, PublicSiteDocumentPayload, OkOrNotModified>({ method: "GET", path: "/api/v1/public/sites/:slug/docs/:docSlug", statuses: [200, 304] as const, });

export const GET_PUBLIC_SITE_ATTACHMENT_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/public/sites/:slug/docs/:docSlug/attachments/:id", { readonly slug: string; readonly docSlug: string; readonly id: AttachmentId }, Empty, undefined, Uint8Array, OkOrPartial>({ method: "GET", path: "/api/v1/public/sites/:slug/docs/:docSlug/attachments/:id", statuses: [200, 206] as const, });

export const POST_EMBED_TICKET_EXCHANGE_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/auth/embed-ticket/exchange", Empty, Empty, EmbedTicketExchangeInput, EmbedTicketExchangeResponse, Ok>({ method: "POST", path: "/api/v1/auth/embed-ticket/exchange", statuses: [200] as const });

export const GET_WHOAMI_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/whoami", Empty, Empty, undefined, WhoAmIResponse, Ok>({ method: "GET", path: "/api/v1/whoami", statuses: [200] as const });

export const POST_AUTH_EMBED_TICKET_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/auth/embed-ticket", Empty, Empty, undefined, EmbedTicketResponse, Created>({ method: "POST", path: "/api/v1/auth/embed-ticket", statuses: [201] as const });

export const GET_WORKSPACE_SUMMARY_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/workspace/summary", Empty, Empty, undefined, WorkspaceSummary, Ok>({ method: "GET", path: "/api/v1/workspace/summary", statuses: [200] as const });

export const GET_WORKSPACE_STORAGE_BUCKETS_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/workspace/storage-buckets", Empty, Empty, undefined, StorageBucketsResponse, Ok>({ method: "GET", path: "/api/v1/workspace/storage-buckets", statuses: [200] as const });

export const GET_WORKSPACE_GRAPH_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/workspace/graph", Empty, WorkspaceGraphQuery, undefined, WorkspaceGraph, Ok>({ method: "GET", path: "/api/v1/workspace/graph", statuses: [200] as const });

// briefings.ts
export const GET_BRIEFING_JOBS_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/briefings/jobs", Empty, Empty, undefined, ListBriefingJobsResponse, Ok>({ method: "GET", path: "/api/v1/briefings/jobs", statuses: [200] as const });

export const POST_BRIEFING_JOBS_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/briefings/jobs", Empty, Empty, CreateBriefingJobInput, { readonly job: AgentBriefingJobRecord }, Created>({ method: "POST", path: "/api/v1/briefings/jobs", statuses: [201] as const });

export const GET_BRIEFING_JOB_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/briefings/jobs/:id", { readonly id: BriefingJobId }, Empty, undefined, { readonly job: AgentBriefingJobRecord }, Ok>({ method: "GET", path: "/api/v1/briefings/jobs/:id", statuses: [200] as const });

export const PATCH_BRIEFING_JOB_ENDPOINT = defineEndpointDescriptor<"PATCH", "/api/v1/briefings/jobs/:id", { readonly id: BriefingJobId }, Empty, UpdateBriefingJobInput, { readonly job: AgentBriefingJobRecord }, Ok>({ method: "PATCH", path: "/api/v1/briefings/jobs/:id", statuses: [200] as const });

export const DELETE_BRIEFING_JOB_ENDPOINT = defineEndpointDescriptor<"DELETE", "/api/v1/briefings/jobs/:id", { readonly id: BriefingJobId }, Empty, undefined, { readonly deleted: true; readonly id: BriefingJobId }, Ok>({ method: "DELETE", path: "/api/v1/briefings/jobs/:id", statuses: [200] as const });

export const POST_BRIEFING_JOB_RUN_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/briefings/jobs/:id/run", { readonly id: BriefingJobId }, { readonly simulateError?: string | undefined }, RunBriefingJobInput | undefined, { readonly run: AgentBriefingRunRecord }, Ok>({ method: "POST", path: "/api/v1/briefings/jobs/:id/run", statuses: [200] as const });

export const GET_BRIEFING_RUNS_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/briefings/runs", Empty, BriefingRunsListQuery, undefined, { readonly runs: readonly AgentBriefingRunRecord[] }, Ok>({ method: "GET", path: "/api/v1/briefings/runs", statuses: [200] as const });

export const POST_BRIEFING_RUN_DISMISS_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/briefings/runs/:runId/dismiss", { readonly runId: BriefingRunId }, Empty, undefined, { readonly run: AgentBriefingRunRecord }, Ok>({ method: "POST", path: "/api/v1/briefings/runs/:runId/dismiss", statuses: [200] as const });

// context-packs.ts
export const GET_CONTEXT_PACKS_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/context-packs", Empty, Empty, undefined, { readonly packs: readonly ContextPack[] }, Ok>({ method: "GET", path: "/api/v1/context-packs", statuses: [200] as const });

export const POST_CONTEXT_PACKS_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/context-packs", Empty, Empty, CreateContextPackInput, { readonly pack: ContextPack }, Created>({ method: "POST", path: "/api/v1/context-packs", statuses: [201] as const });

export const POST_CONTEXT_PACK_RENDER_ADHOC_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/context-packs/render-adhoc", Empty, Empty, RenderAdhocContextPackInput, AdhocContextPackRender, Ok>({ method: "POST", path: "/api/v1/context-packs/render-adhoc", statuses: [200] as const });

export const GET_CONTEXT_PACK_BY_SLUG_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/context-packs/:slug", { readonly slug: string }, ContextPackReadQuery, undefined, RenderedContextPack, Ok>({ method: "GET", path: "/api/v1/context-packs/:slug", statuses: [200] as const });

export const PATCH_CONTEXT_PACK_ENDPOINT = defineEndpointDescriptor<"PATCH", "/api/v1/context-packs/:id", { readonly id: ContextPackId }, Empty, UpdateContextPackInput, { readonly pack: ContextPack }, Ok>({ method: "PATCH", path: "/api/v1/context-packs/:id", statuses: [200] as const });

export const DELETE_CONTEXT_PACK_ENDPOINT = defineEndpointDescriptor<"DELETE", "/api/v1/context-packs/:id", { readonly id: ContextPackId }, Empty, undefined, { readonly deleted: true; readonly id: ContextPackId }, Ok>({ method: "DELETE", path: "/api/v1/context-packs/:id", statuses: [200] as const });

export const GET_CONNECT_STATUS_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/connect/status", Empty, Empty, undefined, ConnectPingStatus, Ok>({ method: "GET", path: "/api/v1/connect/status", statuses: [200] as const });

export const GET_CONNECT_PLUGINS_ARCHIVE_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/connect/plugins/archive", Empty, Empty, undefined, Uint8Array, Ok>({ method: "GET", path: "/api/v1/connect/plugins/archive", statuses: [200] as const });

// import-hub.ts
export const POST_IMPORT_PREVIEW_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/import/preview", Empty, Empty, ImportPreviewInput, ImportPreviewResult, Ok>({ method: "POST", path: "/api/v1/import/preview", statuses: [200] as const });

export const POST_IMPORT_COMMIT_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/import/commit", Empty, Empty, ImportCommitInput, ImportCommitResult, Created>({ method: "POST", path: "/api/v1/import/commit", statuses: [201] as const });

// ingest-feeds-webhooks.ts
export const POST_INGEST_WEBHOOK_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/ingest/:webhookToken", { readonly webhookToken: string }, Empty, WebhookIngestPayload, WebhookIngestResult, Created>({ method: "POST", path: "/api/v1/ingest/:webhookToken", statuses: [201] as const });

export const GET_RSS_FEEDS_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/rss-feeds", Empty, Empty, undefined, { readonly feeds: readonly RssFeedRecord[] }, Ok>({ method: "GET", path: "/api/v1/rss-feeds", statuses: [200] as const });

export const POST_RSS_FEEDS_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/rss-feeds", Empty, Empty, CreateRssFeedInput, { readonly feed: RssFeedRecord }, Created>({ method: "POST", path: "/api/v1/rss-feeds", statuses: [201] as const });

export const PATCH_RSS_FEED_ENDPOINT = defineEndpointDescriptor<"PATCH", "/api/v1/rss-feeds/:id", { readonly id: RssFeedId }, Empty, UpdateRssFeedInput, { readonly feed: RssFeedRecord }, Ok>({ method: "PATCH", path: "/api/v1/rss-feeds/:id", statuses: [200] as const });

export const DELETE_RSS_FEED_ENDPOINT = defineEndpointDescriptor<"DELETE", "/api/v1/rss-feeds/:id", { readonly id: RssFeedId }, Empty, undefined, { readonly deleted: true; readonly id: RssFeedId }, Ok>({ method: "DELETE", path: "/api/v1/rss-feeds/:id", statuses: [200] as const });

export const POST_RSS_FEED_SYNC_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/rss-feeds/:id/sync", { readonly id: RssFeedId }, Empty, undefined, RssSyncResult, Ok>({ method: "POST", path: "/api/v1/rss-feeds/:id/sync", statuses: [200] as const });

export const POST_RSS_FEEDS_SYNC_ALL_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/rss-feeds/sync", Empty, Empty, undefined, { readonly results: readonly RssSyncResult[] }, Ok>({ method: "POST", path: "/api/v1/rss-feeds/sync", statuses: [200] as const });

export const GET_INGEST_WEBHOOKS_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/ingest-webhooks", Empty, Empty, undefined, { readonly webhooks: readonly IngestWebhookRecord[] }, Ok>({ method: "GET", path: "/api/v1/ingest-webhooks", statuses: [200] as const });

export const POST_INGEST_WEBHOOKS_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/ingest-webhooks", Empty, Empty, CreateIngestWebhookInput, CreateIngestWebhookResponse, Created>({ method: "POST", path: "/api/v1/ingest-webhooks", statuses: [201] as const });

export const PATCH_INGEST_WEBHOOK_ENDPOINT = defineEndpointDescriptor<"PATCH", "/api/v1/ingest-webhooks/:id", { readonly id: IngestWebhookId }, Empty, UpdateIngestWebhookInput, { readonly webhook: IngestWebhookRecord }, Ok>({ method: "PATCH", path: "/api/v1/ingest-webhooks/:id", statuses: [200] as const });

export const DELETE_INGEST_WEBHOOK_ENDPOINT = defineEndpointDescriptor<"DELETE", "/api/v1/ingest-webhooks/:id", { readonly id: IngestWebhookId }, Empty, undefined, { readonly deleted: true; readonly id: IngestWebhookId }, Ok>({ method: "DELETE", path: "/api/v1/ingest-webhooks/:id", statuses: [200] as const });

// maintenance.ts
export const POST_MAINTENANCE_HEALTH_SCAN_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/maintenance/health-scan", Empty, Empty, WorkspaceHealthScanInput, WorkspaceHealthScanResult, Ok>({ method: "POST", path: "/api/v1/maintenance/health-scan", statuses: [200] as const });

export const POST_MAINTENANCE_HEALTH_APPLY_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/maintenance/health-apply", Empty, Empty, WorkspaceHealthApplyInput, WorkspaceHealthApplyResult, Ok>({ method: "POST", path: "/api/v1/maintenance/health-apply", statuses: [200] as const });

// migration.ts
export const GET_MIGRATION_TARGET_PREFLIGHT_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/migration/target-preflight", Empty, Empty, undefined, MigrationTargetPreflight, Ok>({ method: "GET", path: "/api/v1/migration/target-preflight", statuses: [200] as const });

export const POST_MIGRATION_PURGE_PRISTINE_SEEDS_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/migration/pristine-seeds/purge", Empty, Empty, PurgePristineSeedsRequest, PurgePristineSeedsResult, Ok>({ method: "POST", path: "/api/v1/migration/pristine-seeds/purge", statuses: [200] as const });

// pdf.ts
export const GET_PDF_ASSETS_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/pdf-assets", Empty, Empty, undefined, { readonly assets: readonly DocumentAsset[] }, Ok>({ method: "GET", path: "/api/v1/pdf-assets", statuses: [200] as const });

export const POST_PDF_UPLOAD_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/pdf/upload", Empty, Empty, PdfUploadJsonBody, UploadPdfWorkspaceResult, Created>({ method: "POST", path: "/api/v1/pdf/upload", statuses: [201] as const });

export const GET_DOCUMENT_PDF_ASSET_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/documents/:id/pdf-asset", { readonly id: DocumentId }, Empty, undefined, { readonly asset: DocumentAsset | null }, Ok>({ method: "GET", path: "/api/v1/documents/:id/pdf-asset", statuses: [200] as const });

export const GET_PDF_ASSET_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/pdf-assets/:assetId", { readonly assetId: DocumentAssetId }, Empty, undefined, { readonly asset: DocumentAsset }, Ok>({ method: "GET", path: "/api/v1/pdf-assets/:assetId", statuses: [200] as const });

export const GET_PDF_ASSET_FILE_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/pdf-assets/:assetId/file", { readonly assetId: DocumentAssetId }, Empty, undefined, Uint8Array, OkOrPartial>({ method: "GET", path: "/api/v1/pdf-assets/:assetId/file", statuses: [200, 206] as const });

export const POST_PDF_ASSET_ANNOTATION_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/pdf-assets/:assetId/annotations", { readonly assetId: DocumentAssetId }, Empty, CreatePdfAnnotationInput, PdfAnnotationMutationResult, Created>({ method: "POST", path: "/api/v1/pdf-assets/:assetId/annotations", statuses: [201] as const });

export const PATCH_PDF_ASSET_ANNOTATION_ENDPOINT = defineEndpointDescriptor<"PATCH", "/api/v1/pdf-assets/:assetId/annotations/:annotationId", { readonly assetId: DocumentAssetId; readonly annotationId: string }, Empty, UpdatePdfAnnotationInput, { readonly asset: DocumentAsset }, Ok>({ method: "PATCH", path: "/api/v1/pdf-assets/:assetId/annotations/:annotationId", statuses: [200] as const, });

export const DELETE_PDF_ASSET_ANNOTATION_ENDPOINT = defineEndpointDescriptor<"DELETE", "/api/v1/pdf-assets/:assetId/annotations/:annotationId", { readonly assetId: DocumentAssetId; readonly annotationId: string }, Empty, undefined, { readonly asset: DocumentAsset }, Ok>({ method: "DELETE", path: "/api/v1/pdf-assets/:assetId/annotations/:annotationId", statuses: [200] as const, });

export const POST_PDF_ASSET_DISTILL_PAGE_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/pdf-assets/:assetId/distill-page", { readonly assetId: DocumentAssetId }, Empty, PdfDistillPageInput, PdfDistillPageResult, Created>({ method: "POST", path: "/api/v1/pdf-assets/:assetId/distill-page", statuses: [201] as const });

// preferences.ts
export const GET_PREFERENCES_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/preferences", Empty, Empty, undefined, UserPreferencesRecord, Ok>({ method: "GET", path: "/api/v1/preferences", statuses: [200] as const });

export const PATCH_PREFERENCES_ENDPOINT = defineEndpointDescriptor<"PATCH", "/api/v1/preferences", Empty, Empty, UserPreferencesPatch, UserPreferencesRecord, Ok>({ method: "PATCH", path: "/api/v1/preferences", statuses: [200] as const });

// projects.ts
export const GET_PROJECTS_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/projects", Empty, ProjectsListQuery, undefined, { readonly projects: readonly ProjectWithTaskStats[] }, Ok>({ method: "GET", path: "/api/v1/projects", statuses: [200] as const });

export const GET_PROJECT_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/projects/:id", { readonly id: ProjectId }, Empty, undefined, { readonly project: ProjectWithTaskStats }, Ok>({ method: "GET", path: "/api/v1/projects/:id", statuses: [200] as const });

export const POST_PROJECTS_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/projects", Empty, Empty, CreateProjectInput, { readonly project: ProjectRecord }, OkOrCreated>({ method: "POST", path: "/api/v1/projects", statuses: [200, 201] as const });

export const PATCH_PROJECT_ENDPOINT = defineEndpointDescriptor<"PATCH", "/api/v1/projects/:id", { readonly id: ProjectId }, Empty, UpdateProjectInput, { readonly project: ProjectRecord }, Ok>({ method: "PATCH", path: "/api/v1/projects/:id", statuses: [200] as const });

export const POST_PROJECT_ARCHIVE_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/projects/:id/archive", { readonly id: ProjectId }, Empty, undefined, { readonly project: ProjectRecord }, Ok>({ method: "POST", path: "/api/v1/projects/:id/archive", statuses: [200] as const });

export const DELETE_PROJECT_ENDPOINT = defineEndpointDescriptor<"DELETE", "/api/v1/projects/:id", { readonly id: ProjectId }, Empty, undefined, { readonly deleted: true; readonly id: ProjectId }, Ok>({ method: "DELETE", path: "/api/v1/projects/:id", statuses: [200] as const });

export const GET_PROJECT_MILESTONES_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/projects/:id/milestones", { readonly id: ProjectId }, Empty, undefined, { readonly milestones: readonly ProjectMilestoneRecord[] }, Ok>({ method: "GET", path: "/api/v1/projects/:id/milestones", statuses: [200] as const });

export const POST_PROJECT_MILESTONES_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/projects/:id/milestones", { readonly id: ProjectId }, Empty, CreateMilestoneInput, { readonly milestone: ProjectMilestoneRecord }, Created>({ method: "POST", path: "/api/v1/projects/:id/milestones", statuses: [201] as const });

export const PATCH_MILESTONE_ENDPOINT = defineEndpointDescriptor<"PATCH", "/api/v1/milestones/:id", { readonly id: ProjectMilestoneId }, Empty, UpdateMilestoneInput, { readonly milestone: ProjectMilestoneRecord }, Ok>({ method: "PATCH", path: "/api/v1/milestones/:id", statuses: [200] as const });

export const DELETE_MILESTONE_ENDPOINT = defineEndpointDescriptor<"DELETE", "/api/v1/milestones/:id", { readonly id: ProjectMilestoneId }, Empty, undefined, { readonly deleted: true; readonly id: ProjectMilestoneId }, Ok>({ method: "DELETE", path: "/api/v1/milestones/:id", statuses: [200] as const });

export const GET_PROJECT_GUIDANCE_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/projects/:id/guidance", { readonly id: ProjectId }, Empty, undefined, ResolvedHierarchicalGuidance, Ok>({ method: "GET", path: "/api/v1/projects/:id/guidance", statuses: [200] as const });

// realtime.ts
export const GET_VIEWER_CONTEXT_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/viewer-context", Empty, Empty, undefined, GetViewerContextResult, Ok>({ method: "GET", path: "/api/v1/viewer-context", statuses: [200] as const });

export const POST_VIEWER_CONTEXT_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/viewer-context", Empty, Empty, UpdateViewerContextInput, UpdateViewerContextResponse, Ok>({ method: "POST", path: "/api/v1/viewer-context", statuses: [200] as const });

export const POST_EMBED_SHELL_EVENT_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/embed/shell-event", Empty, Empty, EmbedShellEventInput, EmbedChannelAckResponse, Ok>({ method: "POST", path: "/api/v1/embed/shell-event", statuses: [200] as const });

// Embed command helper (SDK resource contract; server route mounted by api-v1.ts).
export const POST_EMBED_COMMAND_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/embed/command", Empty, Empty, EmbedCommandInput, EmbedChannelAckResponse, Ok>({ method: "POST", path: "/api/v1/embed/command", statuses: [200] as const });

// search.ts
export const GET_SEARCH_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/search", Empty, SearchQueryInput, undefined, SearchRouteResponse, Ok>({ method: "GET", path: "/api/v1/search", statuses: [200] as const });

export const POST_SEARCH_SEMANTIC_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/search/semantic", Empty, Empty, SemanticSearchRequestInput, SemanticSearchResponse, Ok>({ method: "POST", path: "/api/v1/search/semantic", statuses: [200] as const });

export const POST_SEARCH_CONTEXTUAL_RELATED_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/search/contextual-related", Empty, Empty, ContextualRelatedInput, ContextualRelatedResponse, Ok>({ method: "POST", path: "/api/v1/search/contextual-related", statuses: [200] as const });

export const GET_SEARCH_INDEX_STATUS_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/search/index-status", Empty, Empty, undefined, { readonly status: SearchIndexStatus }, Ok>({ method: "GET", path: "/api/v1/search/index-status", statuses: [200] as const });

export const POST_SEARCH_REINDEX_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/search/reindex", Empty, Empty, undefined, ReindexSearchResult, Ok>({ method: "POST", path: "/api/v1/search/reindex", statuses: [200] as const });

// spaces.ts
export const GET_SPACES_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/spaces", Empty, SpacesListQuery, undefined, { readonly spaces: readonly Space[] }, Ok>({ method: "GET", path: "/api/v1/spaces", statuses: [200] as const });

export const POST_SPACES_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/spaces", Empty, Empty, CreateSpaceInput, { readonly space: Space }, OkOrCreated>({ method: "POST", path: "/api/v1/spaces", statuses: [200, 201] as const });

export const GET_SPACE_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/spaces/:id", { readonly id: SpaceId }, Empty, undefined, { readonly space: Space }, Ok>({ method: "GET", path: "/api/v1/spaces/:id", statuses: [200] as const });

export const GET_SPACE_SUMMARY_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/spaces/:id/summary", { readonly id: SpaceId }, Empty, undefined, SpaceSummaryResponse, Ok>({ method: "GET", path: "/api/v1/spaces/:id/summary", statuses: [200] as const });

export const PATCH_SPACE_ENDPOINT = defineEndpointDescriptor<"PATCH", "/api/v1/spaces/:id", { readonly id: SpaceId }, Empty, UpdateSpaceInput, { readonly space: Space }, Ok>({ method: "PATCH", path: "/api/v1/spaces/:id", statuses: [200] as const });

export const POST_SPACE_ARCHIVE_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/spaces/:id/archive", { readonly id: SpaceId }, Empty, undefined, { readonly space: Space }, Ok>({ method: "POST", path: "/api/v1/spaces/:id/archive", statuses: [200] as const });

export const GET_TEMPLATES_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/templates", Empty, { readonly kind?: DocumentKind | undefined }, undefined, { readonly templates: readonly DocumentTemplate[] }, Ok>({ method: "GET", path: "/api/v1/templates", statuses: [200] as const });

export const POST_TEMPLATES_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/templates", Empty, Empty, CreateDocumentTemplateInput, { readonly template: DocumentTemplate }, Created>({ method: "POST", path: "/api/v1/templates", statuses: [201] as const });

export const PATCH_TEMPLATE_ENDPOINT = defineEndpointDescriptor<"PATCH", "/api/v1/templates/:id", { readonly id: TemplateId }, Empty, UpdateDocumentTemplateInput, { readonly template: DocumentTemplate }, Ok>({ method: "PATCH", path: "/api/v1/templates/:id", statuses: [200] as const });

export const DELETE_TEMPLATE_ENDPOINT = defineEndpointDescriptor<"DELETE", "/api/v1/templates/:id", { readonly id: TemplateId }, Empty, undefined, { readonly deleted: true; readonly id: TemplateId }, Ok>({ method: "DELETE", path: "/api/v1/templates/:id", statuses: [200] as const });

export const POST_TEMPLATE_APPLY_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/templates/:id/apply", { readonly id: TemplateId }, Empty, ApplyDocumentTemplateInput, { readonly document: DocumentRecord; readonly nodes?: readonly OutlineNode[] | undefined }, Created>({ method: "POST", path: "/api/v1/templates/:id/apply", statuses: [201] as const });

export const GET_SAVED_VIEWS_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/saved-views", Empty, Empty, undefined, { readonly savedViews: readonly SavedView[] }, Ok>({ method: "GET", path: "/api/v1/saved-views", statuses: [200] as const });

export const POST_SAVED_VIEWS_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/saved-views", Empty, Empty, CreateSavedViewInput, { readonly savedView: SavedView }, Created>({ method: "POST", path: "/api/v1/saved-views", statuses: [201] as const });

export const PATCH_SAVED_VIEW_ENDPOINT = defineEndpointDescriptor<"PATCH", "/api/v1/saved-views/:id", { readonly id: SavedViewId }, Empty, UpdateSavedViewInput, { readonly savedView: SavedView }, Ok>({ method: "PATCH", path: "/api/v1/saved-views/:id", statuses: [200] as const });

export const DELETE_SAVED_VIEW_ENDPOINT = defineEndpointDescriptor<"DELETE", "/api/v1/saved-views/:id", { readonly id: SavedViewId }, Empty, undefined, { readonly deleted: true; readonly id: SavedViewId }, Ok>({ method: "DELETE", path: "/api/v1/saved-views/:id", statuses: [200] as const });

export const POST_VIEWS_QUERY_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/views/query", Empty, Empty, ViewQueryRequestInput, ViewQueryResponse, Ok>({ method: "POST", path: "/api/v1/views/query", statuses: [200] as const });

export const GET_PUBLIC_SITES_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/public-sites", Empty, Empty, undefined, { readonly sites: readonly PublicSite[] }, Ok>({ method: "GET", path: "/api/v1/public-sites", statuses: [200] as const });

export const POST_PUBLIC_SITES_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/public-sites", Empty, Empty, CreatePublicSiteInput, { readonly site: PublicSite }, Created>({ method: "POST", path: "/api/v1/public-sites", statuses: [201] as const });

export const POST_PUBLIC_SITE_PREVIEW_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/public-sites/preview", Empty, Empty, PreviewPublicSiteInput, PublicSiteScopePreview, Ok>({ method: "POST", path: "/api/v1/public-sites/preview", statuses: [200] as const });

export const PATCH_PUBLIC_SITE_ENDPOINT = defineEndpointDescriptor<"PATCH", "/api/v1/public-sites/:id", { readonly id: PublicSiteId }, Empty, UpdatePublicSiteInput, { readonly site: PublicSite }, Ok>({ method: "PATCH", path: "/api/v1/public-sites/:id", statuses: [200] as const });

export const DELETE_PUBLIC_SITE_ENDPOINT = defineEndpointDescriptor<"DELETE", "/api/v1/public-sites/:id", { readonly id: PublicSiteId }, Empty, undefined, { readonly deleted: true; readonly id: PublicSiteId }, Ok>({ method: "DELETE", path: "/api/v1/public-sites/:id", statuses: [200] as const });

export const GET_PUBLIC_SITE_EXPORT_ZIP_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/public-sites/:id/export.zip", { readonly id: PublicSiteId }, Empty, undefined, Uint8Array, Ok>({ method: "GET", path: "/api/v1/public-sites/:id/export.zip", statuses: [200] as const });

// sync.ts
export const POST_SYNC_PUSH_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/sync/push", Empty, Empty, SyncPushRequest, SyncPushResponse, Ok>({ method: "POST", path: "/api/v1/sync/push", statuses: [200] as const });

export const POST_SYNC_PULL_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/sync/pull", Empty, Empty, SyncPullRequestInput, SyncPullResponse, Ok>({ method: "POST", path: "/api/v1/sync/pull", statuses: [200] as const });

export const POST_SYNC_CHECKSUMS_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/sync/checksums", Empty, Empty, SyncChecksumsRequest, SyncChecksumsResponse, Ok>({ method: "POST", path: "/api/v1/sync/checksums", statuses: [200] as const });

export const POST_SYNC_BLOB_CHUNK_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/sync/blobs/:sha256/chunks/:index", { readonly sha256: string; readonly index: string }, { readonly totalChunks?: number | undefined }, Uint8Array, SyncBlobChunkUploadResult, OkOrCreated>({ method: "POST", path: "/api/v1/sync/blobs/:sha256/chunks/:index", statuses: [200, 201] as const, });

export const GET_SYNC_OVERSIZE_ENTITY_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/sync/entities/:entityType/:entityId", { readonly entityType: OpenEntityType; readonly entityId: string }, Empty, undefined, SyncOversizeEntityResponse, Ok>({ method: "GET", path: "/api/v1/sync/entities/:entityType/:entityId", statuses: [200] as const });

// workspaces.ts
export const GET_WORKSPACE_INVITATION_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/invitations/:token", { readonly token: string }, Empty, undefined, PreviewWorkspaceInvitationResponse, Ok>({ method: "GET", path: "/api/v1/invitations/:token", statuses: [200] as const });

export const GET_WORKSPACES_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/workspaces", Empty, Empty, undefined, ListWorkspacesResponse, Ok>({ method: "GET", path: "/api/v1/workspaces", statuses: [200] as const });

export const POST_WORKSPACES_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/workspaces", Empty, Empty, CreateWorkspaceRequest, CreateWorkspaceResponse, Created>({ method: "POST", path: "/api/v1/workspaces", statuses: [201] as const });

export const PATCH_WORKSPACE_ENDPOINT = defineEndpointDescriptor<"PATCH", "/api/v1/workspaces/:id", { readonly id: WorkspaceId }, Empty, UpdateWorkspaceInput, UpdateWorkspaceResponse, Ok>({ method: "PATCH", path: "/api/v1/workspaces/:id", statuses: [200] as const });

export const DELETE_WORKSPACE_ENDPOINT = defineEndpointDescriptor<"DELETE", "/api/v1/workspaces/:id", { readonly id: WorkspaceId }, Empty, undefined, DeleteWorkspaceResponse, Ok>({ method: "DELETE", path: "/api/v1/workspaces/:id", statuses: [200] as const });

export const GET_WORKSPACE_MEMBERS_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/workspaces/:id/members", { readonly id: WorkspaceId }, Empty, undefined, ListWorkspaceMembersResponse, Ok>({ method: "GET", path: "/api/v1/workspaces/:id/members", statuses: [200] as const });

export const PATCH_WORKSPACE_MEMBER_ENDPOINT = defineEndpointDescriptor<"PATCH", "/api/v1/workspaces/:id/members/:userId", { readonly id: WorkspaceId; readonly userId: UserId }, Empty, UpdateWorkspaceMemberRoleInput, UpdateWorkspaceMemberRoleResponse, Ok>({ method: "PATCH", path: "/api/v1/workspaces/:id/members/:userId", statuses: [200] as const, });

export const DELETE_WORKSPACE_MEMBER_ENDPOINT = defineEndpointDescriptor<"DELETE", "/api/v1/workspaces/:id/members/:userId", { readonly id: WorkspaceId; readonly userId: UserId }, Empty, undefined, RemoveWorkspaceMemberResponse, Ok>({ method: "DELETE", path: "/api/v1/workspaces/:id/members/:userId", statuses: [200] as const, });

export const GET_WORKSPACE_INVITATIONS_ENDPOINT = defineEndpointDescriptor<"GET", "/api/v1/workspaces/:id/invitations", { readonly id: WorkspaceId }, Empty, undefined, ListWorkspaceInvitationsResponse, Ok>({ method: "GET", path: "/api/v1/workspaces/:id/invitations", statuses: [200] as const });

export const POST_WORKSPACE_INVITATIONS_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/workspaces/:id/invitations", { readonly id: WorkspaceId }, Empty, CreateWorkspaceInvitationRequestInput, CreateWorkspaceInvitationResponse, Created>({ method: "POST", path: "/api/v1/workspaces/:id/invitations", statuses: [201] as const });

export const DELETE_WORKSPACE_INVITATION_ENDPOINT = defineEndpointDescriptor<"DELETE", "/api/v1/workspaces/:id/invitations/:invitationId", { readonly id: WorkspaceId; readonly invitationId: WorkspaceInvitationId }, Empty, undefined, RevokeWorkspaceInvitationResponse, Ok>({ method: "DELETE", path: "/api/v1/workspaces/:id/invitations/:invitationId", statuses: [200] as const, });

export const POST_WORKSPACE_INVITATION_ACCEPT_ENDPOINT = defineEndpointDescriptor<"POST", "/api/v1/invitations/:token/accept", { readonly token: string }, Empty, undefined, AcceptWorkspaceInvitationResponse, Ok>({ method: "POST", path: "/api/v1/invitations/:token/accept", statuses: [200] as const });
