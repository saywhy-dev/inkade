import type {
  AdeThreadStatus,
  ApiTokenId,
  AttachmentId,
  AuditBatchId,
  AuditDecision,
  AuditTransport,
  DocumentArtifactId,
  DocumentAssetId,
  DocumentId,
  DocumentKind,
  EntityCommentId,
  OpenEntityType,
  InboxFeedQuery,
  ListBridgeSessionsInput,
  ListCalendarEventsQuery,
  OutlineNodeId,
  ParsedListEntityCommentsQuery,
  ParsedListEntityLinksQuery,
  ParsedListTasksQuery,
  PollWakeEventsInput,
  ProjectId,
  ProjectStatus,
  PropertySchemaScopeType,
  RenderAdhocContextPackInput,
  SemanticSearchMode,
  SpaceId,
  TaskId,
  ViewQueryRequestInput,
  WorkflowScopeType,
  WorkflowStateId,
  WorkspaceGraphQuery,
  WorkspaceId,
} from "@inkade/core";
import type { ListBriefingRunsParams } from "./resources/briefings.ts";
import type {
  DiscoverSchemaInput,
  QueryEntitiesInput,
  ResolveGuidanceInput,
} from "./resources/entities.ts";

export interface DocumentListFilter {
  readonly spaceId?: SpaceId | undefined;
  readonly kind?: DocumentKind | undefined;
  readonly tag?: string | undefined;
  readonly pinnedOnly?: boolean | undefined;
  readonly includeTrashed?: boolean | undefined;
  readonly trashedOnly?: boolean | undefined;
  readonly unreadOnly?: boolean | undefined;
  readonly q?: string | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export interface UnifiedSearchQueryFilter {
  readonly query: string;
  readonly spaceId?: SpaceId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly entityType?: OpenEntityType | undefined;
  readonly kind?: DocumentKind | undefined;
  readonly tag?: string | undefined;
  readonly limit?: number | undefined;
}

export interface ThreadBindingListFilter {
  readonly targetType?: OpenEntityType | undefined;
  readonly targetId?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly status?: AdeThreadStatus | undefined;
}

export type TaskListFilter = Partial<ParsedListTasksQuery>;

export interface ProjectListFilter {
  readonly spaceId?: SpaceId | undefined;
  readonly status?: ProjectStatus | undefined;
  readonly includeArchived?: boolean | undefined;
}

export interface WorkflowStateListFilter {
  readonly scopeType?: WorkflowScopeType | undefined;
  readonly scopeId?: string | undefined;
}

export type EntityCommentsListFilter = Partial<ParsedListEntityCommentsQuery>;
export type EntityLinksListFilter = Partial<ParsedListEntityLinksQuery>;

export interface PropertySchemasListFilter {
  readonly entityType?: OpenEntityType | undefined;
  readonly scopeType?: PropertySchemaScopeType | undefined;
  readonly scopeId?: string | undefined;
}

export interface EntityAttachmentsListFilter {
  readonly entityType?: OpenEntityType | undefined;
  readonly entityId?: string | undefined;
  readonly attachmentId?: AttachmentId | undefined;
}

export interface AuditLogListFilter {
  readonly tokenId?: ApiTokenId | undefined;
  readonly entityType?: OpenEntityType | undefined;
  readonly entityId?: string | undefined;
  readonly documentId?: DocumentId | undefined;
  readonly batchId?: AuditBatchId | undefined;
  readonly decision?: AuditDecision | undefined;
  readonly transport?: AuditTransport | undefined;
  readonly action?: string | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

const QUERY_ROOT = ["inkade"] as const;

/** One cache-key prefix; the single place the `"inkade"` root and collection names meet. */
export function queryCollectionKey(...segments: readonly unknown[]): readonly unknown[] {
  return [...QUERY_ROOT, ...segments];
}

export const inkadeQueryKeys = {
  all: QUERY_ROOT,
  bootstrap: () => queryCollectionKey("bootstrap"),
  sessionBoot: () => queryCollectionKey("session-boot"),
  whoami: () => queryCollectionKey("whoami"),
  workspaces: () => queryCollectionKey("workspaces"),
  workspaceMembersPrefix: () => queryCollectionKey("workspace-members"),
  workspaceMembers: (workspaceId: WorkspaceId) =>
    queryCollectionKey("workspace-members", workspaceId),
  workspaceInvitationsPrefix: () => queryCollectionKey("workspace-invitations"),
  workspaceInvitations: (workspaceId: WorkspaceId) =>
    queryCollectionKey("workspace-invitations", workspaceId),
  invitationPreviewPrefix: () => queryCollectionKey("invitation-preview"),
  invitationPreview: (token: string) => queryCollectionKey("invitation-preview", token),
  accountSessions: () => queryCollectionKey("account-sessions"),
  spacesPrefix: () => queryCollectionKey("spaces"),
  spaces: (includeArchived = false) => queryCollectionKey("spaces", { includeArchived }),
  space: (spaceId: SpaceId) => queryCollectionKey("space", spaceId),
  spaceSummaryPrefix: () => queryCollectionKey("space-summary"),
  spaceSummary: (spaceId: SpaceId) => queryCollectionKey("space-summary", spaceId),
  tags: () => queryCollectionKey("tags"),
  inboxFeedPrefix: () => queryCollectionKey("inbox-feed"),
  inboxFeed: (query: InboxFeedQuery = {}) => queryCollectionKey("inbox-feed", query),
  viewQueryPrefix: () => queryCollectionKey("view-query"),
  viewQuery: (input: ViewQueryRequestInput) => queryCollectionKey("view-query", input),
  documentsPrefix: () => queryCollectionKey("documents"),
  documents: (filter: DocumentListFilter = {}) => queryCollectionKey("documents", filter),
  infiniteDocuments: (filter: DocumentListFilter = {}) =>
    queryCollectionKey("documents", filter, "infinite"),
  documentPrefix: () => queryCollectionKey("document"),
  document: (documentId: DocumentId) => queryCollectionKey("document", documentId),
  syncConflictDocuments: (entityIds: readonly string[]) =>
    queryCollectionKey("sync-conflict-documents", entityIds),
  dailyPrefix: () => queryCollectionKey("daily"),
  dailyOutline: (date: string) => queryCollectionKey("daily", date),
  outlineNodesPrefix: () => queryCollectionKey("outline-nodes"),
  outlineNodes: (documentId: DocumentId) => queryCollectionKey("outline-nodes", documentId),
  revisionsPrefix: () => queryCollectionKey("revisions"),
  revisions: (
    documentId: DocumentId,
    options?: { readonly limit?: number | undefined; readonly offset?: number | undefined },
  ) =>
    options && (options.limit !== undefined || options.offset !== undefined)
      ? queryCollectionKey("revisions", documentId, {
          ...(options.limit !== undefined ? { limit: options.limit } : {}),
          ...(options.offset !== undefined ? { offset: options.offset } : {}),
        })
      : queryCollectionKey("revisions", documentId),
  revisionDiffPrefix: () => queryCollectionKey("revision-diff"),
  revisionDiff: (documentId: DocumentId, fromVersion: number, toVersion: number) =>
    queryCollectionKey("revision-diff", documentId, fromVersion, toVersion),
  backlinksPrefix: () => queryCollectionKey("backlinks"),
  backlinks: (documentId: DocumentId) => queryCollectionKey("backlinks", documentId),
  threadBindingsPrefix: () => queryCollectionKey("thread-bindings"),
  threadBindings: (filter: ThreadBindingListFilter = {}) =>
    queryCollectionKey("thread-bindings", filter),
  searchPrefix: () => queryCollectionKey("search"),
  search: (
    query: string,
    spaceId?: SpaceId,
    kind?: DocumentKind,
    tag?: string,
    projectId?: ProjectId,
    entityType?: OpenEntityType,
  ) => queryCollectionKey("search", { query, spaceId, kind, tag, projectId, entityType }),
  unifiedSearchPrefix: () => queryCollectionKey("unified-search"),
  unifiedSearch: (filter: UnifiedSearchQueryFilter) =>
    queryCollectionKey("unified-search", filter),
  semanticSearchPrefix: () => queryCollectionKey("semantic-search"),
  semanticSearch: (
    query: string,
    mode: SemanticSearchMode = "hybrid",
    spaceId?: SpaceId,
    kind?: DocumentKind,
    tag?: string,
    projectId?: ProjectId,
    entityType?: OpenEntityType,
  ) => queryCollectionKey("semantic-search", { query, mode, spaceId, kind, tag, projectId, entityType }),
  relatedDocumentsPrefix: () => queryCollectionKey("related-documents"),
  relatedDocuments: (documentId: DocumentId, limit = 10) =>
    queryCollectionKey("related-documents", documentId, limit),
  tokens: () => queryCollectionKey("tokens"),
  scopeRules: () => queryCollectionKey("scope-rules"),
  attachment: (attachmentId: AttachmentId) => queryCollectionKey("attachment", attachmentId),
  attachmentsPrefix: () => queryCollectionKey("attachments"),
  attachments: (filter: { entityType?: OpenEntityType; entityId?: string; orphanOnly?: boolean } = {}) =>
    queryCollectionKey("attachments", filter),
  workspaceSummary: () => queryCollectionKey("workspace-summary"),
  storageBuckets: () => queryCollectionKey("storage-buckets"),
  threadConflictsPrefix: () => queryCollectionKey("thread-conflicts"),
  threadConflicts: (targetType?: OpenEntityType, targetId?: string) =>
    queryCollectionKey("thread-conflicts", { targetType, targetId }),
  tasksPrefix: () => queryCollectionKey("tasks"),
  tasks: (filter: TaskListFilter = {}) => queryCollectionKey("tasks", filter),
  infiniteTasks: (filter: TaskListFilter = {}) => queryCollectionKey("tasks", filter, "infinite"),
  taskPrefix: () => queryCollectionKey("task"),
  task: (taskId: TaskId) => queryCollectionKey("task", taskId),
  taskSubtasksPrefix: () => queryCollectionKey("task-subtasks"),
  taskSubtasks: (taskId: TaskId) => queryCollectionKey("task-subtasks", taskId),
  taskReminders: (taskId: TaskId) => queryCollectionKey("task-reminders", taskId),
  taskFocusSessions: (taskId: TaskId) => queryCollectionKey("task-focus-sessions", taskId),
  taskAssignments: (taskId: TaskId) => queryCollectionKey("task-assignments", taskId),
  projectsPrefix: () => queryCollectionKey("projects"),
  projects: (filter: ProjectListFilter = {}) => queryCollectionKey("projects", filter),
  projectPrefix: () => queryCollectionKey("project"),
  project: (projectId: ProjectId) => queryCollectionKey("project", projectId),
  projectMilestonesPrefix: () => queryCollectionKey("project-milestones"),
  projectMilestones: (projectId: ProjectId) => queryCollectionKey("project-milestones", projectId),
  projectGuidancePrefix: () => queryCollectionKey("project-guidance"),
  projectGuidance: (projectId: ProjectId) => queryCollectionKey("project-guidance", projectId),
  workflowStatesPrefix: () => queryCollectionKey("workflow-states"),
  workflowStates: (filter: WorkflowStateListFilter = {}) =>
    queryCollectionKey("workflow-states", filter),
  workflowStatePrefix: () => queryCollectionKey("workflow-state"),
  workflowState: (stateId: WorkflowStateId) => queryCollectionKey("workflow-state", stateId),
  entityCommentsPrefix: () => queryCollectionKey("entity-comments"),
  entityComments: (filter: EntityCommentsListFilter = {}) =>
    queryCollectionKey("entity-comments", filter),
  entityCommentPrefix: () => queryCollectionKey("entity-comment"),
  entityComment: (commentId: EntityCommentId) => queryCollectionKey("entity-comment", commentId),
  entityCommentThreadsPrefix: (targetType?: OpenEntityType, targetId?: string) =>
    targetType && targetId
      ? queryCollectionKey("entity-comment-threads", targetType, targetId)
      : queryCollectionKey("entity-comment-threads"),
  entityCommentThreads: (
    targetType: OpenEntityType,
    targetId: string,
    status: "all" | "open" | "resolved" = "all",
  ) => queryCollectionKey("entity-comment-threads", targetType, targetId, { status }),
  entityLinksPrefix: () => queryCollectionKey("entity-links"),
  entityLinks: (filter: EntityLinksListFilter = {}) => queryCollectionKey("entity-links", filter),
  entityTagsPrefix: () => queryCollectionKey("entity-tags"),
  entityTags: (targetType: OpenEntityType, targetId: string) =>
    queryCollectionKey("entity-tags", targetType, targetId),
  entityAttachmentsPrefix: () => queryCollectionKey("entity-attachments"),
  entityAttachments: (filter: EntityAttachmentsListFilter = {}) =>
    queryCollectionKey("entity-attachments", filter),
  propertySchemasPrefix: () => queryCollectionKey("property-schemas"),
  propertySchemas: (filter: PropertySchemasListFilter = {}) =>
    queryCollectionKey("property-schemas", filter),
  entitiesQueryPrefix: () => queryCollectionKey("entities-query"),
  entitiesQuery: (input: QueryEntitiesInput) => queryCollectionKey("entities-query", input),
  schemaDiscoveryPrefix: () => queryCollectionKey("schema-discover"),
  schemaDiscovery: (input: DiscoverSchemaInput = {}) =>
    queryCollectionKey("schema-discover", input),
  guidancePrefix: () => queryCollectionKey("guidance"),
  guidance: (input: ResolveGuidanceInput = {}) => queryCollectionKey("guidance", input),
  unlinkedMentionsPrefix: () => queryCollectionKey("unlinked-mentions"),
  unlinkedMentions: (documentId: DocumentId) => queryCollectionKey("unlinked-mentions", documentId),
  documentGraphPrefix: () => queryCollectionKey("document-graph"),
  documentGraph: (documentId: DocumentId, depth = 2) =>
    queryCollectionKey("document-graph", documentId, depth),
  viewerContext: () => queryCollectionKey("viewer-context"),
  artifactRuntimeConfig: () => queryCollectionKey("artifact-runtime-config"),
  artifactsPrefix: () => queryCollectionKey("artifacts"),
  artifacts: (documentId: DocumentId) => queryCollectionKey("artifacts", documentId),
  artifactPrefix: () => queryCollectionKey("artifact"),
  artifact: (artifactId: DocumentArtifactId) => queryCollectionKey("artifact", artifactId),
  templatesPrefix: () => queryCollectionKey("templates"),
  templates: (kind?: DocumentKind) => queryCollectionKey("templates", { kind }),
  shareLinksPrefix: () => queryCollectionKey("share-links"),
  shareLinks: (documentId?: DocumentId) => queryCollectionKey("share-links", { documentId }),
  publicShare: (token: string) => queryCollectionKey("public-share", token),
  savedViews: () => queryCollectionKey("saved-views"),
  preferences: () => queryCollectionKey("preferences"),
  aiSettings: () => queryCollectionKey("ai-settings"),
  searchIndexStatus: () => queryCollectionKey("search-index-status"),
  contextPacks: () => queryCollectionKey("context-packs"),
  contextPackPrefix: () => queryCollectionKey("context-pack"),
  contextPack: (slug: string, maxTokens?: number) =>
    queryCollectionKey("context-pack", slug, { maxTokens }),
  contextPackAdhoc: (request: RenderAdhocContextPackInput) =>
    queryCollectionKey("context-pack", "adhoc", request),
  connectStatus: () => queryCollectionKey("connect-status"),
  auditLogsPrefix: () => queryCollectionKey("audit-logs"),
  auditLogs: (filter: AuditLogListFilter = {}) => queryCollectionKey("audit-logs", filter),
  auditBatchesPrefix: () => queryCollectionKey("audit-batches"),
  auditBatches: (limit = 20) => queryCollectionKey("audit-batches", limit),
  calendarSubscriptions: () => queryCollectionKey("calendar-subscriptions"),
  calendarEventsPrefix: () => queryCollectionKey("calendar-events"),
  calendarEvents: (filter: ListCalendarEventsQuery) => queryCollectionKey("calendar-events", filter),
  pdfAssets: () => queryCollectionKey("pdf-assets"),
  pdfAssetByDocumentPrefix: () => queryCollectionKey("pdf-asset-doc"),
  pdfAssetByDocument: (documentId: DocumentId) => queryCollectionKey("pdf-asset-doc", documentId),
  pdfAsset: (assetId: DocumentAssetId) => queryCollectionKey("pdf-asset", assetId),
  rssFeeds: () => queryCollectionKey("rss-feeds"),
  ingestWebhooks: () => queryCollectionKey("ingest-webhooks"),
  outlineNodeSearch: (query: string) => queryCollectionKey("outline-node-search", query),
  outlineNodeRoot: (nodeId: OutlineNodeId) => queryCollectionKey("outline-node", nodeId),
  workspaceGraphPrefix: () => queryCollectionKey("workspace-graph"),
  workspaceGraph: (filter: WorkspaceGraphQuery = {}) => queryCollectionKey("workspace-graph", filter),
  publicSites: () => queryCollectionKey("public-sites"),
  publicSitePrefix: () => queryCollectionKey("public-site"),
  publicSite: (slug: string) => queryCollectionKey("public-site", slug),
  publicSiteDocPrefix: () => queryCollectionKey("public-site-doc"),
  publicSiteDoc: (slug: string, docSlug: string) => queryCollectionKey("public-site-doc", slug, docSlug),
  briefingJobs: () => queryCollectionKey("briefing-jobs"),
  briefingRunsPrefix: () => queryCollectionKey("briefing-runs"),
  briefingRuns: (filter: ListBriefingRunsParams = {}) => queryCollectionKey("briefing-runs", filter),
  bridgeSessionsPrefix: () => queryCollectionKey("bridge-sessions"),
  bridgeSessions: (filter: ListBridgeSessionsInput = {}) => queryCollectionKey("bridge-sessions", filter),
  wakeEventsPrefix: () => queryCollectionKey("wake-events"),
  wakeEvents: (filter: PollWakeEventsInput = {}) => queryCollectionKey("wake-events", filter),
};
