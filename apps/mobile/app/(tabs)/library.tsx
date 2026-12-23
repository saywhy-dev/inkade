import { useInkadeTranslation } from "@inkade/i18n";
import { useSyncEngineState } from "@inkade/client-runtime";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import { SettingsIcon } from "@solar-icons/react-native/linear/settings";
import { useRouter, useLocalSearchParams } from "expo-router";
import React, { useEffect, useMemo, useRef } from "react";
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
  const redirectedTrashRef = useRef(false);
  const isOnline = useAppStore((s) => s.isOnline);
  const isSyncingQueue = useAppStore((s) => s.isSyncingQueue);
  const syncState = useSyncEngineState();
  const syncStatus = resolveMobileSyncDotStatus({
    isOnline,
    syncPhase: syncState?.phase,
    conflictCount: syncState ? syncState.conflictCount : 0,
    isSyncingQueue,
  });

  useEffect(() => {
    if (state.viewMode !== "trash") {
      redirectedTrashRef.current = false;
      return;
    }
    if (redirectedTrashRef.current) return;
    redirectedTrashRef.current = true;
    state.handleSelectViewMode("documents");
    router.push("/trash");
  }, [router, state]);

  const primarySegmentOptions = useMemo(
    () => state.viewSegmentOptions.filter((option) => option.value !== "trash"),
    [state.viewSegmentOptions],
  );
  const activePrimaryView = state.viewMode === "trash" ? "documents" : state.viewMode;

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
        viewSegmentOptions={primarySegmentOptions}
        viewMode={activePrimaryView}
        onSelectViewMode={state.handleSelectViewMode}
        onPressFilter={() => state.setViewSheetOpen(true)}
        hasActiveFilter={state.hasActiveFilter}
        activeSpaces={state.activeSpaces}
        selectedSpaceId={state.selectedSpaceId}
        onSelectSpaceId={state.setSelectedSpaceId}
      />

      <View style={styles.content}>
        {activePrimaryView === "documents" ? (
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
        {activePrimaryView === "projects" ? (
          <NativeProjectsList
            spaceId={state.selectedSpaceId}
            spaceById={state.spaceById}
          />
        ) : null}
        {activePrimaryView === "highlights" ? (
          <LibraryHighlightsFeed
            spaceId={state.selectedSpaceId}
            spaceById={state.spaceById}
          />
        ) : null}
      </View>

      <LibraryViewSheet
        visible={state.viewSheetOpen}
        onClose={() => state.setViewSheetOpen(false)}
        viewMode={activePrimaryView}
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
