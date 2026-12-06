import {
  asSpaceId,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  renderOutlineNodesToMarkdown,
  type ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeAuditBatches,
  useInkadeBriefingRuns,
  useInkadeDocument,
  useInkadeDocuments,
  useInkadeOutlineNodes,
  useInkadeRevisions,
  useInkadeSpaces,
  useInkadeThreadBindings,
  useInkadeWhoami,
  useInkadeWorkspaceSummary,
} from "@inkade/sdk/react";
import { INKADE_MEDIA_QUERIES } from "@inkade/ui";
import type React from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { getTodayDailyDate } from "../shell/dates.ts";
import { useReadOnlyMode, useShellEnvironment } from "../shell/embed-host-bridge.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import { useResolvedColorScheme, useUserPreferences } from "../shell/preferences-store.ts";
import { buildUnifiedInboxEntries, type UnifiedInboxEntry } from "./inbox-engine.ts";
import { useInboxLocalState } from "./inbox-local-state.ts";
import type { InboxFilterTab, InboxViewProps } from "./types.ts";
import { buildDocLatestBatchMap, useInboxAgentControl } from "./useInboxAgentControl.ts";
import { useInboxKeyboard } from "./useInboxKeyboard.ts";
import { useInboxPopoverState, useInboxQueryInvalidator } from "./useInboxPopoverState.ts";
import { useInboxTriageMutations } from "./useInboxTriageMutations.ts";
import { filterInboxEntries, useInboxUrlState } from "./useInboxUrlState.ts";

