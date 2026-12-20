import {
  COMMENT_ANCHOR_KINDS,
  COMMENT_AUTHOR_TYPES,
  COMMENT_STATUSES,
  formatRelativeTime,
  type AgentPendingApproval,
  type InboxFeedCommentReplyItem,
  type Space,
  type SpaceId,
} from "@inkade/core";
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
  StatusDot,
  TagList,
} from "@inkade/ui";
import { ArrowUpRightIcon, ChatIcon, ClockIcon, HighlighterIcon, InboxIcon } from "@inkade/ui/icons";
import type React from "react";
import { ClipFavicon } from "../shared/clip-media.tsx";
import { InboxCaptureSourceBadge } from "./InboxCaptureSourceBadge.tsx";
import { MasterListRow } from "../shell/MasterListPane.tsx";
import {
  buildInboxContextMenuEntries,
  type InboxSnoozePreset,
} from "../shell/EntityContextMenus.tsx";
import { EntityContextMenu, EntityMoreActionsMenu } from "../shell/EntityContextMenu.tsx";
import { ViewLoadErrorCard } from "../shell/ViewLoadErrorCard.tsx";
import { getBindingDocumentId, getConflictDocumentId } from "./inbox-binding-helpers.ts";
import { isDocBackedInboxItem } from "./inbox-kind-registry.ts";
import { formatSnoozeUntilShort, toInboxQueueRowViewModel } from "./inbox-presenter.ts";
import type { InboxFilterTab, UnifiedInboxItem } from "./types.ts";

export interface InboxFilterTabDescriptor {
  readonly id: InboxFilterTab;
  readonly label: string;
  readonly fullLabel: string;
  readonly count: number;
}

