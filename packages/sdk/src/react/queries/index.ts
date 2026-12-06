import { adminQueryOptions } from "./admin.ts";
import { aiSearchQueryOptions } from "./ai-search.ts";
import { attachmentsArtifactsQueryOptions } from "./attachments-artifacts.ts";
import { collaborationQueryOptions } from "./collaboration.ts";
import { documentQueryOptions } from "./documents.ts";
import { outlineTaskQueryOptions } from "./outline-tasks.ts";
import { workspaceQueryOptions } from "./workspace.ts";

/**
 * Reusable TanStack Query v5 `queryOptions` factories shared across web, views, and host integrations.
 */
export const inkadeQueries = {
  ...workspaceQueryOptions,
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
  useInkadePreferences,
  useInkadeSavedViews,
  useInkadeSpaceSchema,
  useInkadeSpaceSchemas,
  useInkadeSpaces,
  useInkadeStorageBuckets,
  useInkadeTemplates,
  useInkadeWhoami,
  useInkadeWorkspaceSummary,
} from "./workspace.ts";
export {
  useInkadeAuditBatches,
  useInkadeAuditLogs,
  useInkadeBriefingJobs,
  useInkadeBriefingRuns,
  useInkadeConnectStatus,
  useInkadeScopeRules,
  useInkadeTokens,
} from "./admin.ts";
