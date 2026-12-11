import {
  asSpaceId,
  DEFAULT_SPACE_SLUGS,
  resolveInboxSpaceId,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  renderOutlineNodesToMarkdown,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeAuditBatches,
  useInkadeBriefingRuns,
  useInkadeDocument,
  useInkadeDocuments,
  useInkadeInboxFeed,
  useInkadeOutlineNodes,
  useInkadeRevisions,
  useInkadeSpaces,
  useInkadeThreadBindings,
  useInkadeWhoami,
  useInkadeWorkspaceSummary,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import { useMemo } from "react";
import {
  extractDocsAndHighlightRepliesFromFeed,
  type UnifiedInboxEntry,
} from "./inbox-engine.ts";
import { isDocBackedInboxItem } from "./inbox-kind-registry.ts";
import { buildDocLatestBatchMap } from "./useInboxAgentControl.ts";

export function useInboxSources(t: ReturnType<typeof useInkadeTranslation>["t"]) {
  const syncCtx = useOptionalSyncEngine();
  const isOffline =
    syncCtx?.engine?.getState().online === false ||
    (typeof navigator !== "undefined" && navigator.onLine === false);
  const whoamiQuery = useInkadeWhoami();
  const isAdminPrincipal =
    whoamiQuery.data?.scope?.permission === "admin" && whoamiQuery.data?.scope?.spaceIds === "*";
  const spacesQuery = useInkadeSpaces();
  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const inboxSpaceId = useMemo(
    () => resolveInboxSpaceId(spaces) ?? asSpaceId("spc_inbox"),
    [spaces],
  );
  const summaryQuery = useInkadeWorkspaceSummary();
  const inboxFeedQuery = useInkadeInboxFeed({ includeRead: true, limit: 100 });
  // Passive cache/offline replica subscription: zero network calls while online, preserves pre-seeded test caches & offline replica hydration.
  const seededDocsQuery = useInkadeDocuments({ limit: 300 }, { enabled: isOffline });
  const bindingsQuery = useInkadeThreadBindings({});
  const briefingRunsQuery = useInkadeBriefingRuns({ limit: 50 });
  const auditBatchesQuery = useInkadeAuditBatches(20, { enabled: isAdminPrincipal });

  const feedExtracted = useMemo(() => {
    const raw = inboxFeedQuery.data;
    const feedItems =
      raw && typeof raw === "object" && "items" in raw ? raw.items : undefined;
    return extractDocsAndHighlightRepliesFromFeed(feedItems);
  }, [inboxFeedQuery.data]);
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
    for (const b of allBindings) if (b.documentTitle) rec[b.documentId] = b.documentTitle;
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
    highlightReplies: feedExtracted.highlightReplies,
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
  };
}

export function useInboxSelectedDocReview(selectedItem: UnifiedInboxEntry | null) {
  const selectedDoc = useMemo<DocumentSummary | null>(
    () => (isDocBackedInboxItem(selectedItem) ? selectedItem.doc : null),
    [selectedItem],
  );
  const selectedDocDetailQuery = useInkadeDocument(selectedDoc?.id);
  const selectedOutlineNodesQuery = useInkadeOutlineNodes(
    selectedDoc?.kind === "outline" ? selectedDoc.id : undefined,
  );
  const selectedFullDoc = useMemo<DocumentRecord | null>(() => {
    const raw =
      selectedDoc && selectedDocDetailQuery.data?.id === selectedDoc.id
        ? selectedDocDetailQuery.data
        : null;
    if (!raw) return null;
    if (
      raw.kind === "outline" &&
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
      reviewFullDoc.kind !== "outline" &&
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
