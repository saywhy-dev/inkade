import type { Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, Input, ScrollArea } from "@inkade/ui";
import { CloseIcon, SearchIcon } from "@inkade/ui/icons";
import type React from "react";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { useEventListener } from "usehooks-ts";
import { hasActiveOverlayInDom, isEditableEventTarget } from "../../lib/shortcuts.ts";
import type { InboxSnoozePreset } from "../shell/EntityContextMenus.tsx";
import { MasterListBody, MasterListPane } from "../shell/MasterListPane.tsx";
import { LibraryListSkeleton } from "../shell/ViewSkeletons.tsx";
import { useListVirtualizer } from "../shell/use-list-virtualizer.ts";
import type { UnifiedInboxCounts } from "./inbox-engine.ts";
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
  readonly filteredItems: readonly UnifiedInboxItem[];
  readonly snoozedCount: number;
  readonly exitingItemIds: ReadonlySet<string>;
  readonly isLoading: boolean;
  readonly isError?: boolean | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly unreadOnly?: boolean | undefined;
  readonly onToggleUnreadOnly?: (() => void) | undefined;
  readonly filterSlot?: React.ReactNode | undefined;
  readonly targetSpaces?: readonly Space[] | undefined;
  readonly hasFilteredOutItems?: boolean | undefined;
  readonly onClearUnreadOnly?: (() => void) | undefined;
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
  readonly onApproveItem?: ((item: UnifiedInboxItem, decision: "approved" | "denied", note?: string) => void) | undefined;
  readonly hasMoreFeed?: boolean | undefined;
  readonly loadingMoreFeed?: boolean | undefined;
  readonly onLoadMoreFeed?: (() => void) | undefined;
  readonly scrollToIndexRef: React.MutableRefObject<((index: number) => void) | null>;
}

function buildInboxFilterTabs(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  tabCounts: UnifiedInboxCounts,
): readonly InboxFilterTabDescriptor[] {
  return [
    { id: "exceptions", label: t("inbox.tabExceptionsShort"), fullLabel: t("inbox.tabExceptions"), count: tabCounts.exceptions },
    { id: "digest", label: t("inbox.tabDigestShort"), fullLabel: t("inbox.tabDigest"), count: tabCounts.digest },
    { id: "clips", label: t("inbox.tabClipsShort"), fullLabel: t("inbox.tabClips"), count: tabCounts.clips },
    { id: "snoozed", label: t("inbox.tabSnoozedShort"), fullLabel: t("inbox.tabSnoozed"), count: tabCounts.snoozed },
  ];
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
  return (
    <div
      aria-label={t("inbox.filterTabsAria")}
      className="flex w-full min-w-0 flex-nowrap items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      role="tablist"
    >
      {filterTabs.map((tab) => {
        const active = activeTab === tab.id;
        return (
          <button
            aria-label={tab.fullLabel}
            aria-selected={active}
            className={cn(
              "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full px-2 text-[11px] transition-colors duration-[var(--duration-micro)]",
              active
                ? "bg-secondary font-medium text-foreground"
                : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
            )}
            data-testid={`inbox-pill-tab-${tab.id}`}
            key={tab.id}
            onClick={() => onChangeTab(tab.id)}
            role="tab"
            title={tab.fullLabel}
            type="button"
          >
            <span>{tab.label}</span>
            {tab.count > 0 ? (
              <span aria-hidden="true" className="font-mono text-[10px] tabular-nums opacity-70">
                {tab.count}
              </span>
            ) : null}
          </button>
        );
      })}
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
  const inputRef = useRef<HTMLInputElement | null>(null);
  const visible = open || value.trim().length > 0;

  useEffect(() => {
    if (!visible) return;
    const id = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [visible]);

  useEventListener("keydown", (event: KeyboardEvent) => {
    if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
    if (hasActiveOverlayInDom() || isEditableEventTarget(event.target)) return;
    event.preventDefault();
    setOpen(true);
  });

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
      <Input
        aria-label={t("inbox.filterPlaceholder")}
        className="min-w-0 flex-1"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          onChange("");
          setOpen(false);
        }}
        placeholder={t("inbox.filterPlaceholder")}
        ref={inputRef}
        size="xs"
        startAddon={<SearchIcon />}
        value={value}
      />
      <Button
        aria-label={t("common.clear")}
        onClick={() => {
          onChange("");
          setOpen(false);
        }}
        size="icon-xs"
        title={t("common.clear")}
        variant="ghost"
      >
        <CloseIcon className="size-3" />
      </Button>
    </div>
  );
}

