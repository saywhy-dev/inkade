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
  HighlightColor,
  HighlightId,
  HighlightStatus,
  InboxFeedQuery,
  ListBridgeSessionsInput,
  ListCalendarEventsQuery,
  OutlineNodeId,
  PollWakeEventsInput,
  SemanticSearchMode,
  SpaceId,
  TaskBucket,
  TaskPriority,
  TaskSourceEngine,
  TemplateId,
  ViewQueryRequestInput,
  WorkspaceGraphQuery,
  WorkspaceId,
} from "@inkade/core";
import type { ListBriefingRunsParams } from "./resources/briefings.ts";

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

export interface WorkspaceHighlightsListFilter {
  readonly spaceId?: SpaceId | undefined;
  readonly tag?: string | undefined;
  readonly color?: HighlightColor | undefined;
  readonly status?: HighlightStatus | undefined;
  readonly kind?: DocumentKind | undefined;
  readonly query?: string | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export interface UnifiedSearchQueryFilter {
  readonly query: string;
  readonly spaceId?: SpaceId | undefined;
  readonly kind?: DocumentKind | undefined;
  readonly tag?: string | undefined;
  readonly limit?: number | undefined;
}

export interface ThreadBindingListFilter {
  readonly documentId?: DocumentId | undefined;
  readonly nodeId?: OutlineNodeId | undefined;
  readonly status?: AdeThreadStatus | undefined;
}

export interface TaskListFilter {
  readonly status?: "open" | "completed" | "all" | undefined;
  readonly sourceEngine?: TaskSourceEngine | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly docId?: DocumentId | undefined;
  readonly tag?: string | undefined;
  readonly priority?: TaskPriority | undefined;
  readonly bucket?: TaskBucket | undefined;
  readonly scheduledDate?: string | undefined;
  readonly dueDate?: string | undefined;
  readonly includeAnytime?: boolean | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export interface AuditLogListFilter {
  readonly tokenId?: ApiTokenId | undefined;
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
  spaceSchemas: () => queryCollectionKey("space-schemas"),
  spaceSchemaPrefix: () => queryCollectionKey("space-schema"),
  spaceSchema: (spaceId: SpaceId, templateId?: TemplateId) =>
    queryCollectionKey("space-schema", spaceId, { templateId }),
  viewQueryPrefix: () => queryCollectionKey("view-query"),
  viewQuery: (input: ViewQueryRequestInput) => queryCollectionKey("view-query", input),
  documentsPrefix: () => queryCollectionKey("documents"),
  documents: (filter: DocumentListFilter = {}) => queryCollectionKey("documents", filter),
  infiniteDocuments: (filter: DocumentListFilter = {}) =>
    queryCollectionKey("documents", filter, "infinite"),
  documentPrefix: () => queryCollectionKey("document"),
  document: (documentId: DocumentId) => queryCollectionKey("document", documentId),
  dailyPrefix: () => queryCollectionKey("daily"),
  dailyOutline: (date: string) => queryCollectionKey("daily", date),
  outlineNodesPrefix: () => queryCollectionKey("outline-nodes"),
  outlineNodes: (documentId: DocumentId) => queryCollectionKey("outline-nodes", documentId),
  revisionsPrefix: () => queryCollectionKey("revisions"),
  revisions: (documentId: DocumentId) => queryCollectionKey("revisions", documentId),
  revisionDiffPrefix: () => queryCollectionKey("revision-diff"),
  revisionDiff: (documentId: DocumentId, fromVersion: number, toVersion: number) =>
    queryCollectionKey("revision-diff", documentId, fromVersion, toVersion),
  backlinksPrefix: () => queryCollectionKey("backlinks"),
  backlinks: (documentId: DocumentId) => queryCollectionKey("backlinks", documentId),
  threadBindingsPrefix: () => queryCollectionKey("thread-bindings"),
  threadBindings: (filter: ThreadBindingListFilter = {}) =>
    queryCollectionKey("thread-bindings", filter),
  searchPrefix: () => queryCollectionKey("search"),
  search: (query: string, spaceId?: SpaceId, kind?: DocumentKind, tag?: string) =>
    queryCollectionKey("search", { query, spaceId, kind, tag }),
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
  ) => queryCollectionKey("semantic-search", { query, mode, spaceId, kind, tag }),
  relatedDocumentsPrefix: () => queryCollectionKey("related-documents"),
  relatedDocuments: (documentId: DocumentId, limit = 10) =>
    queryCollectionKey("related-documents", documentId, limit),
  tokens: () => queryCollectionKey("tokens"),
  scopeRules: () => queryCollectionKey("scope-rules"),
  attachment: (attachmentId: AttachmentId) => queryCollectionKey("attachment", attachmentId),
  attachmentsPrefix: () => queryCollectionKey("attachments"),
  attachments: (filter: { documentId?: DocumentId; orphanOnly?: boolean } = {}) =>
    queryCollectionKey("attachments", filter),
  workspaceSummary: () => queryCollectionKey("workspace-summary"),
  storageBuckets: () => queryCollectionKey("storage-buckets"),
  threadConflictsPrefix: () => queryCollectionKey("thread-conflicts"),
  threadConflicts: (documentId?: DocumentId) =>
    queryCollectionKey("thread-conflicts", { documentId }),
  tasksPrefix: () => queryCollectionKey("tasks"),
  tasks: (filter: TaskListFilter = {}) => queryCollectionKey("tasks", filter),
  unlinkedMentionsPrefix: () => queryCollectionKey("unlinked-mentions"),
  unlinkedMentions: (documentId: DocumentId) =>
    queryCollectionKey("unlinked-mentions", documentId),
  documentGraphPrefix: () => queryCollectionKey("document-graph"),
  documentGraph: (documentId: DocumentId, depth = 2) =>
    queryCollectionKey("document-graph", documentId, depth),
  highlightsPrefix: () => queryCollectionKey("highlights"),
  highlights: (documentId: DocumentId) => queryCollectionKey("highlights", documentId),
  workspaceHighlightsPrefix: () => queryCollectionKey("workspace-highlights"),
  workspaceHighlights: (filter: WorkspaceHighlightsListFilter = {}) =>
    queryCollectionKey("workspace-highlights", filter),
  commentThreadsPrefix: (documentId?: DocumentId) =>
    documentId
      ? queryCollectionKey("comment-threads", documentId)
      : queryCollectionKey("comment-threads"),
  commentThreads: (documentId: DocumentId, status: HighlightStatus | "all" = "all") =>
    queryCollectionKey("comment-threads", documentId, { status }),
  highlightCommentsPrefix: () => queryCollectionKey("highlight-comments"),
  highlightComments: (highlightId: HighlightId) =>
    queryCollectionKey("highlight-comments", highlightId),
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
  connectStatus: () => queryCollectionKey("connect-status"),
  auditLogsPrefix: () => queryCollectionKey("audit-logs"),
  auditLogs: (filter: AuditLogListFilter = {}) => queryCollectionKey("audit-logs", filter),
  auditBatchesPrefix: () => queryCollectionKey("audit-batches"),
  auditBatches: (limit = 20) => queryCollectionKey("audit-batches", limit),
  calendarSubscriptions: () => queryCollectionKey("calendar-subscriptions"),
  calendarEventsPrefix: () => queryCollectionKey("calendar-events"),
  calendarEvents: (filter: ListCalendarEventsQuery) =>
    queryCollectionKey("calendar-events", filter),
  pdfAssets: () => queryCollectionKey("pdf-assets"),
  pdfAssetByDocumentPrefix: () => queryCollectionKey("pdf-asset-doc"),
  pdfAssetByDocument: (documentId: DocumentId) => queryCollectionKey("pdf-asset-doc", documentId),
  pdfAsset: (assetId: DocumentAssetId) => queryCollectionKey("pdf-asset", assetId),
  rssFeeds: () => queryCollectionKey("rss-feeds"),
  ingestWebhooks: () => queryCollectionKey("ingest-webhooks"),
  outlineNodeSearch: (query: string) => queryCollectionKey("outline-node-search", query),
  outlineNodeRoot: (nodeId: OutlineNodeId) => queryCollectionKey("outline-node", nodeId),
  workspaceGraphPrefix: () => queryCollectionKey("workspace-graph"),
  workspaceGraph: (filter: WorkspaceGraphQuery = {}) =>
    queryCollectionKey("workspace-graph", filter),
  publicSites: () => queryCollectionKey("public-sites"),
  publicSitePrefix: () => queryCollectionKey("public-site"),
  publicSite: (slug: string) => queryCollectionKey("public-site", slug),
  publicSiteDocPrefix: () => queryCollectionKey("public-site-doc"),
  publicSiteDoc: (slug: string, docSlug: string) =>
    queryCollectionKey("public-site-doc", slug, docSlug),
  briefingJobs: () => queryCollectionKey("briefing-jobs"),
  briefingRunsPrefix: () => queryCollectionKey("briefing-runs"),
  briefingRuns: (filter: ListBriefingRunsParams = {}) =>
    queryCollectionKey("briefing-runs", filter),
  bridgeSessionsPrefix: () => queryCollectionKey("bridge-sessions"),
  bridgeSessions: (filter: ListBridgeSessionsInput = {}) =>
    queryCollectionKey("bridge-sessions", filter),
  wakeEventsPrefix: () => queryCollectionKey("wake-events"),
  wakeEvents: (filter: PollWakeEventsInput = {}) => queryCollectionKey("wake-events", filter),
};
