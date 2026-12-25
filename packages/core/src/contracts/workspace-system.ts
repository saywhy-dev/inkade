/**
 * Domain Slice C contracts: Workspace, Bootstrap, Admin & Stream/Multipart Boundaries.
 *
 * This module is strictly Zod-free: all runtime descriptors live in `workspace-system-ops.ts`
 * and only `{ method, path, statuses }` survive at runtime. Shared wire/request types are pure
 * TypeScript declarations.
 */
import type {
  AttachmentId,
  BriefingJobId,
  SpaceId,
  UserId,
  WorkspaceId,
  WorkspaceInvitationId,
} from "../ids.ts";
import type { OpenEntityType } from "../open-objects/types.ts";
import type { ListAuditLogsQuery } from "../types/audit.ts";
import type { ApiTokenRecord, ProjectScopeRuleInput } from "../types/scope.ts";
import type { AttachmentRecord, EntityAttachmentRecord } from "../types/attachment.ts";
import type { Workspace } from "../types/space.ts";
import type {
  UserSessionSummary,
  WorkspaceInvitation,
  WorkspaceInvitationPreview,
  WorkspaceMember,
  WorkspaceMembershipSummary,
  WorkspaceRole,
} from "../types/workspace-saas.ts";
import type {
  AgentBriefingJobRecord,
  BriefingPresetTemplate,
  BriefingRunStatus,
} from "../types/briefing.ts";
import type { ProjectStatus } from "../types/project.ts";
import { manifestEntry, type RouteContractManifestEntry } from "./endpoint.ts";
import {
  POST_TOKEN_SELF_REVOKE_ENDPOINT,
  GET_ACCOUNT_SESSIONS_ENDPOINT,
  DELETE_ACCOUNT_SESSION_ENDPOINT,
  POST_ACCOUNT_CHANGE_PASSWORD_ENDPOINT,
  GET_API_TOKENS_ENDPOINT,
  POST_API_TOKENS_ENDPOINT,
  PATCH_API_TOKEN_ENDPOINT,
  POST_API_TOKEN_REVOKE_ENDPOINT,
  GET_SCOPE_RULES_ENDPOINT,
  POST_SCOPE_RULES_MATCH_ENDPOINT,
  POST_SCOPE_RULES_ENDPOINT,
  PATCH_SCOPE_RULE_ENDPOINT,
  DELETE_SCOPE_RULE_ENDPOINT,
  GET_AUDIT_LOGS_ENDPOINT,
  POST_AUDIT_LOG_ROLLBACK_ENDPOINT,
  GET_AUDIT_BATCHES_ENDPOINT,
  GET_AUDIT_BATCH_ROLLBACK_PREVIEW_ENDPOINT,
  POST_AUDIT_BATCH_ROLLBACK_ENDPOINT,
  GET_ADMIN_MEMORY_DIAGNOSTICS_ENDPOINT,
  GET_AI_SETTINGS_ENDPOINT,
  PUT_AI_SETTINGS_ENDPOINT,
  POST_AI_TEST_EMBEDDING_ENDPOINT,
  POST_AI_REWRITE_STREAM_ENDPOINT,
  POST_ASK_ENDPOINT,
  GET_ATTACHMENTS_ENDPOINT,
  POST_ATTACHMENTS_CLEANUP_ORPHANS_ENDPOINT,
  POST_ATTACHMENTS_UPLOAD_ENDPOINT,
  GET_ATTACHMENT_ENDPOINT,
  POST_ATTACHMENT_BIND_ENDPOINT,
  POST_ATTACHMENT_UNBIND_ENDPOINT,
  POST_ATTACHMENT_EXTRACT_TEXT_ENDPOINT,
  GET_ATTACHMENT_DOWNLOAD_ENDPOINT,
  POST_INGEST_AUDIO_ENDPOINT,
  GET_HEALTH_ENDPOINT,
  GET_BOOTSTRAP_ENDPOINT,
  GET_SESSION_BOOT_ENDPOINT,
  POST_BOOTSTRAP_SETUP_ENDPOINT,
  GET_PUBLIC_SHARE_ENDPOINT,
  GET_PUBLIC_SHARE_ATTACHMENT_ENDPOINT,
  GET_PUBLIC_SITE_ENDPOINT,
  GET_PUBLIC_SITE_DOC_ENDPOINT,
  GET_PUBLIC_SITE_ATTACHMENT_ENDPOINT,
  POST_EMBED_TICKET_EXCHANGE_ENDPOINT,
  GET_WHOAMI_ENDPOINT,
  POST_AUTH_EMBED_TICKET_ENDPOINT,
  GET_WORKSPACE_SUMMARY_ENDPOINT,
  GET_WORKSPACE_STORAGE_BUCKETS_ENDPOINT,
  GET_WORKSPACE_GRAPH_ENDPOINT,
  GET_BRIEFING_JOBS_ENDPOINT,
  POST_BRIEFING_JOBS_ENDPOINT,
  GET_BRIEFING_JOB_ENDPOINT,
  PATCH_BRIEFING_JOB_ENDPOINT,
  DELETE_BRIEFING_JOB_ENDPOINT,
  POST_BRIEFING_JOB_RUN_ENDPOINT,
  GET_BRIEFING_RUNS_ENDPOINT,
  POST_BRIEFING_RUN_DISMISS_ENDPOINT,
  GET_CONTEXT_PACKS_ENDPOINT,
  POST_CONTEXT_PACKS_ENDPOINT,
  POST_CONTEXT_PACK_RENDER_ADHOC_ENDPOINT,
  GET_CONTEXT_PACK_BY_SLUG_ENDPOINT,
  PATCH_CONTEXT_PACK_ENDPOINT,
  DELETE_CONTEXT_PACK_ENDPOINT,
  GET_CONNECT_STATUS_ENDPOINT,
  GET_CONNECT_PLUGINS_ARCHIVE_ENDPOINT,
  POST_IMPORT_PREVIEW_ENDPOINT,
  POST_IMPORT_COMMIT_ENDPOINT,
  POST_INGEST_WEBHOOK_ENDPOINT,
  GET_RSS_FEEDS_ENDPOINT,
  POST_RSS_FEEDS_ENDPOINT,
  PATCH_RSS_FEED_ENDPOINT,
  DELETE_RSS_FEED_ENDPOINT,
  POST_RSS_FEED_SYNC_ENDPOINT,
  POST_RSS_FEEDS_SYNC_ALL_ENDPOINT,
  GET_INGEST_WEBHOOKS_ENDPOINT,
  POST_INGEST_WEBHOOKS_ENDPOINT,
  PATCH_INGEST_WEBHOOK_ENDPOINT,
  DELETE_INGEST_WEBHOOK_ENDPOINT,
  POST_MAINTENANCE_HEALTH_SCAN_ENDPOINT,
  POST_MAINTENANCE_HEALTH_APPLY_ENDPOINT,
  GET_MIGRATION_TARGET_PREFLIGHT_ENDPOINT,
  POST_MIGRATION_PURGE_PRISTINE_SEEDS_ENDPOINT,
  GET_PDF_ASSETS_ENDPOINT,
  POST_PDF_UPLOAD_ENDPOINT,
  GET_DOCUMENT_PDF_ASSET_ENDPOINT,
  GET_PDF_ASSET_ENDPOINT,
  GET_PDF_ASSET_FILE_ENDPOINT,
  POST_PDF_ASSET_ANNOTATION_ENDPOINT,
  PATCH_PDF_ASSET_ANNOTATION_ENDPOINT,
  DELETE_PDF_ASSET_ANNOTATION_ENDPOINT,
  POST_PDF_ASSET_DISTILL_PAGE_ENDPOINT,
  GET_PREFERENCES_ENDPOINT,
  PATCH_PREFERENCES_ENDPOINT,
  GET_PROJECTS_ENDPOINT,
  GET_PROJECT_ENDPOINT,
  POST_PROJECTS_ENDPOINT,
  PATCH_PROJECT_ENDPOINT,
  POST_PROJECT_ARCHIVE_ENDPOINT,
  DELETE_PROJECT_ENDPOINT,
  GET_PROJECT_MILESTONES_ENDPOINT,
  POST_PROJECT_MILESTONES_ENDPOINT,
  PATCH_MILESTONE_ENDPOINT,
  DELETE_MILESTONE_ENDPOINT,
  GET_PROJECT_GUIDANCE_ENDPOINT,
  GET_VIEWER_CONTEXT_ENDPOINT,
  POST_VIEWER_CONTEXT_ENDPOINT,
  POST_EMBED_SHELL_EVENT_ENDPOINT,
  POST_EMBED_COMMAND_ENDPOINT,
  GET_SEARCH_ENDPOINT,
  POST_SEARCH_SEMANTIC_ENDPOINT,
  POST_SEARCH_CONTEXTUAL_RELATED_ENDPOINT,
  GET_SEARCH_INDEX_STATUS_ENDPOINT,
  POST_SEARCH_REINDEX_ENDPOINT,
  GET_SPACES_ENDPOINT,
  POST_SPACES_ENDPOINT,
  GET_SPACE_ENDPOINT,
  GET_SPACE_SUMMARY_ENDPOINT,
  PATCH_SPACE_ENDPOINT,
  POST_SPACE_ARCHIVE_ENDPOINT,
  GET_TEMPLATES_ENDPOINT,
  POST_TEMPLATES_ENDPOINT,
  PATCH_TEMPLATE_ENDPOINT,
  DELETE_TEMPLATE_ENDPOINT,
  POST_TEMPLATE_APPLY_ENDPOINT,
  GET_SAVED_VIEWS_ENDPOINT,
  POST_SAVED_VIEWS_ENDPOINT,
  PATCH_SAVED_VIEW_ENDPOINT,
  DELETE_SAVED_VIEW_ENDPOINT,
  POST_VIEWS_QUERY_ENDPOINT,
  GET_PUBLIC_SITES_ENDPOINT,
  POST_PUBLIC_SITES_ENDPOINT,
  POST_PUBLIC_SITE_PREVIEW_ENDPOINT,
  PATCH_PUBLIC_SITE_ENDPOINT,
  DELETE_PUBLIC_SITE_ENDPOINT,
  GET_PUBLIC_SITE_EXPORT_ZIP_ENDPOINT,
  POST_SYNC_PUSH_ENDPOINT,
  POST_SYNC_PULL_ENDPOINT,
  POST_SYNC_CHECKSUMS_ENDPOINT,
  POST_SYNC_BLOB_CHUNK_ENDPOINT,
  GET_SYNC_OVERSIZE_ENTITY_ENDPOINT,
  GET_WORKSPACE_INVITATION_ENDPOINT,
  GET_WORKSPACES_ENDPOINT,
  POST_WORKSPACES_ENDPOINT,
  PATCH_WORKSPACE_ENDPOINT,
  DELETE_WORKSPACE_ENDPOINT,
  GET_WORKSPACE_MEMBERS_ENDPOINT,
  PATCH_WORKSPACE_MEMBER_ENDPOINT,
  DELETE_WORKSPACE_MEMBER_ENDPOINT,
  GET_WORKSPACE_INVITATIONS_ENDPOINT,
  POST_WORKSPACE_INVITATIONS_ENDPOINT,
  DELETE_WORKSPACE_INVITATION_ENDPOINT,
  POST_WORKSPACE_INVITATION_ACCEPT_ENDPOINT,
} from "./workspace-system-ops.ts";

