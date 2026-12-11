import type { ThreadBindingId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { INKADE_MEDIA_QUERIES } from "@inkade/ui";
import type React from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { getTodayDailyDate } from "../shell/dates.ts";
import type { ActiveFilterRule } from "../shell/unified-filter-logic.ts";
import { useReadOnlyMode, useShellEnvironment } from "../shell/embed-host-bridge.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import { useResolvedColorScheme, useUserPreferences } from "../shell/preferences-store.ts";
import { buildUnifiedInboxEntries, type UnifiedInboxCounts } from "./inbox-engine.ts";
import {
  useInboxDismissItem,
  useInboxDispatchItem,
  useInboxOpenWikilink,
  useInboxSelectionSync,
} from "./inbox-triage-actions.ts";
import { useInboxLocalState } from "./inbox-local-state.ts";
import type { InboxViewProps } from "./types.ts";
import { useInboxAgentControl } from "./useInboxAgentControl.ts";
import { useInboxKeyboard } from "./useInboxKeyboard.ts";
import { useInboxPopoverState, useInboxQueryInvalidator } from "./useInboxPopoverState.ts";
import { useInboxSelectedDocReview, useInboxSources } from "./useInboxSources.ts";
import { useInboxTriageMutations } from "./useInboxTriageMutations.ts";
import { useInboxQueueStatus } from "./useInboxQueueStatus.ts";
import { filterInboxEntries, useInboxUrlState } from "./useInboxUrlState.ts";
import { adjustTabCountsWithServerDigest, resolveDefaultInboxTab } from "./inbox-tab-resolution.ts";
import type { InboxFilterTab } from "./types.ts";

export { resolveDefaultInboxTab } from "./inbox-tab-resolution.ts";

function useInboxDerivedQueue(params: {
  readonly sources: ReturnType<typeof useInboxSources>;
  readonly url: ReturnType<typeof useInboxUrlState>;
  readonly defaultTab: InboxFilterTab;
  readonly clockNow: () => number;
  readonly snoozeCheckIntervalMs: number;
  readonly recentApprovalIds: ReadonlySet<ThreadBindingId>;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly filterRules: readonly ActiveFilterRule[];
  readonly unreadOnly: boolean;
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

  const hasActiveQueueFilters =
    params.unreadOnly || params.filterRules.length > 0 || params.url.filterText.trim().length > 0;
  const tabCounts = useMemo<UnifiedInboxCounts>(() => {
    if (!hasActiveQueueFilters) {
      return adjustTabCountsWithServerDigest(
        rawTabCounts,
        snoozedItems,
        params.sources.summaryQuery.data?.unreadDigestDocsCount,
      );
    }
    const filterOpts = { rules: params.filterRules, unreadOnly: params.unreadOnly };
    const exceptions = filterInboxEntries(
      "exceptions",
      params.url.filterText,
      unifiedItems,
      snoozedItems,
      params.t,
      filterOpts,
    ).length;
    const digest = filterInboxEntries(
      "digest",
      params.url.filterText,
      unifiedItems,
      snoozedItems,
      params.t,
      filterOpts,
    ).length;
    const clips = filterInboxEntries(
      "clips",
      params.url.filterText,
      unifiedItems,
      snoozedItems,
      params.t,
      filterOpts,
    ).length;
    const snoozed = filterInboxEntries(
      "snoozed",
      params.url.filterText,
      unifiedItems,
      snoozedItems,
      params.t,
      filterOpts,
    ).length;
    return { exceptions, digest, clips, snoozed, all: exceptions + digest + clips };
  }, [
    hasActiveQueueFilters,
    params.filterRules,
    params.sources.summaryQuery.data?.unreadDigestDocsCount,
    params.t,
    params.unreadOnly,
    params.url.filterText,
    rawTabCounts,
    snoozedItems,
    unifiedItems,
  ]);
  const activeTab: InboxFilterTab =
    params.url.explicitRequestedTab ??
    params.url.sessionSelectedTab ??
    resolveDefaultInboxTab(params.defaultTab, tabCounts);
  const filteredItems = useMemo(
    () =>
      filterInboxEntries(activeTab, params.url.filterText, unifiedItems, snoozedItems, params.t, {
        rules: params.filterRules,
        unreadOnly: params.unreadOnly,
      }),
    [activeTab, params.filterRules, params.t, params.unreadOnly, params.url.filterText, snoozedItems, unifiedItems],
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
  /** Real unread-only toggle: an independent projection, never a tab swap. */
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [filterRules, setFilterRulesState] = useState<readonly ActiveFilterRule[]>([]);
  const setFilterRules = useCallback((next: readonly ActiveFilterRule[]) => {
    setFilterRulesState(next);
  }, []);

  const queue = useInboxDerivedQueue({
    sources,
    url,
    defaultTab: preferences.inbox.defaultTab,
    clockNow,
    snoozeCheckIntervalMs,
    recentApprovalIds,
    t,
    filterRules,
    unreadOnly,
  });
  const review = useInboxSelectedDocReview(queue.selectedItem);
  const queueStatus = useInboxQueueStatus(sources, queue.unifiedItems.length, queue.snoozedItems.length);

  useInboxSelectionSync({
    isLoading: queueStatus.isQueueSourcesLoading,
    filteredItems: queue.filteredItems,
    selectedItemId: url.selectedItemId,
    effectiveUrlItemId: url.effectiveUrlItemId,
    isMdUp,
    setSelectedItemId: url.setSelectedItemId,
    setLocalSelectedItemId: url.setLocalSelectedItemId,
  });

  const mutations = useInboxTriageMutations({
    spaces: sources.spaces,
    inboxSpaceId: sources.inboxSpaceId,
    researchSpaceId: sources.researchSpaceId,
    selectedItem: queue.selectedItem,
    selectedItemIdRef: url.selectedItemIdRef,
    setSelectedItemId: url.setSelectedItemId,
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
    setSelectedItemId: url.setSelectedItemId,
    ...popovers,
    ...mutations,
    ...agentControl,
  });

  const handleDismissItem = useInboxDismissItem({
    isReadOnly,
    agentControl,
    archiveOutMutation: mutations.archiveOutMutation,
  });
  const handleDispatchItem = useInboxDispatchItem();
  const handleOpenWikilink = useInboxOpenWikilink({ navigation, allDocs: sources.allDocs });

  return {
    t, navigation, isReadOnly, effectiveTheme, isMdUp, todayStr, handleOpenWikilink,
    unreadOnly, setUnreadOnly, filterRules, setFilterRules, handleDismissItem, handleDispatchItem,
    ...queue, ...queueStatus, ...sources, ...url, ...popovers, ...review, ...mutations, ...agentControl,
  };
}