function InboxQueueFooter({
  isLoading,
  filteredCount,
  totalSummaryCount,
  hasMoreFeed,
  loadingMoreFeed,
  onLoadMoreFeed,
}: {
  readonly isLoading: boolean;
  readonly filteredCount: number;
  readonly totalSummaryCount: number;
  readonly hasMoreFeed: boolean;
  readonly loadingMoreFeed: boolean;
  readonly onLoadMoreFeed: (() => void) | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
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
    return (
      <p className="px-4 py-4 text-center text-[11px] text-muted-foreground">
        {t("inbox.queueEndSummary", { count: totalSummaryCount })}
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

  const activeTabLabel = filterTabs.find((tab) => tab.id === activeTab)?.fullLabel ?? activeTab;
  const firstNonEmptyOtherTab = !filterText.trim()
    ? filterTabs.find((tab) => tab.id !== activeTab && tab.count > 0)
    : undefined;

  return (
    <ScrollArea className="min-h-0 flex-1" scrollFade viewportRef={scrollViewportRef}>
      {isLoading ? (
        <MasterListBody>
          <LibraryListSkeleton rows={5} />
        </MasterListBody>
      ) : filteredItems.length === 0 ? (
        <InboxQueueEmptyState
          activeTab={activeTab}
          activeTabLabel={activeTabLabel}
          filterText={filterText}
          firstNonEmptyOtherTab={firstNonEmptyOtherTab}
          hasFilteredOutItems={props.hasFilteredOutItems === true}
          isError={isError}
          onChangeFilterText={onChangeFilterText}
          onChangeTab={onChangeTab}
          onClearUnreadOnly={props.onClearUnreadOnly}
          onRetry={onRetry}
          snoozedCount={snoozedCount}
          unreadOnly={props.unreadOnly === true}
        />
      ) : (
        <MasterListBody>
          {isError ? (
            <div
              className="mb-2 flex items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-2 text-xs"
              role="alert"
            >
              <span className="text-destructive-text">{t("inbox.loadFailedTitle")}</span>
              {onRetry ? (
                <Button onClick={onRetry} size="xs" variant="outline">
                  {t("common.retry")}
                </Button>
              ) : null}
            </div>
          ) : null}
          <InboxQueueVirtualRows
            items={filteredItems}
            measureElement={virtualizer.measureElement}
            props={props}
            totalSize={virtualizer.getTotalSize()}
            virtualRows={virtualizer.getVirtualItems()}
          />
        </MasterListBody>
      )}
      <InboxQueueFooter
        filteredCount={filteredItems.length}
        hasMoreFeed={hasMoreFeed}
        isLoading={isLoading}
        loadingMoreFeed={loadingMoreFeed}
        onLoadMoreFeed={onLoadMoreFeed}
        totalSummaryCount={activeTab === "snoozed" ? filteredItems.length : props.tabCounts.all}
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
  const filterTabs = buildInboxFilterTabs(t, props.tabCounts);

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
      secondaryFilters={<InboxQueuePillTabs activeTab={props.activeTab} filterTabs={filterTabs} onChangeTab={props.onChangeTab} />}
      testId="inbox-list-pane"
    >
      <InboxQueueScrollContent filterTabs={filterTabs} props={props} scrollViewportRef={scrollViewportRef} />
    </MasterListPane>
  );
}