export * from "./workspace-system-ops.ts";

export interface HealthResponse {
  readonly ok: boolean;
  readonly service: string;
  readonly version?: string | undefined;
  readonly dialect: string;
  readonly timestamp: string;
}

export interface SetupOwnerResponse {
  readonly initialized: boolean;
  readonly user: {
    readonly id: UserId;
    readonly name: string;
    readonly email: string;
  };
  readonly workspace: Workspace;
}

export interface EmbedChannelAckResponse {
  readonly ok: boolean;
  readonly eventId: string;
  readonly seq: number;
  readonly embedSessionId: string | null;
}

export interface CreateTokenResponse {
  readonly token: ApiTokenRecord;
  readonly rawToken: string;
}

export interface UploadAttachmentResponse {
  readonly attachment: AttachmentRecord;
  readonly downloadUrl: string;
  readonly binding?: EntityAttachmentRecord | undefined;
}

export interface CleanupOrphanAttachmentsResponse {
  readonly deletedCount: number;
  readonly freedBytes: number;
  readonly deletedIds: readonly AttachmentId[];
  readonly skippedCount: number;
  readonly skippedIds: readonly AttachmentId[];
}

export interface UpdateWorkspaceInput {
  readonly name: string;
}

export interface CreateWorkspaceInvitationRequestInput {
  readonly email?: string | undefined;
  readonly role?: WorkspaceRole | undefined;
  readonly expiresInHours?: number | undefined;
  readonly expiresInDays?: number | undefined;
}

