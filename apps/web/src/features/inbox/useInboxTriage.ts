import type { DocumentId, DocumentSummary, ThreadBindingId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { invalidateQueryKey } from "../../lib/query-invalidation.ts";
import { inkadeQueryKeys } from "@inkade/sdk";
import { INKADE_MEDIA_QUERIES } from "@inkade/ui";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { getTodayDailyDate } from "../shell/dates.ts";
import type { ActiveFilterRule } from "../shell/unified-filter-logic.ts";
import { useReadOnlyMode, useShellEnvironment } from "../shell/embed-host-bridge.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import { useResolvedColorScheme, useUserPreferences } from "../shell/preferences-store.ts";
import {
  buildUnifiedInboxEntries,
  filterCommentReplyEntries,
  type UnifiedInboxCounts,
} from "./inbox-engine.ts";
import {
  INBOX_RULE_KIND,
  INBOX_RULE_ORIGIN,
  INBOX_RULE_SPACE,
  useInboxFilterController,
} from "./inbox-filter-rules.ts";
import { isExceptionInboxItem, isSystemInboxItem } from "./inbox-kind-registry.ts";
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
import { useInboxQueryInvalidator } from "./inbox-mutation-helpers.ts";
import { useInboxPopoverState } from "./useInboxPopoverState.ts";
import { useInboxSelectedDocReview, useInboxSources } from "./useInboxSources.ts";
import { useInboxTriageMutations } from "./useInboxTriageMutations.ts";
import { useInboxQueueStatus } from "./useInboxQueueStatus.ts";
import { filterInboxEntries, useInboxUrlState } from "./useInboxUrlState.ts";
import { adjustTabCountsWithServerDigest, resolveDefaultInboxTab } from "./inbox-tab-resolution.ts";
import type { InboxFilterTab } from "./types.ts";
import { FILTER_RULE_OPERATORS } from "@inkade/core";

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
        commentReplies: params.sources.commentReplies,
        inboxSpaceId: params.sources.inboxSpaceId,
        nowMs,
        recentApprovalIds: params.recentApprovalIds,
        bindingSnoozeMap: inboxLocalState.snoozeMap,
        bindingUnreadMap: inboxLocalState.unreadMap,
        docLatestBatchMap: params.sources.docLatestBatchMap,
      }),
    [inboxLocalState.snoozeMap, inboxLocalState.unreadMap, nowMs, params.recentApprovalIds, params.sources.allBindings, params.sources.allDocs, params.sources.briefingRunsQuery.data, params.sources.commentReplies, params.sources.docLatestBatchMap, params.sources.inboxSpaceId],
  );

  const hasActiveQueueFilters =
    params.unreadOnly || params.filterRules.length > 0 || params.url.filterText.trim().length > 0;
  const systemCount = useMemo(
    () => unifiedItems.filter((item) => isSystemInboxItem(item)).length,
    [unifiedItems],
  );
  const unfilteredTabCounts = useMemo<UnifiedInboxCounts>(() => {
    let humanDecisionCount = 0;
    let completedCount = 0;
    let docDigestCount = 0;
    let commentReplyCount = 0;
    for (const item of unifiedItems) {
      if (item.kind === "completed") completedCount += 1;
      else if (item.kind === "digest") docDigestCount += 1;
      else if (item.kind === "comment_reply") commentReplyCount += 1;
      else if (isExceptionInboxItem(item) && !isSystemInboxItem(item)) humanDecisionCount += 1;
    }
    const reconciledDocs = adjustTabCountsWithServerDigest(
      {
        ...rawTabCounts,
        exceptions: humanDecisionCount,
        digest: docDigestCount,
        all: humanDecisionCount + docDigestCount + rawTabCounts.clips,
      },
      snoozedItems,
      params.sources.summaryQuery.data?.unreadDigestDocsCount,
    );
    const totalDigest = reconciledDocs.digest + completedCount + commentReplyCount;
    return {
      ...reconciledDocs,
      digest: totalDigest,
      all: humanDecisionCount + totalDigest + reconciledDocs.clips,
    };
  }, [
    params.sources.summaryQuery.data?.unreadDigestDocsCount,
    rawTabCounts,
    snoozedItems,
    unifiedItems,
  ]);
  const tabCounts = useMemo<UnifiedInboxCounts>(() => {
    if (!hasActiveQueueFilters) {
      return unfilteredTabCounts;
    }
    const filterOpts = { rules: params.filterRules, unreadOnly: params.unreadOnly, nowMs };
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
    nowMs,
    params.filterRules,
    params.t,
    params.unreadOnly,
    params.url.filterText,
    snoozedItems,
    unfilteredTabCounts,
    unifiedItems,
  ]);
  const activeTab: InboxFilterTab =
    params.url.sessionSelectedTab ??
    resolveDefaultInboxTab(params.defaultTab, tabCounts);
  const filteredItems = useMemo(
    () =>
      filterInboxEntries(activeTab, params.url.filterText, unifiedItems, snoozedItems, params.t, {
        rules: params.filterRules,
        unreadOnly: params.unreadOnly,
        nowMs,
      }),
    [activeTab, nowMs, params.filterRules, params.t, params.unreadOnly, params.url.filterText, snoozedItems, unifiedItems],
  );
  const selectedItem = useMemo(
    () => filteredItems.find((item) => item.id === params.url.selectedItemId) ?? null,
    [filteredItems, params.url.selectedItemId],
  );
  return {
    nowMs,
    unifiedItems,
    snoozedItems,
    unfilteredTabCounts,
    tabCounts,
    systemCount,
    activeTab,
    filteredItems,
    selectedItem,
  };
}

