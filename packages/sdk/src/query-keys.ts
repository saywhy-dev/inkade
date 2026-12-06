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
  InkadeEntityKind,
  InkadeEvent,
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
  spacesPrefix: () => collection("spaces"),
  spaces: (includeArchived = false) =>
    collection("spaces", { includeArchived }),
  space: (spaceId: SpaceId) => collection("space", spaceId),
  spaceSchemas: () => collection("space-schemas"),
  spaceSchemaPrefix: () => collection("space-schema"),
  spaceSchema: (spaceId: SpaceId, templateId?: TemplateId) =>
    collection("space-schema", spaceId, { templateId }),
  viewQueryPrefix: () => collection("view-query"),
  viewQuery: (input: ViewQueryRequestInput) =>
    collection("view-query", input),
  documentsPrefix: () => collection("documents"),
  documents: (filter: DocumentListFilter = {}) =>
    collection("documents", filter),
  documentPrefix: () => collection("document"),
  document: (documentId: DocumentId) => collection("document", documentId),
  dailyPrefix: () => collection("daily"),
  dailyOutline: (date: string) => collection("daily", date),
  outlineNodesPrefix: () => collection("outline-nodes"),
  outlineNodes: (documentId: DocumentId) =>
    collection("outline-nodes", documentId),
  revisionsPrefix: () => collection("revisions"),
  revisions: (documentId: DocumentId) =>
    collection("revisions", documentId),
  revisionDiffPrefix: () => collection("revision-diff"),
  revisionDiff: (documentId: DocumentId, fromVersion: number, toVersion: number) =>
    collection("revision-diff", documentId, fromVersion, toVersion),
  backlinksPrefix: () => collection("backlinks"),
  backlinks: (documentId: DocumentId) =>
    collection("backlinks", documentId),
  threadBindingsPrefix: () => collection("thread-bindings"),
  threadBindings: (filter: ThreadBindingListFilter = {}) =>
    collection("thread-bindings", filter),
  searchPrefix: () => collection("search"),
  search: (query: string, spaceId?: SpaceId, kind?: DocumentKind, tag?: string) =>
    collection("search", { query, spaceId, kind, tag }),
  semanticSearchPrefix: () => collection("semantic-search"),
  semanticSearch: (
    query: string,
    mode: SemanticSearchMode = "hybrid",
    spaceId?: SpaceId,
    kind?: DocumentKind,
    tag?: string,
  ) =>
    collection("semantic-search", { query, mode, spaceId, kind, tag }),
  relatedDocumentsPrefix: () => collection("related-documents"),
  relatedDocuments: (documentId: DocumentId, limit = 10) =>
    collection("related-documents", documentId, limit),
  tokens: () => collection("tokens"),
  scopeRules: () => collection("scope-rules"),
  attachment: (attachmentId: AttachmentId) =>
    collection("attachment", attachmentId),
  attachmentsPrefix: () => collection("attachments"),
  attachments: (filter: { documentId?: DocumentId; orphanOnly?: boolean } = {}) =>
    collection("attachments", filter),
  workspaceSummary: () => collection("workspace-summary"),
  storageBuckets: () => collection("storage-buckets"),
  threadConflictsPrefix: () => collection("thread-conflicts"),
  threadConflicts: (documentId?: DocumentId) =>
    collection("thread-conflicts", { documentId }),
  tasksPrefix: () => collection("tasks"),
  tasks: (filter: TaskListFilter = {}) => collection("tasks", filter),
  unlinkedMentionsPrefix: () => collection("unlinked-mentions"),
  unlinkedMentions: (documentId: DocumentId) =>
    collection("unlinked-mentions", documentId),
  documentGraphPrefix: () => collection("document-graph"),
  documentGraph: (documentId: DocumentId, depth = 2) =>
    collection("document-graph", documentId, depth),
  highlightsPrefix: () => collection("highlights"),
  highlights: (documentId: DocumentId) =>
    collection("highlights", documentId),
  commentThreadsPrefix: (documentId?: DocumentId) =>
    documentId ? collection("comment-threads", documentId) : collection("comment-threads"),
  commentThreads: (documentId: DocumentId, status: HighlightStatus | "all" = "all") =>
    collection("comment-threads", documentId, { status }),
  highlightCommentsPrefix: () => collection("highlight-comments"),
  highlightComments: (highlightId: HighlightId) =>
    collection("highlight-comments", highlightId),
  viewerContext: () => collection("viewer-context"),
  artifactRuntimeConfig: () => collection("artifact-runtime-config"),
  artifactsPrefix: () => collection("artifacts"),
  artifacts: (documentId: DocumentId) => collection("artifacts", documentId),
  artifactPrefix: () => collection("artifact"),
  artifact: (artifactId: DocumentArtifactId) =>
    collection("artifact", artifactId),
  templatesPrefix: () => collection("templates"),
  templates: (kind?: DocumentKind) =>
    collection("templates", { kind }),
  shareLinksPrefix: () => collection("share-links"),
  shareLinks: (documentId?: DocumentId) =>
    collection("share-links", { documentId }),
  publicShare: (token: string) =>
    collection("public-share", token),
  savedViews: () => collection("saved-views"),
  preferences: () => collection("preferences"),
  aiSettings: () => collection("ai-settings"),
  searchIndexStatus: () => collection("search-index-status"),
  contextPacks: () => collection("context-packs"),
  contextPackPrefix: () => collection("context-pack"),
  contextPack: (slug: string, maxTokens?: number) =>
    collection("context-pack", slug, { maxTokens }),
  connectStatus: () => collection("connect-status"),
  auditLogsPrefix: () => collection("audit-logs"),
  auditLogs: (filter: AuditLogListFilter = {}) =>
    collection("audit-logs", filter),
  auditBatchesPrefix: () => collection("audit-batches"),
  auditBatches: (limit = 20) => collection("audit-batches", limit),
  calendarSubscriptions: () => collection("calendar-subscriptions"),
  calendarEventsPrefix: () => collection("calendar-events"),
  calendarEvents: (filter: ListCalendarEventsQuery) =>
    collection("calendar-events", filter),
  pdfAssets: () => collection("pdf-assets"),
  pdfAssetByDocumentPrefix: () => collection("pdf-asset-doc"),
  pdfAssetByDocument: (documentId: DocumentId) =>
    collection("pdf-asset-doc", documentId),
  pdfAsset: (assetId: DocumentAssetId) => collection("pdf-asset", assetId),
  rssFeeds: () => collection("rss-feeds"),
  ingestWebhooks: () => collection("ingest-webhooks"),
  outlineNodeSearch: (query: string) =>
    collection("outline-node-search", query),
  outlineNodeRoot: (nodeId: OutlineNodeId) =>
    collection("outline-node", nodeId),
  workspaceGraphPrefix: () => collection("workspace-graph"),
  workspaceGraph: (filter: WorkspaceGraphQuery = {}) =>
    collection("workspace-graph", filter),
  publicSites: () => collection("public-sites"),
  publicSitePrefix: () => collection("public-site"),
  publicSite: (slug: string) => collection("public-site", slug),
  publicSiteDocPrefix: () => collection("public-site-doc"),
  publicSiteDoc: (slug: string, docSlug: string) =>
    collection("public-site-doc", slug, docSlug),
  briefingJobs: () => collection("briefing-jobs"),
  briefingRunsPrefix: () => collection("briefing-runs"),
  briefingRuns: (filter: ListBriefingRunsParams = {}) =>
    collection("briefing-runs", filter),
  bridgeSessionsPrefix: () => collection("bridge-sessions"),
  bridgeSessions: (filter: ListBridgeSessionsInput = {}) =>
    collection("bridge-sessions", filter),
  wakeEventsPrefix: () => collection("wake-events"),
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
    return invalidate(sink, [inkadeQueryKeys.wakeEvents(), inkadeQueryKeys.threadBindingsPrefix()]);
  },
};

