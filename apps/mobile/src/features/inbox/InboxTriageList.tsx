import {
  asDocumentId,
  CORE_ENTITY_TYPES,
  type AdeThreadBinding,
  type AuditBatchId,
  type DocumentKind,
  type DocumentSummary,
  type EntityRef,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { LegendList, type LegendListRef } from "@legendapp/list/react-native";
import { InboxIcon } from "@solar-icons/react-native/linear/inbox";
import { useRouter } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef } from "react";
import { StyleSheet, View } from "react-native";
import {
  MobileButton,
  MobileEmptyState,
  useTabDockBottomPadding,
} from "../../components/native/index.ts";
import {
  usePrefetchMobileDocument,
  type MobileDocumentPrefetchTarget,
} from "../../lib/mobile-doc-prefetch.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { buildThemeListExtraData } from "../../theme/tokens.ts";
import type {
  MobileInboxCommentReplyEntry,
  MobileInboxConflictEntry,
  MobileInboxEntry,
} from "./inbox-helpers.ts";
import { InboxTriageRow } from "./InboxTriageRow.tsx";

function resolveInboxEntryPrefetchTarget(
  entry: MobileInboxEntry,
): MobileDocumentPrefetchTarget | null {
  switch (entry.kind) {
    case "clip":
    case "digest":
      return {
        documentId: entry.doc.id,
        spaceIdHint: entry.doc.spaceId,
        tagsHint: entry.doc.tags,
      };
    case "comment_reply":
      return entry.reply.targetType === CORE_ENTITY_TYPES.byKey.Document
        ? {
            documentId: asDocumentId(entry.reply.targetId),
            spaceIdHint: entry.reply.spaceId,
          }
        : null;
    case "approval":
    case "failed_binding":
      return entry.binding.target.entityType === CORE_ENTITY_TYPES.byKey.Document
        ? {
            documentId: asDocumentId(entry.binding.target.entityId),
            spaceIdHint: entry.binding.spaceId,
          }
        : null;
    case "conflict":
      return entry.conflict?.target.entityType === CORE_ENTITY_TYPES.byKey.Document
        ? { documentId: asDocumentId(entry.conflict.target.entityId) }
        : null;
    case "briefing_failed":
      return null;
  }
}

function matchesFocusedThread(
  entry: MobileInboxEntry,
  focusedThreadId: string | null | undefined,
): boolean {
  if (!focusedThreadId) return false;
  if (entry.kind === "approval" || entry.kind === "failed_binding") {
    return entry.binding.id === focusedThreadId;
  }
  if (entry.kind === "conflict" && entry.conflict) {
    return entry.conflict.bindings.some((binding) => binding.id === focusedThreadId);
  }
  return false;
}

export interface InboxTriageListProps {
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly totalItemsCount: number;
  readonly visibleItems: readonly MobileInboxEntry[];
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly readingProgressMap: Readonly<Record<string, number>>;
  readonly hapticsEnabled: boolean;
  readonly viewerUserId?: string | null | undefined;
  readonly isOperatorReadOnly?: boolean | undefined;
  readonly focusedThreadId?: string | null | undefined;
  readonly refreshing: boolean;
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
  readonly onRefresh: () => void;
  readonly onScrollOffsetChange?: ((offsetY: number) => void) | undefined;
  readonly onRetry: () => void;
  readonly onLoadMore: () => void;
  readonly onOpenClip: (doc: DocumentSummary) => void;
  readonly onOpenDocActions?: ((doc: DocumentSummary) => void) | undefined;
  readonly onArchive: (doc: DocumentSummary) => void;
  readonly onMove: (doc: DocumentSummary) => void;
  readonly onTrash: (doc: DocumentSummary) => void;
  readonly onSnooze?: ((doc: DocumentSummary) => void) | undefined;
  readonly onUnsnooze?: ((doc: DocumentSummary) => void) | undefined;
  readonly onApproveBinding?: ((binding: AdeThreadBinding, note?: string) => void) | undefined;
  readonly onAdjustBinding?: ((binding: AdeThreadBinding, note: string) => void) | undefined;
  readonly onRejectBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onUndoBindingApproval?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onRetryBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onArchiveBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onCancelBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onOpenConflict?: ((entry: MobileInboxConflictEntry) => void) | undefined;
  readonly onOpenDigest?: ((doc: DocumentSummary) => void) | undefined;
  readonly onOpenDigestDiff?: ((doc: DocumentSummary) => void) | undefined;
  readonly onUndoDigestBatch?: ((batchId: AuditBatchId) => void) | undefined;
  readonly onOpenCommentReply?:
    | ((entry: MobileInboxCommentReplyEntry) => void)
    | undefined;
  readonly onOpenTarget?:
    | ((target: EntityRef, options?: { readonly reviewDiff?: boolean | undefined }) => void)
    | undefined;
  readonly onShowAll?: (() => void) | undefined;
  readonly onStartCapture?: (() => void) | undefined;
}