function useInboxSources(t: ReturnType<typeof useInkadeTranslation>["t"]) {
  const whoamiQuery = useInkadeWhoami();
  const isAdminPrincipal =
    whoamiQuery.data?.scope.permission === "admin" && whoamiQuery.data?.scope.spaceIds === "*";
  const spacesQuery = useInkadeSpaces();
  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const inboxSpaceId = useMemo(
    () => spaces.find((s) => s.slug === "inbox")?.id ?? asSpaceId("spc_inbox"),
    [spaces],
  );
  const summaryQuery = useInkadeWorkspaceSummary();
  const docsQuery = useInkadeDocuments({ limit: 300 });
  const clipDocsQuery = useInkadeDocuments({ kind: "clip", limit: 500 });
  const unreadDocsQuery = useInkadeDocuments({ unreadOnly: true, limit: 500 });
  const inboxSpaceDocsQuery = useInkadeDocuments(
    { spaceId: inboxSpaceId, limit: 500 },
    { enabled: spacesQuery.isSuccess },
  );
  const bindingsQuery = useInkadeThreadBindings({});
  const briefingRunsQuery = useInkadeBriefingRuns({ limit: 50 });
  const auditBatchesQuery = useInkadeAuditBatches(20, { enabled: isAdminPrincipal });

  const docLatestBatchMap = useMemo(
    () => buildDocLatestBatchMap(auditBatchesQuery.data ?? [], briefingRunsQuery.data ?? [], t),
    [auditBatchesQuery.data, briefingRunsQuery.data, t],
  );
  const allDocs = useMemo(() => {
    const deduped = new Map<DocumentId, DocumentSummary>();
    for (const list of [docsQuery.data, clipDocsQuery.data, inboxSpaceDocsQuery.data, unreadDocsQuery.data]) {
      for (const doc of list ?? []) if (!deduped.has(doc.id)) deduped.set(doc.id, doc);
    }
    return [...deduped.values()];
  }, [clipDocsQuery.data, docsQuery.data, inboxSpaceDocsQuery.data, unreadDocsQuery.data]);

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
      spaces.find((s) => s.slug === "research" && s.archivedAt === null)?.id ??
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

function useInboxSelectedDocReview(selectedItem: UnifiedInboxEntry | null) {
  const selectedDoc = useMemo<DocumentSummary | null>(() => {
    if (!selectedItem) return null;
    return selectedItem.kind === "clip" || selectedItem.kind === "digest" ? selectedItem.doc : null;
  }, [selectedItem]);
  const selectedDocDetailQuery = useInkadeDocument(selectedDoc?.id);
  const selectedOutlineNodesQuery = useInkadeOutlineNodes(
    selectedDoc?.kind === "outline" ? selectedDoc.id : undefined,
  );
  const selectedFullDoc = useMemo<DocumentRecord | null>(() => {
    const raw =
      selectedDoc && selectedDocDetailQuery.data?.id === selectedDoc.id ? selectedDocDetailQuery.data : null;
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
    selectedItem?.kind === "digest" && selectedFullDoc?.id === selectedItem.doc.id ? selectedFullDoc : null;
  const reviewRevisionsQuery = useInkadeRevisions(reviewDoc?.id);
  const sortedReviewRevisions = useMemo(
    () => [...(reviewRevisionsQuery.data ?? [])].sort((a, b) => b.version - a.version),
    [reviewRevisionsQuery.data],
  );
  const latestReviewRevision = sortedReviewRevisions[0] ?? null;
  const previousReviewRevision = useMemo(() => {
    if (!reviewDoc) return null;
    return sortedReviewRevisions.find((r) => r.version < reviewDoc.version) ?? sortedReviewRevisions[1] ?? null;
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

/** Coordinates inbox queue aggregation, snooze timer, selection, triage mutations, and shortcuts. */
export function useInboxTriage({
  shareTarget,
  readonly: readonlyProp,
  initialTab,
  initialQuery,
  initialItemId,
  urlState,
  onUrlStateChange,
  onClearShareTarget,
  scrollToIndexRef,
  clockNow = Date.now,
  snoozeCheckIntervalMs = 60_000,
}: InboxViewProps & {
  readonly scrollToIndexRef: React.RefObject<((index: number) => void) | null>;
  readonly clockNow?: (() => number) | undefined;
  readonly snoozeCheckIntervalMs?: number | undefined;
}) {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const environment = useShellEnvironment();
  const isReadOnly = useReadOnlyMode(readonlyProp);
  const effectiveTheme = useResolvedColorScheme(environment.effectiveTheme);
  const { preferences } = useUserPreferences();
  const isMdUp = useMediaQuery(INKADE_MEDIA_QUERIES.min768);
  const inboxLocalState = useInboxLocalState();
  const todayStr = getTodayDailyDate();
  const invalidateAllTriageQueries = useInboxQueryInvalidator();

  const url = useInboxUrlState({
    shareTarget,
    initialTab,
    initialQuery,
    initialItemId,
    urlState,
    onUrlStateChange,
    onClearShareTarget,
  });
  const popovers = useInboxPopoverState({ todayStr, invalidateAllTriageQueries });
  const sources = useInboxSources(t);

  const [recentApprovalIds, setRecentApprovalIds] = useState<ReadonlySet<ThreadBindingId>>(() => new Set());
  const [nowMs, setNowMs] = useState<number>(() => clockNow());
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(clockNow()), snoozeCheckIntervalMs);
    return () => window.clearInterval(timer);
  }, [clockNow, snoozeCheckIntervalMs]);

  const { active: unifiedItems, snoozed: snoozedItems, counts: rawTabCounts } = useMemo(
    () =>
      buildUnifiedInboxEntries({
        docs: sources.allDocs,
        bindings: sources.allBindings,
        briefingRuns: sources.briefingRunsQuery.data ?? [],
        inboxSpaceId: sources.inboxSpaceId,
        nowMs,
        recentApprovalIds,
        bindingSnoozeMap: inboxLocalState.snoozeMap,
        bindingUnreadMap: inboxLocalState.unreadMap,
        docLatestBatchMap: sources.docLatestBatchMap,
      }),
    [
      inboxLocalState.snoozeMap,
      inboxLocalState.unreadMap,
      nowMs,
      recentApprovalIds,
      sources.allBindings,
      sources.allDocs,
      sources.briefingRunsQuery.data,
      sources.docLatestBatchMap,
      sources.inboxSpaceId,
    ],
  );

  const tabCounts = useMemo(() => {
    const serverUnreadDigest = sources.summaryQuery.data?.unreadDigestDocsCount;
    if (typeof serverUnreadDigest !== "number") return rawTabCounts;
    const snoozedDigestCount = snoozedItems.filter((item) => item.kind === "digest").length;
    const adjustedDigest = Math.max(rawTabCounts.digest, Math.max(0, serverUnreadDigest - snoozedDigestCount));
    if (adjustedDigest === rawTabCounts.digest) return rawTabCounts;
    return { ...rawTabCounts, digest: adjustedDigest, all: rawTabCounts.exceptions + adjustedDigest + rawTabCounts.clips };
  }, [rawTabCounts, snoozedItems, sources.summaryQuery.data?.unreadDigestDocsCount]);

  const activeTab: InboxFilterTab =
    url.explicitRequestedTab ??
    url.sessionSelectedTab ??
    (tabCounts.exceptions > 0 ? "exceptions" : preferences.inbox.defaultTab);

  const filteredItems = useMemo(
    () => filterInboxEntries(activeTab, url.filterText, unifiedItems, snoozedItems, t),
    [activeTab, snoozedItems, t, unifiedItems, url.filterText],
  );
  const selectedItem = useMemo(
    () => filteredItems.find((item) => item.id === url.selectedItemId) ?? null,
    [filteredItems, url.selectedItemId],
  );
  const review = useInboxSelectedDocReview(selectedItem);

  const isQueueSourcesLoading =
    sources.docsQuery.isPending || sources.bindingsQuery.isPending || sources.briefingRunsQuery.isPending;
  const { setSelectedItemId, setLocalSelectedItemId } = url;
  useEffect(() => {
    if (isQueueSourcesLoading && !url.effectiveUrlItemId) return;
    if (filteredItems.length === 0) {
      setSelectedItemId(null);
      return;
    }
    if (!url.selectedItemId || !filteredItems.some((item) => item.id === url.selectedItemId)) {
      setLocalSelectedItemId(isMdUp ? (filteredItems[0]?.id ?? null) : null);
    }
  }, [
    filteredItems,
    isMdUp,
    isQueueSourcesLoading,
    setLocalSelectedItemId,
    setSelectedItemId,
    url.effectiveUrlItemId,
    url.selectedItemId,
  ]);

  const mutations = useInboxTriageMutations({
    spaces: sources.spaces,
    inboxSpaceId: sources.inboxSpaceId,
    researchSpaceId: sources.researchSpaceId,
    selectedItem,
    selectedItemIdRef: url.selectedItemIdRef,
    setSelectedItemId,
    filteredItems,
    unifiedItems,
    snoozedItems,
    invalidateAllTriageQueries,
    animateTriageExit: popovers.animateTriageExit,
    setSnoozePopoverOpen: popovers.setSnoozePopoverOpen,
    setRollbackConflictPrompt: popovers.setRollbackConflictPrompt,
  });

  const agentControl = useInboxAgentControl({
    selectedItem,
    filteredItems,
    unifiedItems,
    snoozedItems,
    advanceSelectionIfActive: mutations.advanceSelectionIfActive,
    invalidateAllTriageQueries,
    setRecentApprovalIds,
  });

  useInboxKeyboard({
    isReadOnly,
    dispatchTarget: popovers.dispatchTarget,
    moveMenuOpen: popovers.moveMenuOpen,
    targetSpaces: sources.targetSpaces,
    onMoveToSpace: (doc, spaceId) => mutations.moveToSpaceMutation.mutate({ doc, spaceId }),
    snoozePopoverOpen: popovers.snoozePopoverOpen,
    filteredItems,
    selectedItem,
    selectedDoc: review.selectedDoc,
    selectedFullDoc: review.selectedFullDoc,
    hasReviewDiff: review.hasReviewDiff,
    todayStr,
    scrollToIndexRef,
    setSelectedItemId,
    setCustomSnoozeDate: popovers.setCustomSnoozeDate,
    setSnoozePopoverOpen: popovers.setSnoozePopoverOpen,
    setMoveMenuOpen: popovers.setMoveMenuOpen,
    setDispatchTarget: popovers.setDispatchTarget,
    clearReadMutation: mutations.clearReadMutation,
    approveBindingMutation: agentControl.approveBindingMutation,
    toggleUnreadMutation: mutations.toggleUnreadMutation,
    archiveBindingMutation: agentControl.archiveBindingMutation,
    dismissBriefingMutation: agentControl.dismissBriefingMutation,
    convertToArticleMutation: mutations.convertToArticleMutation,
    markReadMutation: mutations.markReadMutation,
    archiveOutMutation: mutations.archiveOutMutation,
    trashMutation: mutations.trashMutation,
  });

  const handleOpenWikilink = useMemo(
    () => (targetSlugOrTitle: string) => {
      const base = (targetSlugOrTitle.split("#")[0] ?? targetSlugOrTitle).trim().toLowerCase();
      const matched = sources.allDocs.find(
        (d) =>
          d.trashedAt === null &&
          (d.id.toLowerCase() === base || d.slug.toLowerCase() === base || d.title.toLowerCase() === base),
      );
      if (matched) navigation.openDocument(matched.id);
    },
    [navigation, sources.allDocs],
  );

  const isQueueSourcesError =
    sources.spacesQuery.isError ||
    sources.docsQuery.isError ||
    sources.clipDocsQuery.isError ||
    sources.unreadDocsQuery.isError ||
    sources.inboxSpaceDocsQuery.isError ||
    sources.bindingsQuery.isError ||
    sources.briefingRunsQuery.isError;
  const retryQueueSources = useCallback(() => {
    const queries = [
      sources.spacesQuery,
      sources.docsQuery,
      sources.clipDocsQuery,
      sources.unreadDocsQuery,
      sources.inboxSpaceDocsQuery,
      sources.bindingsQuery,
      sources.briefingRunsQuery,
      sources.summaryQuery,
    ];
    for (const q of queries) {
      if (q.isError) void q.refetch();
    }
  }, [
    sources.bindingsQuery,
    sources.briefingRunsQuery,
    sources.clipDocsQuery,
    sources.docsQuery,
    sources.inboxSpaceDocsQuery,
    sources.spacesQuery,
    sources.summaryQuery,
    sources.unreadDocsQuery,
  ]);

  const isLoadingAll = isQueueSourcesLoading && unifiedItems.length === 0 && snoozedItems.length === 0;
  const isEmptyInboxZero =
    !isQueueSourcesLoading &&
    !isQueueSourcesError &&
    unifiedItems.length === 0 &&
    snoozedItems.length === 0;

  return {
    t,
    navigation,
    isReadOnly,
    effectiveTheme,
    isMdUp,
    todayStr,
    activeTab,
    tabCounts,
    unifiedItems,
    snoozedItems,
    filteredItems,
    selectedItem,
    isLoadingAll,
    isQueueSourcesError,
    retryQueueSources,
    isEmptyInboxZero,
    handleOpenWikilink,
    ...sources,
    ...url,
    ...popovers,
    ...review,
    ...mutations,
    ...agentControl,
  };
}
