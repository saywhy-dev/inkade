import type {
  CustomEntityType,
  DocumentArtifactId,
  DocumentAssetId,
  DocumentId,
  DocumentKind,
  EntityCommentId,
  EntityRef,
  OpenEntityType,
  ProjectId,
  SpaceId,
  TaskId,
  WorkspaceId,
} from "@inkade/core";
import { inkadeQueryKeys, queryCollectionKey } from "./query-keys.ts";
import { CORE_ENTITY_TYPES, DOCUMENT_KINDS } from "@inkade/core/pure";

function isCustomEntityRefType(entityType: string): entityType is CustomEntityType {
  return entityType.startsWith("custom:");
}

export interface InvalidationOptions {
  readonly cancelRefetch?: boolean;
  readonly refetchType?: "all" | "none";
}

/**
 * Anything that can invalidate cache entries. Structurally satisfied by TanStack Query's
 * `QueryClient` and by `Pick<QueryClient, "invalidateQueries">`.
 */
export interface InvalidationSink {
  invalidateQueries(
    filters: {
      readonly queryKey: readonly unknown[];
      readonly refetchType?: "all" | "none";
    },
    options?: InvalidationOptions,
  ): unknown;
}

interface InspectableQueryEntry {
  readonly state?: {
    readonly fetchStatus?: unknown;
    readonly fetchMeta?: unknown;
  };
}

interface InspectableQueryCache {
  findAll(filters: { readonly queryKey: readonly unknown[] }): readonly InspectableQueryEntry[];
}

interface QueryCacheInspectableSink extends InvalidationSink {
  getQueryCache(): InspectableQueryCache;
}

function isQueryCacheInspectable(sink: InvalidationSink): sink is QueryCacheInspectableSink {
  return "getQueryCache" in sink && typeof sink.getQueryCache === "function";
}

function hasActiveFetchMoreForKey(sink: InvalidationSink, queryKey: readonly unknown[]): boolean {
  if (!isQueryCacheInspectable(sink)) return false;
  for (const query of sink.getQueryCache().findAll({ queryKey })) {
    const fetchStatus = query.state?.fetchStatus;
    const fetchMeta = query.state?.fetchMeta;
    if (
      fetchStatus === "fetching" &&
      typeof fetchMeta === "object" &&
      fetchMeta !== null &&
      "fetchMore" in fetchMeta &&
      fetchMeta.fetchMore !== undefined
    ) {
      return true;
    }
  }
  return false;
}

function invalidate(
  sink: InvalidationSink,
  keys: readonly (readonly unknown[])[],
  options?: Pick<InvalidationOptions, "refetchType">,
): readonly unknown[] {
  return keys.map((queryKey) => {
    const filters = options?.refetchType
      ? { queryKey, refetchType: options.refetchType }
      : { queryKey };
    return hasActiveFetchMoreForKey(sink, queryKey)
      ? sink.invalidateQueries(filters, { cancelRefetch: false })
      : sink.invalidateQueries(filters);
  });
}

/**
 * Invalidates one query key without cancelling a paginated `fetchNextPage` that is still in flight.
 * Replica-driven sinks (background sync deltas, SSE pokes) fire while the user is paging through a
 * list; a plain `invalidateQueries` would restart page 0 and drop the appended page.
 */
export function invalidateQueryKeyPreservingActiveFetchMore(
  sink: InvalidationSink,
  queryKey: readonly unknown[],
): unknown {
  return hasActiveFetchMoreForKey(sink, queryKey)
    ? sink.invalidateQueries({ queryKey }, { cancelRefetch: false })
    : sink.invalidateQueries({ queryKey });
}

export interface DocumentChangeScope {
  readonly documentId?: DocumentId | undefined;
  readonly kind?: DocumentKind | undefined;
}

export interface EntityCommentChangeScope {
  readonly targetType?: OpenEntityType | undefined;
  readonly targetId?: string | undefined;
  readonly commentId?: EntityCommentId | undefined;
}

/**
 * Single cache-invalidation contract shared by local mutations and live SSE events.
 */
