import type { AgentApprovalDecision, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle, InlineCallout, INKADE_MEDIA_QUERIES, ScrollArea, SegmentedControl, SegmentedControlItem } from "@inkade/ui";
import { CheckCircleIcon, SearchIcon } from "@inkade/ui/icons";
import type React from "react";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { useOverflowFadeX } from "../../lib/use-overflow-fade-x.ts";
import type { InboxSnoozePreset } from "../shell/EntityContextMenus.tsx";
import { MasterListBody, MasterListPane } from "../shell/MasterListPane.tsx";
import { useListVirtualizer } from "../shell/use-list-virtualizer.ts";
import {
  buildCurrentRouteRestoreKey,
  useRegisterRouteSnapshotCapturer,
  useWorkspaceListReturnRestore,
} from "../shell/useWorkspaceListReturnRestore.ts";
import { useWorkspaceSearchBar, WorkspaceSearchInput } from "../shell/WorkspaceSearchInput.tsx";
import type { UnifiedInboxCounts } from "./inbox-engine.ts";
import { InboxQueueSkeleton } from "./InboxSkeletons.tsx";
import {
  type InboxFilterTabDescriptor,
  InboxQueueAskBar,
  InboxQueueEmptyState,
} from "./InboxQueueRowItem.tsx";
import { InboxQueueVirtualRows } from "./InboxQueueVirtualRows.tsx";
import type { InboxFilterTab, UnifiedInboxItem } from "./types.ts";

export interface InboxFeedPaginationState {
  readonly hasMoreFeed: boolean;
  readonly loadingMoreFeed: boolean;
  readonly onLoadMoreFeed: () => void;
}

export const InboxFeedPaginationContext = createContext<InboxFeedPaginationState | null>(null);

export interface InboxQueuePaneProps {
  readonly selectedItemId: string | null;
  readonly activeTab: InboxFilterTab;
  readonly onChangeTab: (tab: InboxFilterTab) => void;
  readonly filterText: string;
  readonly onChangeFilterText: (text: string) => void;
  readonly tabCounts: UnifiedInboxCounts;
  readonly systemCount?: number | undefined;
  readonly filteredItems: readonly UnifiedInboxItem[];
  readonly snoozedCount: number;
  readonly exitingItemIds: ReadonlySet<string>;
  readonly isLoading: boolean;
  readonly isError?: boolean | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly unreadOnly?: boolean | undefined;
  readonly hasFilterRules?: boolean | undefined;
  readonly onToggleUnreadOnly?: (() => void) | undefined;
  readonly filterSlot?: React.ReactNode | undefined;
  readonly targetSpaces?: readonly Space[] | undefined;
  readonly hasFilteredOutItems?: boolean | undefined;
  readonly onClearUnreadOnly?: (() => void) | undefined;
  readonly onResetAllFilters?: (() => void) | undefined;
  readonly onDismissItem?: ((item: UnifiedInboxItem) => void) | undefined;
  readonly onDispatchAdeItem?: ((item: UnifiedInboxItem) => void) | undefined;
  readonly onSelectItem: (itemId: string) => void;
  readonly onToggleUnreadItem?: ((item: UnifiedInboxItem) => void) | undefined;
  readonly onSnoozeItem?: ((item: UnifiedInboxItem, preset: InboxSnoozePreset) => void) | undefined;
  readonly onCustomSnoozeItem?: ((item: UnifiedInboxItem) => void) | undefined;
  readonly onWakeUpItem?: ((item: UnifiedInboxItem) => void) | undefined;
  readonly onConvertToArticleItem?: ((item: UnifiedInboxItem) => void) | undefined;
  readonly onMoveToSpaceItem?: ((item: UnifiedInboxItem, spaceId: SpaceId) => void) | undefined;
  readonly onTrashItem?: ((item: UnifiedInboxItem) => void) | undefined;
  readonly onOpenItemDocument?: ((item: UnifiedInboxItem) => void) | undefined;
  readonly approvePending?: boolean | undefined;
  readonly onApproveItem?: ((item: UnifiedInboxItem, decision: Exclude<AgentApprovalDecision, "adjusted">, note?: string) => void) | undefined;
  readonly hasMoreFeed?: boolean | undefined;
  readonly loadingMoreFeed?: boolean | undefined;
  readonly onLoadMoreFeed?: (() => void) | undefined;
  readonly scrollToIndexRef: React.MutableRefObject<((index: number) => void) | null>;
}

