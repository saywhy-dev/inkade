import { asDocumentId, asProjectId, type InboxFeedCommentReplyItem } from "@inkade/core";
import { getDocumentKindLabels } from "../shell/document-kind-ui-registry.ts";
import {
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Kbd,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
} from "@inkade/ui";
import { CalendarIcon, ChatIcon, CheckCircleIcon, MoreHorizontalIcon, PlusIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useRef, useState } from "react";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { DispatchAdeDialog } from "../shell/DispatchAdeDialog.tsx";
import {
  UnifiedFilterChipsBar,
  UnifiedFilterTrigger,
} from "../shell/UnifiedFilterBuilder.tsx";
import { ViewHeaderBar } from "../shell/ViewHeaderBar.tsx";
import { ViewLoadErrorCard } from "../shell/ViewLoadErrorCard.tsx";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { InboxCustomSnoozeDialog } from "./InboxCustomSnoozeDialog.tsx";
import { useInboxFilterDimensions } from "./inbox-filter-dimensions.tsx";
import { InboxDetailPane } from "./InboxDetailPane.tsx";
import { InboxFeedPaginationContext } from "./InboxQueuePane.tsx";
import { InboxCommentReplyRowItem } from "./InboxQueueRowItem.tsx";
import { InboxQueueSection } from "./InboxQueueSection.tsx";
import type { InboxFilterTab, InboxViewProps, InboxViewUrlState, ShareTargetParams, UnifiedInboxItem } from "./types.ts";
import { useInboxTriage } from "./useInboxTriage.ts";

export type { InboxFilterTab, InboxViewProps, InboxViewUrlState, ShareTargetParams };

function InboxEmptyOrErrorState({
  triage,
  hasEmptyQueueError,
  openQuickCapture,
}: {
  readonly triage: ReturnType<typeof useInboxTriage>;
  readonly hasEmptyQueueError: boolean;
  readonly openQuickCapture: (opts: { readonly target: "inbox" }) => void;
}): React.ReactElement {
  const { t, navigation } = triage;
  if (hasEmptyQueueError) {
    return (
      <ViewLoadErrorCard
        className="max-w-lg"
        description={t("inbox.loadFailedDesc")}
        onRetry={triage.retryQueueSources}
        testId="inbox-queue-error-state"
        title={t("inbox.loadFailedTitle")}
      />
    );
  }
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-1 items-center justify-center px-4 py-10">
      <Empty className="w-full rounded-lg border border-dashed bg-background py-16">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CheckCircleIcon className="text-emerald-600 dark:text-emerald-400" />
          </EmptyMedia>
          <EmptyTitle>{t("inbox.inboxZeroTitle")}</EmptyTitle>
          <EmptyDescription>{t("inbox.inboxZeroDesc")}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent className="flex-row flex-wrap justify-center gap-2">
          {!triage.isReadOnly ? (
            <Button onClick={() => openQuickCapture({ target: "inbox" })} size="sm">
              <PlusIcon />
              {t("inbox.recordOne")}
              <Kbd className="ml-1 hidden sm:inline-flex">C</Kbd>
            </Button>
          ) : null}
          <Button onClick={() => navigation.openDaily()} size="sm" variant="outline">
            <CalendarIcon />
            {t("nav.dailyToday")}
          </Button>
        </EmptyContent>
      </Empty>
    </div>
  );
}

function InboxHeaderActions({
  triage,
  hasEmptyQueueError,
}: {
  readonly triage: ReturnType<typeof useInboxTriage>;
  readonly hasEmptyQueueError: boolean;
}): React.ReactElement | null {
  const { t } = triage;
  if (triage.isReadOnly) return null;
  return (
    <div className="flex items-center gap-1">
      <Menu>
        <MenuTrigger
          render={
            <Button aria-label={t("common.moreActions")} size="icon-sm" title={t("common.moreActions")} variant="ghost" />
          }
        >
          <MoreHorizontalIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem
            disabled={triage.isEmptyInboxZero || hasEmptyQueueError || triage.clearReadMutation.isPending}
            onClick={() => triage.clearReadMutation.mutate()}
          >
            <TrashIcon />
            <span>{t("inbox.clearRead")}</span>
          </MenuItem>
        </MenuPopup>
      </Menu>
    </div>
  );
}

function InboxCommentRepliesStrip({
  replies,
  title,
  onOpenComment,
}: {
  readonly replies: readonly InboxFeedCommentReplyItem[];
  readonly title: string;
  readonly onOpenComment: (reply: InboxFeedCommentReplyItem) => void;
}): React.ReactElement | null {
  if (replies.length === 0) return null;
  return (
    <div
      className="flex max-h-48 shrink-0 flex-col gap-1.5 overflow-y-auto border-b border-border/60 bg-muted/20 px-3 py-2"
      data-testid="inbox-comment-replies"
    >
      <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
        <ChatIcon className="size-3.5 text-primary" />
        <span>{title}</span>
        <span className="font-mono tabular-nums">{replies.length}</span>
      </div>
      <div className="grid grid-cols-1 gap-1.5 lg:grid-cols-2">
        {replies.map((reply) => (
          <InboxCommentReplyRowItem key={reply.id} onOpenComment={onOpenComment} reply={reply} />
        ))}
      </div>
    </div>
  );
}

