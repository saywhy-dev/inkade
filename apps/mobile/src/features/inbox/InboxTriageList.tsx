import type { DocumentKind, DocumentSummary, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { LegendList } from "@legendapp/list/react-native";
import { InboxIcon } from "@solar-icons/react-native/linear/inbox";
import { router } from "expo-router";
import React, { useCallback, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { MobileButton, MobileEmptyState } from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { buildThemeListExtraData } from "../../theme/tokens.ts";
import type { MobileInboxItem } from "./inbox-helpers.ts";
import { InboxTriageRow } from "./InboxTriageRow.tsx";

export interface InboxTriageListProps {
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly totalItemsCount: number;
  readonly visibleItems: readonly MobileInboxItem[];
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
  onShowAll,
  onStartCapture,
}: InboxTriageListProps): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const { theme } = useMobileTheme();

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
    ({ item }: { readonly item: MobileInboxItem }) => (
      <InboxTriageRow
        item={item}
        space={spaceById.get(item.doc.spaceId)}
        kindLabel={kindLabels[item.doc.kind]}
        locale={i18n.language}
        hapticsEnabled={hapticsEnabled}
        readingProgress={readingProgressMap[item.doc.id]}
        onOpenClip={onOpenClip}
        onArchive={onArchive}
        onMove={onMove}
        onTrash={onTrash}
      />
    ),
    [
      hapticsEnabled,
      i18n.language,
      kindLabels,
      onArchive,
      onMove,
      onOpenClip,
      onTrash,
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
      keyExtractor={(item) => item.doc.id}
      estimatedItemSize={90}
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
      contentContainerStyle={styles.listContent}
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
  listContent: {
    paddingBottom: 112,
  },
  emptyWrap: { alignItems: "center", gap: 6 },
});
