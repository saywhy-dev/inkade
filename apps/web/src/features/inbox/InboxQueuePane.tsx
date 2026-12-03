import { extractSourceDomain, formatRelativeTime } from "@inkade/core";
import type { UnifiedInboxCounts } from "./inbox-engine.ts";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  cn,
  DocumentKindIcon,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  GlideHighlight,
  Input,
  ScrollArea,
  Skeleton,
  TagList,
} from "@inkade/ui";
import { ClipFavicon } from "../shared/clip-media.tsx";
import { ClockCircleIcon } from "@solar-icons/react/linear/clock-circle";
import { InboxIcon } from "@solar-icons/react/linear/inbox";
import { MagnifierIcon } from "@solar-icons/react/linear/magnifier";
import type React from "react";
import { useEffect, useRef } from "react";
import { MasterListPane, MasterListRow } from "../shell/MasterListPane.tsx";
import { useListVirtualizer } from "../shell/use-list-virtualizer.ts";
import {
  formatSnoozeUntilShort,
  getInboxItemSubtitle,
  getItemKindLabel,
  getQueueDotClassName,
  type InboxFilterTab,
  type UnifiedInboxItem,
} from "./types.ts";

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
  readonly clearReadPending: boolean;
  readonly onClearRead: () => void;
  readonly onOpenQuickCapture: () => void;
  readonly onSelectItem: (itemId: string) => void;
  readonly approvePending?: boolean | undefined;
  readonly onApproveItem?:
    | ((item: UnifiedInboxItem, decision: "approved" | "denied", note?: string) => void)
    | undefined;
  readonly scrollToIndexRef: React.MutableRefObject<((index: number) => void) | null>;
}