function resolveValidInboxTabAfterReset(
  currentTab: InboxFilterTab,
  defaultTab: InboxFilterTab,
  unfilteredTabCounts: UnifiedInboxCounts,
  systemCount: number,
): InboxFilterTab {
  if (currentTab === "exceptions" && unfilteredTabCounts.exceptions > 0) return "exceptions";
  if (currentTab === "digest" && unfilteredTabCounts.digest > 0) return "digest";
  if (currentTab === "clips" && unfilteredTabCounts.clips > 0) return "clips";
  if (currentTab === "snoozed" && unfilteredTabCounts.snoozed > 0) return "snoozed";
  if (currentTab === "system" && systemCount > 0) return "system";
  const resolved = resolveDefaultInboxTab(defaultTab, unfilteredTabCounts);
  if (
    resolved === "exceptions" &&
    unfilteredTabCounts.exceptions === 0 &&
    unfilteredTabCounts.digest === 0 &&
    unfilteredTabCounts.clips === 0 &&
    unfilteredTabCounts.snoozed > 0
  ) {
    return "snoozed";
  }
  return resolved;
}

function useInboxFilterControllerBinding(
  urlState: InboxViewProps["urlState"],
  onUrlStateChange: InboxViewProps["onUrlStateChange"],
) {
  const isUrlControlled = Boolean(onUrlStateChange);
  const [localFilterParam, setLocalFilterParam] = useState<string | undefined>(() => urlState?.filter);
  const activeFilterParam = isUrlControlled ? urlState?.filter : localFilterParam;
  const handleFilterUrlPatch = useCallback(
    (patch: { readonly filter: string | undefined }) => {
      if (isUrlControlled) {
        onUrlStateChange?.({ filter: patch.filter });
        return;
      }
      setLocalFilterParam(patch.filter);
    },
    [isUrlControlled, onUrlStateChange],
  );
  return useInboxFilterController({
    isUrlControlled: true,
    filterParam: activeFilterParam,
    onUrlPatch: handleFilterUrlPatch,
  });
}