export interface ChangePasswordRequestInput {
  readonly currentPassword: string;
  readonly newPassword: string;
  readonly revokeOtherSessions?: boolean | undefined;
}

export interface ListWorkspacesResponse {
  readonly workspaces: readonly WorkspaceMembershipSummary[];
}

export interface CreateWorkspaceResponse {
  readonly workspace: WorkspaceMembershipSummary;
}

export interface UpdateWorkspaceResponse {
  readonly workspace: Workspace;
}

export interface DeleteWorkspaceResponse {
  readonly deleted: true;
  readonly workspaceId: WorkspaceId;
}

export interface ListWorkspaceMembersResponse {
  readonly members: readonly WorkspaceMember[];
}

export interface UpdateWorkspaceMemberRoleResponse {
  readonly member: WorkspaceMember;
}

export interface RemoveWorkspaceMemberResponse {
  readonly removed: true;
  readonly userId: UserId;
}

export interface ListWorkspaceInvitationsResponse {
  readonly invitations: readonly WorkspaceInvitation[];
}

export interface CreateWorkspaceInvitationResponse {
  readonly invitation: WorkspaceInvitation;
  readonly inviteToken: string;
}

export interface RevokeWorkspaceInvitationResponse {
  readonly revoked: true;
  readonly invitationId: WorkspaceInvitationId;
}

