import { useInkadeTranslation } from "@inkade/i18n";
import { SettingsIcon } from "@solar-icons/react-native/linear/settings";
import { Tuning2Icon } from "@solar-icons/react-native/linear/tuning-2";
import { router, useLocalSearchParams } from "expo-router";
import React, { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { MobileHeader, type MobileHeaderAction } from "../../src/components/native/index.ts";
import { LibraryDocumentsList } from "../../src/features/library/LibraryDocumentsList.tsx";
import { LibraryFilterBar } from "../../src/features/library/LibraryFilterBar.tsx";
import { LibraryHighlightsFeed } from "../../src/features/library/LibraryHighlightsFeed.tsx";
import { LibraryTrashList } from "../../src/features/library/LibraryTrashList.tsx";
import { LibraryViewSheet } from "../../src/features/library/LibraryViewSheet.tsx";
import { useLibraryTabState } from "../../src/features/library/useLibraryTabState.ts";
import { NativeProjectsList } from "../../src/features/projects/NativeProjectsList.tsx";
import { NativeTasksList } from "../../src/features/tasks/NativeTasksList.tsx";
import { useMobileTheme } from "../../src/theme/ThemeProvider.tsx";

export default function LibraryTabScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const params = useLocalSearchParams<{
    view?: string | string[];
    spaceId?: string | string[];
  }>();
  const state = useLibraryTabState(params);

  const headerActions = useMemo<readonly MobileHeaderAction[]>(
    () => [
      {
        key: "view-filter",
        icon: <Tuning2Icon size={21} color={theme.colors.statusIconForeground} />,
        accessibilityLabel: t("mobile.common.viewMode"),
        badgeDot: state.hasActiveFilter,
        testID: "library-view-filter-btn",
        onPress: () => state.setViewSheetOpen(true),
      },
      {
        key: "settings",
        icon: <SettingsIcon size={21} color={theme.colors.statusIconForeground} />,
        accessibilityLabel: t("mobile.settings.title"),
        testID: "library-settings-btn",
        onPress: () => router.push("/settings"),
      },
    ],
    [state, t, theme.colors.statusIconForeground],
  );

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.canvas }]}>
      <MobileHeader
        variant="root"
        title={t("mobile.tabs.library")}
        actions={headerActions}
        testID="library-header"
      />

      <LibraryFilterBar
        viewSegmentOptions={state.viewSegmentOptions}
        viewMode={state.viewMode}
        onSelectViewMode={state.handleSelectViewMode}
        activeSpaces={state.activeSpaces}
        selectedSpaceId={state.selectedSpaceId}
        onSelectSpaceId={state.setSelectedSpaceId}
        hapticsEnabled={state.hapticsEnabled}
      />

      <View style={styles.content}>
        {state.viewMode === "documents" ? (
          <LibraryDocumentsList
            documents={state.documents}
            isPending={state.docsQuery.isPending}
            isError={state.docsQuery.isError}
            refreshing={state.refreshing}
            hasNextPage={state.docsQuery.hasNextPage}
            isFetchingNextPage={state.docsQuery.isFetchingNextPage}
            spaceById={state.spaceById}
            hapticsEnabled={state.hapticsEnabled}
            readingProgressMap={state.readingProgressMap}
            linkedThreadDocIds={state.linkedThreadDocIds}
            highlightedDocIds={state.highlightedDocIds}
            taskDocIds={state.taskDocIds}
            onRefresh={state.handleRefreshDocs}
            onRetry={() => void state.docsQuery.refetch()}
            onLoadMore={() => void state.docsQuery.fetchNextPage()}
          />
        ) : null}
        {state.viewMode === "projects" ? (
          <NativeProjectsList
            spaceId={state.selectedSpaceId}
            spaceById={state.spaceById}
            bottomPadding={112}
          />
        ) : null}
        {state.viewMode === "highlights" ? (
          <LibraryHighlightsFeed
            spaceId={state.selectedSpaceId}
            spaceById={state.spaceById}
            bottomPadding={112}
          />
        ) : null}
        {state.viewMode === "tasks" ? (
          <NativeTasksList spaceId={state.selectedSpaceId} bottomPadding={112} />
        ) : null}
        {state.viewMode === "trash" ? (
          <LibraryTrashList
            spaceId={state.selectedSpaceId}
            spaceById={state.spaceById}
            bottomPadding={112}
          />
        ) : null}
      </View>

      <LibraryViewSheet
        visible={state.viewSheetOpen}
        onClose={() => state.setViewSheetOpen(false)}
        viewMode={state.viewMode}
        onSelectViewMode={state.handleSelectViewMode}
        sortMode={state.sortMode}
        onSelectSortMode={state.setSortMode}
        kindFilter={state.kindFilter}
        onSelectKindFilter={state.setKindFilter}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { flex: 1 },
});
