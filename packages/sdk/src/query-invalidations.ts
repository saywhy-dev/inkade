import type {
  DocumentArtifactId,
  DocumentAssetId,
  DocumentId,
  DocumentKind,
  HighlightId,
  SpaceId,
  WorkspaceId,
} from "@inkade/core";
import { inkadeQueryKeys, queryCollectionKey } from "./query-keys.ts";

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
  /** Workspace list & current principal summary after tenant create/rename/delete/accept. */
  workspacesChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [inkadeQueryKeys.workspaces(), inkadeQueryKeys.whoami()]);
  },

  /** Workspace membership list + workspace summary counters (member count). */
  workspaceMembersChanged(sink: InvalidationSink, workspaceId?: WorkspaceId): readonly unknown[] {
    return invalidate(sink, [
      workspaceId
        ? inkadeQueryKeys.workspaceMembers(workspaceId)
        : inkadeQueryKeys.workspaceMembersPrefix(),
      inkadeQueryKeys.workspaces(),
    ]);
  },

  /** Workspace invitation list and optional token preview cache. */
  workspaceInvitationsChanged(
    sink: InvalidationSink,
    workspaceId?: WorkspaceId,
    token?: string,
  ): readonly unknown[] {
    return invalidate(sink, [
      workspaceId
        ? inkadeQueryKeys.workspaceInvitations(workspaceId)
        : inkadeQueryKeys.workspaceInvitationsPrefix(),
      token ? inkadeQueryKeys.invitationPreview(token) : inkadeQueryKeys.invitationPreviewPrefix(),
    ]);
  },

  /** Active account sessions after session revoke or password rotation. */
  accountSessionsChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [inkadeQueryKeys.accountSessions()]);
  },

  /** Workspace totals shown in sidebars and storage panels. */
  workspaceCounters(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [
      queryCollectionKey("workspace-summary"),
      queryCollectionKey("storage-buckets"),
      inkadeQueryKeys.tags(),
      inkadeQueryKeys.spaceSummaryPrefix(),
      inkadeQueryKeys.inboxFeedPrefix(),
    ]);
  },

  /** Full-text, unified, and vector search results plus their index status. */
  searchIndex(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [
      queryCollectionKey("search"),
      queryCollectionKey("unified-search"),
      queryCollectionKey("semantic-search"),
      queryCollectionKey("search-index-status"),
    ]);
  },

  /** Home graph and per-document graphs. */
  graph(sink: InvalidationSink, documentId?: DocumentId): readonly unknown[] {
    return invalidate(sink, [
      queryCollectionKey("workspace-graph"),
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
      queryCollectionKey("documents"),
      queryCollectionKey("view-query"),
      queryCollectionKey("tasks"),
      queryCollectionKey("search"),
      queryCollectionKey("unified-search"),
      queryCollectionKey("semantic-search"),
      queryCollectionKey("workspace-highlights"),
      queryCollectionKey("workspace-graph"),
      queryCollectionKey("workspace-summary"),
      queryCollectionKey("storage-buckets"),
      inkadeQueryKeys.tags(),
      inkadeQueryKeys.spaceSummaryPrefix(),
      inkadeQueryKeys.inboxFeedPrefix(),
      ...(documentId
        ? [
            inkadeQueryKeys.document(documentId),
            inkadeQueryKeys.revisions(documentId),
            inkadeQueryKeys.backlinks(documentId),
          ]
        : []),
      ...(kind === "outline" ? [queryCollectionKey("daily")] : []),
    ]);
  },

  /** Outline tree edits: the tree, the document header and the task index. */
  outlineChanged(sink: InvalidationSink, documentId?: DocumentId): readonly unknown[] {
    return invalidate(sink, [
      queryCollectionKey("daily"),
      queryCollectionKey("tasks"),
      queryCollectionKey("view-query"),
      inkadeQueryKeys.spaceSummaryPrefix(),
      ...(documentId
        ? [inkadeQueryKeys.outlineNodes(documentId), inkadeQueryKeys.document(documentId)]
        : []),
    ]);
  },

  spaceChanged(sink: InvalidationSink, spaceId?: SpaceId): readonly unknown[] {
    return invalidate(sink, [
      queryCollectionKey("spaces"),
      queryCollectionKey("view-query"),
      queryCollectionKey("workspace-graph"),
      queryCollectionKey("workspace-summary"),
      inkadeQueryKeys.spaceSummaryPrefix(),
      ...(spaceId ? [inkadeQueryKeys.space(spaceId), inkadeQueryKeys.spaceSummary(spaceId)] : []),
    ]);
  },

  spaceSchemaChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [
      inkadeQueryKeys.spaceSchemas(),
      queryCollectionKey("space-schema"),
      queryCollectionKey("view-query"),
    ]);
  },

  taskChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [
      queryCollectionKey("tasks"),
      queryCollectionKey("view-query"),
      queryCollectionKey("workspace-summary"),
      inkadeQueryKeys.spaceSummaryPrefix(),
    ]);
  },

  threadBindingChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [
      queryCollectionKey("thread-bindings"),
      queryCollectionKey("thread-conflicts"),
      queryCollectionKey("bridge-sessions"),
      inkadeQueryKeys.spaceSummaryPrefix(),
      inkadeQueryKeys.inboxFeedPrefix(),
    ]);
  },

  highlightChanged(
    sink: InvalidationSink,
    scope: HighlightChangeScope = {},
  ): readonly unknown[] {
    const { documentId, highlightId } = scope;
    return invalidate(sink, [
      queryCollectionKey("workspace-highlights"),
      inkadeQueryKeys.spaceSummaryPrefix(),
      inkadeQueryKeys.inboxFeedPrefix(),
      ...(documentId
        ? [inkadeQueryKeys.highlights(documentId), queryCollectionKey("comment-threads", documentId)]
        : [queryCollectionKey("highlights"), queryCollectionKey("comment-threads")]),
      ...(highlightId ? [inkadeQueryKeys.highlightComments(highlightId)] : []),
    ]);
  },

  briefingChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [
      inkadeQueryKeys.briefingJobs(),
      queryCollectionKey("briefing-runs"),
    ]);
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
      queryCollectionKey("context-pack"),
      inkadeQueryKeys.connectStatus(),
    ]);
  },

  calendarChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [
      inkadeQueryKeys.calendarSubscriptions(),
      queryCollectionKey("calendar-events"),
    ]);
  },

  shareLinkChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [queryCollectionKey("share-links")]);
  },

  savedViewChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [inkadeQueryKeys.savedViews()]);
  },

  templateChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [queryCollectionKey("templates")]);
  },

  auditChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [
      queryCollectionKey("audit-logs"),
      queryCollectionKey("audit-batches"),
    ]);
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
      ...(scope.documentId ? [inkadeQueryKeys.pdfAssetByDocument(scope.documentId)] : []),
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

  tagsChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [
      inkadeQueryKeys.tags(),
      inkadeQueryKeys.documentsPrefix(),
      inkadeQueryKeys.viewQueryPrefix(),
      inkadeQueryKeys.tasksPrefix(),
      inkadeQueryKeys.searchPrefix(),
      inkadeQueryKeys.unifiedSearchPrefix(),
      inkadeQueryKeys.semanticSearchPrefix(),
      inkadeQueryKeys.workspaceHighlightsPrefix(),
      inkadeQueryKeys.workspaceGraphPrefix(),
      inkadeQueryKeys.workspaceSummary(),
      inkadeQueryKeys.spaceSummaryPrefix(),
      inkadeQueryKeys.inboxFeedPrefix(),
    ]);
  },

  attachmentBound(sink: InvalidationSink, documentId?: DocumentId): readonly unknown[] {
    return invalidate(sink, [
      inkadeQueryKeys.attachmentsPrefix(),
      ...(documentId ? [inkadeQueryKeys.document(documentId)] : []),
    ]);
  },

  inboxFeedChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [inkadeQueryKeys.inboxFeedPrefix()]);
  },
};
