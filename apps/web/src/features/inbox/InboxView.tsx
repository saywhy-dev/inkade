import type { InboxFeedHighlightReplyItem } from "@inkade/core";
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
import { AlertTriangleIcon, CalendarIcon, ChatIcon, CheckCircleIcon, MoreHorizontalIcon, PlusIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useRef, useState } from "react";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { DispatchAdeDialog } from "../shell/DispatchAdeDialog.tsx";
import {
  UnifiedFilterChipsBar,
  UnifiedFilterTrigger,
} from "../shell/UnifiedFilterBuilder.tsx";
import { ViewHeaderBar } from "../shell/ViewHeaderBar.tsx";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { InboxCustomSnoozeDialog } from "./InboxCustomSnoozeDialog.tsx";
import { useInboxFilterDimensions } from "./inbox-filter-dimensions.tsx";
import { InboxDetailPane } from "./InboxDetailPane.tsx";
import { InboxFeedPaginationContext } from "./InboxQueuePane.tsx";
import { InboxHighlightReplyRowItem } from "./InboxQueueRowItem.tsx";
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
      <div className="mx-auto flex w-full max-w-3xl flex-1 items-center justify-center px-4 py-10">
        <Empty className="w-full rounded-lg border border-destructive/30 bg-background py-16" role="alert">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <AlertTriangleIcon className="text-destructive-text" />
            </EmptyMedia>
            <EmptyTitle>{t("inbox.loadFailedTitle")}</EmptyTitle>
            <EmptyDescription>{t("inbox.loadFailedDesc")}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent className="flex-row flex-wrap justify-center gap-2">
            <Button onClick={triage.retryQueueSources} size="sm" variant="outline">
              {t("common.retry")}
            </Button>
          </EmptyContent>
        </Empty>
      </div>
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

function InboxHighlightRepliesStrip({
  replies,
  title,
  onOpenHighlight,
}: {
  readonly replies: readonly InboxFeedHighlightReplyItem[];
  readonly title: string;
  readonly onOpenHighlight: (reply: InboxFeedHighlightReplyItem) => void;
}): React.ReactElement | null {
  if (replies.length === 0) return null;
  return (
    <div
      className="flex max-h-48 shrink-0 flex-col gap-1.5 overflow-y-auto border-b border-border/60 bg-muted/20 px-3 py-2"
      data-testid="inbox-highlight-replies"
    >
      <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
        <ChatIcon className="size-3.5 text-primary" />
        <span>{title}</span>
        <span className="font-mono tabular-nums">{replies.length}</span>
      </div>
      <div className="grid grid-cols-1 gap-1.5 lg:grid-cols-2">
        {replies.map((reply) => (
          <InboxHighlightReplyRowItem key={reply.id} onOpenHighlight={onOpenHighlight} reply={reply} />
        ))}
      </div>
    </div>
  );
}

export function InboxView(props: InboxViewProps = {}): React.ReactElement {
  const scrollToIndexRef = useRef<((index: number) => void) | null>(null);
  const [customSnoozeItem, setCustomSnoozeItem] = useState<UnifiedInboxItem | null>(null);
  const triage = useInboxTriage({ ...props, scrollToIndexRef });
  const { t } = triage;
  const openQuickCapture = useWorkspaceShellStore((s) => s.openQuickCapture);
  const filterDimensions = useInboxFilterDimensions(triage.spaces, getDocumentKindLabels(t));

  const visibleHighlightReplies =
    triage.activeTab === "snoozed" ? [] : triage.filteredHighlightReplies;
  const hasVisibleHighlightReplies = visibleHighlightReplies.length > 0;
  const isEmptyInboxZero =
    triage.isEmptyInboxZero && triage.filteredHighlightReplies.length === 0 && !triage.hasMoreFeed;
  const { hasMoreFeed, loadingMoreFeed, loadMoreFeed } = triage;
  const feedPagination = useMemo(
    () => ({
      hasMoreFeed,
      loadingMoreFeed,
      onLoadMoreFeed: () => {
        void loadMoreFeed();
      },
    }),
    [hasMoreFeed, loadMoreFeed, loadingMoreFeed],
  );
  const hasEmptyQueueError =
    triage.isQueueSourcesError &&
    triage.unifiedItems.length === 0 &&
    triage.snoozedItems.length === 0 &&
    triage.highlightReplies.length === 0;
  const hasFilteredOutItems = triage.filteredItems.length === 0 && triage.unifiedItems.length > 0;

  const header = (
    <ViewHeaderBar
      actions={
        <InboxHeaderActions
          hasEmptyQueueError={hasEmptyQueueError}
          triage={triage}
        />
      }
      testId="inbox-header"
      title={
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="truncate text-sm font-semibold tracking-tight text-foreground">{t("inbox.title")}</h1>
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
            {isEmptyInboxZero ? 0 : triage.filteredItems.length + visibleHighlightReplies.length}
          </span>
        </div>
      }
    />
  );

  return (
    <WorkspaceLayout header={header} paneManaged rightRail={{ inspectorDocument: triage.selectedFullDoc ?? null }}>
      <div className="flex h-full min-h-0 flex-col">
        <UnifiedFilterChipsBar
          dimensions={filterDimensions}
          onChangeRules={triage.setFilterRules}
          onClearAll={() => triage.setFilterRules([])}
          rules={triage.filterRules}
          testId="inbox-active-filter-chips"
        />
        {isEmptyInboxZero || hasEmptyQueueError ? (
          <InboxEmptyOrErrorState
            hasEmptyQueueError={hasEmptyQueueError}
            openQuickCapture={openQuickCapture}
            triage={triage}
          />
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            {hasVisibleHighlightReplies && (
              <InboxHighlightRepliesStrip
                onOpenHighlight={(reply) =>
                  triage.navigation.openDocument(reply.documentId, { highlight: reply.highlightId })
                }
                replies={visibleHighlightReplies}
                title={t("reader.marginaliaTitle")}
              />
            )}
            <div className="flex min-h-0 flex-1 flex-col md:flex-row">
              <InboxFeedPaginationContext.Provider value={feedPagination}>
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
                  onCustomSnoozeItem={triage.isReadOnly ? undefined : setCustomSnoozeItem}
                  scrollToIndexRef={scrollToIndexRef}
                  triage={triage}
                />
              </InboxFeedPaginationContext.Provider>
              <section
                className={`min-w-0 flex-1 overflow-hidden ${
                  triage.selectedItemId ? "flex flex-col" : "hidden md:flex md:flex-col"
                }`}
              >
                <InboxDetailPane triage={triage} />
              </section>
            </div>
          </div>
        )}
        <DispatchAdeDialog onClose={() => triage.setDispatchTarget(null)} target={triage.dispatchTarget} />
        <InboxCustomSnoozeDialog
          item={customSnoozeItem}
          onClose={() => setCustomSnoozeItem(null)}
          onConfirmSnooze={(item, untilIso) => triage.snoozeItemMutation.mutate({ item, untilIso })}
          pending={triage.snoozeItemMutation.isPending}
          todayStr={triage.todayStr}
        />
      </div>
    </WorkspaceLayout>
  );
}
