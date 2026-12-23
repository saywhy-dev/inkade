import {
  asSpaceId,
  DEFAULT_SPACE_SLUGS,
  DOCUMENT_KINDS,
  renderOutlineNodesToMarkdown,
  resolveInboxSpaceId,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type InboxFeedItem,
  type InboxFeedResponse,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeAuditBatches,
  useInkadeBriefingRuns,
  useInkadeDocument,
  useInkadeDocuments,
  useInkadeOutlineNodes,
  useInkadeRevisions,
  useInkadeSpaces,
  useInkadeWorkspaceSummary,
  useOptionalSyncEngine,
  useSessionCapabilities,
} from "@inkade/client-runtime";
import { useInkadeClient } from "@inkade/sdk/react";
import { type InfiniteData, useInfiniteQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { useWorkspaceThreadBindings } from "../../lib/useWorkspaceThreadBindings.ts";
import { isSyncOfflineNow } from "../shared/mutation-helpers.ts";
import {
  extractDocsAndCommentRepliesFromFeed,
  type UnifiedInboxEntry,
} from "./inbox-engine.ts";
import { isDocBackedInboxItem } from "./inbox-kind-registry.ts";
import { buildDocLatestBatchMap } from "./useInboxAgentControl.ts";

function isInboxFeedItemArray(value: unknown): value is readonly InboxFeedItem[] {
  return Array.isArray(value);
}

function extractFeedPageItems(page: InboxFeedResponse | undefined): readonly InboxFeedItem[] {
  if (!page || typeof page !== "object") return [];
  return isInboxFeedItemArray(page.items) ? page.items : [];
}

function useInboxFeedPagination() {
  const client = useInkadeClient();
  const inboxFeedQuery = useInfiniteQuery<
    InboxFeedResponse,
    Error,
    InfiniteData<InboxFeedResponse, string | undefined>,
    readonly unknown[],
    string | undefined
  >({
    queryKey: [...inkadeQueryKeys.inboxFeed({ includeRead: true, limit: 100 }), "infinite"] as const,
    initialPageParam: undefined,
    queryFn: ({ pageParam }) =>
      client.inbox.feed({
        includeRead: true,
        limit: 100,
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    getNextPageParam: (lastPage) =>
      lastPage &&
      typeof lastPage === "object" &&
      "nextCursor" in lastPage &&
      typeof lastPage.nextCursor === "string" &&
      lastPage.nextCursor.length > 0
        ? lastPage.nextCursor
        : undefined,
  });

  const feedExtracted = useMemo(() => {
    const pages = inboxFeedQuery.data?.pages ?? [];
    const seenIds = new Set<string>();
    const combinedItems: InboxFeedItem[] = [];
    for (const page of pages) {
      for (const item of extractFeedPageItems(page)) {
        if (!seenIds.has(item.id)) {
          seenIds.add(item.id);
          combinedItems.push(item);
        }
      }
    }
    return extractDocsAndCommentRepliesFromFeed(combinedItems);
  }, [inboxFeedQuery.data]);

  const loadMoreFeed = useCallback(async (): Promise<void> => {
    if (!inboxFeedQuery.hasNextPage || inboxFeedQuery.isFetchingNextPage) return;
    await inboxFeedQuery.fetchNextPage();
  }, [inboxFeedQuery]);

  return {
    inboxFeedQuery,
    feedExtracted,
    hasMoreFeed: Boolean(inboxFeedQuery.hasNextPage),
    loadingMoreFeed: inboxFeedQuery.isFetchingNextPage,
    loadMoreFeed,
  };
}

export function useInboxSources(t: ReturnType<typeof useInkadeTranslation>["t"]) {
  const syncCtx = useOptionalSyncEngine();
  const isOffline = isSyncOfflineNow(syncCtx?.engine);
  const capabilities = useSessionCapabilities();
  const spacesQuery = useInkadeSpaces();
  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const inboxSpaceId = useMemo(
    () => resolveInboxSpaceId(spaces) ?? asSpaceId("spc_inbox"),
    [spaces],
  );
  const summaryQuery = useInkadeWorkspaceSummary();
  const { inboxFeedQuery, feedExtracted, hasMoreFeed, loadingMoreFeed, loadMoreFeed } =
    useInboxFeedPagination();
  // Passive cache/offline replica subscription: zero network calls while online, preserves pre-seeded test caches & offline replica hydration.
  const seededDocsQuery = useInkadeDocuments({ limit: 300 }, { enabled: isOffline });
  const bindingsQuery = useWorkspaceThreadBindings({});
  const briefingRunsQuery = useInkadeBriefingRuns({ limit: 50 });
  const auditBatchesQuery = useInkadeAuditBatches(20, { enabled: capabilities.isUnrestrictedAdmin });
  const docLatestBatchMap = useMemo(
    () => buildDocLatestBatchMap(auditBatchesQuery.data ?? [], briefingRunsQuery.data ?? [], t),
    [auditBatchesQuery.data, briefingRunsQuery.data, t],
  );
  const allDocs = useMemo(() => {
    const deduped = new Map<DocumentId, DocumentSummary>();
    for (const list of [feedExtracted.docs, seededDocsQuery.data]) {
      for (const doc of list ?? []) if (!deduped.has(doc.id)) deduped.set(doc.id, doc);
    }
    return [...deduped.values()];
  }, [feedExtracted.docs, seededDocsQuery.data]);

  const hasSeededDocs = seededDocsQuery.data !== undefined;
  const docsQuery = useMemo(
    () => ({
      data: allDocs,
      isPending: hasSeededDocs ? false : inboxFeedQuery.isPending,
      isError: inboxFeedQuery.isError,
      refetch: () => inboxFeedQuery.refetch(),
    }),
    [allDocs, hasSeededDocs, inboxFeedQuery],
  );
  const clipDocsQuery = docsQuery;
  const unreadDocsQuery = docsQuery;
  const inboxSpaceDocsQuery = docsQuery;

  const allBindings = useMemo(() => bindingsQuery.data ?? [], [bindingsQuery.data]);
  const docsById = useMemo(() => new Map(allDocs.map((d) => [d.id, d])), [allDocs]);
  const docTitlesRecord = useMemo(() => {
    const rec: Record<string, string> = {};
    for (const d of allDocs) rec[d.id] = d.title;
    for (const b of allBindings) {
      if (b.targetTitle) {
        rec[`${b.target.entityType}:${b.target.entityId}`] = b.targetTitle;
        rec[b.target.entityId] = b.targetTitle;
      }
    }
    return rec;
  }, [allBindings, allDocs]);
  const researchSpaceId = useMemo(
    () =>
      spaces.find((s) => s.slug === DEFAULT_SPACE_SLUGS.research && s.archivedAt === null)?.id ??
      spaces.find((s) => s.id !== inboxSpaceId && s.archivedAt === null)?.id ??
      inboxSpaceId,
    [spaces, inboxSpaceId],
  );
  const targetSpaces = useMemo(
    () => spaces.filter((s) => s.archivedAt === null && s.id !== inboxSpaceId),
    [spaces, inboxSpaceId],
  );

  return {
    spaces,
    spacesQuery,
    inboxSpaceId,
    researchSpaceId,
    targetSpaces,
    summaryQuery,
    inboxFeedQuery,
    hasMoreFeed,
    loadingMoreFeed,
    loadMoreFeed,
    commentReplies: feedExtracted.commentReplies,
    docsQuery,
    clipDocsQuery,
    unreadDocsQuery,
    inboxSpaceDocsQuery,
    bindingsQuery,
    briefingRunsQuery,
    docLatestBatchMap,
    allDocs,
    allBindings,
    docsById,
    docTitlesRecord,
    capabilities,
    isOperatorReadOnly: capabilities.isOperatorReadOnly,
    isUnrestrictedAdmin: capabilities.isUnrestrictedAdmin,
  };
}

export function useInboxSelectedDocReview(selectedItem: UnifiedInboxEntry | null) {
  const selectedDoc = useMemo<DocumentSummary | null>(
    () => (isDocBackedInboxItem(selectedItem) ? selectedItem.doc : null),
    [selectedItem],
  );
  const selectedDocDetailQuery = useInkadeDocument(selectedDoc?.id);
  const selectedOutlineNodesQuery = useInkadeOutlineNodes(
    selectedDoc?.kind === DOCUMENT_KINDS.byKey.Outline ? selectedDoc.id : undefined,
  );
  const selectedFullDoc = useMemo<DocumentRecord | null>(() => {
    const raw =
      selectedDoc && selectedDocDetailQuery.data?.id === selectedDoc.id
        ? selectedDocDetailQuery.data
        : null;
    if (!raw) return null;
    if (
      raw.kind === DOCUMENT_KINDS.byKey.Outline &&
      !raw.contentMarkdown.trim() &&
      selectedOutlineNodesQuery.data &&
      selectedOutlineNodesQuery.data.length > 0
    ) {
      const rendered = renderOutlineNodesToMarkdown(selectedOutlineNodesQuery.data);
      return { ...raw, contentMarkdown: rendered, contentText: rendered };
    }
    return raw;
  }, [selectedDoc, selectedDocDetailQuery.data, selectedOutlineNodesQuery.data]);

  const reviewDoc = selectedItem?.kind === "digest" ? selectedItem.doc : null;
  const reviewFullDoc =
    selectedItem?.kind === "digest" && selectedFullDoc?.id === selectedItem.doc.id
      ? selectedFullDoc
      : null;
  const reviewRevisionsQuery = useInkadeRevisions(reviewDoc?.id);
  const sortedReviewRevisions = useMemo(
    () => [...(reviewRevisionsQuery.data ?? [])].sort((a, b) => b.version - a.version),
    [reviewRevisionsQuery.data],
  );
  const latestReviewRevision = sortedReviewRevisions[0] ?? null;
  const previousReviewRevision = useMemo(() => {
    if (!reviewDoc) return null;
    return (
      sortedReviewRevisions.find((r) => r.version < reviewDoc.version) ??
      sortedReviewRevisions[1] ??
      null
    );
  }, [reviewDoc, sortedReviewRevisions]);
  const hasReviewDiff = Boolean(
    reviewFullDoc &&
      previousReviewRevision &&
      reviewFullDoc.kind !== DOCUMENT_KINDS.byKey.Outline &&
      previousReviewRevision.contentMarkdown !== reviewFullDoc.contentMarkdown,
  );

  return {
    selectedDoc,
    selectedDocDetailQuery,
    selectedFullDoc,
    reviewFullDoc,
    reviewRevisionsQuery,
    latestReviewRevision,
    previousReviewRevision,
    hasReviewDiff,
  };
}