function useFilteredCommentReplies(
  entries: ReturnType<typeof useInboxSources>["commentReplies"],
  docsById: ReturnType<typeof useInboxSources>["docsById"],
  filterText: string,
  unreadOnly: boolean,
  filterRules: readonly ActiveFilterRule[],
) {
  return useMemo(() => {
    const spaceRule = filterRules.find((r) => r.dimensionId === INBOX_RULE_SPACE);
    const kindRule = filterRules.find((r) => r.dimensionId === INBOX_RULE_KIND);
    const originRule = filterRules.find((r) => r.dimensionId === INBOX_RULE_ORIGIN);
    return filterCommentReplyEntries(entries, {
      filterText,
      unreadOnly,
      docsById,
      spaceIds: spaceRule && spaceRule.operator !== FILTER_RULE_OPERATORS.byKey.IsNot ? spaceRule.values : undefined,
      excludeSpaceIds: spaceRule?.operator === FILTER_RULE_OPERATORS.byKey.IsNot ? spaceRule.values : undefined,
      docKinds: kindRule && kindRule.operator !== FILTER_RULE_OPERATORS.byKey.IsNot ? kindRule.values : undefined,
      excludeDocKinds: kindRule?.operator === FILTER_RULE_OPERATORS.byKey.IsNot ? kindRule.values : undefined,
      originGroups: originRule && originRule.operator !== FILTER_RULE_OPERATORS.byKey.IsNot ? originRule.values : undefined,
      excludeOriginGroups: originRule?.operator === FILTER_RULE_OPERATORS.byKey.IsNot ? originRule.values : undefined,
    });
  }, [docsById, entries, filterRules, filterText, unreadOnly]);
}

