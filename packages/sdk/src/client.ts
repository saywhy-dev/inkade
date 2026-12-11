import {
  type InkadeClientConfig,
  type InkadeConnectionConfig,
  InkadeHttpTransport,
} from "./http-transport.ts";
import {
  type AttachmentsResource,
  type AuditLogsResource,
  type ScopeRulesResource,
  type TokensResource,
  type WorkspaceResource,
  createAttachmentsResource,
  createAuditLogsResource,
  createScopeRulesResource,
  createTokensResource,
  createWorkspaceResource,
} from "./resources/admin.ts";
import { type AiResource, createAiResource } from "./resources/ai.ts";
import { type ArtifactsResource, createArtifactsResource } from "./resources/artifacts.ts";
import {
  type AuthResource,
  type BootstrapResource,
  createAuthResource,
  createBootstrapResource,
} from "./resources/bootstrap.ts";
import { type BriefingsResource, createBriefingsResource } from "./resources/briefings.ts";
import { type CalendarResource, createCalendarResource } from "./resources/calendar.ts";
import {
  type ClipsResource,
  type SavedViewsResource,
  type ShareLinksResource,
  type TemplatesResource,
  type ViewsResource,
  createClipsResource,
  createSavedViewsResource,
  createShareLinksResource,
  createTemplatesResource,
  createViewsResource,
} from "./resources/clips.ts";
import {
  type ConnectResource,
  type ContextPacksResource,
  createConnectResource,
  createContextPacksResource,
} from "./resources/context-packs.ts";
import { type DocumentsResource, createDocumentsResource } from "./resources/documents.ts";
import { type HighlightsResource, createHighlightsResource } from "./resources/highlights.ts";
import { type InboxResource, createInboxResource } from "./resources/inbox.ts";
import {
  type ImportResource,
  type IngestAudioResource,
  type PdfResource,
  type RssFeedsResource,
  type WebhooksResource,
  createImportResource,
  createIngestAudioResource,
  createPdfResource,
  createRssFeedsResource,
  createWebhooksResource,
} from "./resources/ingest-pdf.ts";
import { type MaintenanceResource, createMaintenanceResource } from "./resources/maintenance.ts";
import { type OutlineNodesResource, createOutlineNodesResource } from "./resources/outline.ts";
import { type PreferencesResource, createPreferencesResource } from "./resources/preferences.ts";
import { type PublicSitesResource, createPublicSitesResource } from "./resources/public-sites.ts";
import {
  type RealtimeResource,
  type SyncTicketResponse,
  createRealtimeResource,
} from "./resources/realtime.ts";
import { type SearchResource, createSearchResource } from "./resources/search.ts";
import { type SpacesResource, createSpacesResource } from "./resources/spaces.ts";
import { type SyncResource, createSyncResource } from "./resources/sync.ts";
import { type TagsResource, createTagsResource } from "./resources/tags.ts";
import { type TasksResource, createTasksResource } from "./resources/tasks.ts";
import { type ThreadBindingsResource, createThreadBindingsResource } from "./resources/threads.ts";
import {
  type AccountResource,
  type InvitationsResource,
  type WorkspacesResource,
  createAccountResource,
  createInvitationsResource,
  createWorkspacesResource,
} from "./resources/workspaces.ts";

