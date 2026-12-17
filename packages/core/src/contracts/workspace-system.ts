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
import type { RouteContractManifestEntry } from "./endpoint.ts";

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

/**
 * Complete route manifest for the 20 Domain Slice C route modules.
 * Four explicit categories preserve non-JSON / streaming / multipart / probe boundaries.
 */
export const WORKSPACE_SYSTEM_ROUTE_CONTRACT_MANIFEST: readonly RouteContractManifestEntry[] = [
  // account.ts
  { method: "POST", path: "/api/v1/tokens/self/revoke", category: "json_contract" },
  { method: "GET", path: "/api/v1/account/sessions", category: "json_contract" },
  { method: "DELETE", path: "/api/v1/account/sessions/:sessionId", category: "json_contract" },
  { method: "POST", path: "/api/v1/account/change-password", category: "json_contract" },
  // admin.ts
  { method: "GET", path: "/api/v1/tokens", category: "json_contract" },
  { method: "POST", path: "/api/v1/tokens", category: "json_contract" },
  { method: "PATCH", path: "/api/v1/tokens/:id", category: "json_contract" },
  { method: "POST", path: "/api/v1/tokens/:id/revoke", category: "json_contract" },
  { method: "GET", path: "/api/v1/scope-rules", category: "json_contract" },
  { method: "POST", path: "/api/v1/scope-rules/match", category: "json_contract" },
  { method: "POST", path: "/api/v1/scope-rules", category: "json_contract" },
  { method: "PATCH", path: "/api/v1/scope-rules/:id", category: "json_contract" },
  { method: "DELETE", path: "/api/v1/scope-rules/:id", category: "json_contract" },
  { method: "GET", path: "/api/v1/audit-logs", category: "json_contract" },
  { method: "POST", path: "/api/v1/audit-logs/:id/rollback", category: "json_contract" },
  { method: "GET", path: "/api/v1/audit-batches", category: "json_contract" },
  { method: "POST", path: "/api/v1/audit/batches/:batchId/rollback", category: "json_contract" },
  // ai.ts
  { method: "GET", path: "/api/v1/ai/settings", category: "json_contract" },
  { method: "PUT", path: "/api/v1/ai/settings", category: "json_contract" },
  { method: "POST", path: "/api/v1/ai/test-embedding", category: "json_contract" },
  {
    method: "POST",
    path: "/api/v1/ai/rewrite/stream",
    category: "stream_with_json_input",
    reason: "SSE streaming response with validated JSON input",
  },
  {
    method: "POST",
    path: "/api/v1/ask",
    category: "stream_with_json_input",
    reason: "SSE streaming response with validated JSON input",
  },
  // attachments.ts
  { method: "GET", path: "/api/v1/attachments", category: "json_contract" },
  { method: "POST", path: "/api/v1/attachments/cleanup-orphans", category: "json_contract" },
  {
    method: "POST",
    path: "/api/v1/attachments",
    category: "multipart_or_binary",
    reason: "multipart or base64 JSON upload",
  },
  { method: "GET", path: "/api/v1/attachments/:id", category: "json_contract" },
  { method: "POST", path: "/api/v1/attachments/:id/bind", category: "json_contract" },
  { method: "POST", path: "/api/v1/attachments/:id/unbind", category: "json_contract" },
  { method: "POST", path: "/api/v1/attachments/:id/extract-text", category: "json_contract" },
  {
    method: "GET",
    path: "/api/v1/attachments/:id/download",
    category: "multipart_or_binary",
    reason: "range-capable binary blob download",
  },
  // audio-ingest.ts
  {
    method: "POST",
    path: "/api/v1/ingest/audio",
    category: "multipart_or_binary",
    reason: "multipart or base64 JSON audio upload",
  },
  // bootstrap.ts
  {
    method: "GET",
    path: "/api/v1/health",
    category: "internal_or_auth_or_probe",
    reason: "public health probe with 200/503 status",
  },
  { method: "GET", path: "/api/v1/bootstrap", category: "json_contract" },
  { method: "GET", path: "/api/v1/session/boot", category: "json_contract" },
  {
    method: "POST",
    path: "/api/v1/bootstrap/setup",
    category: "internal_or_auth_or_probe",
    reason: "native Response passthrough with Set-Cookie side effects",
  },
  {
    method: "GET",
    path: "/api/v1/public/shares/:token",
    category: "stream_with_json_input",
    reason: "public token-addressed share payload with param validation",
  },
  {
    method: "GET",
    path: "/api/v1/public/shares/:token/attachments/:id",
    category: "stream_with_json_input",
    reason: "public range-capable binary share attachment stream",
  },
  {
    method: "GET",
    path: "/api/v1/public/sites/:slug",
    category: "stream_with_json_input",
    reason: "cached public site payload with 304 conditional support",
  },
  {
    method: "GET",
    path: "/api/v1/public/sites/:slug/docs/:docSlug",
    category: "stream_with_json_input",
    reason: "cached public site document payload with 304 conditional support",
  },
  {
    method: "GET",
    path: "/api/v1/public/sites/:slug/docs/:docSlug/attachments/:id",
    category: "stream_with_json_input",
    reason: "public range-capable binary site attachment stream",
  },
  { method: "POST", path: "/api/v1/auth/embed-ticket/exchange", category: "json_contract" },
  { method: "GET", path: "/api/v1/whoami", category: "json_contract" },
  { method: "POST", path: "/api/v1/auth/embed-ticket", category: "json_contract" },
  { method: "GET", path: "/api/v1/workspace/summary", category: "json_contract" },
  { method: "GET", path: "/api/v1/workspace/storage-buckets", category: "json_contract" },
  { method: "GET", path: "/api/v1/workspace/graph", category: "json_contract" },
  // briefings.ts
  { method: "GET", path: "/api/v1/briefings/jobs", category: "json_contract" },
  { method: "POST", path: "/api/v1/briefings/jobs", category: "json_contract" },
  { method: "GET", path: "/api/v1/briefings/jobs/:id", category: "json_contract" },
  { method: "PATCH", path: "/api/v1/briefings/jobs/:id", category: "json_contract" },
  { method: "DELETE", path: "/api/v1/briefings/jobs/:id", category: "json_contract" },
  { method: "POST", path: "/api/v1/briefings/jobs/:id/run", category: "json_contract" },
  { method: "GET", path: "/api/v1/briefings/runs", category: "json_contract" },
  { method: "POST", path: "/api/v1/briefings/runs/:runId/dismiss", category: "json_contract" },
  // context-packs.ts
  { method: "GET", path: "/api/v1/context-packs", category: "json_contract" },
  { method: "POST", path: "/api/v1/context-packs", category: "json_contract" },
  { method: "POST", path: "/api/v1/context-packs/render-adhoc", category: "json_contract" },
  { method: "GET", path: "/api/v1/context-packs/:slug", category: "json_contract" },
  { method: "PATCH", path: "/api/v1/context-packs/:id", category: "json_contract" },
  { method: "DELETE", path: "/api/v1/context-packs/:id", category: "json_contract" },
  { method: "GET", path: "/api/v1/connect/status", category: "json_contract" },
  {
    method: "GET",
    path: "/api/v1/connect/plugins/archive",
    category: "multipart_or_binary",
    reason: "binary ZIP archive download",
  },
  // import-hub.ts
  {
    method: "POST",
    path: "/api/v1/import/preview",
    category: "multipart_or_binary",
    reason: "multipart or JSON import preview",
  },
  {
    method: "POST",
    path: "/api/v1/import/commit",
    category: "multipart_or_binary",
    reason: "multipart or JSON import commit",
  },
  // ingest-feeds-webhooks.ts
  {
    method: "POST",
    path: "/api/v1/ingest/:webhookToken",
    category: "internal_or_auth_or_probe",
    reason: "public webhook token with audio next() passthrough and text/JSON dual parsing",
  },
  { method: "GET", path: "/api/v1/rss-feeds", category: "json_contract" },
  { method: "POST", path: "/api/v1/rss-feeds", category: "json_contract" },
  { method: "PATCH", path: "/api/v1/rss-feeds/:id", category: "json_contract" },
  { method: "DELETE", path: "/api/v1/rss-feeds/:id", category: "json_contract" },
  { method: "POST", path: "/api/v1/rss-feeds/:id/sync", category: "json_contract" },
  { method: "POST", path: "/api/v1/rss-feeds/sync", category: "json_contract" },
  { method: "GET", path: "/api/v1/ingest-webhooks", category: "json_contract" },
  { method: "POST", path: "/api/v1/ingest-webhooks", category: "json_contract" },
  { method: "PATCH", path: "/api/v1/ingest-webhooks/:id", category: "json_contract" },
  { method: "DELETE", path: "/api/v1/ingest-webhooks/:id", category: "json_contract" },
  // maintenance.ts
  { method: "POST", path: "/api/v1/maintenance/health-scan", category: "json_contract" },
  { method: "POST", path: "/api/v1/maintenance/health-apply", category: "json_contract" },
  // migration.ts
  { method: "GET", path: "/api/v1/migration/target-preflight", category: "json_contract" },
  { method: "POST", path: "/api/v1/migration/pristine-seeds/purge", category: "json_contract" },
  // pdf.ts
  { method: "GET", path: "/api/v1/pdf-assets", category: "json_contract" },
  {
    method: "POST",
    path: "/api/v1/pdf/upload",
    category: "multipart_or_binary",
    reason: "multipart or base64 PDF upload",
  },
  { method: "GET", path: "/api/v1/documents/:id/pdf-asset", category: "json_contract" },
  { method: "GET", path: "/api/v1/pdf-assets/:assetId", category: "json_contract" },
  {
    method: "GET",
    path: "/api/v1/pdf-assets/:assetId/file",
    category: "stream_with_json_input",
    reason: "range-capable PDF file stream with param validation",
  },
  { method: "POST", path: "/api/v1/pdf-assets/:assetId/annotations", category: "json_contract" },
  {
    method: "PATCH",
    path: "/api/v1/pdf-assets/:assetId/annotations/:annotationId",
    category: "json_contract",
  },
  {
    method: "DELETE",
    path: "/api/v1/pdf-assets/:assetId/annotations/:annotationId",
    category: "json_contract",
  },
  { method: "POST", path: "/api/v1/pdf-assets/:assetId/distill-page", category: "json_contract" },
  // preferences.ts
  { method: "GET", path: "/api/v1/preferences", category: "json_contract" },
  { method: "PATCH", path: "/api/v1/preferences", category: "json_contract" },
  // projects.ts
  { method: "GET", path: "/api/v1/projects", category: "json_contract" },
  { method: "GET", path: "/api/v1/projects/:id", category: "json_contract" },
  { method: "POST", path: "/api/v1/projects", category: "json_contract" },
  { method: "PATCH", path: "/api/v1/projects/:id", category: "json_contract" },
  { method: "POST", path: "/api/v1/projects/:id/archive", category: "json_contract" },
  { method: "DELETE", path: "/api/v1/projects/:id", category: "json_contract" },
  { method: "GET", path: "/api/v1/projects/:id/milestones", category: "json_contract" },
  { method: "POST", path: "/api/v1/projects/:id/milestones", category: "json_contract" },
  { method: "PATCH", path: "/api/v1/milestones/:id", category: "json_contract" },
  { method: "DELETE", path: "/api/v1/milestones/:id", category: "json_contract" },
  { method: "GET", path: "/api/v1/projects/:id/guidance", category: "json_contract" },
  // realtime.ts
  { method: "GET", path: "/api/v1/viewer-context", category: "json_contract" },
  { method: "POST", path: "/api/v1/viewer-context", category: "json_contract" },
  { method: "POST", path: "/api/v1/embed/shell-event", category: "json_contract" },
  { method: "POST", path: "/api/v1/embed/command", category: "json_contract" },
  {
    method: "GET",
    path: "/api/v1/events",
    category: "internal_or_auth_or_probe",
    reason: "long-lived SSE event stream",
  },
  // search.ts
  { method: "GET", path: "/api/v1/search", category: "json_contract" },
  { method: "POST", path: "/api/v1/search/semantic", category: "json_contract" },
  { method: "POST", path: "/api/v1/search/contextual-related", category: "json_contract" },
  { method: "GET", path: "/api/v1/search/index-status", category: "json_contract" },
  { method: "POST", path: "/api/v1/search/reindex", category: "json_contract" },
  // spaces.ts
  { method: "GET", path: "/api/v1/spaces", category: "json_contract" },
  { method: "POST", path: "/api/v1/spaces", category: "json_contract" },
  { method: "GET", path: "/api/v1/spaces/:id", category: "json_contract" },
  { method: "GET", path: "/api/v1/spaces/:id/summary", category: "json_contract" },
  { method: "PATCH", path: "/api/v1/spaces/:id", category: "json_contract" },
  { method: "POST", path: "/api/v1/spaces/:id/archive", category: "json_contract" },
  { method: "GET", path: "/api/v1/templates", category: "json_contract" },
  { method: "POST", path: "/api/v1/templates", category: "json_contract" },
  { method: "PATCH", path: "/api/v1/templates/:id", category: "json_contract" },
  { method: "DELETE", path: "/api/v1/templates/:id", category: "json_contract" },
  { method: "POST", path: "/api/v1/templates/:id/apply", category: "json_contract" },
  { method: "GET", path: "/api/v1/saved-views", category: "json_contract" },
  { method: "POST", path: "/api/v1/saved-views", category: "json_contract" },
  { method: "PATCH", path: "/api/v1/saved-views/:id", category: "json_contract" },
  { method: "DELETE", path: "/api/v1/saved-views/:id", category: "json_contract" },
  { method: "POST", path: "/api/v1/views/query", category: "json_contract" },
  { method: "GET", path: "/api/v1/public-sites", category: "json_contract" },
  { method: "POST", path: "/api/v1/public-sites", category: "json_contract" },
  { method: "PATCH", path: "/api/v1/public-sites/:id", category: "json_contract" },
  { method: "DELETE", path: "/api/v1/public-sites/:id", category: "json_contract" },
  {
    method: "GET",
    path: "/api/v1/public-sites/:id/export.zip",
    category: "multipart_or_binary",
    reason: "binary ZIP export download",
  },
  // sync.ts
  { method: "POST", path: "/api/v1/sync/push", category: "json_contract" },
  { method: "POST", path: "/api/v1/sync/pull", category: "json_contract" },
  { method: "POST", path: "/api/v1/sync/checksums", category: "json_contract" },
  {
    method: "POST",
    path: "/api/v1/sync/blobs/:sha256/chunks/:index",
    category: "multipart_or_binary",
    reason: "raw octet-stream chunk upload with query/header metadata",
  },
  { method: "GET", path: "/api/v1/sync/entities/:entityType/:entityId", category: "json_contract" },
  // workspaces.ts
  { method: "GET", path: "/api/v1/invitations/:token", category: "json_contract" },
  { method: "GET", path: "/api/v1/workspaces", category: "json_contract" },
  { method: "POST", path: "/api/v1/workspaces", category: "json_contract" },
  { method: "PATCH", path: "/api/v1/workspaces/:id", category: "json_contract" },
  { method: "DELETE", path: "/api/v1/workspaces/:id", category: "json_contract" },
  { method: "GET", path: "/api/v1/workspaces/:id/members", category: "json_contract" },
  { method: "PATCH", path: "/api/v1/workspaces/:id/members/:userId", category: "json_contract" },
  { method: "DELETE", path: "/api/v1/workspaces/:id/members/:userId", category: "json_contract" },
  { method: "GET", path: "/api/v1/workspaces/:id/invitations", category: "json_contract" },
  { method: "POST", path: "/api/v1/workspaces/:id/invitations", category: "json_contract" },
  {
    method: "DELETE",
    path: "/api/v1/workspaces/:id/invitations/:invitationId",
    category: "json_contract",
  },
  { method: "POST", path: "/api/v1/invitations/:token/accept", category: "json_contract" },
];
