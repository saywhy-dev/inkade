import { asDocumentId, asProjectId, asTaskId, CORE_ENTITY_TYPES, type DocumentSummary, type InboxFeedCommentReplyItem } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { getDocumentKindLabels } from "../shell/document-kind-ui-registry.ts";
import {
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  InlineCallout,
  Kbd,
} from "@inkade/ui";
import {
  CalendarIcon,
  ChatIcon,
  CheckCircleIcon,
  ClockIcon,
  PlusIcon,
  SmartphoneIcon,
  TrashIcon,
} from "@inkade/ui/icons";
import { HotkeysProvider, useAppHotkeys } from "@tanstack/react-hotkeys";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShortcutDisplayFormatter } from "../../lib/hotkey-display.tsx";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { DispatchAdeDialog } from "../shell/DispatchAdeDialog.tsx";
import { EntityMoreActionsMenu } from "../shell/EntityContextMenu.tsx";
import { inkadeNotifier } from "../shell/notifier.ts";
import {
  UnifiedFilterChipsBar,
  UnifiedFilterTrigger,
} from "../shell/UnifiedFilterBuilder.tsx";
import { ViewHeaderBar } from "../shell/ViewHeaderBar.tsx";
import { ViewLoadErrorCard } from "../shell/ViewLoadErrorCard.tsx";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { InboxArchiveNoteDialog } from "./InboxArchiveNoteDialog.tsx";
import {
  InboxBatchPreviewDialog,
  type InboxBatchPreviewMode,
} from "./InboxBatchPreviewDialog.tsx";
import { InboxCustomSnoozeDialog } from "./InboxCustomSnoozeDialog.tsx";
import { useInboxFilterDimensions } from "./inbox-filter-dimensions.tsx";
import {
  INBOX_RULE_ORIGIN,
  INBOX_RULE_STALE,
  INBOX_STALE_14D_VALUE,
  hasInboxFilterRuleValue,
  toggleInboxFilterRuleValue,
} from "./inbox-filter-rules.ts";
import { isDocBackedInboxItem } from "./inbox-kind-registry.ts";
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
  readonly openQuickCapture: (opts: { readonly intent: "note"; readonly destination: "inbox" }) => void;
}): React.ReactElement {
  const { t, navigation } = triage;
  const appHotkeys = useAppHotkeys();
  const formatShortcut = useShortcutDisplayFormatter();
  const quickCaptureShortcut = formatShortcut(appHotkeys["quick-capture"]?.hotkey);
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
      <Empty className="w-full rounded-lg bg-background py-16" surface="dashed">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CheckCircleIcon className="text-emerald-600 dark:text-emerald-400" />
          </EmptyMedia>
          <EmptyTitle>{t("inbox.inboxZeroTitle")}</EmptyTitle>
          <EmptyDescription>{t("inbox.inboxZeroDesc")}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent className="flex-row flex-wrap justify-center gap-2">
          {!triage.isReadOnly ? (
            <Button onClick={() => openQuickCapture({ intent: "note", destination: "inbox" })} size="sm">
              <PlusIcon />
              {t("inbox.recordOne")}
              {quickCaptureShortcut ? (
                <Kbd className="ml-1 hidden sm:inline-flex">{quickCaptureShortcut}</Kbd>
              ) : null}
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
  readFilteredDocCount,
  onRequestClearReadPreview,
}: {
  readonly triage: ReturnType<typeof useInboxTriage>;
  readonly hasEmptyQueueError: boolean;
  readonly readFilteredDocCount: number;
  readonly onRequestClearReadPreview: () => void;
}): React.ReactElement | null {
  const { t } = triage;
  if (triage.isReadOnly) return null;
  return (
    <div className="flex items-center gap-1">
      <EntityMoreActionsMenu
        items={[
          {
            kind: "item",
            id: "clear-read",
            testId: "inbox-clear-read-menu-item",
            label: t("inbox.clearRead"),
            icon: <TrashIcon className="size-3.5" />,
            shortcutId: "inbox-clear-read",
            disabled:
              triage.isEmptyInboxZero ||
              hasEmptyQueueError ||
              readFilteredDocCount === 0 ||
              triage.clearReadMutation.isPending,
            onSelect: onRequestClearReadPreview,
          },
        ]}
        label={t("common.moreActions")}
        size="icon-sm"
      />
    </div>
  );
}

function InboxSystemAlertStrip({
  count,
  onOpenSystem,
}: {
  readonly count: number;
  readonly onOpenSystem: () => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (count === 0) return null;
  return (
    <InlineCallout className="w-full shrink-0 rounded-none border-x-0 border-t-0 px-3 py-1.5" tone="warning">
      <Button
        className="h-auto w-full justify-between rounded-none border-0 bg-transparent px-0 py-0 text-[11px] font-normal text-inherit hover:bg-transparent"
        onClick={onOpenSystem}
        type="button"
        variant="ghost"
      >
        <span>{t("inbox.systemAlertStrip", { count })}</span>
        <span className="shrink-0 font-medium underline">{t("inbox.tabSystem")}</span>
      </Button>
    </InlineCallout>
  );
}

function InboxClipSweepBar({
  isStale14dActive,
  filteredDocCount,
  pending,
  onToggleStale14d,
  onPreviewBatchArchive,
}: {
  readonly isStale14dActive: boolean;
  readonly filteredDocCount: number;
  readonly pending: boolean;
  readonly onToggleStale14d: () => void;
  readonly onPreviewBatchArchive: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/20 px-3 py-1.5 text-[11px] text-muted-foreground">
      <span>{t("inbox.archiveStaleClipsDesc")}</span>
      <div className="flex items-center gap-1.5">
        <Button
          aria-pressed={isStale14dActive}
          data-testid="inbox-stale-14d-toggle"
          onClick={onToggleStale14d}
          size="xs"
          variant={isStale14dActive ? "secondary" : "outline"}
        >
          <ClockIcon className="size-3" />
          <span>{t("inbox.archiveStaleClips")}</span>
        </Button>
        <Button
          data-testid="inbox-batch-archive-preview-btn"
          disabled={pending || filteredDocCount === 0}
          onClick={onPreviewBatchArchive}
          size="xs"
          variant="outline"
        >
          {t("inbox.archiveFilteredClips")} ({filteredDocCount})
        </Button>
      </div>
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
  const isMobileCaptureActive = hasInboxFilterRuleValue(
    triage.filterRules,
    INBOX_RULE_ORIGIN,
    "mobile",
  );
  const toggleMobileCaptureFilter = useCallback(() => {
    triage.setFilterRules(
      toggleInboxFilterRuleValue(triage.filterRules, INBOX_RULE_ORIGIN, "mobile"),
    );
  }, [triage]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {visibleCommentReplies.length > 0 && (
        <InboxCommentRepliesStrip
          onOpenComment={(reply) => {
            if (reply.targetType === CORE_ENTITY_TYPES.byKey.Document) {
              triage.navigation.openDocument(asDocumentId(reply.targetId), { comment: reply.commentId });
            } else if (reply.targetType === CORE_ENTITY_TYPES.byKey.Project) {
              triage.navigation.openProject(asProjectId(reply.targetId));
            } else {
              triage.navigation.openTasks({
                taskId: asTaskId(reply.targetId),
                commentId: reply.commentId,
              });
            }
          }}
          replies={visibleCommentReplies}
          title={t("reader.marginaliaTitle")}
        />
      )}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <InboxQueueSection
          filterSlot={
            <div className="flex items-center gap-1">
              <UnifiedFilterTrigger
                compact
                dimensions={filterDimensions}
                onChangeRules={triage.setFilterRules}
                rules={triage.filterRules}
                testId="inbox-filter-trigger"
              />
              <Button
                aria-label={t("inbox.mobileCaptureFilterAria")}
                aria-pressed={isMobileCaptureActive}
                data-testid="inbox-mobile-capture-toggle"
                onClick={toggleMobileCaptureFilter}
                size="xs"
                title={t("inbox.mobileCaptureFilterAria")}
                variant={isMobileCaptureActive ? "secondary" : "ghost"}
              >
                <SmartphoneIcon className="size-3.5" />
                <span>{t("inbox.mobileCaptureToggle")}</span>
              </Button>
            </div>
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

function InboxViewInner(props: InboxViewProps = {}): React.ReactElement {
  const scrollToIndexRef = useRef<((index: number) => void) | null>(null);
  const clearReadPreviewRef = useRef<(() => void) | null>(null);
  const handleRequestClearReadPreview = useCallback(() => {
    clearReadPreviewRef.current?.();
  }, []);
  const [customSnoozeItem, setCustomSnoozeItem] = useState<UnifiedInboxItem | null>(null);
  const [batchPreview, setBatchPreview] = useState<{
    readonly mode: InboxBatchPreviewMode;
    readonly snapshotKey: string;
    readonly docs: readonly DocumentSummary[];
  } | null>(null);
  const [batchConfirming, setBatchConfirming] = useState(false);
  const triage = useInboxTriage({
    ...props,
    scrollToIndexRef,
    onRequestClearReadPreview: handleRequestClearReadPreview,
  });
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

  const isStale14dActive = useMemo(
    () => hasInboxFilterRuleValue(triage.filterRules, INBOX_RULE_STALE, INBOX_STALE_14D_VALUE),
    [triage.filterRules],
  );
  const toggleStale14dFilter = useCallback(() => {
    triage.setFilterRules(
      toggleInboxFilterRuleValue(triage.filterRules, INBOX_RULE_STALE, INBOX_STALE_14D_VALUE),
    );
  }, [triage]);

  const filteredDocItems = useMemo(
    () => triage.filteredItems.filter(isDocBackedInboxItem),
    [triage.filteredItems],
  );
  const filteredDocs = useMemo(
    () => filteredDocItems.map((item) => item.doc),
    [filteredDocItems],
  );
  const readFilteredDocs = useMemo(
    () => filteredDocItems.filter((item) => !item.unread).map((item) => item.doc),
    [filteredDocItems],
  );
  const filterSnapshotBase = useMemo(
    () => ({
      tab: triage.activeTab,
      q: triage.filterText,
      unreadOnly: triage.unreadOnly,
      rules: triage.filterRules,
      hasMoreFeed,
    }),
    [hasMoreFeed, triage.activeTab, triage.filterRules, triage.filterText, triage.unreadOnly],
  );
  const allScopeSnapshotKey = useMemo(
    () => JSON.stringify({ ...filterSnapshotBase, ids: filteredDocs.map((doc) => doc.id).sort() }),
    [filterSnapshotBase, filteredDocs],
  );
  const readScopeSnapshotKey = useMemo(
    () => JSON.stringify({ ...filterSnapshotBase, ids: readFilteredDocs.map((doc) => doc.id).sort() }),
    [filterSnapshotBase, readFilteredDocs],
  );

  const isBatchMutating =
    batchConfirming ||
    triage.clearReadMutation.isPending ||
    triage.bulkArchiveClipsMutation.isPending;
  const activeSnapshotKey =
    batchPreview?.mode === "clear_read" ? readScopeSnapshotKey : allScopeSnapshotKey;
  // Invalidate any open batch preview immediately if filters or its target set change while idle.
  const previewIsStale =
    !isBatchMutating && batchPreview !== null && batchPreview.snapshotKey !== activeSnapshotKey;
  useEffect(() => {
    if (!previewIsStale) return;
    setBatchPreview(null);
    inkadeNotifier.warning(t("inbox.batchPreviewInvalidated"));
  }, [previewIsStale, t]);

  const activeBatchPreview = previewIsStale ? null : batchPreview;
  const openBatchPreview = useCallback(
    (mode: InboxBatchPreviewMode) => {
      const docs = mode === "clear_read" ? readFilteredDocs : filteredDocs;
      const snapshotKey = mode === "clear_read" ? readScopeSnapshotKey : allScopeSnapshotKey;
      setBatchConfirming(false);
      setBatchPreview({ mode, snapshotKey, docs });
    },
    [allScopeSnapshotKey, filteredDocs, readFilteredDocs, readScopeSnapshotKey],
  );
  useEffect(() => {
    clearReadPreviewRef.current = () => openBatchPreview("clear_read");
  }, [openBatchPreview]);
  const handleConfirmBatchPreview = useCallback(
    (docs: readonly DocumentSummary[]) => {
      if (!activeBatchPreview || docs.length === 0) return;
      setBatchConfirming(true);
      const callbacks = {
        onSuccess: () => {
          setBatchPreview(null);
          setBatchConfirming(false);
        },
        onError: () => {
          setBatchConfirming(false);
        },
      };
      if (activeBatchPreview.mode === "clear_read") {
        triage.clearReadMutation.mutate({ docs }, callbacks);
      } else {
        triage.bulkArchiveClipsMutation.mutate({ docs }, callbacks);
      }
    },
    [activeBatchPreview, triage.bulkArchiveClipsMutation, triage.clearReadMutation],
  );

  return (
    <WorkspaceLayout
      header={
        <ViewHeaderBar
          actions={
            <InboxHeaderActions
              hasEmptyQueueError={hasEmptyQueueError}
              onRequestClearReadPreview={() => openBatchPreview("clear_read")}
              readFilteredDocCount={readFilteredDocs.length}
              triage={triage}
            />
          }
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
        <UnifiedFilterChipsBar dimensions={filterDimensions} onChangeRules={triage.setFilterRules} onClearAll={() => triage.clearFilterRules()} rules={triage.filterRules} testId="inbox-active-filter-chips" />
        <InboxSystemAlertStrip count={triage.systemCount} onOpenSystem={() => triage.setActiveTab("system")} />
        {isEmptyInboxZero || hasEmptyQueueError ? (
          <InboxEmptyOrErrorState hasEmptyQueueError={hasEmptyQueueError} openQuickCapture={openQuickCapture} triage={triage} />
        ) : (
          <InboxFeedPaginationContext.Provider value={feedPagination}>
            {triage.activeTab === "clips" && !triage.isReadOnly ? (
              <InboxClipSweepBar
                filteredDocCount={filteredDocs.length}
                isStale14dActive={isStale14dActive}
                onPreviewBatchArchive={() => openBatchPreview("archive_filtered")}
                onToggleStale14d={toggleStale14dFilter}
                pending={triage.bulkArchiveClipsMutation.isPending}
              />
            ) : null}
            <InboxQueueAndDetailSplit
              filterDimensions={filterDimensions}
              hasFilteredOutItems={
                triage.filteredItems.length === 0 &&
                (triage.unifiedItems.length > 0 || triage.snoozedItems.length > 0)
              }
              onCustomSnoozeItem={triage.isReadOnly ? undefined : setCustomSnoozeItem}
              scrollToIndexRef={scrollToIndexRef}
              triage={triage}
              visibleCommentReplies={visibleCommentReplies}
            />
          </InboxFeedPaginationContext.Provider>
        )}
        <DispatchAdeDialog onClose={() => triage.setDispatchTarget(null)} target={triage.dispatchTarget} />
        <InboxCustomSnoozeDialog item={customSnoozeItem} onClose={() => setCustomSnoozeItem(null)} onConfirmSnooze={(item, untilIso) => triage.snoozeItemMutation.mutate({ item, untilIso })} pending={triage.snoozeItemMutation.isPending} todayStr={triage.todayStr} />
        <InboxBatchPreviewDialog
          docs={activeBatchPreview?.docs ?? []}
          hasMoreFeed={hasMoreFeed}
          mode={activeBatchPreview?.mode ?? "archive_filtered"}
          onClose={() => {
            setBatchConfirming(false);
            setBatchPreview(null);
          }}
          onConfirm={handleConfirmBatchPreview}
          open={activeBatchPreview !== null}
          pending={triage.bulkArchiveClipsMutation.isPending || triage.clearReadMutation.isPending}
          spaces={triage.spaces}
        />
        <InboxArchiveNoteDialog
          doc={triage.archiveNoteDoc}
          onClose={() => triage.setArchiveNoteDoc(null)}
          onSave={async (doc, noteMarkdown) => {
            await triage.saveTriageNoteMutation.mutateAsync({
              docId: doc.id,
              noteMarkdown,
              expectedVersion: doc.version,
            });
          }}
          pending={triage.saveTriageNoteMutation.isPending}
        />
      </div>
    </WorkspaceLayout>
  );
}

export function InboxView(props: InboxViewProps = {}): React.ReactElement {
  return (
    <HotkeysProvider scope="view:inbox">
      <InboxViewInner {...props} />
    </HotkeysProvider>
  );
}