export type {
  FetchCredentials,
  FetchLike,
  InkadeClientConfig,
  InkadeClientOptions,
  InkadeConnectionConfig,
} from "./http-transport.ts";
export type {
  AttachmentsResource,
  AuditLogsResource,
  CleanupOrphanAttachmentsResponse,
  CreateTokenResponse,
  ListAuditLogsParams,
  ScopeRulesResource,
  TokensResource,
  UploadAttachmentInput,
  UploadAttachmentResponse,
  WorkspaceResource,
} from "./resources/admin.ts";
export type {
  AiResource,
  AiRewriteStreamOptions,
  AskStreamMetaEvent,
  AskStreamOptions,
  AskStreamResult,
} from "./resources/ai.ts";
export type {
  ArtifactsResource,
  CreateDocumentArtifactResponse,
  DeleteDocumentArtifactResponse,
  UpdateDocumentArtifactResponse,
} from "./resources/artifacts.ts";
export type {
  AuthEmailSessionResponse,
  AuthEmailSignInInput,
  AuthEmailSignUpInput,
  AuthResource,
  BootstrapResource,
  BootstrapResponse,
  EmbedChannelAckResponse,
  HealthResponse,
  SetupOwnerInput,
  SetupOwnerResponse,
  WhoAmIScopeResponse,
} from "./resources/bootstrap.ts";
export type {
  BriefingsResource,
  ListBriefingJobsResponse,
  ListBriefingRunsParams,
} from "./resources/briefings.ts";
export type { CalendarResource, SyncCalendarSubscriptionResponse } from "./resources/calendar.ts";
export type {
  ApplyTemplateResponse,
  ClipsResource,
  IngestClipUrlResponse,
  SavedViewsResource,
  ShareLinksResource,
  TemplatesResource,
  ViewsResource,
} from "./resources/clips.ts";
export type {
  ConnectResource,
  ContextPacksResource,
  GetContextPackOptions,
} from "./resources/context-packs.ts";
export type {
  DailyOutlineResponse,
  DocumentsResource,
  LinkDocumentTargetResponse,
  ListDocumentsParams,
  RevisionDiffResponse,
  UpdateViewerContextResponse,
} from "./resources/documents.ts";
export type { HighlightCommentsResponse, HighlightsResource } from "./resources/highlights.ts";
export type { InboxResource } from "./resources/inbox.ts";
export type {
  AudioTranscribeMultipartInput,
  ImportMultipartInput,
  ImportResource,
  IngestAudioResource,
  PdfResource,
  RssFeedsResource,
  UploadPdfMultipartInput,
  WebhooksResource,
} from "./resources/ingest-pdf.ts";
export type { MaintenanceResource } from "./resources/maintenance.ts";
export type {
  CreateMirrorNodeResponse,
  OutlineBatchRequestOptions,
  OutlineNodesResource,
  PromoteOutlineNodeInput,
  PromoteOutlineNodeResponse,
  WorkspaceOutlineNodeMatchDto,
} from "./resources/outline.ts";
export type { PreferencesResource } from "./resources/preferences.ts";
export type { PublicSitesResource } from "./resources/public-sites.ts";
export type { RealtimeResource, SyncTicketResponse } from "./resources/realtime.ts";
export type { SearchResource } from "./resources/search.ts";
export type { SpacesResource } from "./resources/spaces.ts";
export type { SyncOversizeEntityResponse, SyncRequestOptions, SyncResource } from "./resources/sync.ts";
export type {
  DeleteWorkspaceTagResponse,
  TagsResource,
  UpdateWorkspaceTagResponse,
} from "./resources/tags.ts";
export type {
  BatchUpdateTasksResponse,
  CreateTaskResponse,
  ListTasksParams,
  TasksResource,
  UpdateTaskResponse,
} from "./resources/tasks.ts";
export type { ListThreadBindingsParams, ThreadBindingsResource } from "./resources/threads.ts";
export type {
  AcceptWorkspaceInvitationResponse,
  AccountResource,
  ChangePasswordRequestInput,
  ChangePasswordResponse,
  CreateWorkspaceInput,
  CreateWorkspaceInvitationRequestInput,
  CreateWorkspaceInvitationResponse,
  CreateWorkspaceResponse,
  DeleteWorkspaceResponse,
  InvitationsResource,
  ListAccountSessionsResponse,
  ListWorkspaceInvitationsResponse,
  ListWorkspaceMembersResponse,
  ListWorkspacesResponse,
  PreviewWorkspaceInvitationResponse,
  RemoveWorkspaceMemberResponse,
  RevokeAccountSessionResponse,
  RevokeWorkspaceInvitationResponse,
  UpdateWorkspaceInput,
  UpdateWorkspaceMemberRoleResponse,
  UpdateWorkspaceResponse,
  WorkspacesResource,
} from "./resources/workspaces.ts";

/**
 * Typed HTTP API client composed from domain resource clients over `InkadeHttpTransport`.
 */
export class InkadeClient {
  private readonly transport: InkadeHttpTransport;