function useInboxActionHandlers(params: {
  readonly isReadOnly: boolean;
  readonly todayStr: string;
  readonly sources: ReturnType<typeof useInboxSources>;
  readonly url: ReturnType<typeof useInboxUrlState>;
  readonly queue: ReturnType<typeof useInboxDerivedQueue>;
  readonly popovers: ReturnType<typeof useInboxPopoverState>;
  readonly review: ReturnType<typeof useInboxSelectedDocReview>;
  readonly invalidateAllTriageQueries: (docId?: DocumentId) => void;
  readonly setRecentApprovalIds: React.Dispatch<React.SetStateAction<ReadonlySet<ThreadBindingId>>>;
  readonly scrollToIndexRef: React.RefObject<((index: number) => void) | null>;
  readonly onRequestArchiveNote: (doc: DocumentSummary) => void;
  readonly onRequestClearReadPreview?: (() => void) | undefined;
}) {
  const {
    isReadOnly,
    todayStr,
    sources,
    url,
    queue,
    popovers,
    review,
    invalidateAllTriageQueries,
    setRecentApprovalIds,
    scrollToIndexRef,
    onRequestArchiveNote,
    onRequestClearReadPreview,
  } = params;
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
    onRequestArchiveNote,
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
    onRequestClearReadPreview,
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
  return { mutations, agentControl, handleDismissItem };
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
  onRequestClearReadPreview,
  clockNow = Date.now,
  snoozeCheckIntervalMs = 60_000,
}: InboxViewProps & {
  readonly scrollToIndexRef: React.RefObject<((index: number) => void) | null>;
  readonly onRequestClearReadPreview?: (() => void) | undefined;
  readonly clockNow?: (() => number) | undefined;
  readonly snoozeCheckIntervalMs?: number | undefined;
}) {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const environment = useShellEnvironment();
  const embedReadOnly = useReadOnlyMode(readonlyProp);
  const effectiveTheme = useResolvedColorScheme(environment.effectiveTheme);
  const { preferences } = useUserPreferences();
  const isMdUp = useMediaQuery(INKADE_MEDIA_QUERIES.min768);
  const todayStr = getTodayDailyDate();
  const queryClient = useQueryClient();
  const baseInvalidateAll = useInboxQueryInvalidator();
  const invalidateAllTriageQueries = useCallback(
    (docId?: DocumentId) => {
      baseInvalidateAll(docId);
      void invalidateQueryKey(queryClient, inkadeQueryKeys.inboxFeedPrefix());
    },
    [baseInvalidateAll, queryClient],
  );

  const url = useInboxUrlState({ shareTarget, initialTab, initialQuery, initialItemId, urlState, onUrlStateChange, onClearShareTarget });
  const popovers = useInboxPopoverState({ invalidateAllTriageQueries });
  const sources = useInboxSources(t);
  const isReadOnly =
    readonlyProp !== undefined
      ? Boolean(readonlyProp)
      : embedReadOnly || sources.isOperatorReadOnly;
  const [recentApprovalIds, setRecentApprovalIds] = useState<ReadonlySet<ThreadBindingId>>(() => new Set());
  const [archiveNoteDoc, setArchiveNoteDoc] = useState<DocumentSummary | null>(null);
  /** Real unread-only toggle: an independent projection persisted cleanly in Inbox URL search. */
  const [unreadOnly, setLocalUnreadOnly] = useState(() => Boolean(urlState?.unreadOnly));
  const prevUrlUnreadOnlyRef = useRef<boolean | undefined>(urlState?.unreadOnly);
  useEffect(() => {
    if (urlState?.unreadOnly === prevUrlUnreadOnlyRef.current) return;
    prevUrlUnreadOnlyRef.current = urlState?.unreadOnly;
    setLocalUnreadOnly(Boolean(urlState?.unreadOnly));
  }, [urlState?.unreadOnly]);
  const setUnreadOnly = useCallback(
    (updater: boolean | ((prev: boolean) => boolean)) => {
      const next = typeof updater === "function" ? updater(unreadOnly) : updater;
      setLocalUnreadOnly(next);
      onUrlStateChange?.({ unreadOnly: next ? true : undefined });
    },
    [onUrlStateChange, unreadOnly],
  );
  const filterController = useInboxFilterControllerBinding(urlState, onUrlStateChange);
  const { filterRules, setFilterRules } = filterController;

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

  const { mutations, agentControl, handleDismissItem } = useInboxActionHandlers({
    isReadOnly,
    todayStr,
    sources,
    url,
    queue,
    popovers,
    review,
    invalidateAllTriageQueries,
    setRecentApprovalIds,
    scrollToIndexRef,
    onRequestArchiveNote: setArchiveNoteDoc,
    onRequestClearReadPreview,
  });
  const handleDispatchItem = useInboxDispatchItem();
  const handleOpenWikilink = useInboxOpenWikilink({ navigation, allDocs: sources.allDocs });
  const filteredCommentReplies = useFilteredCommentReplies(
    sources.commentReplies,
    sources.docsById,
    url.filterText,
    unreadOnly,
    filterRules,
  );

  const backToQueueAndRestoreFocus = useCallback(() => {
    const closingId = url.selectedItemId;
    url.selectItemAndSyncUrl(null);
    if (!closingId) return;
    const idx = queue.filteredItems.findIndex((item) => item.id === closingId);
    if (idx >= 0) scrollToIndexRef.current?.(idx);
    window.requestAnimationFrame(() => {
      const btn = Array.from(document.querySelectorAll<HTMLElement>("[data-inbox-row-id]")).find(
        (el) => el.getAttribute("data-inbox-row-id") === closingId,
      );
      btn?.focus({ preventScroll: true });
    });
  }, [queue.filteredItems, scrollToIndexRef, url]);

  const resetAllFilters = useCallback(() => {
    setLocalUnreadOnly(false);
    const nextTab = resolveValidInboxTabAfterReset(
      queue.activeTab,
      preferences.inbox.defaultTab,
      queue.unfilteredTabCounts,
      queue.systemCount,
    );
    if (onUrlStateChange) {
      filterController.clearRules({ syncUrl: false });
      url.resetFiltersAndTab(nextTab, { syncFilterParam: true, syncUnreadOnly: true });
      return;
    }
    filterController.clearRules();
    url.resetFiltersAndTab(nextTab);
  }, [
    filterController,
    onUrlStateChange,
    preferences.inbox.defaultTab,
    queue.activeTab,
    queue.systemCount,
    queue.unfilteredTabCounts,
    url,
  ]);

  return {
    t, navigation, isReadOnly, effectiveTheme, isMdUp, todayStr, handleOpenWikilink,
    unreadOnly, setUnreadOnly, filterRules, setFilterRules, filteredCommentReplies,
    clearFilterRules: filterController.clearRules, resetAllFilters, handleDismissItem, handleDispatchItem,
    backToQueueAndRestoreFocus, archiveNoteDoc, setArchiveNoteDoc,
    ...queue, ...queueStatus, ...sources, ...url, ...popovers, ...review, ...mutations, ...agentControl,
  };
}
