import type {
  AdeThreadBinding,
  AuditBatchId,
  DocumentKind,
  DocumentSummary,
  Space,
  SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { LegendList } from "@legendapp/list/react-native";
import { InboxIcon } from "@solar-icons/react-native/linear/inbox";
import { router } from "expo-router";
import React, { useCallback, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import {
  MobileButton,
  MobileEmptyState,
  useTabDockBottomPadding,
} from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { buildThemeListExtraData } from "../../theme/tokens.ts";
import type {
  MobileInboxCommentReplyEntry,
  MobileInboxConflictEntry,
  MobileInboxEntry,
} from "./inbox-helpers.ts";
import { InboxTriageRow } from "./InboxTriageRow.tsx";

export interface InboxTriageListProps {
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly totalItemsCount: number;
  readonly visibleItems: readonly MobileInboxEntry[];
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly readingProgressMap: Readonly<Record<string, number>>;
  readonly hapticsEnabled: boolean;
  readonly refreshing: boolean;
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
  readonly onRefresh: () => void;
  readonly onRetry: () => void;
  readonly onLoadMore: () => void;
  readonly onOpenClip: (doc: DocumentSummary) => void;
  readonly onArchive: (doc: DocumentSummary) => void;
  readonly onMove: (doc: DocumentSummary) => void;
  readonly onTrash: (doc: DocumentSummary) => void;
  readonly onSnooze?: ((doc: DocumentSummary) => void) | undefined;
  readonly onUnsnooze?: ((doc: DocumentSummary) => void) | undefined;
  readonly onApproveBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onRejectBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onUndoBindingApproval?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onRetryBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onArchiveBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onOpenThread?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onOpenConflict?: ((entry: MobileInboxConflictEntry) => void) | undefined;
  readonly onOpenDigest?: ((doc: DocumentSummary) => void) | undefined;
  readonly onUndoDigestBatch?: ((batchId: AuditBatchId) => void) | undefined;
  readonly onOpenCommentReply?:
    | ((entry: MobileInboxCommentReplyEntry) => void)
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
  refreshing,
  hasNextPage,
  isFetchingNextPage,
  onRefresh,
  onRetry,
  onLoadMore,
  onOpenClip,
  onArchive,
  onMove,
  onTrash,
  onSnooze,
  onUnsnooze,
  onApproveBinding,
  onRejectBinding,
  onUndoBindingApproval,
  onRetryBinding,
  onArchiveBinding,
  onOpenThread,
  onOpenConflict,
  onOpenDigest,
  onUndoDigestBatch,
  onOpenCommentReply,
  onShowAll,
  onStartCapture,
}: InboxTriageListProps): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const resolvedBottomPadding = useTabDockBottomPadding();

  const handleStartCapture = useCallback(() => {
    if (onStartCapture) onStartCapture();
    else router.push("/capture?target=inbox");
  }, [onStartCapture]);

  const kindLabels = useMemo<Readonly<Record<DocumentKind, string>>>(
    () => ({
      article: t("mobile.library.kindArticle"),
      outline: t("mobile.library.kindOutline"),
      clip: t("mobile.library.kindClip"),
    }),
    [t],
  );

  const themeExtraData = buildThemeListExtraData(theme);
  const listExtraData = useMemo(
    () => ({ themeKey: themeExtraData, readingProgressMap }),
    [readingProgressMap, themeExtraData],
  );

  const renderInboxRow = useCallback(
    ({ item }: { readonly item: MobileInboxEntry }) => {
      const doc = item.kind === "clip" || item.kind === "digest" ? item.doc : null;
      return (
        <InboxTriageRow
          entry={item}
          space={doc ? spaceById.get(doc.spaceId) : undefined}
          kindLabel={doc ? kindLabels[doc.kind] : ""}
          locale={i18n.language}
          hapticsEnabled={hapticsEnabled}
          readingProgress={doc ? readingProgressMap[doc.id] : undefined}
          onOpenClip={onOpenClip}
          onArchive={onArchive}
          onMove={onMove}
          onTrash={onTrash}
          onSnooze={onSnooze}
          onUnsnooze={onUnsnooze}
          onApproveBinding={onApproveBinding}
          onRejectBinding={onRejectBinding}
          onUndoBindingApproval={onUndoBindingApproval}
          onRetryBinding={onRetryBinding}
          onArchiveBinding={onArchiveBinding}
          onOpenThread={onOpenThread}
          onOpenConflict={onOpenConflict}
          onOpenDigest={onOpenDigest}
          onUndoDigestBatch={onUndoDigestBatch}
          onOpenCommentReply={onOpenCommentReply}
        />
      );
    },
    [
      hapticsEnabled,
      i18n.language,
      kindLabels,
      onApproveBinding,
      onArchive,
      onArchiveBinding,
      onMove,
      onOpenClip,
      onOpenCommentReply,
      onOpenConflict,
      onOpenDigest,
      onOpenThread,
      onRejectBinding,
      onRetryBinding,
      onSnooze,
      onTrash,
      onUndoBindingApproval,
      onUndoDigestBatch,
      onUnsnooze,
      readingProgressMap,
      spaceById,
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
      data={visibleItems}
      extraData={listExtraData}
      keyExtractor={(item) => item.id}
      estimatedItemSize={96}
      recycleItems
      refreshing={refreshing}
      onRefresh={onRefresh}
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