  readonly artifacts: ArtifactsResource;
  readonly bootstrap: BootstrapResource;
  readonly auth: AuthResource;
  readonly workspaces: WorkspacesResource;
  readonly invitations: InvitationsResource;
  readonly account: AccountResource;
  readonly spaces: SpacesResource;
  readonly documents: DocumentsResource;
  readonly outlineNodes: OutlineNodesResource;
  readonly tasks: TasksResource;
  readonly threadBindings: ThreadBindingsResource;
  readonly search: SearchResource;
  readonly tokens: TokensResource;
  readonly scopeRules: ScopeRulesResource;
  readonly attachments: AttachmentsResource;
  readonly workspace: WorkspaceResource;
  readonly clips: ClipsResource;
  readonly highlights: HighlightsResource;
  readonly templates: TemplatesResource;
  readonly shareLinks: ShareLinksResource;
  readonly savedViews: SavedViewsResource;
  readonly views: ViewsResource;
  readonly auditLogs: AuditLogsResource;
  readonly ai: AiResource;
  readonly contextPacks: ContextPacksResource;
  readonly connect: ConnectResource;
  readonly preferences: PreferencesResource;
  readonly calendar: CalendarResource;
  readonly importHub: ImportResource;
  readonly pdf: PdfResource;
  readonly rssFeeds: RssFeedsResource;
  readonly webhooks: WebhooksResource;
  readonly ingestAudio: IngestAudioResource;
  readonly publicSites: PublicSitesResource;
  readonly briefings: BriefingsResource;
  readonly maintenance: MaintenanceResource;
  readonly realtime: RealtimeResource;
  readonly sync: SyncResource;
  readonly tags: TagsResource;
  readonly inbox: InboxResource;

  constructor(config: InkadeClientConfig) {
    this.transport = new InkadeHttpTransport(config);
    this.artifacts = createArtifactsResource(this.transport);
    this.bootstrap = createBootstrapResource(this.transport);
    this.auth = createAuthResource(this.transport);
    this.workspaces = createWorkspacesResource(this.transport);
    this.invitations = createInvitationsResource(this.transport);
    this.account = createAccountResource(this.transport);
    this.spaces = createSpacesResource(this.transport);
    this.documents = createDocumentsResource(this.transport);
    this.outlineNodes = createOutlineNodesResource(this.transport);
    this.tasks = createTasksResource(this.transport);
    this.threadBindings = createThreadBindingsResource(this.transport);
    this.search = createSearchResource(this.transport);
    this.tokens = createTokensResource(this.transport);
    this.scopeRules = createScopeRulesResource(this.transport);
    this.attachments = createAttachmentsResource(this.transport);
    this.workspace = createWorkspaceResource(this.transport);
    this.clips = createClipsResource(this.transport);
    this.highlights = createHighlightsResource(this.transport);
    this.templates = createTemplatesResource(this.transport);
    this.shareLinks = createShareLinksResource(this.transport);
    this.savedViews = createSavedViewsResource(this.transport);
    this.views = createViewsResource(this.transport);
    this.auditLogs = createAuditLogsResource(this.transport);
    this.ai = createAiResource(this.transport);
    this.contextPacks = createContextPacksResource(this.transport);
    this.connect = createConnectResource(this.transport);
    this.preferences = createPreferencesResource(this.transport);
    this.calendar = createCalendarResource(this.transport);
    this.importHub = createImportResource(this.transport);
    this.pdf = createPdfResource(this.transport);
    this.rssFeeds = createRssFeedsResource(this.transport);
    this.webhooks = createWebhooksResource(this.transport);
    this.ingestAudio = createIngestAudioResource(this.transport);
    this.publicSites = createPublicSitesResource(this.transport);
    this.briefings = createBriefingsResource(this.transport);
    this.maintenance = createMaintenanceResource(this.transport);
    this.realtime = createRealtimeResource(this.transport);
    this.sync = createSyncResource(this.transport);
    this.tags = createTagsResource(this.transport);
    this.inbox = createInboxResource(this.transport);
  }

  /**
   * Issues a short-lived single-use WebSocket sync ticket for the given document.
   */
  requestSyncTicket(
    docId: Parameters<RealtimeResource["requestSyncTicket"]>[0],
  ): Promise<SyncTicketResponse> {
    return this.realtime.requestSyncTicket(docId);
  }

  /**
   * Returns a read-only view of the client's transport configuration for downstream SSE/React bindings.
   */
  getConnectionConfig(): InkadeConnectionConfig {
    return this.transport.getConnectionConfig();
  }
}

export function createInkadeClient(config: InkadeClientConfig): InkadeClient {
  return new InkadeClient(config);
}
