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
  HighlightId,
  HighlightStatus,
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
} from "@inkade/core";
import type { ListBriefingRunsParams } from "./resources/briefings.ts";

export interface DocumentListFilter {
  readonly spaceId?: SpaceId | undefined;
  readonly kind?: DocumentKind | undefined;
  readonly tag?: string | undefined;
  readonly pinnedOnly?: boolean | undefined;
  readonly includeTrashed?: boolean | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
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
function collection(...segments: readonly unknown[]): readonly unknown[] {
  return [...QUERY_ROOT, ...segments];
}

export const inkadeQueryKeys = {
  all: QUERY_ROOT,
  bootstrap: () => collection("bootstrap"),
  whoami: () => collection("whoami"),
  spaces: (includeArchived = false) =>
    collection("spaces", { includeArchived }),
  space: (spaceId: SpaceId) => collection("space", spaceId),
  spaceSchemas: () => collection("space-schemas"),
  spaceSchema: (spaceId: SpaceId, templateId?: TemplateId) =>
    collection("space-schema", spaceId, { templateId }),
  viewQuery: (input: ViewQueryRequestInput) =>
    collection("view-query", input),
  documents: (filter: DocumentListFilter = {}) =>
    collection("documents", filter),
  document: (documentId: DocumentId) => collection("document", documentId),
  dailyOutline: (date: string) => collection("daily", date),
  outlineNodes: (documentId: DocumentId) =>
    collection("outline-nodes", documentId),
  revisions: (documentId: DocumentId) =>
    collection("revisions", documentId),
  revisionDiff: (documentId: DocumentId, fromVersion: number, toVersion: number) =>
    collection("revision-diff", documentId, fromVersion, toVersion),
  backlinks: (documentId: DocumentId) =>
    collection("backlinks", documentId),
  threadBindings: (filter: ThreadBindingListFilter = {}) =>
    collection("thread-bindings", filter),
  search: (query: string, spaceId?: SpaceId, kind?: DocumentKind, tag?: string) =>
    collection("search", { query, spaceId, kind, tag }),
  semanticSearch: (
    query: string,
    mode: SemanticSearchMode = "hybrid",
    spaceId?: SpaceId,
    kind?: DocumentKind,
    tag?: string,
  ) =>
    collection("semantic-search", { query, mode, spaceId, kind, tag }),
  relatedDocuments: (documentId: DocumentId, limit = 10) =>
    collection("related-documents", documentId, limit),
  tokens: () => collection("tokens"),
  scopeRules: () => collection("scope-rules"),
  attachment: (attachmentId: AttachmentId) =>
    collection("attachment", attachmentId),
  attachments: (filter: { documentId?: DocumentId; orphanOnly?: boolean } = {}) =>
    collection("attachments", filter),
  workspaceSummary: () => collection("workspace-summary"),
  storageBuckets: () => collection("storage-buckets"),
  threadConflicts: (documentId?: DocumentId) =>
    collection("thread-conflicts", { documentId }),
  tasks: (filter: TaskListFilter = {}) => collection("tasks", filter),
  unlinkedMentions: (documentId: DocumentId) =>
    collection("unlinked-mentions", documentId),
  documentGraph: (documentId: DocumentId, depth = 2) =>
    collection("document-graph", documentId, depth),
  highlights: (documentId: DocumentId) =>
    collection("highlights", documentId),
  commentThreads: (documentId: DocumentId, status: HighlightStatus | "all" = "all") =>
    collection("comment-threads", documentId, { status }),
  highlightComments: (highlightId: HighlightId) =>
    collection("highlight-comments", highlightId),
  viewerContext: () => collection("viewer-context"),
  artifactRuntimeConfig: () => collection("artifact-runtime-config"),
  artifacts: (documentId: DocumentId) => collection("artifacts", documentId),
  artifact: (artifactId: DocumentArtifactId) =>
    collection("artifact", artifactId),
  templates: (kind?: DocumentKind) =>
    collection("templates", { kind }),
  shareLinks: (documentId?: DocumentId) =>
    collection("share-links", { documentId }),
  publicShare: (token: string) =>
    collection("public-share", token),
  savedViews: () => collection("saved-views"),
  preferences: () => collection("preferences"),
  aiSettings: () => collection("ai-settings"),
  searchIndexStatus: () => collection("search-index-status"),
  contextPacks: () => collection("context-packs"),
  contextPack: (slug: string, maxTokens?: number) =>
    collection("context-pack", slug, { maxTokens }),
  connectStatus: () => collection("connect-status"),
  auditLogs: (filter: AuditLogListFilter = {}) =>
    collection("audit-logs", filter),
  auditBatches: (limit = 20) => collection("audit-batches", limit),
  calendarSubscriptions: () => collection("calendar-subscriptions"),
  calendarEvents: (filter: ListCalendarEventsQuery) =>
    collection("calendar-events", filter),
  pdfAssets: () => collection("pdf-assets"),
  pdfAssetByDocument: (documentId: DocumentId) =>
    collection("pdf-asset-doc", documentId),
  pdfAsset: (assetId: DocumentAssetId) => collection("pdf-asset", assetId),
  rssFeeds: () => collection("rss-feeds"),
  ingestWebhooks: () => collection("ingest-webhooks"),
  outlineNodeSearch: (query: string) =>
    collection("outline-node-search", query),
  outlineNodeRoot: (nodeId: OutlineNodeId) =>
    collection("outline-node", nodeId),
  workspaceGraph: (filter: WorkspaceGraphQuery = {}) =>
    collection("workspace-graph", filter),
  publicSites: () => collection("public-sites"),
  publicSite: (slug: string) => collection("public-site", slug),
  publicSiteDoc: (slug: string, docSlug: string) =>
    collection("public-site-doc", slug, docSlug),
  briefingJobs: () => collection("briefing-jobs"),
  briefingRuns: (filter: ListBriefingRunsParams = {}) =>
    collection("briefing-runs", filter),
  bridgeSessions: (filter: ListBridgeSessionsInput = {}) =>
    collection("bridge-sessions", filter),
  wakeEvents: (filter: PollWakeEventsInput = {}) =>
    collection("wake-events", filter),
};

/**
 * Anything that can invalidate cache entries. Structurally satisfied by TanStack Query's
 * `QueryClient` and by `Pick<QueryClient, "invalidateQueries">`, so this module stays free of
 * a runtime react-query dependency.
 */
export interface InvalidationSink {
  invalidateQueries(filters: { readonly queryKey: readonly unknown[] }): unknown;
}

/** Fires every prefix invalidation and returns the pending work, so callers may await it. */
function invalidate(
  sink: InvalidationSink,
  keys: readonly (readonly unknown[])[],
): readonly unknown[] {
  return keys.map((queryKey) => sink.invalidateQueries({ queryKey }));
}

export interface DocumentChangeScope {
  readonly documentId?: DocumentId | undefined;
  readonly kind?: DocumentKind | undefined;
}

export interface HighlightChangeScope {
  readonly documentId?: DocumentId | undefined;
  readonly highlightId?: HighlightId | undefined;
}

/**
 * The single cache-invalidation contract shared by local mutations and live SSE events.
 *
 * Every local write and every server event that means "X changed" in the same way calls the same
 * closure, otherwise the two paths drift and a view shows stale data depending on whether it was
 * the writer or an observer.
 */
export const inkadeInvalidations = {
  /** Workspace totals shown in sidebars and storage panels. */
  workspaceCounters(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [collection("workspace-summary"), collection("storage-buckets")]);
  },

