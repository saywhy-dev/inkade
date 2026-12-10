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
import {
  buildUnifiedInboxEntries,
  reconcileUnreadDigestCount,
  type UnifiedInboxCounts,
  type UnifiedInboxEntry,
} from "./inbox-engine.ts";
import { useInboxLocalState } from "./inbox-local-state.ts";
import type { InboxFilterTab, InboxViewProps } from "./types.ts";
import { useInboxAgentControl } from "./useInboxAgentControl.ts";
import { useInboxKeyboard } from "./useInboxKeyboard.ts";
import { useInboxPopoverState, useInboxQueryInvalidator } from "./useInboxPopoverState.ts";
import { useInboxSelectedDocReview, useInboxSources } from "./useInboxSources.ts";
import { useInboxTriageMutations } from "./useInboxTriageMutations.ts";
import { filterInboxEntries, useInboxUrlState } from "./useInboxUrlState.ts";

function countForInboxTab(tab: InboxFilterTab, tabCounts: UnifiedInboxCounts): number {
  if (tab === "exceptions") return tabCounts.exceptions;
  if (tab === "digest") return tabCounts.digest;
  if (tab === "clips") return tabCounts.clips;
  return tabCounts.snoozed;
}

/**
 * Picks the landing inbox bucket when neither the URL nor a session tab click overrides it:
 * urgent exceptions always surface first, otherwise prefer the configured default if non-empty,
 * else fall through to the first actionable bucket (`clips` -> `digest`) so fresh captures never
 * hide behind an empty exceptions screen.
 */
export function resolveDefaultInboxTab(
  defaultTab: InboxFilterTab,
  tabCounts: UnifiedInboxCounts,
): InboxFilterTab {
  if (tabCounts.exceptions > 0) return "exceptions";
  if (countForInboxTab(defaultTab, tabCounts) > 0) return defaultTab;
  if (tabCounts.clips > 0) return "clips";
  if (tabCounts.digest > 0) return "digest";
  return defaultTab;
}

function adjustTabCountsWithServerDigest(
  rawTabCounts: UnifiedInboxCounts,
  snoozedItems: readonly UnifiedInboxEntry[],
  serverUnreadDigest: number | undefined,
): UnifiedInboxCounts {
  if (typeof serverUnreadDigest !== "number") return rawTabCounts;
  const snoozedDigestCount = snoozedItems.filter((item) => item.kind === "digest").length;
  const adjustedDigest = reconcileUnreadDigestCount({
    rawDigestCount: rawTabCounts.digest,
    snoozedDigestCount,
    serverUnreadDigest,
  });
  if (adjustedDigest === rawTabCounts.digest) return rawTabCounts;
  return {
    ...rawTabCounts,
    digest: adjustedDigest,
    all: rawTabCounts.exceptions + adjustedDigest + rawTabCounts.clips,
  };
}

