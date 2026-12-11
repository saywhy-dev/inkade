import { adminQueryOptions } from "./admin.ts";
import { aiSearchQueryOptions } from "./ai-search.ts";
import { attachmentsArtifactsQueryOptions } from "./attachments-artifacts.ts";
import { collaborationQueryOptions } from "./collaboration.ts";
import { documentQueryOptions } from "./documents.ts";
import { outlineTaskQueryOptions } from "./outline-tasks.ts";
import { workspaceQueryOptions } from "./workspace.ts";
import { workspaceHighlightsQueryOptions } from "./workspace-highlights.ts";
import { workspaceAccountQueryOptions } from "./workspaces-account.ts";

/**
 * Reusable TanStack Query v5 `queryOptions` factories shared across web, mobile, views, and hosts.
 */
export const inkadeQueries = {
  ...workspaceQueryOptions,
  ...workspaceAccountQueryOptions,
  ...workspaceHighlightsQueryOptions,
  ...adminQueryOptions,
  ...documentQueryOptions,
  ...attachmentsArtifactsQueryOptions,
  ...outlineTaskQueryOptions,
  ...collaborationQueryOptions,
  ...aiSearchQueryOptions,
};

export {
  applyBaseOptions,
  nullableIdQuery,
  pickDefinedDocumentFilter,
  pickDefinedFields,
  pickDefinedTaskFilter,
  type BaseQueryOptions,
} from "./query-helpers.ts";
export {
  useInkadeBacklinks,
  useInkadeDocument,
  useInkadeDocumentGraph,
  useInkadeDocuments,
  useInkadeRelatedDocuments,
  useInkadeRevisionDiff,
  useInkadeRevisions,
  useInkadeUnlinkedMentions,
  useInkadeViewerContext,
} from "./documents.ts";
export {
  DEFAULT_INFINITE_DOCUMENTS_PAGE_SIZE,
  useInfiniteInkadeDocuments,
  type UseInfiniteInkadeDocumentsOptions,
  type UseInfiniteInkadeDocumentsResult,
} from "./infinite-documents.ts";
export {
  DEFAULT_WORKSPACE_HIGHLIGHTS_LIMIT,
  normalizeWorkspaceHighlightsFilter,
  readReplicaWorkspaceHighlights,
  useInkadeWorkspaceHighlights,
  type WorkspaceHighlightsQueryParams,
} from "./workspace-highlights.ts";
export {
  useInkadeUnifiedSearch,
  type LocalUnifiedSearchFn,
  type UseInkadeUnifiedSearchOptions,
  type UseInkadeUnifiedSearchParams,
  type UseInkadeUnifiedSearchResult,
} from "./unified-search.ts";
export {
  useInkadeArtifactRuntimeConfig,
  useInkadeAttachments,
  useInkadeDocumentArtifact,
  useInkadeDocumentArtifacts,
} from "./attachments-artifacts.ts";
export {
  useInkadeCalendarEvents,
  useInkadeCalendarSubscriptions,
  useInkadeDailyOutline,
  useInkadeOutlineNodes,
  useInkadeTasks,
} from "./outline-tasks.ts";
export {
  useInkadeBridgeSessions,
  useInkadeCommentThreads,
  useInkadeHighlightComments,
  useInkadeHighlights,
  useInkadePublicShare,
  useInkadePublicSite,
  useInkadePublicSiteDoc,
  useInkadePublicSites,
  useInkadeShareLinks,
  useInkadeThreadBindings,
} from "./collaboration.ts";
export {
  useInkadeAiSettings,
  useInkadeContextPack,
  useInkadeContextPacks,
  useInkadeSearchIndexStatus,
  useInkadeViewQuery,
  useInkadeWorkspaceGraph,
  type SearchHit,
  type SemanticSearchResult,
} from "./ai-search.ts";
export {
  useInkadeBootstrap,
  useInkadeInboxFeed,
  useInkadePreferences,
  useInkadeSavedViews,
  useInkadeSpaceSchema,
  useInkadeSpaceSchemas,
  useInkadeSpaces,
  useInkadeSpaceSummary,
  useInkadeStorageBuckets,
  useInkadeTags,
  useInkadeTemplates,
  useInkadeWhoami,
  useInkadeWorkspaceSummary,
} from "./workspace.ts";
export {
  useInkadeAccountSessions,
  useInkadeInvitationPreview,
  useInkadeWorkspaceInvitations,
  useInkadeWorkspaceMembers,
  useInkadeWorkspaces,
} from "./workspaces-account.ts";
export {
  useInkadeAuditBatches,
  useInkadeAuditLogs,
  useInkadeBriefingJobs,
  useInkadeBriefingRuns,
  useInkadeConnectStatus,
  useInkadeScopeRules,
  useInkadeTokens,
} from "./admin.ts";
