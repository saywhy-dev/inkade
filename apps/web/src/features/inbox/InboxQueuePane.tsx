import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  GlideHighlight,
  Input,
  ScrollArea,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import { SearchIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useRef } from "react";
import type { InboxSnoozePreset } from "../shell/EntityContextMenus.tsx";
import { MasterListBody, MasterListPane } from "../shell/MasterListPane.tsx";
import { LibraryListSkeleton } from "../shell/ViewSkeletons.tsx";
import { useListVirtualizer } from "../shell/use-list-virtualizer.ts";
import type { UnifiedInboxCounts } from "./inbox-engine.ts";
import {
  type InboxFilterTabDescriptor,
  InboxQueueAskBar,
  InboxQueueEmptyState,
  InboxQueueRowItem,
} from "./InboxQueueRowItem.tsx";
import type { InboxFilterTab, UnifiedInboxItem } from "./types.ts";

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
  readonly onSelectItem: (itemId: string) => void;
  readonly onToggleUnreadItem?: ((item: UnifiedInboxItem) => void) | undefined;
  readonly onSnoozeItem?: ((item: UnifiedInboxItem, preset: InboxSnoozePreset) => void) | undefined;
  readonly onOpenItemDocument?: ((item: UnifiedInboxItem) => void) | undefined;
  readonly approvePending?: boolean | undefined;
  readonly onApproveItem?:
    | ((item: UnifiedInboxItem, decision: "approved" | "denied", note?: string) => void)
    | undefined;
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

function InboxQueueScrollContent({
  props,
  filterTabs,
  scrollViewportRef,
}: {
  readonly props: InboxQueuePaneProps;
  readonly filterTabs: readonly InboxFilterTabDescriptor[];
  readonly scrollViewportRef: React.RefObject<HTMLDivElement | null>;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const {
    filteredItems,
    isLoading,
    isError = false,
    onRetry,
    activeTab,
    filterText,
    snoozedCount,
    exitingItemIds,
    selectedItemId,
    onSelectItem,
    onChangeTab,
    onChangeFilterText,
    scrollToIndexRef,
  } = props;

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
          isError={isError}
          onChangeFilterText={onChangeFilterText}
          onChangeTab={onChangeTab}
          onRetry={onRetry}
          snoozedCount={snoozedCount}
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
          <GlideHighlight
            className="relative w-full"
            highlightClassName="rounded-md bg-muted/45"
            mode="pointer"
            style={{ height: `${virtualizer.getTotalSize()}px` }}
          >
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const item = filteredItems[virtualRow.index];
              if (!item) return null;
              return (
                <InboxQueueRowItem
                  index={virtualRow.index}
                  isExiting={exitingItemIds.has(item.id)}
                  isSelected={selectedItemId === item.id}
                  item={item}
                  key={item.id}
                  measureElement={virtualizer.measureElement}
                  onOpenDocument={props.onOpenItemDocument}
                  onSelectItem={onSelectItem}
                  onSnooze={props.onSnoozeItem}
                  onToggleUnread={props.onToggleUnreadItem}
                  start={virtualRow.start}
                />
              );
            })}
          </GlideHighlight>
        </MasterListBody>
      )}
      {!isLoading && filteredItems.length > 0 ? (
        <p className="px-4 py-4 text-center text-[11px] text-muted-foreground">
          {t("inbox.queueEndSummary", { count: filteredItems.length })}
        </p>
      ) : null}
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
      header={
        <Input
          className="min-w-0 flex-1"
          onChange={(e) => props.onChangeFilterText(e.target.value)}
          placeholder={t("inbox.filterPlaceholder")}
          size="xs"
          startAddon={<SearchIcon />}
          value={props.filterText}
        />
      }
      hideOnMobileWhenSelected={Boolean(props.selectedItemId)}
      maxWidth={480}
      minWidth={272}
      pane="inboxList"
      resizeAriaLabel={t("inbox.resizeQueueAria")}
      secondaryFilters={
        <SegmentedControl aria-label={t("inbox.filterTabsAria")} className="w-full" role="tablist" size="sm">
          {filterTabs.map((tab) => (
            <SegmentedControlItem
              aria-label={tab.count > 0 ? `${tab.fullLabel} ${tab.count}` : tab.fullLabel}
              aria-selected={props.activeTab === tab.id}
              className="min-w-0 flex-1 justify-center gap-1 px-1.5"
              key={tab.id}
              onClick={() => props.onChangeTab(tab.id)}
              pressed={props.activeTab === tab.id}
              role="tab"
              title={tab.fullLabel}
            >
              <span className="truncate">{tab.label}</span>
              {tab.count > 0 && <span className="shrink-0 font-mono text-[10px] tabular-nums">{tab.count}</span>}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      }
      testId="inbox-list-pane"
    >
      <InboxQueueScrollContent filterTabs={filterTabs} props={props} scrollViewportRef={scrollViewportRef} />
    </MasterListPane>
  );
}