export const inkadeInvalidations = {
  workspacesChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [inkadeQueryKeys.workspaces(), inkadeQueryKeys.whoami()]);
  },

  workspaceMembersChanged(sink: InvalidationSink, workspaceId?: WorkspaceId): readonly unknown[] {
    return invalidate(sink, [
      workspaceId ? inkadeQueryKeys.workspaceMembers(workspaceId) : inkadeQueryKeys.workspaceMembersPrefix(),
      inkadeQueryKeys.workspaces(),
    ]);
  },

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

  accountSessionsChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [inkadeQueryKeys.accountSessions()]);
  },

  workspaceCounters(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [
      queryCollectionKey("workspace-summary"),
      queryCollectionKey("storage-buckets"),
      inkadeQueryKeys.tags(),
      inkadeQueryKeys.spaceSummaryPrefix(),
      inkadeQueryKeys.inboxFeedPrefix(),
    ]);
  },

  searchIndex(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [
      queryCollectionKey("search"),
      queryCollectionKey("unified-search"),
      queryCollectionKey("semantic-search"),
      queryCollectionKey("search-index-status"),
    ]);
  },

  graph(sink: InvalidationSink, documentId?: DocumentId): readonly unknown[] {
    return invalidate(sink, [
      queryCollectionKey("workspace-graph"),
      ...(documentId ? [inkadeQueryKeys.documentGraph(documentId)] : []),
    ]);
  },

  documentChanged(sink: InvalidationSink, scope: DocumentChangeScope = {}): readonly unknown[] {
    const { documentId, kind } = scope;
    return invalidate(sink, [
      queryCollectionKey("documents"),
      queryCollectionKey("entities-query"),
      queryCollectionKey("view-query"),
      queryCollectionKey("search"),
      queryCollectionKey("unified-search"),
      queryCollectionKey("semantic-search"),
      queryCollectionKey("workspace-graph"),
      queryCollectionKey("workspace-summary"),
      queryCollectionKey("storage-buckets"),
      inkadeQueryKeys.tags(),
      inkadeQueryKeys.spaceSummaryPrefix(),
      inkadeQueryKeys.inboxFeedPrefix(),
      inkadeQueryKeys.guidancePrefix(),
      inkadeQueryKeys.relatedDocumentsPrefix(),
      inkadeQueryKeys.documentGraphPrefix(),
      inkadeQueryKeys.unlinkedMentionsPrefix(),
      inkadeQueryKeys.shareLinksPrefix(),
      ...(documentId
        ? [
            inkadeQueryKeys.document(documentId),
            inkadeQueryKeys.outlineNodes(documentId),
            inkadeQueryKeys.revisions(documentId),
            inkadeQueryKeys.backlinks(documentId),
            inkadeQueryKeys.pdfAssetByDocument(documentId),
            inkadeQueryKeys.artifacts(documentId),
            inkadeQueryKeys.entityTags("document", documentId),
          ]
        : [inkadeQueryKeys.artifactsPrefix()]),
      ...(kind === DOCUMENT_KINDS.byKey.Outline ? [queryCollectionKey("daily")] : []),
    ]);
  },

  outlineChanged(sink: InvalidationSink, documentId?: DocumentId): readonly unknown[] {
    return invalidate(sink, [
      queryCollectionKey("daily"),
      queryCollectionKey("view-query"),
      queryCollectionKey("search"),
      queryCollectionKey("unified-search"),
      queryCollectionKey("semantic-search"),
      inkadeQueryKeys.tags(),
      inkadeQueryKeys.workspaceGraphPrefix(),
      inkadeQueryKeys.documentGraphPrefix(),
      inkadeQueryKeys.relatedDocumentsPrefix(),
      inkadeQueryKeys.unlinkedMentionsPrefix(),
      inkadeQueryKeys.spaceSummaryPrefix(),
      ...(documentId
        ? [
            inkadeQueryKeys.outlineNodes(documentId),
            inkadeQueryKeys.document(documentId),
            inkadeQueryKeys.revisions(documentId),
            inkadeQueryKeys.backlinks(documentId),
            inkadeQueryKeys.artifacts(documentId),
            inkadeQueryKeys.entityTags("document", documentId),
          ]
        : []),
    ]);
  },

  spaceChanged(sink: InvalidationSink, spaceId?: SpaceId): readonly unknown[] {
    return invalidate(sink, [
      queryCollectionKey("spaces"),
      queryCollectionKey("schema-discover"),
      queryCollectionKey("guidance"),
      queryCollectionKey("view-query"),
      queryCollectionKey("workspace-graph"),
      queryCollectionKey("workspace-summary"),
      inkadeQueryKeys.spaceSummaryPrefix(),
      ...(spaceId ? [inkadeQueryKeys.space(spaceId), inkadeQueryKeys.spaceSummary(spaceId)] : []),
    ]);
  },

  propertySchemaChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [
      inkadeQueryKeys.propertySchemasPrefix(),
      inkadeQueryKeys.schemaDiscoveryPrefix(),
      queryCollectionKey("view-query"),
      queryCollectionKey("entities-query"),
    ]);
  },

  objectTypeChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [
      inkadeQueryKeys.propertySchemasPrefix(),
      inkadeQueryKeys.schemaDiscoveryPrefix(),
      queryCollectionKey("view-query"),
      queryCollectionKey("entities-query"),
      inkadeQueryKeys.workspaceSummary(),
      inkadeQueryKeys.spaceSummaryPrefix(),
    ]);
  },

  customObjectChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [
      inkadeQueryKeys.entitiesQueryPrefix(),
      inkadeQueryKeys.viewQueryPrefix(),
      inkadeQueryKeys.searchPrefix(),
      inkadeQueryKeys.unifiedSearchPrefix(),
      inkadeQueryKeys.semanticSearchPrefix(),
      inkadeQueryKeys.workspaceGraphPrefix(),
      inkadeQueryKeys.workspaceSummary(),
      inkadeQueryKeys.spaceSummaryPrefix(),
    ]);
  },

  taskChanged(sink: InvalidationSink, taskId?: TaskId): readonly unknown[] {
    return invalidate(sink, [
      queryCollectionKey("tasks"),
      // Task mutations change authoritative project card/detail stats and paginated task lists.
      inkadeQueryKeys.projectsPrefix(),
      inkadeQueryKeys.projectPrefix(),
      inkadeQueryKeys.taskSubtasksPrefix(),
      queryCollectionKey("entities-query"),
      queryCollectionKey("view-query"),
      queryCollectionKey("search"),
      queryCollectionKey("unified-search"),
      queryCollectionKey("semantic-search"),
      queryCollectionKey("workspace-summary"),
      inkadeQueryKeys.spaceSummaryPrefix(),
      ...(taskId
        ? [
            inkadeQueryKeys.task(taskId),
            inkadeQueryKeys.taskReminders(taskId),
            inkadeQueryKeys.taskFocusSessions(taskId),
            inkadeQueryKeys.taskAssignments(taskId),
            inkadeQueryKeys.entityTags("task", taskId),
          ]
        : []),
    ]);
  },

  projectChanged(sink: InvalidationSink, projectId?: ProjectId): readonly unknown[] {
    return invalidate(sink, [
      inkadeQueryKeys.projectsPrefix(),
      queryCollectionKey("tasks"),
      queryCollectionKey("entities-query"),
      queryCollectionKey("schema-discover"),
      queryCollectionKey("guidance"),
      queryCollectionKey("view-query"),
      queryCollectionKey("workspace-graph"),
      queryCollectionKey("workspace-summary"),
      inkadeQueryKeys.spaceSummaryPrefix(),
      ...(projectId
        ? [
            inkadeQueryKeys.project(projectId),
            inkadeQueryKeys.projectMilestones(projectId),
            inkadeQueryKeys.projectGuidance(projectId),
            inkadeQueryKeys.entityTags("project", projectId),
          ]
        : [
            inkadeQueryKeys.projectPrefix(),
            inkadeQueryKeys.projectMilestonesPrefix(),
            inkadeQueryKeys.projectGuidancePrefix(),
          ]),
    ]);
  },

  projectMilestonesChanged(
    sink: InvalidationSink,
    projectId?: ProjectId,
    options?: Pick<InvalidationOptions, "refetchType">,
  ): readonly unknown[] {
    return invalidate(
      sink,
      [
        inkadeQueryKeys.projectsPrefix(),
        ...(projectId
          ? [inkadeQueryKeys.project(projectId), inkadeQueryKeys.projectMilestones(projectId)]
          : [inkadeQueryKeys.projectPrefix(), inkadeQueryKeys.projectMilestonesPrefix()]),
      ],
      options,
    );
  },

  workflowStateChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [
      inkadeQueryKeys.workflowStatesPrefix(),
      inkadeQueryKeys.schemaDiscoveryPrefix(),
      queryCollectionKey("tasks"),
      queryCollectionKey("entities-query"),
      queryCollectionKey("view-query"),
    ]);
  },

  guidanceChanged(sink: InvalidationSink, projectId?: ProjectId): readonly unknown[] {
    return invalidate(sink, [
      inkadeQueryKeys.guidancePrefix(),
      inkadeQueryKeys.schemaDiscoveryPrefix(),
      ...(projectId
        ? [inkadeQueryKeys.projectGuidance(projectId)]
        : [inkadeQueryKeys.projectGuidancePrefix()]),
    ]);
  },

  threadBindingChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [
      queryCollectionKey("thread-bindings"),
      queryCollectionKey("thread-conflicts"),
      queryCollectionKey("bridge-sessions"),
      queryCollectionKey("tasks"),
      inkadeQueryKeys.spaceSummaryPrefix(),
      inkadeQueryKeys.inboxFeedPrefix(),
    ]);
  },

  entityCommentChanged(
    sink: InvalidationSink,
    scope: EntityCommentChangeScope = {},
  ): readonly unknown[] {
    const { targetType, targetId, commentId } = scope;
    return invalidate(sink, [
      inkadeQueryKeys.entityCommentsPrefix(),
      queryCollectionKey("entities-query"),
      inkadeQueryKeys.spaceSummaryPrefix(),
      inkadeQueryKeys.inboxFeedPrefix(),
      ...(targetType && targetId
        ? [inkadeQueryKeys.entityCommentThreadsPrefix(targetType, targetId)]
        : [queryCollectionKey("entity-comment-threads")]),
      ...(commentId ? [inkadeQueryKeys.entityComment(commentId)] : []),
    ]);
  },

  entityLinkChanged(
    sink: InvalidationSink,
    targetDocumentId?: DocumentId,
  ): readonly unknown[] {
    return invalidate(sink, [
      inkadeQueryKeys.entityLinksPrefix(),
      inkadeQueryKeys.entitiesQueryPrefix(),
      inkadeQueryKeys.workspaceGraphPrefix(),
      inkadeQueryKeys.documentGraphPrefix(),
      ...(targetDocumentId ? [inkadeQueryKeys.backlinks(targetDocumentId)] : [inkadeQueryKeys.backlinksPrefix()]),
    ]);
  },

  briefingChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [inkadeQueryKeys.briefingJobs(), queryCollectionKey("briefing-runs")]);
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
    return invalidate(sink, [queryCollectionKey("audit-logs"), queryCollectionKey("audit-batches")]);
  },

  pdfAssetChanged(
    sink: InvalidationSink,
    scope: { readonly assetId?: DocumentAssetId | undefined; readonly documentId?: DocumentId | undefined } = {},
  ): readonly unknown[] {
    return invalidate(sink, [
      inkadeQueryKeys.pdfAssets(),
      ...(scope.assetId ? [inkadeQueryKeys.pdfAsset(scope.assetId)] : []),
      ...(scope.documentId ? [inkadeQueryKeys.pdfAssetByDocument(scope.documentId)] : []),
    ]);
  },

  artifactChanged(
    sink: InvalidationSink,
    scope: { readonly artifactId?: DocumentArtifactId | undefined; readonly documentId?: DocumentId | undefined } = {},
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
      inkadeQueryKeys.entityTagsPrefix(),
      inkadeQueryKeys.documentsPrefix(),
      inkadeQueryKeys.tasksPrefix(),
      inkadeQueryKeys.projectsPrefix(),
      inkadeQueryKeys.entityCommentsPrefix(),
      inkadeQueryKeys.entitiesQueryPrefix(),
      inkadeQueryKeys.viewQueryPrefix(),
      inkadeQueryKeys.searchPrefix(),
      inkadeQueryKeys.unifiedSearchPrefix(),
      inkadeQueryKeys.semanticSearchPrefix(),
      inkadeQueryKeys.workspaceGraphPrefix(),
      inkadeQueryKeys.workspaceSummary(),
      inkadeQueryKeys.spaceSummaryPrefix(),
      inkadeQueryKeys.inboxFeedPrefix(),
    ]);
  },

  attachmentBound(sink: InvalidationSink, target?: EntityRef): readonly unknown[] {
    return invalidate(sink, [
      inkadeQueryKeys.attachmentsPrefix(),
      inkadeQueryKeys.entityAttachmentsPrefix(),
      ...resolveAttachmentTargetKeys(target),
    ]);
  },

  inboxFeedChanged(sink: InvalidationSink): readonly unknown[] {
    return invalidate(sink, [inkadeQueryKeys.inboxFeedPrefix()]);
  },
};

function resolveAttachmentTargetKeys(target?: EntityRef): readonly (readonly unknown[])[] {
  if (!target) {
    return [];
  }
  if (target.entityType === CORE_ENTITY_TYPES.byKey.Document) {
    return [inkadeQueryKeys.document(target.entityId as DocumentId)];
  }
  if (target.entityType === CORE_ENTITY_TYPES.byKey.Task) {
    return [inkadeQueryKeys.task(target.entityId as TaskId)];
  }
  if (target.entityType === CORE_ENTITY_TYPES.byKey.Project) {
    return [inkadeQueryKeys.project(target.entityId as ProjectId)];
  }
  if (isCustomEntityRefType(target.entityType)) {
    return [inkadeQueryKeys.entitiesQueryPrefix()];
  }
  return [];
}