function InboxQueueAndDetailSplit({
  triage,
  filterDimensions,
  visibleCommentReplies,
  hasFilteredOutItems,
  scrollToIndexRef,
  onCustomSnoozeItem,
}: {
  readonly triage: ReturnType<typeof useInboxTriage>;
  readonly filterDimensions: ReturnType<typeof useInboxFilterDimensions>;
  readonly visibleCommentReplies: readonly InboxFeedCommentReplyItem[];
  readonly hasFilteredOutItems: boolean;
  readonly scrollToIndexRef: React.RefObject<((index: number) => void) | null>;
  readonly onCustomSnoozeItem: ((item: UnifiedInboxItem) => void) | undefined;
}): React.ReactElement {
  const { t } = triage;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {visibleCommentReplies.length > 0 && (
        <InboxCommentRepliesStrip
          onOpenComment={(reply) => {
            if (reply.targetType === "document") {
              triage.navigation.openDocument(asDocumentId(reply.targetId), { comment: reply.commentId });
            } else if (reply.targetType === "project") {
              triage.navigation.openProject(asProjectId(reply.targetId));
            } else {
              triage.navigation.openTasks();
            }
          }}
          replies={visibleCommentReplies}
          title={t("reader.marginaliaTitle")}
        />
      )}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <InboxQueueSection
          filterSlot={
            <UnifiedFilterTrigger
              compact
              dimensions={filterDimensions}
              onChangeRules={triage.setFilterRules}
              rules={triage.filterRules}
              testId="inbox-filter-trigger"
            />
          }
          hasFilteredOutItems={hasFilteredOutItems}
          onCustomSnoozeItem={onCustomSnoozeItem}
          scrollToIndexRef={scrollToIndexRef}
          triage={triage}
        />
        <section
          className={`min-w-0 flex-1 overflow-hidden ${
            triage.selectedItemId ? "flex flex-col" : "hidden md:flex md:flex-col"
          }`}
        >
          <InboxDetailPane triage={triage} />
        </section>
      </div>
    </div>
  );
}

export function InboxView(props: InboxViewProps = {}): React.ReactElement {
  const scrollToIndexRef = useRef<((index: number) => void) | null>(null);
  const [customSnoozeItem, setCustomSnoozeItem] = useState<UnifiedInboxItem | null>(null);
  const triage = useInboxTriage({ ...props, scrollToIndexRef });
  const { t, hasMoreFeed, loadingMoreFeed, loadMoreFeed } = triage;
  const openQuickCapture = useWorkspaceShellStore((s) => s.openQuickCapture);
  const filterDimensions = useInboxFilterDimensions(triage.spaces, getDocumentKindLabels(t));

  const visibleCommentReplies = triage.activeTab === "snoozed" ? [] : triage.filteredCommentReplies;
  const isEmptyInboxZero = triage.isEmptyInboxZero && triage.filteredCommentReplies.length === 0 && !triage.hasMoreFeed;
  const feedPagination = useMemo(
    () => ({ hasMoreFeed, loadingMoreFeed, onLoadMoreFeed: () => { void loadMoreFeed(); } }),
    [hasMoreFeed, loadMoreFeed, loadingMoreFeed],
  );
  const hasEmptyQueueError =
    triage.isQueueSourcesError &&
    triage.unifiedItems.length === 0 &&
    triage.snoozedItems.length === 0 &&
    triage.commentReplies.length === 0;

  return (
    <WorkspaceLayout
      header={
        <ViewHeaderBar
          actions={<InboxHeaderActions hasEmptyQueueError={hasEmptyQueueError} triage={triage} />}
          testId="inbox-header"
          title={
            <div className="flex min-w-0 items-center gap-2">
              <h1 className="truncate text-sm font-semibold tracking-tight text-foreground">{t("inbox.title")}</h1>
              <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                {isEmptyInboxZero ? 0 : triage.tabCounts.all + visibleCommentReplies.length}
              </span>
            </div>
          }
        />
      }
      paneManaged
      rightRail={{ inspectorDocument: triage.selectedFullDoc ?? null }}
    >
      <div className="flex h-full min-h-0 flex-col">
        <UnifiedFilterChipsBar dimensions={filterDimensions} onChangeRules={triage.setFilterRules} onClearAll={() => triage.setFilterRules([])} rules={triage.filterRules} testId="inbox-active-filter-chips" />
        {isEmptyInboxZero || hasEmptyQueueError ? (
          <InboxEmptyOrErrorState hasEmptyQueueError={hasEmptyQueueError} openQuickCapture={openQuickCapture} triage={triage} />
        ) : (
          <InboxFeedPaginationContext.Provider value={feedPagination}>
            <InboxQueueAndDetailSplit
              filterDimensions={filterDimensions}
              hasFilteredOutItems={triage.filteredItems.length === 0 && triage.unifiedItems.length > 0}
              onCustomSnoozeItem={triage.isReadOnly ? undefined : setCustomSnoozeItem}
              scrollToIndexRef={scrollToIndexRef}
              triage={triage}
              visibleCommentReplies={visibleCommentReplies}
            />
          </InboxFeedPaginationContext.Provider>
        )}
        <DispatchAdeDialog onClose={() => triage.setDispatchTarget(null)} target={triage.dispatchTarget} />
        <InboxCustomSnoozeDialog item={customSnoozeItem} onClose={() => setCustomSnoozeItem(null)} onConfirmSnooze={(item, untilIso) => triage.snoozeItemMutation.mutate({ item, untilIso })} pending={triage.snoozeItemMutation.isPending} todayStr={triage.todayStr} />
      </div>
    </WorkspaceLayout>
  );
}
