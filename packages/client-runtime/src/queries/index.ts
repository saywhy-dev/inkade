import { adminQueryOptions } from "./admin.ts";
import { aiSearchQueryOptions } from "./ai-search.ts";
import { attachmentsArtifactsQueryOptions } from "./attachments-artifacts.ts";
import { collaborationQueryOptions } from "./collaboration.ts";
import { documentQueryOptions } from "./documents.ts";
import { entityQueryOptions } from "./entities.ts";
import { outlineTaskQueryOptions } from "./outline-tasks.ts";
import { projectQueryOptions } from "./projects.ts";
import { taskQueryOptions } from "./tasks.ts";
import { workflowQueryOptions } from "./workflows.ts";
import { workspaceQueryOptions } from "./workspace.ts";
import { workspaceAccountQueryOptions } from "./workspaces-account.ts";

/**
 * Reusable TanStack Query v5 `queryOptions` factories shared across web, mobile, views, and hosts.
 */
export const inkadeQueries = {
  ...workspaceQueryOptions,
  ...workspaceAccountQueryOptions,
  ...adminQueryOptions,
  ...documentQueryOptions,
  ...attachmentsArtifactsQueryOptions,
  ...outlineTaskQueryOptions,
  ...taskQueryOptions,
  ...projectQueryOptions,
  ...workflowQueryOptions,
  ...entityQueryOptions,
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
  fetchServerDocumentPageBridgingReplicaCursor,
  useInfiniteInkadeDocuments,
  type UseInfiniteInkadeDocumentsOptions,
  type UseInfiniteInkadeDocumentsResult,
} from "./infinite-documents.ts";
export {
  DEFAULT_INFINITE_TASKS_PAGE_SIZE,
  useInfiniteInkadeTasks,
  type UseInfiniteInkadeTasksOptions,
  type UseInfiniteInkadeTasksResult,
} from "./infinite-tasks.ts";
export {
  useInkadeUnifiedSearch,
  useInstantHybridSearch,
  type InstantHybridRemoteHit,
  type InstantHybridRemoteMode,
  type InstantHybridSearchResultItem,
  type InstantSearchLocalStores,
  type LocalUnifiedSearchFn,
  type UseInkadeUnifiedSearchOptions,
  type UseInkadeUnifiedSearchParams,
  type UseInkadeUnifiedSearchResult,
  type UseInstantHybridSearchOptions,
  type UseInstantHybridSearchParams,
  type UseInstantHybridSearchResult,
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
} from "./outline-tasks.ts";
export {
  useInkadeFocusSessions,
  useInkadeTask,
  useInkadeTaskAssignments,
  useInkadeTaskReminders,
  useInkadeTaskSubtasks,
  useInkadeTasks,
} from "./tasks.ts";
export {
  useInkadeProject,
  useInkadeProjectGuidance,
  useInkadeProjectMilestones,
  useInkadeProjects,
} from "./projects.ts";
export {
  useInkadeWorkflowState,
  useInkadeWorkflowStates,
} from "./workflows.ts";
export {
  useInkadeEntitiesQuery,
  useInkadeEntityAttachments,
  useInkadeEntityComment,
  useInkadeEntityComments,
  useInkadeEntityCommentThreads,
  useInkadeEntityLinks,
  useInkadeEntityTags,
  useInkadeGuidance,
  useInkadePropertySchemas,
  useInkadeSchemaDiscovery,
} from "./entities.ts";
export {
  useInkadeBridgeSessions,
  useInkadePublicShare,
  useInkadePublicSite,
  useInkadePublicSiteDoc,
  useInkadePublicSitePreview,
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
  isInfiniteDocumentListQueryKey,
  updateInfiniteTrashedDocumentsCache,
} from "./document-cache-helpers.ts";
export {
  useInkadeBootstrap,
  useInkadeInboxFeed,
  useInkadePreferences,
  useInkadeSavedViews,
  useInkadeSpaces,
  useInkadeSpaceSummary,
  useInkadeStorageBuckets,
  useInkadeTagImpact,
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
