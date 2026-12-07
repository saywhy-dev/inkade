import { resolveDocumentDisplayTitle, type ThreadBindingId } from "@inkade/core";
import { findWorkspaceDocByTarget } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useOptionalSyncEngine } from "@inkade/sdk/react";
import { INKADE_MEDIA_QUERIES } from "@inkade/ui";
import type React from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { getTodayDailyDate } from "../shell/dates.ts";
import { useReadOnlyMode, useShellEnvironment } from "../shell/embed-host-bridge.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import { useResolvedColorScheme, useUserPreferences } from "../shell/preferences-store.ts";
import { buildUnifiedInboxEntries } from "./inbox-engine.ts";
import { useInboxLocalState } from "./inbox-local-state.ts";
import type { InboxFilterTab, InboxViewProps } from "./types.ts";
import { useInboxAgentControl } from "./useInboxAgentControl.ts";
import { useInboxKeyboard } from "./useInboxKeyboard.ts";
import { useInboxPopoverState, useInboxQueryInvalidator } from "./useInboxPopoverState.ts";
import { useInboxSelectedDocReview, useInboxSources } from "./useInboxSources.ts";
import { useInboxTriageMutations } from "./useInboxTriageMutations.ts";
import { filterInboxEntries, useInboxUrlState } from "./useInboxUrlState.ts";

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
  const syncCtx = useOptionalSyncEngine();
  const navigation = useAppNavigation();
  const environment = useShellEnvironment();
  const isReadOnly = useReadOnlyMode(readonlyProp);
  const effectiveTheme = useResolvedColorScheme(environment.effectiveTheme);
  const { preferences } = useUserPreferences();
  const isMdUp = useMediaQuery(INKADE_MEDIA_QUERIES.min768);
  const todayStr = getTodayDailyDate();
  const invalidateAllTriageQueries = useInboxQueryInvalidator();

  const [nowMs, setNowMs] = useState<number>(() => clockNow());
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(clockNow()), snoozeCheckIntervalMs);
    return () => window.clearInterval(timer);
  }, [clockNow, snoozeCheckIntervalMs]);
  const inboxLocalState = useInboxLocalState(nowMs);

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
    return {
      ...rawTabCounts,
      digest: adjustedDigest,
      all: rawTabCounts.exceptions + adjustedDigest + rawTabCounts.clips,
    };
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

  const isOffline =
    syncCtx?.engine?.getState().online === false ||
    (typeof navigator !== "undefined" && navigator.onLine === false);
  const isQueueSourcesLoading = isOffline
    ? sources.docsQuery.isPending && sources.clipDocsQuery.isPending
    : sources.docsQuery.isPending || sources.bindingsQuery.isPending || sources.briefingRunsQuery.isPending;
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
      const matched = findWorkspaceDocByTarget(
        sources.allDocs.filter((d) => d.trashedAt === null),
        targetSlugOrTitle,
        (doc) => resolveDocumentDisplayTitle(doc),
      );
      if (matched) navigation.openDocument(matched.id);
    },
    [navigation, sources.allDocs],
  );

  const coreQueueQueries = useMemo(
    () => [sources.spacesQuery, sources.docsQuery, sources.clipDocsQuery, sources.unreadDocsQuery, sources.inboxSpaceDocsQuery],
    [sources.clipDocsQuery, sources.docsQuery, sources.inboxSpaceDocsQuery, sources.spacesQuery, sources.unreadDocsQuery],
  );
  const queueQueries = useMemo(
    () => [...coreQueueQueries, sources.bindingsQuery, sources.briefingRunsQuery],
    [coreQueueQueries, sources.bindingsQuery, sources.briefingRunsQuery],
  );
  // While offline, non-replicated agent/briefing feeds are unavailable by design; do not turn
  // an empty offline Inbox Zero into a red error screen when core replicated document feeds succeed.
  const isQueueSourcesError = (isOffline ? coreQueueQueries : queueQueries).some((q) => q.isError);
  const retryQueueSources = useCallback(() => {
    for (const q of [...queueQueries, sources.summaryQuery]) {
      if (q.isError) void q.refetch();
    }
  }, [queueQueries, sources.summaryQuery]);

  const isLoadingAll = isQueueSourcesLoading && unifiedItems.length === 0 && snoozedItems.length === 0;
  const isEmptyInboxZero = !isQueueSourcesLoading && !isQueueSourcesError && unifiedItems.length === 0 && snoozedItems.length === 0;

  return {
    t, navigation, isReadOnly, effectiveTheme, isMdUp, todayStr, activeTab, tabCounts,
    unifiedItems, snoozedItems, filteredItems, selectedItem, isLoadingAll, isQueueSourcesError,
    retryQueueSources, isEmptyInboxZero, handleOpenWikilink,
    ...sources, ...url, ...popovers, ...review, ...mutations, ...agentControl,
  };
}