export function InboxQueueAskBar({
  liveApproval,
  selectedItem,
  approvePending,
  onApproveItem,
}: {
  readonly liveApproval: AgentPendingApproval;
  readonly selectedItem: UnifiedInboxItem;
  readonly approvePending: boolean;
  readonly onApproveItem: (item: UnifiedInboxItem, decision: "approved" | "denied", note?: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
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
            <span className="font-mono text-[11px] opacity-60">{index + 1}</span>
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
  );
}

export function InboxQueueEmptyState({
  isError,
  onRetry,
  activeTab,
  activeTabLabel,
  filterText,
  snoozedCount,
  firstNonEmptyOtherTab,
  onChangeTab,
  onChangeFilterText,
  unreadOnly = false,
  hasFilterRules = false,
  hasFilteredOutItems = false,
  onClearUnreadOnly,
  onResetAllFilters,
}: {
  readonly isError: boolean;
  readonly onRetry?: (() => void) | undefined;
  readonly activeTab: InboxFilterTab;
  readonly activeTabLabel: string;
  readonly filterText: string;
  readonly snoozedCount: number;
  readonly firstNonEmptyOtherTab?: InboxFilterTabDescriptor | undefined;
  readonly unreadOnly?: boolean | undefined;
  readonly hasFilterRules?: boolean | undefined;
  readonly hasFilteredOutItems?: boolean | undefined;
  readonly onClearUnreadOnly?: (() => void) | undefined;
  readonly onResetAllFilters?: (() => void) | undefined;
  readonly onChangeTab: (tab: InboxFilterTab) => void;
  readonly onChangeFilterText: (text: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (isError) {
    return (
      <ViewLoadErrorCard
        className="py-8"
        description={t("inbox.loadFailedDesc")}
        onRetry={onRetry}
        testId="inbox-list-error-state"
        title={t("inbox.loadFailedTitle")}
      />
    );
  }
  const hasFilterText = filterText.trim().length > 0;
  const hasActiveFilters = hasFilterText || hasFilterRules || unreadOnly;
  const isInboxZeroWithSnoozed = activeTab === "exceptions" && !hasActiveFilters && snoozedCount > 0;
  const handleClearFilters = () => {
    if (onResetAllFilters) {
      onResetAllFilters();
      return;
    }
    onClearUnreadOnly?.();
    onChangeFilterText("");
    onChangeTab("exceptions");
  };
  if (unreadOnly && !hasFilterText && !hasFilterRules && (onResetAllFilters || onClearUnreadOnly)) {
    return (
      <Empty className="min-h-[15rem] py-8" density="compact" data-testid="inbox-unread-only-empty">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <InboxIcon />
          </EmptyMedia>
          <EmptyTitle>{t("inbox.unreadOnlyEmptyTitle")}</EmptyTitle>
          <EmptyDescription className="min-h-10">{t("inbox.unreadOnlyEmptyDesc")}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button onClick={onResetAllFilters ?? onClearUnreadOnly} size="sm" variant="outline">
            {t("inbox.showAllItems")}
          </Button>
        </EmptyContent>
      </Empty>
    );
  }
  return (
    <Empty className="min-h-[15rem] py-8" density="compact">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <InboxIcon />
        </EmptyMedia>
        <EmptyTitle>
          {firstNonEmptyOtherTab
            ? t("inbox.emptyBucketTitle", { tab: activeTabLabel })
            : isInboxZeroWithSnoozed
              ? t("inbox.inboxZeroTitle")
              : t("inbox.inboxZeroFilteredTitle")}
        </EmptyTitle>
        <EmptyDescription className="min-h-10">
          {firstNonEmptyOtherTab
            ? t("inbox.emptyBucketDesc")
            : isInboxZeroWithSnoozed
              ? t("inbox.inboxZeroDesc")
              : t("inbox.inboxZeroFilteredDesc")}
        </EmptyDescription>
      </EmptyHeader>
      {firstNonEmptyOtherTab ? (
        <EmptyContent>
          <Button onClick={() => onChangeTab(firstNonEmptyOtherTab.id)} size="sm" variant="outline">
            {t("inbox.switchToBucketBtn", {
              tab: firstNonEmptyOtherTab.label,
              count: firstNonEmptyOtherTab.count,
            })}
          </Button>
        </EmptyContent>
      ) : hasActiveFilters || activeTab !== "exceptions" || hasFilteredOutItems ? (
        <EmptyContent>
          <Button
            data-testid="inbox-clear-filter-btn"
            onClick={handleClearFilters}
            size="sm"
            variant="outline"
          >
            {t("inbox.clearFilter")}
          </Button>
        </EmptyContent>
      ) : null}
    </Empty>
  );
}

interface InboxQueueRowItemProps {
  readonly item: UnifiedInboxItem;
  readonly index: number;
  readonly start: number;
  readonly isSelected: boolean;
  readonly isExiting: boolean;
  readonly measureElement: (el: HTMLElement | null) => void;
  readonly targetSpaces?: readonly Space[] | undefined;
  readonly onSelectItem: (itemId: string) => void;
  readonly onToggleUnread?: ((item: UnifiedInboxItem) => void) | undefined;
  readonly onSnooze?: ((item: UnifiedInboxItem, preset: InboxSnoozePreset) => void) | undefined;
  readonly onCustomSnooze?: ((item: UnifiedInboxItem) => void) | undefined;
  readonly onWakeUp?: ((item: UnifiedInboxItem) => void) | undefined;
  readonly onMoveToSpace?: ((item: UnifiedInboxItem, spaceId: SpaceId) => void) | undefined;
  readonly onConvertToArticle?: ((item: UnifiedInboxItem) => void) | undefined;
  readonly onOpenDocument?: ((item: UnifiedInboxItem) => void) | undefined;
  readonly onDismiss?: ((item: UnifiedInboxItem) => void) | undefined;
  readonly onDispatchAde?: ((item: UnifiedInboxItem) => void) | undefined;
  readonly onTrash?: ((item: UnifiedInboxItem) => void) | undefined;
}

function createInboxRowContextEntries(
  props: InboxQueueRowItemProps,
  t: ReturnType<typeof useInkadeTranslation>["t"],
) {
  const { item } = props;
  const isDocBacked = isDocBackedInboxItem(item);
  const isUnarchivableException = item.kind === "conflict" || item.kind === "blocking_question";
  const hasTargetDocument =
    isDocBacked ||
    (item.kind === "conflict"
      ? Boolean(getConflictDocumentId(item.conflict))
      : "binding" in item && Boolean(getBindingDocumentId(item.binding)));
  const canOpenDocument = hasTargetDocument && Boolean(props.onOpenDocument);
  return buildInboxContextMenuEntries(
    {
      isSnoozed: Boolean(item.snoozedUntil),
      targetSpaces: isDocBacked ? props.targetSpaces : undefined,
      onToggleUnread: props.onToggleUnread ? () => props.onToggleUnread?.(item) : undefined,
      onSnooze: props.onSnooze ? (preset) => props.onSnooze?.(item, preset) : undefined,
      onCustomSnooze: props.onCustomSnooze ? () => props.onCustomSnooze?.(item) : undefined,
      onWakeUp: item.snoozedUntil && props.onWakeUp ? () => props.onWakeUp?.(item) : undefined,
      onMoveToSpace:
        isDocBacked && props.onMoveToSpace
          ? (spaceId) => props.onMoveToSpace?.(item, spaceId)
          : undefined,
      onConvertToArticle:
        item.kind === "clip" && props.onConvertToArticle
          ? () => props.onConvertToArticle?.(item)
          : undefined,
      onOpenDocument: canOpenDocument ? () => props.onOpenDocument?.(item) : undefined,
      onDismiss:
        !isUnarchivableException && props.onDismiss ? () => props.onDismiss?.(item) : undefined,
      onDispatchAde: props.onDispatchAde ? () => props.onDispatchAde?.(item) : undefined,
      onTrash: isDocBacked && props.onTrash ? () => props.onTrash?.(item) : undefined,
    },
    t,
  );
}

export function InboxQueueRowItem(props: InboxQueueRowItemProps): React.ReactElement {
  const { item, index, start, isSelected, isExiting, measureElement, onSelectItem } = props;
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const vm = toInboxQueueRowViewModel(item, t);
  const contextMenuItems = createInboxRowContextEntries(props, t);

  return (
    <EntityContextMenu items={contextMenuItems}>
      <MasterListRow
        as="div"
        className={cn(
          "group/row absolute top-0 left-0 z-10 transition-[opacity,transform,colors] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)]",
          isExiting && "pointer-events-none -translate-x-2 opacity-0",
        )}
        data-glide-item
        data-index={index}
        density="comfortable"
        elementRef={measureElement}
        glideManaged
        onClick={() => onSelectItem(item.id)}
        selected={isSelected && !isExiting}
        style={{ transform: `translateY(${start}px)` }}
      >
        <div className="flex items-start gap-1">
          <button
            className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1.5 text-left focus-visible:outline-none focus-visible:underline"
            data-active={isSelected && !isExiting ? "true" : undefined}
            data-inbox-kind={item.kind}
            data-inbox-row-id={item.id}
            onClick={(event) => {
              event.stopPropagation();
              onSelectItem(item.id);
            }}
            type="button"
          >
            <div className="flex w-full items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <StatusDot className={vm.dotClassName} size="xs" />
                {vm.docKind ? <DocumentKindIcon kind={vm.docKind} size="xs" /> : null}
                <span className={cn("truncate text-xs text-foreground", item.unread ? "font-semibold" : "font-medium")}>{item.title}</span>
              </div>
              <span className="shrink-0 text-[11px] text-foreground/70 tabular-nums">{formatRelativeTime(item.sortAt, { locale })}</span>
            </div>
            {vm.subtitle && <p className="line-clamp-1 pl-3.5 text-xs text-foreground/75">{vm.subtitle}</p>}
            <div className="flex flex-wrap items-center gap-1.5 pl-3.5 text-[11px] text-foreground/75">
              <span className="shrink-0 text-[11px] font-medium uppercase tracking-wide text-foreground/85">{vm.kindLabel}</span>
              {vm.captureProvenance ? (
                <InboxCaptureSourceBadge
                  provenance={vm.captureProvenance}
                  testId="inbox-row-capture-badge"
                />
              ) : null}
              {vm.domain && (
                <>
                  <span aria-hidden="true" className="shrink-0 text-muted-foreground/45">·</span>
                  <span className="inline-flex min-w-0 max-w-44 items-center gap-1" title={t("inbox.clipDomainAria", { domain: vm.domain })}>
                    <ClipFavicon className="size-3.5" domain={vm.domain} faviconUrl={vm.faviconUrl} />
                    <span className="truncate">{vm.domain}</span>
                  </span>
                </>
              )}
              {item.snoozedUntil && (
                <Badge className="shrink-0" size="sm" variant="outline">
                  <ClockIcon className="size-2.5" />
                  <span>{t("inbox.snoozedUntilBadge", { until: formatSnoozeUntilShort(item.snoozedUntil) })}</span>
                </Badge>
              )}
            </div>
            {vm.tags.length > 0 && (
              <div className="pl-3.5">
                <TagList formatOverflow={(count) => t("library.moreTagsCount", { count })} maxFallbackVisible={3} size="sm" tags={vm.tags} />
              </div>
            )}
          </button>
          {contextMenuItems.length > 0 ? (
            <span
              className="shrink-0 opacity-0 transition-opacity focus-within:opacity-100 group-hover/row:opacity-100 group-focus-within/row:opacity-100 has-[[data-popup-open]]:opacity-100 [@media(hover:none)]:opacity-100"
              onClick={(event) => event.stopPropagation()}
            >
              <EntityMoreActionsMenu
                items={contextMenuItems}
                label={t("common.moreActions")}
                size="icon-xs"
                stopPropagation
                testId={`inbox-row-more-${item.id}`}
                triggerClassName="size-6"
              />
            </span>
          ) : null}
        </div>
      </MasterListRow>
    </EntityContextMenu>
  );
}

/** Compact row card for unified `comment_reply` feed events (quote + reply snippet + direct jump). */
export function InboxCommentReplyRowItem({
  reply,
  onOpenComment,
}: {
  readonly reply: InboxFeedCommentReplyItem;
  readonly onOpenComment: (reply: InboxFeedCommentReplyItem) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const authorLabel =
    reply.authorName.trim() ||
    (reply.authorType === COMMENT_AUTHOR_TYPES.byKey.Agent
      ? t("reader.authorAgent")
      : reply.authorType === COMMENT_AUTHOR_TYPES.byKey.Collaborator
        ? t("reader.authorCollaborator")
        : t("reader.authorOwner"));
  const quoteLabel = reply.quote.trim() || t("document.discussionsTitle");

  return (
    <MasterListRow
      as="button"
      className="rounded-lg border border-border/60 bg-background/90 hover:bg-muted/50"
      data-inbox-kind="comment_reply"
      data-testid={`inbox-comment-reply-${reply.id}`}
      density="comfortable"
      onClick={() => onOpenComment(reply)}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <StatusDot
            className={reply.isRead ? "bg-muted-foreground/35" : "bg-primary"}
            size="xs"
          />
          {reply.anchorKind === COMMENT_ANCHOR_KINDS.byKey.TextQuote ? (
            <HighlighterIcon className="size-3.5 shrink-0 text-amber-500" />
          ) : (
            <ChatIcon className="size-3.5 shrink-0 text-primary" />
          )}
          <span className={cn("truncate text-xs text-foreground", reply.isRead ? "font-medium" : "font-semibold")}>
            {reply.targetTitle || t("common.untitled")}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {reply.commentStatus === COMMENT_STATUSES.byKey.Resolved && <Badge size="sm" variant="secondary">{t("reader.commentResolvedBadge")}</Badge>}
          <span className="text-[11px] text-muted-foreground tabular-nums">{formatRelativeTime(reply.updatedAt, { locale })}</span>
          <ArrowUpRightIcon className="size-3.5 text-muted-foreground" />
        </div>
      </div>
      {reply.quote.trim() ? (
        <p className="line-clamp-1 border-l-2 border-amber-500/50 pl-2 text-[11px] italic text-muted-foreground">{quoteLabel}</p>
      ) : null}
      <p className="line-clamp-1 pl-3.5 text-xs text-foreground/85">
        <span className="font-medium text-foreground">{authorLabel}: </span>
        <span>{reply.bodyMarkdown}</span>
      </p>
    </MasterListRow>
  );
}