export type EntityInvalidationHandler = (
  sink: InvalidationSink,
  event: InkadeEvent<"entity.changed">,
) => void;

export const ENTITY_INVALIDATION_DISPATCH: Readonly<
  Record<InkadeEntityKind, EntityInvalidationHandler>
> = {
  space: (sink) => {
    inkadeInvalidations.spaceChanged(sink);
  },
  space_schema: (sink) => {
    inkadeInvalidations.spaceSchemaChanged(sink);
  },
  document: (sink, event) => {
    inkadeInvalidations.documentChanged(sink, {
      ...(event.documentId ? { documentId: event.documentId } : {}),
      ...(event.documentKind ? { kind: event.documentKind } : {}),
    });
  },
  calendar_subscription: (sink) => {
    inkadeInvalidations.calendarChanged(sink);
  },
  outline: (sink, event) => {
    inkadeInvalidations.outlineChanged(sink, event.documentId);
  },
  thread_binding: (sink) => {
    inkadeInvalidations.threadBindingChanged(sink);
  },
  highlight: (sink, event) => {
    const { action, highlightId } = event.payload;
    inkadeInvalidations.highlightChanged(sink, {
      ...(event.documentId ? { documentId: event.documentId } : {}),
      ...((action === "commented" || action === "resolved") && highlightId
        ? { highlightId }
        : {}),
    });
  },
  template: (sink) => {
    inkadeInvalidations.templateChanged(sink);
  },
  share_link: (sink) => {
    inkadeInvalidations.shareLinkChanged(sink);
  },
  saved_view: (sink) => {
    inkadeInvalidations.savedViewChanged(sink);
  },
  token: (sink) => {
    inkadeInvalidations.tokenChanged(sink);
  },
  preferences: (sink) => {
    inkadeInvalidations.preferencesChanged(sink);
  },
  context_pack: (sink) => {
    inkadeInvalidations.contextPackChanged(sink);
  },
  document_asset: (sink, event) => {
    const targetDocId = event.payload.relatedDocumentId ?? event.documentId;
    inkadeInvalidations.pdfAssetChanged(sink, {
      ...(event.payload.entityId ? { assetId: event.payload.entityId as DocumentAssetId } : {}),
      ...(targetDocId ? { documentId: targetDocId } : {}),
    });
  },
  document_artifact: (sink, event) => {
    const targetDocId = event.payload.relatedDocumentId ?? event.documentId;
    inkadeInvalidations.artifactChanged(sink, {
      ...(event.payload.entityId
        ? { artifactId: event.payload.entityId as DocumentArtifactId }
        : {}),
      ...(targetDocId ? { documentId: targetDocId } : {}),
    });
  },
  rss_feed: (sink) => {
    inkadeInvalidations.rssFeedChanged(sink);
  },
  ingest_webhook: (sink) => {
    inkadeInvalidations.ingestWebhookChanged(sink);
  },
  briefing_job: (sink) => {
    inkadeInvalidations.briefingChanged(sink);
  },
  briefing_run: (sink, event) => {
    inkadeInvalidations.briefingChanged(sink);
    if (event.payload.action === "succeeded") {
      inkadeInvalidations.documentChanged(sink, {
        ...(event.documentId ? { documentId: event.documentId } : {}),
      });
      inkadeInvalidations.outlineChanged(sink, event.documentId);
      inkadeInvalidations.auditChanged(sink);
    } else if (event.payload.action === "failed") {
      inkadeInvalidations.auditChanged(sink);
    }
  },
};