export function InboxQueuePane({
  selectedItemId,
  activeTab,
  onChangeTab,
  filterText,
  onChangeFilterText,
  tabCounts,
  filteredItems,
  snoozedCount,
  exitingItemIds,
  isLoading,
  clearReadPending: _clearReadPending,
  onClearRead: _onClearRead,
  onOpenQuickCapture: _onOpenQuickCapture,
  onSelectItem,
  approvePending = false,
  onApproveItem,
  scrollToIndexRef,
}: InboxQueuePaneProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const scrollViewportRef = useRef<HTMLDivElement | null>(null);
  const selectedItem = filteredItems.find((item) => item.id === selectedItemId);
  const selectedApproval =
    selectedItem?.kind === "blocking_question" ? selectedItem.binding.pendingApproval : null;
  const liveApproval = selectedApproval && selectedApproval.decision == null ? selectedApproval : null;

  const virtualizer = useListVirtualizer({
    count: filteredItems.length,
    getScrollElement: () => scrollViewportRef.current,
    estimateSize: () => 86,
    overscan: 8,
    gap: 4,
    getItemKey: (idx) => filteredItems[idx]?.id ?? idx,
  });

  useEffect(() => {
    scrollToIndexRef.current = (index: number) => {
      virtualizer.scrollToIndex(index, { align: "auto" });
    };
    return () => {
      scrollToIndexRef.current = null;
    };
  }, [scrollToIndexRef, virtualizer]);

  const filterTabs: ReadonlyArray<{
    readonly id: InboxFilterTab;
    readonly label: string;
    readonly fullLabel: string;
    readonly count: number;
  }> = [
    {
      id: "exceptions",
      label: t("inbox.tabExceptionsShort"),
      fullLabel: t("inbox.tabExceptions"),
      count: tabCounts.exceptions,
    },
    {
      id: "digest",
      label: t("inbox.tabDigestShort"),
      fullLabel: t("inbox.tabDigest"),
      count: tabCounts.digest,
    },
    {
      id: "clips",
      label: t("inbox.tabClipsShort"),
      fullLabel: t("inbox.tabClips"),
      count: tabCounts.clips,
    },
    {
      id: "snoozed",
      label: t("inbox.tabSnoozedShort"),
      fullLabel: t("inbox.tabSnoozed"),
      count: tabCounts.snoozed,
    },
  ];

  const virtualItems = virtualizer.getVirtualItems();
  const activeTabLabel = filterTabs.find((tab) => tab.id === activeTab)?.fullLabel ?? activeTab;
  const firstNonEmptyOtherTab = !filterText.trim()
    ? filterTabs.find((tab) => tab.id !== activeTab && tab.count > 0)
    : undefined;

  return (
    <MasterListPane
      className="md:border-r md:border-border/60"
      defaultWidth={360}
      desktopBreakpoint="md"
      footer={
        liveApproval && selectedItem && onApproveItem ? (
          <div
            className="flex flex-col gap-1.5 border-t border-border/70 bg-background px-3 py-2.5"
            data-slot="inbox-ask-bar"
          >
            <p className="line-clamp-1 text-xs font-medium text-foreground">
              {liveApproval.question || liveApproval.action}
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              {(liveApproval.options ?? []).slice(0, 4).map((option, index) => (
                <Button
                  disabled={approvePending}
                  key={option}
                  onClick={() => onApproveItem(selectedItem, "approved", option)}
                  size="xs"
                  type="button"
                  variant="outline"
                >
                  <span className="font-mono text-[10px] opacity-60">{index + 1}</span>
                  {option}
                </Button>
              ))}
              <Button
                disabled={approvePending}
                onClick={() => onApproveItem(selectedItem, "denied")}
                size="xs"
                type="button"
                variant="ghost"
              >
                {t("agentControl.denyAction")}
              </Button>
            </div>
          </div>
        ) : undefined
      }
      header={
        <div
          aria-label={t("inbox.filterTabsAria")}
          className="flex h-11 shrink-0 items-end justify-between gap-1 border-b border-border/60 px-2.5"
          role="tablist"
        >
          {filterTabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                aria-label={tab.count > 0 ? `${tab.fullLabel} ${tab.count}` : tab.fullLabel}
                aria-selected={active}
                className={cn(
                  "inline-flex min-w-0 flex-1 cursor-pointer items-center justify-center gap-1 whitespace-nowrap border-b-2 px-1 py-2 text-xs transition-colors duration-[var(--duration-micro)]",
                  active
                    ? "border-foreground font-medium text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )}
                key={tab.id}
                onClick={() => onChangeTab(tab.id)}
                role="tab"
                title={tab.fullLabel}
                type="button"
              >
                <span className="truncate">{tab.label}</span>
                {tab.count > 0 && (
                  <span className="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      }
      hideOnMobileWhenSelected={Boolean(selectedItemId)}
      maxWidth={480}
      minWidth={272}
      pane="inboxList"
      resizeAriaLabel={t("inbox.resizeQueueAria")}
      secondaryFilters={
        <div className="border-b border-border/60 px-2.5 py-2">
          <Input
            onChange={(e) => onChangeFilterText(e.target.value)}
            placeholder={t("inbox.filterPlaceholder")}
            size="sm"
            startAddon={<MagnifierIcon />}
            value={filterText}
          />
        </div>
      }
      testId="inbox-list-pane"
    >

      <ScrollArea className="min-h-0 flex-1" scrollFade viewportRef={scrollViewportRef}>
        {isLoading ? (
          <div aria-busy="true" className="divide-y divide-border/60">
            {["w-44", "w-36", "w-48", "w-40", "w-52"].map((titleWidth, idx) => (
              <div className="flex flex-col gap-1.5 px-3.5 py-2.5" key={idx}>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <Skeleton className="size-1.5 shrink-0 rounded-full" />
                    <Skeleton className="size-3.5 shrink-0 rounded-sm" />
                    <Skeleton className={`h-3.5 max-w-full ${titleWidth}`} />
                  </div>
                  <Skeleton className="h-3 w-10 shrink-0" />
                </div>
                <Skeleton className="ml-3.5 h-3 w-4/5" />
                <div className="flex items-center gap-2 pl-3.5">
                  <Skeleton className="h-3 w-12" />
                  <Skeleton className="h-3 w-20" />
                </div>
              </div>
            ))}
          </div>
        ) : filteredItems.length === 0 ? (
          <Empty className="py-8" density="compact">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <InboxIcon />
              </EmptyMedia>
              <EmptyTitle>
                {firstNonEmptyOtherTab
                  ? t("inbox.emptyBucketTitle", { tab: activeTabLabel })
                  : activeTab === "exceptions" && !filterText && snoozedCount > 0
                    ? t("inbox.inboxZeroTitle")
                    : t("inbox.inboxZeroFilteredTitle")}
              </EmptyTitle>
              <EmptyDescription>
                {firstNonEmptyOtherTab
                  ? t("inbox.emptyBucketDesc")
                  : activeTab === "exceptions" && !filterText && snoozedCount > 0
                    ? t("inbox.inboxZeroDesc")
                    : t("inbox.inboxZeroFilteredDesc")}
              </EmptyDescription>
            </EmptyHeader>
            {firstNonEmptyOtherTab ? (
              <EmptyContent>
                <Button
                  onClick={() => onChangeTab(firstNonEmptyOtherTab.id)}
                  size="sm"
                  variant="outline"
                >
                  {t("inbox.switchToBucketBtn", {
                    tab: firstNonEmptyOtherTab.label,
                    count: firstNonEmptyOtherTab.count,
                  })}
                </Button>
              </EmptyContent>
            ) : (filterText || activeTab !== "exceptions") ? (
              <EmptyContent>
                <Button
                  onClick={() => {
                    onChangeFilterText("");
                    onChangeTab("exceptions");
                  }}
                  size="sm"
                  variant="outline"
                >
                  {t("inbox.clearFilter")}
                </Button>
              </EmptyContent>
            ) : null}
          </Empty>
        ) : (
          <div className="p-2">
            <GlideHighlight
              className="relative w-full"
              highlightClassName="rounded-md bg-muted/45"
              mode="pointer"
              style={{ height: `${virtualizer.getTotalSize()}px` }}
            >
              {virtualItems.map((virtualRow) => {
                const item = filteredItems[virtualRow.index];
                if (!item) return null;
                const isSelected = selectedItemId === item.id;
                const isExiting = exitingItemIds.has(item.id);
                const domain =
                  item.kind === "clip" || item.kind === "digest"
                    ? extractSourceDomain(item.doc.sourceUrl)
                    : null;
                const clipMeta =
                  item.kind === "clip" || item.kind === "digest"
                    ? (item.doc.sourceMeta ?? {})
                    : null;
                const rawFavicon =
                  typeof clipMeta?.["faviconUrl"] === "string"
                    ? clipMeta["faviconUrl"]
                    : typeof clipMeta?.["favicon"] === "string"
                      ? clipMeta["favicon"]
                      : null;
                const faviconUrl =
                  rawFavicon &&
                  (/^https?:\/\//i.test(rawFavicon) || rawFavicon.startsWith("/api/v1/attachments/"))
                    ? rawFavicon
                    : null;
                const tags = item.kind === "clip" || item.kind === "digest" ? item.doc.tags : [];
                const subtitle = getInboxItemSubtitle(item, t);

                return (
                  <MasterListRow
                    as="button"
                    className={cn(
                      "absolute top-0 left-0 z-10 gap-1 py-2.5 transition-[opacity,transform,colors] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)]",
                      isExiting
                        ? "pointer-events-none -translate-x-2 opacity-0"
                        : isSelected
                          ? "bg-surface-active"
                          : "bg-transparent hover:bg-muted/45 in-data-[glide-visible=true]:hover:bg-transparent",
                    )}
                    data-glide-item
                    data-inbox-kind={item.kind}
                    data-index={virtualRow.index}
                    elementRef={virtualizer.measureElement}
                    key={item.id}
                    onClick={() => onSelectItem(item.id)}
                    selected={isSelected && !isExiting}
                    style={{ transform: `translateY(${virtualRow.start}px)` }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          aria-hidden="true"
                          className={cn("size-1.5 shrink-0 rounded-full", getQueueDotClassName(item))}
                        />
                        {item.kind === "clip" || item.kind === "digest" ? (
                          <DocumentKindIcon kind={item.doc.kind} size="xs" />
                        ) : null}
                        <span
                          className={cn(
                            "truncate text-xs text-foreground",
                            item.unread ? "font-semibold" : "font-medium",
                          )}
                        >
                          {item.title}
                        </span>
                      </div>
                      <span className="shrink-0 font-mono text-[10px] text-foreground/70 tabular-nums">
                        {formatRelativeTime(item.sortAt, { locale })}
                      </span>
                    </div>

                    {subtitle && (
                      <p className="line-clamp-1 pl-3.5 text-xs text-foreground/75">{subtitle}</p>
                    )}

                    <div className="flex items-center gap-1.5 pl-3.5 text-[11px] text-foreground/75">
                      <span className="shrink-0 text-[10px] font-medium uppercase tracking-wide text-foreground/85">
                        {getItemKindLabel(item, t)}
                      </span>
                      {domain && (
                        <>
                          <span aria-hidden="true" className="shrink-0 text-muted-foreground/45">
                            ·
                          </span>
                          <span
                            aria-label={t("inbox.clipDomainAria", { domain })}
                            className="inline-flex min-w-0 max-w-44 items-center gap-1"
                            title={domain}
                          >
                            <ClipFavicon className="size-3.5" domain={domain} faviconUrl={faviconUrl} />
                            <span className="truncate">{domain}</span>
                          </span>
                        </>
                      )}
                      {item.snoozedUntil && (
                        <Badge className="shrink-0" size="sm" variant="outline">
                          <ClockCircleIcon className="size-2.5" />
                          <span>
                            {t("inbox.snoozedUntilBadge", {
                              until: formatSnoozeUntilShort(item.snoozedUntil),
                            })}
                          </span>
                        </Badge>
                      )}
                    </div>

                    {tags.length > 0 && (
                      <div className="pl-3.5">
                        <TagList
                          formatOverflow={(count) => t("library.moreTagsCount", { count })}
                          maxFallbackVisible={3}
                          size="sm"
                          tags={tags}
                        />
                      </div>
                    )}
                  </MasterListRow>
                );
              })}
            </GlideHighlight>
          </div>
        )}
        {!isLoading && filteredItems.length > 0 ? (
          <p className="px-4 py-4 text-center text-[11px] text-muted-foreground">
            {t("inbox.queueEndSummary", { count: filteredItems.length })}
          </p>
        ) : null}
      </ScrollArea>
    </MasterListPane>
  );
}
