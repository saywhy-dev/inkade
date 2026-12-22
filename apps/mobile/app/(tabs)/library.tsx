import { useInkadeTranslation } from "@inkade/i18n";
import { useSyncEngineState } from "@inkade/sdk/react";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import { SettingsIcon } from "@solar-icons/react-native/linear/settings";
import { useRouter, useLocalSearchParams } from "expo-router";
import React, { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import {
  MobileHeader,
  MobileScreen,
  type MobileHeaderAction,
} from "../../src/components/native/index.ts";
import { resolveMobileSyncDotStatus } from "../../src/features/daily/daily-helpers.ts";
import { LibraryDocumentsList } from "../../src/features/library/LibraryDocumentsList.tsx";
import { LibraryFilterBar } from "../../src/features/library/LibraryFilterBar.tsx";
import { LibraryHighlightsFeed } from "../../src/features/library/LibraryHighlightsFeed.tsx";
import { LibraryTrashList } from "../../src/features/library/LibraryTrashList.tsx";
import { LibraryViewSheet } from "../../src/features/library/LibraryViewSheet.tsx";
import { useLibraryTabState } from "../../src/features/library/useLibraryTabState.ts";
import { NativeProjectsList } from "../../src/features/projects/NativeProjectsList.tsx";
import { useAppStore } from "../../src/store/app-store.ts";
import { useMobileTheme } from "../../src/theme/ThemeProvider.tsx";

export default function LibraryTabScreen(): React.ReactElement {
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const params = useLocalSearchParams<{
    view?: string | string[];
    spaceId?: string | string[];
  }>();
  const state = useLibraryTabState(params);
  const isOnline = useAppStore((s) => s.isOnline);
  const isSyncingQueue = useAppStore((s) => s.isSyncingQueue);
  const syncState = useSyncEngineState();
  const syncStatus = resolveMobileSyncDotStatus({
    isOnline,
    syncPhase: syncState?.phase,
    conflictCount: syncState ? syncState.conflictCount : 0,
    isSyncingQueue,
  });

  const headerActions = useMemo<readonly MobileHeaderAction[]>(
    () => [
      {
        key: "search",
        icon: <MagnifierIcon size={21} color={theme.colors.statusIconForeground} />,
        accessibilityLabel: t("mobile.search.title"),
        testID: "library-search-btn",
        onPress: () => router.push("/search"),
      },
      {
        key: "settings",
        icon: <SettingsIcon size={21} color={theme.colors.statusIconForeground} />,
        accessibilityLabel: t("mobile.settings.title"),
        testID: "library-settings-btn",
        onPress: () => router.push("/settings"),
      },
    ],
    [router, t, theme.colors.statusIconForeground],
  );

  return (
    <MobileScreen surface="groupedCanvas" testID="library-screen">
      <MobileHeader
        variant="root"
        title={t("mobile.tabs.library")}
        syncStatus={syncStatus}
        actions={headerActions}
        testID="library-header"
      />

      <LibraryFilterBar
        viewSegmentOptions={state.viewSegmentOptions}
        viewMode={state.viewMode}
        onSelectViewMode={state.handleSelectViewMode}
        onPressFilter={() => state.setViewSheetOpen(true)}
        hasActiveFilter={state.hasActiveFilter}
        activeSpaces={state.activeSpaces}
        selectedSpaceId={state.selectedSpaceId}
        onSelectSpaceId={state.setSelectedSpaceId}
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
            activeSpaces={state.activeSpaces}
            selectedSpaceId={state.selectedSpaceId}
            savedViews={state.savedViews}
            activeSavedView={state.activeSavedView}
            spaceById={state.spaceById}
            hapticsEnabled={state.hapticsEnabled}
            readingProgressMap={state.readingProgressMap}
            linkedThreadDocIds={state.linkedThreadDocIds}
            highlightedDocIds={state.highlightedDocIds}
            taskDocIds={state.taskDocIds}
            onRefresh={state.handleRefreshDocs}
            onRetry={() => void state.docsQuery.refetch()}
            onLoadMore={() => void state.docsQuery.fetchNextPage()}
            onPressSavedView={state.handleApplySavedView}
            onClearSavedView={state.handleClearSavedViewFilter}
          />
        ) : null}
        {state.viewMode === "projects" ? (
          <NativeProjectsList
            spaceId={state.selectedSpaceId}
            spaceById={state.spaceById}
          />
        ) : null}
        {state.viewMode === "highlights" ? (
          <LibraryHighlightsFeed
            spaceId={state.selectedSpaceId}
            spaceById={state.spaceById}
          />
        ) : null}
        {state.viewMode === "trash" ? (
          // Trash has no space filter row (Design §2.2), so it always spans the whole workspace
          // instead of silently inheriting the space chip hidden by LibraryFilterBar.
          <LibraryTrashList spaceId={null} spaceById={state.spaceById} />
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
        activeSpaces={state.activeSpaces}
        spaceById={state.spaceById}
        savedViews={state.savedViews}
        hapticsEnabled={state.hapticsEnabled}
        onPressSavedView={state.handleApplySavedView}
      />
    </MobileScreen>
  );
}

const styles = StyleSheet.create({
  content: { flex: 1 },
});