function useInboxQueueStatus(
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

function useInboxDerivedQueue(params: {
  readonly sources: ReturnType<typeof useInboxSources>;
  readonly url: ReturnType<typeof useInboxUrlState>;
  readonly defaultTab: InboxFilterTab;
  readonly clockNow: () => number;
  readonly snoozeCheckIntervalMs: number;
  readonly recentApprovalIds: ReadonlySet<ThreadBindingId>;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
}) {
  const { clockNow, snoozeCheckIntervalMs } = params;
  const [nowMs, setNowMs] = useState<number>(() => clockNow());
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(clockNow()), snoozeCheckIntervalMs);
    return () => window.clearInterval(timer);
  }, [clockNow, snoozeCheckIntervalMs]);
  const inboxLocalState = useInboxLocalState(nowMs);

  const { active: unifiedItems, snoozed: snoozedItems, counts: rawTabCounts } = useMemo(
    () =>
      buildUnifiedInboxEntries({
        docs: params.sources.allDocs,
        bindings: params.sources.allBindings,
        briefingRuns: params.sources.briefingRunsQuery.data ?? [],
        inboxSpaceId: params.sources.inboxSpaceId,
        nowMs,
        recentApprovalIds: params.recentApprovalIds,
        bindingSnoozeMap: inboxLocalState.snoozeMap,
        bindingUnreadMap: inboxLocalState.unreadMap,
        docLatestBatchMap: params.sources.docLatestBatchMap,
      }),
    [inboxLocalState.snoozeMap, inboxLocalState.unreadMap, nowMs, params.recentApprovalIds, params.sources.allBindings, params.sources.allDocs, params.sources.briefingRunsQuery.data, params.sources.docLatestBatchMap, params.sources.inboxSpaceId],
  );

  const tabCounts = useMemo(
    () => adjustTabCountsWithServerDigest(rawTabCounts, snoozedItems, params.sources.summaryQuery.data?.unreadDigestDocsCount),
    [params.sources.summaryQuery.data?.unreadDigestDocsCount, rawTabCounts, snoozedItems],
  );
  const activeTab: InboxFilterTab =
    params.url.explicitRequestedTab ??
    params.url.sessionSelectedTab ??
    resolveDefaultInboxTab(params.defaultTab, tabCounts);
  const filteredItems = useMemo(
    () => filterInboxEntries(activeTab, params.url.filterText, unifiedItems, snoozedItems, params.t),
    [activeTab, params.t, params.url.filterText, snoozedItems, unifiedItems],
  );
  const selectedItem = useMemo(
    () => filteredItems.find((item) => item.id === params.url.selectedItemId) ?? null,
    [filteredItems, params.url.selectedItemId],
  );
  return { unifiedItems, snoozedItems, tabCounts, activeTab, filteredItems, selectedItem };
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
  const todayStr = getTodayDailyDate();
  const invalidateAllTriageQueries = useInboxQueryInvalidator();

  const url = useInboxUrlState({ shareTarget, initialTab, initialQuery, initialItemId, urlState, onUrlStateChange, onClearShareTarget });
  const popovers = useInboxPopoverState({ todayStr, invalidateAllTriageQueries });
  const sources = useInboxSources(t);
  const [recentApprovalIds, setRecentApprovalIds] = useState<ReadonlySet<ThreadBindingId>>(() => new Set());

  const queue = useInboxDerivedQueue({
    sources,
    url,
    defaultTab: preferences.inbox.defaultTab,
    clockNow,
    snoozeCheckIntervalMs,
    recentApprovalIds,
    t,
  });
  const review = useInboxSelectedDocReview(queue.selectedItem);
  const queueStatus = useInboxQueueStatus(sources, queue.unifiedItems.length, queue.snoozedItems.length);

  const { setSelectedItemId, setLocalSelectedItemId } = url;
  useEffect(() => {
    if (queueStatus.isQueueSourcesLoading && !url.effectiveUrlItemId) return;
    if (queue.filteredItems.length === 0) {
      setSelectedItemId(null);
      return;
    }
    if (!url.selectedItemId || !queue.filteredItems.some((item) => item.id === url.selectedItemId)) {
      setLocalSelectedItemId(isMdUp ? (queue.filteredItems[0]?.id ?? null) : null);
    }
  }, [isMdUp, queue.filteredItems, queueStatus.isQueueSourcesLoading, setLocalSelectedItemId, setSelectedItemId, url.effectiveUrlItemId, url.selectedItemId]);

  const mutations = useInboxTriageMutations({
    spaces: sources.spaces,
    inboxSpaceId: sources.inboxSpaceId,
    researchSpaceId: sources.researchSpaceId,
    selectedItem: queue.selectedItem,
    selectedItemIdRef: url.selectedItemIdRef,
    setSelectedItemId,
    filteredItems: queue.filteredItems,
    unifiedItems: queue.unifiedItems,
    snoozedItems: queue.snoozedItems,
    invalidateAllTriageQueries,
    animateTriageExit: popovers.animateTriageExit,
    setSnoozePopoverOpen: popovers.setSnoozePopoverOpen,
    setRollbackConflictPrompt: popovers.setRollbackConflictPrompt,
  });
  const agentControl = useInboxAgentControl({
    selectedItem: queue.selectedItem,
    filteredItems: queue.filteredItems,
    unifiedItems: queue.unifiedItems,
    snoozedItems: queue.snoozedItems,
    advanceSelectionIfActive: mutations.advanceSelectionIfActive,
    invalidateAllTriageQueries,
    setRecentApprovalIds,
  });

  useInboxKeyboard({
    isReadOnly,
    targetSpaces: sources.targetSpaces,
    onMoveToSpace: (doc, spaceId) => mutations.moveToSpaceMutation.mutate({ doc, spaceId }),
    filteredItems: queue.filteredItems,
    selectedItem: queue.selectedItem,
    selectedDoc: review.selectedDoc,
    selectedFullDoc: review.selectedFullDoc,
    hasReviewDiff: review.hasReviewDiff,
    todayStr,
    scrollToIndexRef,
    setSelectedItemId,
    ...popovers,
    ...mutations,
    ...agentControl,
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

  return {
    t, navigation, isReadOnly, effectiveTheme, isMdUp, todayStr, handleOpenWikilink,
    ...queue, ...queueStatus, ...sources, ...url, ...popovers, ...review, ...mutations, ...agentControl,
  };
}
