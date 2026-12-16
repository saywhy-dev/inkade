import { useOptionalSyncEngine } from "@inkade/sdk/react";
import { useCallback, useMemo } from "react";
import type { useInboxSources } from "./useInboxSources.ts";

/**
 * Load/error state for the queue source fan-out. Offline only waits on the two local-first document
 * queries; the network-backed binding/briefing queries are legitimately unresolved until reconnect.
 */
export function useInboxQueueStatus(
  sources: ReturnType<typeof useInboxSources>,
  unifiedCount: number,
  snoozedCount: number,
) {
  const syncCtx = useOptionalSyncEngine();
  const isOffline =
    syncCtx?.engine?.getState().online === false ||
    (typeof navigator !== "undefined" && navigator.onLine === false);
  const isQueueSourcesLoading = isOffline
    ? sources.docsQuery.isPending && sources.clipDocsQuery.isPending
    : sources.docsQuery.isPending || sources.bindingsQuery.isPending || sources.briefingRunsQuery.isPending;

  const coreQueueQueries = useMemo(
    () => [sources.spacesQuery, sources.docsQuery, sources.clipDocsQuery, sources.unreadDocsQuery, sources.inboxSpaceDocsQuery],
    [sources.clipDocsQuery, sources.docsQuery, sources.inboxSpaceDocsQuery, sources.spacesQuery, sources.unreadDocsQuery],
  );
  const queueQueries = useMemo(
    () => [...coreQueueQueries, sources.bindingsQuery, sources.briefingRunsQuery],
    [coreQueueQueries, sources.bindingsQuery, sources.briefingRunsQuery],
  );
  const isQueueSourcesError = (isOffline ? coreQueueQueries : queueQueries).some((q) => q.isError);
  const retryQueueSources = useCallback(() => {
    for (const q of [...queueQueries, sources.summaryQuery]) {
      if (q.isError) void q.refetch();
    }
  }, [queueQueries, sources.summaryQuery]);

  return {
    isQueueSourcesLoading,
    isQueueSourcesError,
    retryQueueSources,
    isLoadingAll: isQueueSourcesLoading && unifiedCount === 0 && snoozedCount === 0,
    isEmptyInboxZero: !isQueueSourcesLoading && !isQueueSourcesError && unifiedCount === 0 && snoozedCount === 0,
  };
}