export function InboxTriageList({
  isPending,
  isError,
  totalItemsCount,
  visibleItems,
  spaceById,
  readingProgressMap,
  hapticsEnabled,
  viewerUserId,
  isOperatorReadOnly,
  focusedThreadId,
  refreshing,
  hasNextPage,
  isFetchingNextPage,
  onRefresh,
  onScrollOffsetChange,
  onRetry,
  onLoadMore,
  onOpenClip,
  onOpenDocActions,
  onArchive,
  onMove,
  onTrash,
  onSnooze,
  onUnsnooze,
  onApproveBinding,
  onAdjustBinding,
  onRejectBinding,
  onUndoBindingApproval,
  onRetryBinding,
  onArchiveBinding,
  onCancelBinding,
  onOpenConflict,
  onOpenDigest,
  onOpenDigestDiff,
  onUndoDigestBatch,
  onOpenCommentReply,
  onOpenTarget,
  onShowAll,
  onStartCapture,
}: InboxTriageListProps): React.ReactElement {
  const router = useRouter();
  const { t, i18n } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const prefetchDocument = usePrefetchMobileDocument();
  const resolvedBottomPadding = useTabDockBottomPadding();
  const listRef = useRef<LegendListRef | null>(null);

  useEffect(() => {
    if (!focusedThreadId) return;
    const targetIndex = visibleItems.findIndex((item) =>
      matchesFocusedThread(item, focusedThreadId),
    );
    if (targetIndex < 0) return;
    void listRef.current?.scrollToIndex?.({ index: targetIndex, animated: true });
  }, [focusedThreadId, visibleItems]);

  const handleStartCapture = useCallback(() => {
    if (onStartCapture) onStartCapture();
    else router.push("/capture?target=inbox");
  }, [router, onStartCapture]);

  const kindLabels = useMemo<Readonly<Record<DocumentKind, string>>>(
    () => ({
      article: t("mobile.library.kindArticle"),
      outline: t("mobile.library.kindOutline"),
      clip: t("mobile.library.kindClip"),
    }),
    [t],
  );

  const spaces = useMemo(() => Array.from(spaceById.values()), [spaceById]);
  const themeExtraData = buildThemeListExtraData(theme);
  const listExtraData = useMemo(
    () => ({
      themeKey: themeExtraData,
      readingProgressMap,
      isOperatorReadOnly: Boolean(isOperatorReadOnly),
      focusedThreadId: focusedThreadId ?? null,
    }),
    [focusedThreadId, isOperatorReadOnly, readingProgressMap, themeExtraData],
  );

  const renderInboxRow = useCallback(
    ({ item }: { readonly item: MobileInboxEntry }) => {
      const doc = item.kind === "clip" || item.kind === "digest" ? item.doc : null;
      const prefetchTarget = resolveInboxEntryPrefetchTarget(item);
      return (
        <InboxTriageRow
          entry={item}
          space={doc ? spaceById.get(doc.spaceId) : undefined}
          spaces={spaces}
          kindLabel={doc ? kindLabels[doc.kind] : ""}
          locale={i18n.language}
          viewerUserId={viewerUserId}
          hapticsEnabled={hapticsEnabled}
          isOperatorReadOnly={isOperatorReadOnly}
          isFocused={matchesFocusedThread(item, focusedThreadId)}
          readingProgress={doc ? readingProgressMap[doc.id] : undefined}
          onPressIn={
            prefetchTarget
              ? () => {
                  void prefetchDocument(prefetchTarget);
                }
              : undefined
          }
          onOpenClip={onOpenClip}
          onOpenDocActions={onOpenDocActions}
          onArchive={onArchive}
          onMove={onMove}
          onTrash={onTrash}
          onSnooze={onSnooze}
          onUnsnooze={onUnsnooze}
          onApproveBinding={onApproveBinding}
          onAdjustBinding={onAdjustBinding}
          onRejectBinding={onRejectBinding}
          onUndoBindingApproval={onUndoBindingApproval}
          onRetryBinding={onRetryBinding}
          onArchiveBinding={onArchiveBinding}
          onCancelBinding={onCancelBinding}
          onOpenConflict={onOpenConflict}
          onOpenDigest={onOpenDigest}
          onOpenDigestDiff={onOpenDigestDiff}
          onUndoDigestBatch={onUndoDigestBatch}
          onOpenCommentReply={onOpenCommentReply}
          onOpenTarget={onOpenTarget}
        />
      );
    },
    [
      focusedThreadId,
      hapticsEnabled,
      i18n.language,
      isOperatorReadOnly,
      kindLabels,
      onAdjustBinding,
      onApproveBinding,
      onArchive,
      onArchiveBinding,
      onCancelBinding,
      onMove,
      onOpenClip,
      onOpenDocActions,
      onOpenCommentReply,
      onOpenConflict,
      onOpenDigest,
      onOpenDigestDiff,
      onOpenTarget,
      onRejectBinding,
      onRetryBinding,
      onSnooze,
      onTrash,
      onUndoBindingApproval,
      onUndoDigestBatch,
      onUnsnooze,
      prefetchDocument,
      readingProgressMap,
      spaceById,
      spaces,
      viewerUserId,
    ],
  );

  if (isPending && totalItemsCount === 0) {
    return <MobileEmptyState variant="loading" />;
  }
  if (isError && totalItemsCount === 0) {
    return <MobileEmptyState variant="error" onAction={onRetry} />;
  }

  return (
    <LegendList
      ref={listRef}
      data={visibleItems}
      extraData={listExtraData}
      keyExtractor={(item) => item.id}
      estimatedItemSize={96}
      recycleItems
      refreshing={refreshing}
      onRefresh={onRefresh}
      scrollEventThrottle={16}
      {...(onScrollOffsetChange
        ? { onScroll: (event) => onScrollOffsetChange(event.nativeEvent.contentOffset.y) }
        : {})}
      onEndReachedThreshold={0.4}
      onEndReached={() => {
        if (hasNextPage && !isFetchingNextPage) {
          onLoadMore();
        }
      }}
      renderItem={renderInboxRow}
      contentContainerStyle={{ paddingBottom: resolvedBottomPadding }}
      ListEmptyComponent={
        totalItemsCount > 0 ? (
          <MobileEmptyState
            testID="inbox-filtered-empty"
            title={t("inbox.inboxZeroFilteredTitle")}
            actionLabel={onShowAll ? t("inbox.showAllItems") : undefined}
            onAction={onShowAll}
            icon={<InboxIcon size={24} color={theme.colors.mutedForeground} />}
          />
        ) : (
          <View testID="inbox-empty-state" style={styles.emptyWrap}>
            <MobileEmptyState
              compact
              title={t("mobile.inbox.emptyInbox")}
              description={t("mobile.inbox.emptyInboxDescription")}
              icon={<InboxIcon size={24} color={theme.colors.mutedForeground} />}
            />
            <MobileButton
              testID="inbox-empty-capture-btn"
              variant="primary"
              label={t("mobile.inbox.emptyInboxCta")}
              onPress={handleStartCapture}
            />
          </View>
        )
      }
    />
  );
}

const styles = StyleSheet.create({
  emptyWrap: { alignItems: "center", gap: 6 },
});