  /** Full-text and vector search results plus their index status. */
  searchIndex(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [
      collection("search"),
      collection("semantic-search"),
      collection("search-index-status"),
    ]);
  },

  /** Home graph and per-document graphs. */
  graph(sink: InvalidationSink, documentId?: DocumentId): readonly unknown[] {
    return invalidate(sink, [
      collection("workspace-graph"),
      ...(documentId ? [inkadeQueryKeys.documentGraph(documentId)] : []),
    ]);
  },

  /** One document and every list that ranks, filters or counts documents. */
  documentChanged(
    sink: InvalidationSink,
    scope: DocumentChangeScope = {},
  ): readonly unknown[] {
    const { documentId, kind } = scope;
    return invalidate(sink, [
      collection("documents"),
      collection("view-query"),
      collection("tasks"),
      collection("search"),
      collection("semantic-search"),
      collection("workspace-graph"),
      collection("workspace-summary"),
      collection("storage-buckets"),
      ...(documentId
        ? [
            inkadeQueryKeys.document(documentId),
            inkadeQueryKeys.revisions(documentId),
            inkadeQueryKeys.backlinks(documentId),
          ]
        : []),
      ...(kind === "outline" ? [collection("daily")] : []),
    ]);
  },

  /** Outline tree edits: the tree, the document header and the task index. */
  outlineChanged(sink: InvalidationSink, documentId?: DocumentId): readonly unknown[] {
    return invalidate(sink, [
      collection("daily"),
      collection("tasks"),
      collection("view-query"),
      ...(documentId
        ? [
            inkadeQueryKeys.outlineNodes(documentId),
            inkadeQueryKeys.document(documentId),
          ]
        : []),
    ]);
  },

  spaceChanged(sink: InvalidationSink, spaceId?: SpaceId): readonly unknown[] {
    return invalidate(sink, [
      collection("spaces"),
      collection("view-query"),
      collection("workspace-graph"),
      collection("workspace-summary"),
      ...(spaceId ? [inkadeQueryKeys.space(spaceId)] : []),
    ]);
  },

  spaceSchemaChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [
      inkadeQueryKeys.spaceSchemas(),
      collection("space-schema"),
      collection("view-query"),
    ]);
  },

  taskChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [
      collection("tasks"),
      collection("view-query"),
      collection("workspace-summary"),
    ]);
  },

  threadBindingChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [
      collection("thread-bindings"),
      collection("thread-conflicts"),
      collection("bridge-sessions"),
    ]);
  },

  highlightChanged(
    sink: InvalidationSink,
    scope: HighlightChangeScope = {},
  ): readonly unknown[] {
    const { documentId, highlightId } = scope;
    return invalidate(sink, [
      ...(documentId
        ? [inkadeQueryKeys.highlights(documentId), collection("comment-threads", documentId)]
        : [collection("highlights"), collection("comment-threads")]),
      ...(highlightId ? [inkadeQueryKeys.highlightComments(highlightId)] : []),
    ]);
  },

  briefingChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [inkadeQueryKeys.briefingJobs(), collection("briefing-runs")]);
  },

  tokenChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [
      inkadeQueryKeys.tokens(),
      inkadeQueryKeys.whoami(),
      inkadeQueryKeys.connectStatus(),
    ]);
  },

  preferencesChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [inkadeQueryKeys.preferences()]);
  },

  contextPackChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [
      inkadeQueryKeys.contextPacks(),
      collection("context-pack"),
      inkadeQueryKeys.connectStatus(),
    ]);
  },

  calendarChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [
      inkadeQueryKeys.calendarSubscriptions(),
      collection("calendar-events"),
    ]);
  },

  shareLinkChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [collection("share-links")]);
  },

  savedViewChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [inkadeQueryKeys.savedViews()]);
  },

  templateChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [collection("templates")]);
  },

  auditChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [collection("audit-logs"), collection("audit-batches")]);
  },

  pdfAssetChanged(
    sink: InvalidationSink,
    scope: {
      readonly assetId?: DocumentAssetId | undefined;
      readonly documentId?: DocumentId | undefined;
    } = {},
  ): readonly unknown[] {
    return invalidate(sink, [
      inkadeQueryKeys.pdfAssets(),
      ...(scope.assetId ? [inkadeQueryKeys.pdfAsset(scope.assetId)] : []),
      ...(scope.documentId
        ? [inkadeQueryKeys.pdfAssetByDocument(scope.documentId)]
        : []),
    ]);
  },

  artifactChanged(
    sink: InvalidationSink,
    scope: {
      readonly artifactId?: DocumentArtifactId | undefined;
      readonly documentId?: DocumentId | undefined;
    } = {},
  ): readonly unknown[] {
    return invalidate(sink, [
      ...(scope.documentId ? [inkadeQueryKeys.artifacts(scope.documentId)] : []),
      ...(scope.artifactId ? [inkadeQueryKeys.artifact(scope.artifactId)] : []),
    ]);
  },

  rssFeedChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [inkadeQueryKeys.rssFeeds()]);
  },

  ingestWebhookChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [inkadeQueryKeys.ingestWebhooks()]);
  },

  publicSiteChanged(sink: InvalidationSink, slug?: string): readonly unknown[] {
    return invalidate(sink, [
      inkadeQueryKeys.publicSites(),
      ...(slug ? [inkadeQueryKeys.publicSite(slug)] : []),
    ]);
  },

  bridgeSessionChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [inkadeQueryKeys.bridgeSessions()]);
  },

  wakeChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [inkadeQueryKeys.wakeEvents(), collection("thread-bindings")]);
  },
};