function buildInboxFilterTabs(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  tabCounts: UnifiedInboxCounts,
  systemCount: number,
): readonly InboxFilterTabDescriptor[] {
  return [
    { id: "clips", label: t("inbox.tabClipsShort"), fullLabel: t("inbox.tabClips"), count: tabCounts.clips },
    { id: "exceptions", label: t("inbox.tabExceptionsShort"), fullLabel: t("inbox.tabExceptions"), count: tabCounts.exceptions },
    { id: "digest", label: t("inbox.tabDigestShort"), fullLabel: t("inbox.tabDigest"), count: tabCounts.digest },
    { id: "snoozed", label: t("inbox.tabSnoozedShort"), fullLabel: t("inbox.tabSnoozed"), count: tabCounts.snoozed },
    { id: "system", label: t("inbox.tabSystemShort"), fullLabel: t("inbox.tabSystem"), count: systemCount },
  ];
}

function buildInboxTabAriaLabel(tab: InboxFilterTabDescriptor): string {
  const hasDetail = tab.label !== tab.fullLabel;
  if (tab.count > 0) {
    return hasDetail ? `${tab.label} ${tab.count} (${tab.fullLabel})` : `${tab.label} ${tab.count}`;
  }
  return hasDetail ? `${tab.label} (${tab.fullLabel})` : tab.label;
}

