import type { DocumentId, DocumentKind, DocumentSummary, SavedView, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { LegendList } from "@legendapp/list/react-native";
import { DocumentTextIcon } from "@solar-icons/react-native/linear/document-text";
import React, { useCallback, useMemo } from "react";
import { StyleSheet } from "react-native";
import { MobileEmptyState } from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { buildThemeListExtraData } from "../../theme/tokens.ts";
import { LibraryDocumentRow } from "./LibraryDocumentRow.tsx";
import { LibraryLaunchpadHeader } from "./LibraryLaunchpadHeader.tsx";

export interface LibraryDocumentsListProps {
  readonly documents: readonly DocumentSummary[];
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly refreshing: boolean;
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
  readonly activeSpaces?: readonly Space[] | undefined;
  readonly selectedSpaceId?: SpaceId | null | undefined;
  readonly savedViews?: readonly SavedView[] | undefined;
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly hapticsEnabled: boolean;
  readonly readingProgressMap: Readonly<Record<string, number>>;
  readonly linkedThreadDocIds: ReadonlySet<DocumentId>;
  readonly highlightedDocIds: ReadonlySet<DocumentId>;
  readonly taskDocIds: ReadonlySet<DocumentId>;
  readonly onRefresh: () => void;
  readonly onRetry: () => void;
  readonly onLoadMore: () => void;
  readonly onPressSavedView?: ((view: SavedView) => void) | undefined;
}

export function LibraryDocumentsList({
  documents,
  isPending,
  isError,
  refreshing,
  hasNextPage,
  isFetchingNextPage,
  activeSpaces = [],
  selectedSpaceId = null,
  savedViews = [],
  spaceById,
  hapticsEnabled,
  readingProgressMap,
  linkedThreadDocIds,
  highlightedDocIds,
  taskDocIds,
  onRefresh,
  onRetry,
  onLoadMore,
  onPressSavedView,
}: LibraryDocumentsListProps): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const { theme } = useMobileTheme();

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
    () => ({
      themeKey: themeExtraData,
      readingProgressMap,
      linkedThreadDocIds,
      highlightedDocIds,
      taskDocIds,
    }),
    [highlightedDocIds, linkedThreadDocIds, readingProgressMap, taskDocIds, themeExtraData],
  );

  const renderDocRow = useCallback(
    ({ item: doc }: { readonly item: DocumentSummary }) => (
      <LibraryDocumentRow
        doc={doc}
        spaceById={spaceById}
        kindLabels={kindLabels}
        locale={i18n.language}
        hapticsEnabled={hapticsEnabled}
        readingProgress={readingProgressMap[doc.id]}
        hasLinkedThreads={linkedThreadDocIds.has(doc.id)}
        hasHighlights={highlightedDocIds.has(doc.id)}
        hasTasks={taskDocIds.has(doc.id)}
      />
    ),
    [
      hapticsEnabled,
      highlightedDocIds,
      i18n.language,
      kindLabels,
      linkedThreadDocIds,
      readingProgressMap,
      spaceById,
      taskDocIds,
    ],
  );

  if (isPending && documents.length === 0) return <MobileEmptyState variant="loading" />;
  if (isError && documents.length === 0) {
    return <MobileEmptyState variant="error" onAction={onRetry} />;
  }

  const showLaunchpadHeader = selectedSpaceId === null;
  const headerElement = showLaunchpadHeader ? (
    <LibraryLaunchpadHeader
      documents={documents}
      documentsCount={documents.length}
      activeSpaces={activeSpaces}
      spaceById={spaceById}
      savedViews={savedViews}
      readingProgressMap={readingProgressMap}
      kindLabels={kindLabels}
      hapticsEnabled={hapticsEnabled}
      onPressSavedView={(view) => onPressSavedView?.(view)}
    />
  ) : undefined;

  return (
    <LegendList
      data={documents}
      extraData={listExtraData}
      keyExtractor={(item) => item.id}
      estimatedItemSize={88}
      recycleItems
      refreshing={refreshing}
      onRefresh={onRefresh}
      onEndReachedThreshold={0.4}
      onEndReached={() => {
        if (hasNextPage && !isFetchingNextPage) {
          onLoadMore();
        }
      }}
      ListHeaderComponent={headerElement}
      renderItem={renderDocRow}
      contentContainerStyle={styles.listContent}
      ListEmptyComponent={
        <MobileEmptyState
          title={t("mobile.common.empty")}
          icon={<DocumentTextIcon size={24} color={theme.colors.mutedForeground} />}
        />
      }
    />
  );
}

const styles = StyleSheet.create({
  listContent: {
    paddingBottom: 112,
  },
});