export interface PreviewWorkspaceInvitationResponse {
  readonly invitation: WorkspaceInvitationPreview;
}

export interface AcceptWorkspaceInvitationResponse {
  readonly workspace: WorkspaceMembershipSummary;
}

export interface ListAccountSessionsResponse {
  readonly sessions: readonly UserSessionSummary[];
}

export interface RevokeAccountSessionResponse {
  readonly revoked: true;
  readonly sessionId: string;
}

export interface ChangePasswordResponse {
  readonly changed: true;
}

export interface ListBriefingJobsResponse {
  readonly jobs: readonly AgentBriefingJobRecord[];
  readonly presets: readonly BriefingPresetTemplate[];
}

export interface BriefingRunsListQuery {
  readonly jobId?: BriefingJobId | undefined;
  readonly status?: BriefingRunStatus | undefined;
  readonly undismissedOnly?: boolean | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export interface ProjectsListQuery {
  readonly spaceId?: SpaceId | undefined;
  readonly status?: ProjectStatus | undefined;
  readonly includeArchived?: boolean | undefined;
}

export interface ContextPackReadQuery {
  readonly maxTokens?: number | undefined;
}

export interface SpacesListQuery {
  readonly includeArchived?: boolean | undefined;
}

export interface AttachmentsListQuery {
  readonly entityType?: OpenEntityType | undefined;
  readonly entityId?: string | undefined;
  readonly orphanOnly?: boolean | undefined;
}

export type AuditLogListQuery = Omit<ListAuditLogsQuery, "entityType" | "limit" | "offset"> & {
  readonly entityType?: OpenEntityType | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
};

export type ProjectScopeRulePatchInput = {
  readonly [K in keyof ProjectScopeRuleInput]?: ProjectScopeRuleInput[K] | undefined;
};

export interface SyncOversizeEntityResponse {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly contentSha256: string;
  readonly data: unknown;
}

export interface MemoryDiagnosticsProcessSnapshot {
  readonly rssBytes: number;
  readonly anonBytes: number | null;
  readonly heapUsedBytes: number;
  readonly heapTotalBytes: number;
  readonly externalBytes: number;
  readonly arrayBuffersBytes: number;
  readonly uptimeSec: number;
}

export interface MemoryDiagnosticsCgroupSnapshot {
  readonly memoryCurrentBytes: number | null;
  readonly memoryPeakBytes: number | null;
  readonly memoryLimitBytes: number | null;
}

export interface MemoryDiagnosticsMemoryProfileSnapshot {
  readonly profile: "micro" | "standard" | "large";
  readonly source: "explicit" | "env" | "cgroup-v2" | "cgroup-v1" | "os-totalmem" | "fallback";
  readonly detectedBytes: number | null;
  readonly useSmol: boolean;
  readonly hasSmolFlag: boolean;
}

export interface MemoryDiagnosticsRuntimeSnapshot {
  readonly memoryProfile: MemoryDiagnosticsMemoryProfileSnapshot;
  readonly tokenCountingMode: "estimate" | "bpe";
}

export interface MemoryDiagnosticsPriorityCounts {
  readonly interactive: number;
  readonly background: number;
  readonly export: number;
}

export interface MemoryDiagnosticsQueueWaitStats {
  readonly count: number;
  readonly totalMs: number;
  readonly maxMs: number;
  readonly lastMs: number;
}

export interface MemoryDiagnosticsTaskKindStats {
  readonly started: number;
  readonly succeeded: number;
  readonly failed: number;
}

export interface MemoryDiagnosticsComputeOutcomes {
  readonly cancelled: number;
  readonly queueTimeouts: number;
  readonly execTimeouts: number;
  readonly oomKills: number;
  readonly resourceLimits: number;
  readonly processFailures: number;
  readonly fallbacks: number;
}

export interface MemoryDiagnosticsComputeStagingSnapshot {
  readonly lastCleanupAt: string | null;
  readonly lastCleanupMs: number | null;
  readonly lastCleanupRemoved: number;
}

export interface MemoryDiagnosticsComputeSnapshot {
  readonly active: number;
  readonly activeByPriority: MemoryDiagnosticsPriorityCounts;
  readonly queueDepth: number;
  readonly queueDepthByPriority: MemoryDiagnosticsPriorityCounts;
  readonly maxConcurrentComputeTotal: number;
  readonly reservedInteractiveComputeSlots: number;
  readonly maxConcurrentBackgroundCompute: number;
  readonly queueWaitMs: MemoryDiagnosticsQueueWaitStats;
  readonly busyRejections: number;
  readonly tasksByKind: {
    readonly pdf: MemoryDiagnosticsTaskKindStats;
    readonly parse: MemoryDiagnosticsTaskKindStats;
    readonly export: MemoryDiagnosticsTaskKindStats;
  };
  readonly outcomes: MemoryDiagnosticsComputeOutcomes;
  readonly lastFallbackReason: string | null;
  readonly fallbackReasons: Readonly<Record<string, number>>;
  readonly kills: number;
  readonly last5PeaksMb: readonly number[];
  readonly staging: MemoryDiagnosticsComputeStagingSnapshot;
}

export interface MemoryDiagnosticsCachesSnapshot {
  readonly centroidCacheEntries?: number | undefined;
  readonly centroidCacheBytes?: number | undefined;
  readonly vectorIndexSlots?: number | undefined;
  readonly vectorIndexChunks?: number | undefined;
  readonly vectorIndexEstBytes?: number | undefined;
  readonly vectorIndexMaxBytes?: number | undefined;
  readonly vectorIndexDegradedCount?: number | undefined;
}

export interface ServerMemoryDiagnosticsSnapshot {
  readonly collectedAt: string;
  readonly process: MemoryDiagnosticsProcessSnapshot;
  readonly cgroup: MemoryDiagnosticsCgroupSnapshot;
  readonly runtime: MemoryDiagnosticsRuntimeSnapshot;
  readonly compute: MemoryDiagnosticsComputeSnapshot;
  readonly caches?: MemoryDiagnosticsCachesSnapshot | undefined;
}

/**
 * Complete route manifest for the 20 Domain Slice C route modules.
 * Four explicit categories preserve non-JSON / streaming / multipart / probe boundaries.
 */
export const WORKSPACE_SYSTEM_ROUTE_CONTRACT_MANIFEST: readonly RouteContractManifestEntry[] = [
  // account.ts
  manifestEntry(POST_TOKEN_SELF_REVOKE_ENDPOINT),
  manifestEntry(GET_ACCOUNT_SESSIONS_ENDPOINT),
  manifestEntry(DELETE_ACCOUNT_SESSION_ENDPOINT),
  manifestEntry(POST_ACCOUNT_CHANGE_PASSWORD_ENDPOINT),
  // admin.ts
  manifestEntry(GET_API_TOKENS_ENDPOINT),
  manifestEntry(POST_API_TOKENS_ENDPOINT),
  manifestEntry(PATCH_API_TOKEN_ENDPOINT),
  manifestEntry(POST_API_TOKEN_REVOKE_ENDPOINT),
  manifestEntry(GET_SCOPE_RULES_ENDPOINT),
  manifestEntry(POST_SCOPE_RULES_MATCH_ENDPOINT),
  manifestEntry(POST_SCOPE_RULES_ENDPOINT),
  manifestEntry(PATCH_SCOPE_RULE_ENDPOINT),
  manifestEntry(DELETE_SCOPE_RULE_ENDPOINT),
  manifestEntry(GET_AUDIT_LOGS_ENDPOINT),
  manifestEntry(POST_AUDIT_LOG_ROLLBACK_ENDPOINT),
  manifestEntry(GET_AUDIT_BATCHES_ENDPOINT),
  manifestEntry(GET_AUDIT_BATCH_ROLLBACK_PREVIEW_ENDPOINT),
  manifestEntry(POST_AUDIT_BATCH_ROLLBACK_ENDPOINT),
  manifestEntry(GET_ADMIN_MEMORY_DIAGNOSTICS_ENDPOINT),
  // ai.ts
  manifestEntry(GET_AI_SETTINGS_ENDPOINT),
  manifestEntry(PUT_AI_SETTINGS_ENDPOINT),
  manifestEntry(POST_AI_TEST_EMBEDDING_ENDPOINT),
  manifestEntry(
    POST_AI_REWRITE_STREAM_ENDPOINT,
    "stream_with_json_input",
    "SSE streaming response with validated JSON input",
  ),
  manifestEntry(
    POST_ASK_ENDPOINT,
    "stream_with_json_input",
    "SSE streaming response with validated JSON input",
  ),
  // attachments.ts
  manifestEntry(GET_ATTACHMENTS_ENDPOINT),
  manifestEntry(POST_ATTACHMENTS_CLEANUP_ORPHANS_ENDPOINT),
  manifestEntry(
    POST_ATTACHMENTS_UPLOAD_ENDPOINT,
    "multipart_or_binary",
    "multipart or base64 JSON upload",
  ),
  manifestEntry(GET_ATTACHMENT_ENDPOINT),
  manifestEntry(POST_ATTACHMENT_BIND_ENDPOINT),
  manifestEntry(POST_ATTACHMENT_UNBIND_ENDPOINT),
  manifestEntry(POST_ATTACHMENT_EXTRACT_TEXT_ENDPOINT),
  manifestEntry(
    GET_ATTACHMENT_DOWNLOAD_ENDPOINT,
    "multipart_or_binary",
    "range-capable binary blob download",
  ),
  // audio-ingest.ts
  manifestEntry(
    POST_INGEST_AUDIO_ENDPOINT,
    "multipart_or_binary",
    "multipart or base64 JSON audio upload",
  ),
  // bootstrap.ts
  manifestEntry(
    GET_HEALTH_ENDPOINT,
    "internal_or_auth_or_probe",
    "public health probe with 200/503 status",
  ),
  manifestEntry(GET_BOOTSTRAP_ENDPOINT),
  manifestEntry(GET_SESSION_BOOT_ENDPOINT),
  manifestEntry(
    POST_BOOTSTRAP_SETUP_ENDPOINT,
    "internal_or_auth_or_probe",
    "native Response passthrough with Set-Cookie side effects",
  ),
  manifestEntry(
    GET_PUBLIC_SHARE_ENDPOINT,
    "stream_with_json_input",
    "public token-addressed share payload with param validation",
  ),
  manifestEntry(
    GET_PUBLIC_SHARE_ATTACHMENT_ENDPOINT,
    "stream_with_json_input",
    "public range-capable binary share attachment stream",
  ),
  manifestEntry(
    GET_PUBLIC_SITE_ENDPOINT,
    "stream_with_json_input",
    "cached public site payload with 304 conditional support",
  ),
  manifestEntry(
    GET_PUBLIC_SITE_DOC_ENDPOINT,
    "stream_with_json_input",
    "cached public site document payload with 304 conditional support",
  ),
  manifestEntry(
    GET_PUBLIC_SITE_ATTACHMENT_ENDPOINT,
    "stream_with_json_input",
    "public range-capable binary site attachment stream",
  ),
  manifestEntry(POST_EMBED_TICKET_EXCHANGE_ENDPOINT),
  manifestEntry(GET_WHOAMI_ENDPOINT),
  manifestEntry(POST_AUTH_EMBED_TICKET_ENDPOINT),
  manifestEntry(GET_WORKSPACE_SUMMARY_ENDPOINT),
  manifestEntry(GET_WORKSPACE_STORAGE_BUCKETS_ENDPOINT),
  manifestEntry(GET_WORKSPACE_GRAPH_ENDPOINT),
  // briefings.ts
  manifestEntry(GET_BRIEFING_JOBS_ENDPOINT),
  manifestEntry(POST_BRIEFING_JOBS_ENDPOINT),
  manifestEntry(GET_BRIEFING_JOB_ENDPOINT),
  manifestEntry(PATCH_BRIEFING_JOB_ENDPOINT),
  manifestEntry(DELETE_BRIEFING_JOB_ENDPOINT),
  manifestEntry(POST_BRIEFING_JOB_RUN_ENDPOINT),
  manifestEntry(GET_BRIEFING_RUNS_ENDPOINT),
  manifestEntry(POST_BRIEFING_RUN_DISMISS_ENDPOINT),
  // context-packs.ts
  manifestEntry(GET_CONTEXT_PACKS_ENDPOINT),
  manifestEntry(POST_CONTEXT_PACKS_ENDPOINT),
  manifestEntry(POST_CONTEXT_PACK_RENDER_ADHOC_ENDPOINT),
  manifestEntry(GET_CONTEXT_PACK_BY_SLUG_ENDPOINT),
  manifestEntry(PATCH_CONTEXT_PACK_ENDPOINT),
  manifestEntry(DELETE_CONTEXT_PACK_ENDPOINT),
  manifestEntry(GET_CONNECT_STATUS_ENDPOINT),
  manifestEntry(
    GET_CONNECT_PLUGINS_ARCHIVE_ENDPOINT,
    "multipart_or_binary",
    "binary ZIP archive download",
  ),
  // import-hub.ts
  manifestEntry(
    POST_IMPORT_PREVIEW_ENDPOINT,
    "multipart_or_binary",
    "multipart or JSON import preview",
  ),
  manifestEntry(
    POST_IMPORT_COMMIT_ENDPOINT,
    "multipart_or_binary",
    "multipart or JSON import commit",
  ),
  // ingest-feeds-webhooks.ts
  manifestEntry(
    POST_INGEST_WEBHOOK_ENDPOINT,
    "internal_or_auth_or_probe",
    "public webhook token with audio next() passthrough and text/JSON dual parsing",
  ),
  manifestEntry(GET_RSS_FEEDS_ENDPOINT),
  manifestEntry(POST_RSS_FEEDS_ENDPOINT),
  manifestEntry(PATCH_RSS_FEED_ENDPOINT),
  manifestEntry(DELETE_RSS_FEED_ENDPOINT),
  manifestEntry(POST_RSS_FEED_SYNC_ENDPOINT),
  manifestEntry(POST_RSS_FEEDS_SYNC_ALL_ENDPOINT),
  manifestEntry(GET_INGEST_WEBHOOKS_ENDPOINT),
  manifestEntry(POST_INGEST_WEBHOOKS_ENDPOINT),
  manifestEntry(PATCH_INGEST_WEBHOOK_ENDPOINT),
  manifestEntry(DELETE_INGEST_WEBHOOK_ENDPOINT),
  // maintenance.ts
  manifestEntry(POST_MAINTENANCE_HEALTH_SCAN_ENDPOINT),
  manifestEntry(POST_MAINTENANCE_HEALTH_APPLY_ENDPOINT),
  // migration.ts
  manifestEntry(GET_MIGRATION_TARGET_PREFLIGHT_ENDPOINT),
  manifestEntry(POST_MIGRATION_PURGE_PRISTINE_SEEDS_ENDPOINT),
  // pdf.ts
  manifestEntry(GET_PDF_ASSETS_ENDPOINT),
  manifestEntry(
    POST_PDF_UPLOAD_ENDPOINT,
    "multipart_or_binary",
    "multipart or base64 PDF upload",
  ),
  manifestEntry(GET_DOCUMENT_PDF_ASSET_ENDPOINT),
  manifestEntry(GET_PDF_ASSET_ENDPOINT),
  manifestEntry(
    GET_PDF_ASSET_FILE_ENDPOINT,
    "stream_with_json_input",
    "range-capable PDF file stream with param validation",
  ),
  manifestEntry(POST_PDF_ASSET_ANNOTATION_ENDPOINT),
  manifestEntry(PATCH_PDF_ASSET_ANNOTATION_ENDPOINT),
  manifestEntry(DELETE_PDF_ASSET_ANNOTATION_ENDPOINT),
  manifestEntry(POST_PDF_ASSET_DISTILL_PAGE_ENDPOINT),
  // preferences.ts
  manifestEntry(GET_PREFERENCES_ENDPOINT),
  manifestEntry(PATCH_PREFERENCES_ENDPOINT),
  // projects.ts
  manifestEntry(GET_PROJECTS_ENDPOINT),
  manifestEntry(GET_PROJECT_ENDPOINT),
  manifestEntry(POST_PROJECTS_ENDPOINT),
  manifestEntry(PATCH_PROJECT_ENDPOINT),
  manifestEntry(POST_PROJECT_ARCHIVE_ENDPOINT),
  manifestEntry(DELETE_PROJECT_ENDPOINT),
  manifestEntry(GET_PROJECT_MILESTONES_ENDPOINT),
  manifestEntry(POST_PROJECT_MILESTONES_ENDPOINT),
  manifestEntry(PATCH_MILESTONE_ENDPOINT),
  manifestEntry(DELETE_MILESTONE_ENDPOINT),
  manifestEntry(GET_PROJECT_GUIDANCE_ENDPOINT),
  // realtime.ts
  manifestEntry(GET_VIEWER_CONTEXT_ENDPOINT),
  manifestEntry(POST_VIEWER_CONTEXT_ENDPOINT),
  manifestEntry(POST_EMBED_SHELL_EVENT_ENDPOINT),
  manifestEntry(POST_EMBED_COMMAND_ENDPOINT),
  {
    method: "GET",
    path: "/api/v1/events",
    category: "internal_or_auth_or_probe",
    reason: "long-lived SSE event stream",
  },
  // search.ts
  manifestEntry(GET_SEARCH_ENDPOINT),
  manifestEntry(POST_SEARCH_SEMANTIC_ENDPOINT),
  manifestEntry(POST_SEARCH_CONTEXTUAL_RELATED_ENDPOINT),
  manifestEntry(GET_SEARCH_INDEX_STATUS_ENDPOINT),
  manifestEntry(POST_SEARCH_REINDEX_ENDPOINT),
  // spaces.ts
  manifestEntry(GET_SPACES_ENDPOINT),
  manifestEntry(POST_SPACES_ENDPOINT),
  manifestEntry(GET_SPACE_ENDPOINT),
  manifestEntry(GET_SPACE_SUMMARY_ENDPOINT),
  manifestEntry(PATCH_SPACE_ENDPOINT),
  manifestEntry(POST_SPACE_ARCHIVE_ENDPOINT),
  manifestEntry(GET_TEMPLATES_ENDPOINT),
  manifestEntry(POST_TEMPLATES_ENDPOINT),
  manifestEntry(PATCH_TEMPLATE_ENDPOINT),
  manifestEntry(DELETE_TEMPLATE_ENDPOINT),
  manifestEntry(POST_TEMPLATE_APPLY_ENDPOINT),
  manifestEntry(GET_SAVED_VIEWS_ENDPOINT),
  manifestEntry(POST_SAVED_VIEWS_ENDPOINT),
  manifestEntry(PATCH_SAVED_VIEW_ENDPOINT),
  manifestEntry(DELETE_SAVED_VIEW_ENDPOINT),
  manifestEntry(POST_VIEWS_QUERY_ENDPOINT),
  manifestEntry(GET_PUBLIC_SITES_ENDPOINT),
  manifestEntry(POST_PUBLIC_SITES_ENDPOINT),
  manifestEntry(POST_PUBLIC_SITE_PREVIEW_ENDPOINT),
  manifestEntry(PATCH_PUBLIC_SITE_ENDPOINT),
  manifestEntry(DELETE_PUBLIC_SITE_ENDPOINT),
  manifestEntry(
    GET_PUBLIC_SITE_EXPORT_ZIP_ENDPOINT,
    "multipart_or_binary",
    "binary ZIP export download",
  ),
  // sync.ts
  manifestEntry(POST_SYNC_PUSH_ENDPOINT),
  manifestEntry(POST_SYNC_PULL_ENDPOINT),
  manifestEntry(POST_SYNC_CHECKSUMS_ENDPOINT),
  manifestEntry(
    POST_SYNC_BLOB_CHUNK_ENDPOINT,
    "multipart_or_binary",
    "raw octet-stream chunk upload with query/header metadata",
  ),
  manifestEntry(GET_SYNC_OVERSIZE_ENTITY_ENDPOINT),
  // workspaces.ts
  manifestEntry(GET_WORKSPACE_INVITATION_ENDPOINT),
  manifestEntry(GET_WORKSPACES_ENDPOINT),
  manifestEntry(POST_WORKSPACES_ENDPOINT),
  manifestEntry(PATCH_WORKSPACE_ENDPOINT),
  manifestEntry(DELETE_WORKSPACE_ENDPOINT),
  manifestEntry(GET_WORKSPACE_MEMBERS_ENDPOINT),
  manifestEntry(PATCH_WORKSPACE_MEMBER_ENDPOINT),
  manifestEntry(DELETE_WORKSPACE_MEMBER_ENDPOINT),
  manifestEntry(GET_WORKSPACE_INVITATIONS_ENDPOINT),
  manifestEntry(POST_WORKSPACE_INVITATIONS_ENDPOINT),
  manifestEntry(DELETE_WORKSPACE_INVITATION_ENDPOINT),
  manifestEntry(POST_WORKSPACE_INVITATION_ACCEPT_ENDPOINT),
];