function InboxQueuePillTabs({
  filterTabs,
  activeTab,
  onChangeTab,
}: {
  readonly filterTabs: readonly InboxFilterTabDescriptor[];
  readonly activeTab: InboxFilterTab;
  readonly onChangeTab: (tab: InboxFilterTab) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const rowRef = useRef<HTMLDivElement | null>(null);
  useOverflowFadeX(rowRef);
  const primaryTabs = filterTabs.filter(
    (tab) => tab.id === "clips" || tab.id === "exceptions" || tab.id === "digest",
  );
  const secondaryTabs = filterTabs.filter(
    (tab) => tab.id === "snoozed" || tab.id === "system",
  );
  const primaryActive = primaryTabs.some((tab) => tab.id === activeTab);

  return (
    <div
      className="inkade-scroll-fade-x flex w-full min-w-0 items-center justify-between gap-1.5 overflow-x-auto scroll-px-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      data-testid="inbox-filter-tabs"
      ref={rowRef}
    >
      <SegmentedControl
        aria-label={t("inbox.filterTabsAria")}
        className="shrink-0 justify-start"
        size="sm"
      >
        {primaryTabs.map((tab) => {
          const active = primaryActive && activeTab === tab.id;
          return (
            <SegmentedControlItem
              aria-label={buildInboxTabAriaLabel(tab)}
              className="shrink-0 gap-1 whitespace-nowrap px-2 text-[11px] sm:h-6"
              data-testid={`inbox-pill-tab-${tab.id}`}
              key={tab.id}
              onClick={() => onChangeTab(tab.id)}
              pressed={active}
              title={tab.fullLabel}
            >
              <span>{tab.label}</span>
              {tab.count > 0 ? (
                <>
                  {" "}
                  <span aria-hidden="true" className="text-[11px] tabular-nums opacity-70">
                    {tab.count}
                  </span>
                </>
              ) : null}
            </SegmentedControlItem>
          );
        })}
      </SegmentedControl>
      <div className="flex shrink-0 items-center gap-0.5 border-l border-[var(--inkade-divider)] pl-1.5">
        {secondaryTabs.map((tab) => {
          const active = activeTab === tab.id;
          const isSystemAlert = tab.id === "system" && tab.count > 0;
          return (
            <Button
              aria-label={buildInboxTabAriaLabel(tab)}
              aria-pressed={active}
              className={cn(
                "shrink-0 gap-1 whitespace-nowrap px-1.5 text-[11px]",
                isSystemAlert && !active && "text-warning-text",
              )}
              data-testid={`inbox-pill-tab-${tab.id}`}
              key={tab.id}
              onClick={() => onChangeTab(tab.id)}
              size="xs"
              title={tab.fullLabel}
              type="button"
              variant={active ? "secondary" : "ghost"}
            >
              <span>{tab.label}</span>
              {tab.count > 0 ? (
                <>
                  {" "}
                  <span aria-hidden="true" className="text-[11px] tabular-nums opacity-75">
                    {tab.count}
                  </span>
                </>
              ) : null}
            </Button>
          );
        })}
      </div>
    </div>
  );
}

function InboxQueueSearch({
  value,
  onChange,
  filterSlot,
  unreadOnly,
  onToggleUnreadOnly,
}: {
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly filterSlot?: React.ReactNode | undefined;
  readonly unreadOnly?: boolean | undefined;
  readonly onToggleUnreadOnly?: (() => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [open, setOpen] = useState(false);
  const { inputRef } = useWorkspaceSearchBar({
    value,
    onChange,
    onSlashOpen: () => setOpen(true),
    onAfterClear: () => setOpen(false),
  });
  const visible = open || value.trim().length > 0;

  useEffect(() => {
    if (!visible) return;
    const id = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [inputRef, visible]);

  if (!visible) {
    return (
      <div className="flex min-h-7 min-w-0 flex-1 items-center justify-between gap-1.5">
        <div className="flex min-w-0 items-center gap-1">
          {filterSlot}
          {onToggleUnreadOnly ? (
            <Button
              aria-pressed={unreadOnly === true}
              className={cn(unreadOnly && "text-foreground")}
              data-testid="inbox-unread-only-toggle"
              onClick={onToggleUnreadOnly}
              size="xs"
              title={t("inbox.unreadOnlyToggle")}
              variant={unreadOnly ? "secondary" : "ghost"}
            >
              <span>{t("inbox.unreadOnlyToggle")}</span>
            </Button>
          ) : null}
        </div>
        <Button
          aria-label={t("inbox.searchQueueAria")}
          data-testid="inbox-search-toggle"
          onClick={() => setOpen(true)}
          size="icon-xs"
          title={t("inbox.searchQueueAria")}
          variant="ghost"
        >
          <SearchIcon className="size-3.5" />
        </Button>
      </div>
    );
  }

  return (
    <div className="flex min-h-7 min-w-0 flex-1 items-center gap-1">
      <WorkspaceSearchInput
        ariaLabel={t("inbox.filterPlaceholder")}
        className="min-w-0 flex-1"
        clearTestId="inbox-search-clear"
        inputRef={inputRef}
        onAfterClear={() => setOpen(false)}
        onChange={onChange}
        placeholder={t("inbox.filterPlaceholder")}
        showClearButtonWhenEmpty
        size="xs"
        slashFocus={false}
        testId="inbox-search-input"
        value={value}
      />
    </div>
  );
}

function InboxQueueFooter({
  isLoading,
  filteredCount,
  activeTabTotalCount,
  hasAnyFilterActive,
  hasMoreFeed,
  loadingMoreFeed,
  onLoadMoreFeed,
}: {
  readonly isLoading: boolean;
  readonly filteredCount: number;
  readonly activeTabTotalCount: number;
  readonly hasAnyFilterActive: boolean;
  readonly hasMoreFeed: boolean;
  readonly loadingMoreFeed: boolean;
  readonly onLoadMoreFeed: (() => void) | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const isDesktopViewport = useMediaQuery(INKADE_MEDIA_QUERIES.md);
  const isCoarsePointer = useMediaQuery("(pointer: coarse)");
  const showDesktopShortcutHint = isDesktopViewport && !isCoarsePointer;
  if (isLoading) return null;
  if (hasMoreFeed && onLoadMoreFeed) {
    return (
      <div className="flex justify-center px-4 py-3">
        <Button data-testid="inbox-feed-load-more" disabled={loadingMoreFeed} loading={loadingMoreFeed} onClick={onLoadMoreFeed} size="xs" variant="outline">
          {loadingMoreFeed ? t("library.loadingMore") : t("library.loadMore")}
        </Button>
      </div>
    );
  }
  if (filteredCount > 0) {
    const summaryCount = hasAnyFilterActive ? filteredCount : activeTabTotalCount;
    return (
      <p
        className="px-4 py-4 text-center text-[11px] text-muted-foreground"
        data-testid="inbox-queue-end-summary"
      >
        {showDesktopShortcutHint
          ? t("inbox.queueEndSummary", { count: summaryCount })
          : t("inbox.queueEndSummaryMobile", { count: summaryCount })}
        {hasAnyFilterActive && activeTabTotalCount > filteredCount ? (
          <span className="ml-1 tabular-nums">{`(${filteredCount}/${activeTabTotalCount})`}</span>
        ) : null}
      </p>
    );
  }
  return null;
}

function InboxQueueScrollContent({ props, filterTabs, scrollViewportRef }: {
  readonly props: InboxQueuePaneProps;
  readonly filterTabs: readonly InboxFilterTabDescriptor[];
  readonly scrollViewportRef: React.RefObject<HTMLDivElement | null>;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const paginationCtx = useContext(InboxFeedPaginationContext);
  const { filteredItems, isLoading, isError = false, onRetry, activeTab, filterText, snoozedCount, onChangeTab, onChangeFilterText, scrollToIndexRef } = props;
  const hasMoreFeed = props.hasMoreFeed ?? paginationCtx?.hasMoreFeed ?? false;
  const loadingMoreFeed = props.loadingMoreFeed ?? paginationCtx?.loadingMoreFeed ?? false;
  const onLoadMoreFeed = props.onLoadMoreFeed ?? paginationCtx?.onLoadMoreFeed;

  const virtualizer = useListVirtualizer({
    count: filteredItems.length,
    getScrollElement: () => scrollViewportRef.current,
    estimateSize: () => 86,
    overscan: 8,
    gap: 4,
    getItemKey: (idx) => filteredItems[idx]?.id ?? idx,
  });

  useEffect(() => {
    scrollToIndexRef.current = (index: number) => virtualizer.scrollToIndex(index, { align: "auto" });
    return () => {
      scrollToIndexRef.current = null;
    };
  }, [scrollToIndexRef, virtualizer]);

  const restoreKey = buildCurrentRouteRestoreKey();
  const selectedIndex = props.selectedItemId
    ? filteredItems.findIndex((item) => item.id === props.selectedItemId)
    : -1;
  useRegisterRouteSnapshotCapturer(restoreKey, () => {
    if (isLoading && filteredItems.length === 0) return null;
    return {
      kind: "list",
      scrollTop: scrollViewportRef.current?.scrollTop ?? 0,
      anchorId: props.selectedItemId,
      ...(selectedIndex >= 0 ? { itemIndex: selectedIndex } : {}),
    };
  });
  useWorkspaceListReturnRestore({
    restoreKey,
    isReady: !isLoading && filteredItems.length > 0,
    getScrollContainer: () => scrollViewportRef.current,
    onScrollToIndex: (index) => virtualizer.scrollToIndex(index, { align: "auto" }),
    getItemElement: (anchorId) =>
      Array.from(
        scrollViewportRef.current?.querySelectorAll<HTMLElement>("[data-inbox-row-id]") ?? [],
      ).find((el) => el.getAttribute("data-inbox-row-id") === anchorId) ?? null,
  });

  const activeTabLabel = filterTabs.find((tab) => tab.id === activeTab)?.fullLabel ?? activeTab;
  const hasAnyFilterActive =
    filterText.trim().length > 0 || props.hasFilterRules === true || props.unreadOnly === true;
  const firstNonEmptyOtherTab = !hasAnyFilterActive
    ? filterTabs.find((tab) => tab.id !== activeTab && tab.count > 0)
    : undefined;

  const showStandaloneInboxZero =
    !isError &&
    !hasAnyFilterActive &&
    !firstNonEmptyOtherTab &&
    props.tabCounts.all === 0 &&
    (props.systemCount ?? 0) === 0 &&
    snoozedCount === 0;

  let listContent: React.ReactElement;
  if (isLoading) {
    listContent = (
      <MasterListBody>
        <InboxQueueSkeleton rows={5} />
      </MasterListBody>
    );
  } else if (filteredItems.length === 0 && showStandaloneInboxZero) {
    listContent = (
      <Empty className="min-h-[15rem] py-8" data-testid="inbox-queue-zero-empty" density="compact">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CheckCircleIcon className="text-emerald-600 dark:text-emerald-400" />
          </EmptyMedia>
          <EmptyTitle>{t("inbox.inboxZeroTitle")}</EmptyTitle>
          <EmptyDescription className="min-h-10">{t("inbox.inboxZeroDesc")}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  } else if (filteredItems.length === 0) {
    listContent = (
      <InboxQueueEmptyState
        activeTab={activeTab}
        activeTabLabel={activeTabLabel}
        filterText={filterText}
        firstNonEmptyOtherTab={firstNonEmptyOtherTab}
        hasFilterRules={props.hasFilterRules === true}
        hasFilteredOutItems={props.hasFilteredOutItems === true}
        isError={isError}
        onChangeFilterText={onChangeFilterText}
        onChangeTab={onChangeTab}
        onClearUnreadOnly={props.onClearUnreadOnly}
        onResetAllFilters={props.onResetAllFilters}
        onRetry={onRetry}
        snoozedCount={snoozedCount}
        unreadOnly={props.unreadOnly === true}
      />
    );
  } else {
    listContent = (
      <MasterListBody>
        {isError ? (
          <InlineCallout
            actions={
              onRetry ? (
                <Button onClick={onRetry} size="xs" variant="outline">
                  {t("common.retry")}
                </Button>
              ) : null
            }
            className="mb-2 px-2.5 py-2"
            role="alert"
            tone="danger"
          >
            {t("inbox.loadFailedTitle")}
          </InlineCallout>
        ) : null}
        <InboxQueueVirtualRows
          items={filteredItems}
          measureElement={virtualizer.measureElement}
          props={props}
          totalSize={virtualizer.getTotalSize()}
          virtualRows={virtualizer.getVirtualItems()}
        />
      </MasterListBody>
    );
  }

  return (
    <ScrollArea className="min-h-0 flex-1" lockAxis="x" scrollbarGutter="auto" scrollFade viewportRef={scrollViewportRef}>
      <div className="sticky top-0 z-10 bg-background px-2 pt-1.5 pb-1" data-slot="inbox-queue-filters">
        <InboxQueuePillTabs activeTab={activeTab} filterTabs={filterTabs} onChangeTab={onChangeTab} />
      </div>
      {listContent}
      <InboxQueueFooter
        activeTabTotalCount={(() => {
          if (activeTab === "exceptions") return props.tabCounts.exceptions;
          if (activeTab === "digest") return props.tabCounts.digest;
          if (activeTab === "snoozed") return props.tabCounts.snoozed;
          if (activeTab === "system") return props.systemCount ?? filteredItems.length;
          return props.tabCounts.clips;
        })()}
        filteredCount={filteredItems.length}
        hasAnyFilterActive={hasAnyFilterActive}
        hasMoreFeed={hasMoreFeed}
        isLoading={isLoading}
        loadingMoreFeed={loadingMoreFeed}
        onLoadMoreFeed={onLoadMoreFeed}
      />
    </ScrollArea>
  );
}

export function InboxQueuePane(props: InboxQueuePaneProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const scrollViewportRef = useRef<HTMLDivElement | null>(null);
  const selectedItem = props.filteredItems.find((item) => item.id === props.selectedItemId);
  const selectedApproval =
    selectedItem?.kind === "blocking_question" ? selectedItem.binding.pendingApproval : null;
  const liveApproval = selectedApproval && selectedApproval.decision == null ? selectedApproval : null;
  const filterTabs = buildInboxFilterTabs(t, props.tabCounts, props.systemCount ?? 0);

  return (
    <MasterListPane
      defaultWidth={360}
      desktopBreakpoint="md"
      footer={
        liveApproval && selectedItem && props.onApproveItem ? (
          <InboxQueueAskBar
            approvePending={props.approvePending ?? false}
            liveApproval={liveApproval}
            onApproveItem={props.onApproveItem}
            selectedItem={selectedItem}
          />
        ) : undefined
      }
      header={<InboxQueueSearch filterSlot={props.filterSlot} onChange={props.onChangeFilterText} onToggleUnreadOnly={props.onToggleUnreadOnly} unreadOnly={props.unreadOnly} value={props.filterText} />}
      hideOnMobileWhenSelected={Boolean(props.selectedItemId)}
      maxWidth={480}
      minWidth={272}
      pane="inboxList"
      resizeAriaLabel={t("inbox.resizeQueueAria")}
      seamGroup="inbox"
      testId="inbox-list-pane"
    >
      <InboxQueueScrollContent filterTabs={filterTabs} props={props} scrollViewportRef={scrollViewportRef} />
    </MasterListPane>
  );
}
