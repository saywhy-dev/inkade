import type {
  DocumentId,
  DocumentKind,
  DocumentSummary,
  Space,
  SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeDocuments,
  useInkadeSpaces,
  useInkadeTasks,
  useInkadeThreadBindings,
} from "@inkade/sdk/react";
import { LegendList } from "@legendapp/list/react-native";
import { DocumentTextIcon } from "@solar-icons/react-native/linear/document-text";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import { SettingsIcon } from "@solar-icons/react-native/linear/settings";
import { SquareArrowRightUpIcon } from "@solar-icons/react-native/linear/square-arrow-right-up";
import { Tuning2Icon } from "@solar-icons/react-native/linear/tuning-2";
import { router, useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import {
  MobileChip,
  MobileEmptyState,
  MobileHeader,
  MobileSegmentedControl,
  type MobileHeaderAction,
  type MobileSegmentedOption,
} from "../../src/components/native/index.ts";
import {
  filterAndSortLibraryDocuments,
  parseLibrarySpaceIdParam,
  parseLibraryViewParam,
  type LibraryKindFilter,
  type LibrarySortMode,
  type LibraryViewMode,
} from "../../src/features/library/library-helpers.ts";
import { LibraryDocumentRow } from "../../src/features/library/LibraryDocumentRow.tsx";
import { LibraryHighlightsFeed } from "../../src/features/library/LibraryHighlightsFeed.tsx";
import { LibraryTrashList } from "../../src/features/library/LibraryTrashList.tsx";
import { LibraryViewSheet } from "../../src/features/library/LibraryViewSheet.tsx";
import { useMobileHighlightsFeed } from "../../src/features/library/useMobileHighlightsFeed.ts";
import { NativeTasksList } from "../../src/features/tasks/NativeTasksList.tsx";
import { triggerSelectionHaptic } from "../../src/lib/haptics.ts";
import { selectActiveSpaces } from "../../src/lib/view-models.ts";
import { setActiveLibraryView } from "../../src/shell/tab-fab-visibility.ts";
import {
  readReadingProgressMap,
  subscribeReadingProgress,
} from "../../src/storage/reading-progress.ts";
import { useAppStore } from "../../src/store/app-store.ts";
import { useMobileTheme } from "../../src/theme/ThemeProvider.tsx";
import { buildThemeListExtraData, resolveSpaceColor } from "../../src/theme/tokens.ts";

function resolveViewSubtitleKey(viewMode: LibraryViewMode):
  | "mobile.library.viewDocuments"
  | "mobile.library.viewHighlights"
  | "mobile.library.viewTasks"
  | "mobile.library.viewTrash" {
  switch (viewMode) {
    case "highlights":
      return "mobile.library.viewHighlights";
    case "tasks":
      return "mobile.library.viewTasks";
    case "trash":
      return "mobile.library.viewTrash";
    default:
      return "mobile.library.viewDocuments";
  }
}

export default function LibraryTabScreen(): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const params = useLocalSearchParams<{
    view?: string | string[];
    spaceId?: string | string[];
  }>();

  const [viewMode, setViewMode] = useState<LibraryViewMode>(
    () => parseLibraryViewParam(params.view) ?? "documents",
  );
  const [selectedSpaceId, setSelectedSpaceId] = useState<SpaceId | null>(() =>
    parseLibrarySpaceIdParam(params.spaceId),
  );
  const [sortMode, setSortMode] = useState<LibrarySortMode>("updated");
  const [kindFilter, setKindFilter] = useState<LibraryKindFilter>("all");
  const [viewSheetOpen, setViewSheetOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const readingProgressMap = useSyncExternalStore(
    subscribeReadingProgress,
    readReadingProgressMap,
    readReadingProgressMap,
  );

  useEffect(() => {
    const nextView = parseLibraryViewParam(params.view);
    if (nextView) {
      setViewMode(nextView);
    }
  }, [params.view]);

  useEffect(() => {
    setActiveLibraryView(viewMode);
  }, [viewMode]);

  useEffect(() => {
    const nextSpaceId = parseLibrarySpaceIdParam(params.spaceId);
    if (nextSpaceId) {
      setSelectedSpaceId(nextSpaceId);
    }
  }, [params.spaceId]);

  const handleSelectViewMode = useCallback((next: LibraryViewMode) => {
    setViewMode(next);
    setActiveLibraryView(next);
    router.setParams({ view: next });
  }, []);

  const spacesQuery = useInkadeSpaces({ enabled: isConnected });
  const docsQuery = useInkadeDocuments(
    {
      ...(selectedSpaceId ? { spaceId: selectedSpaceId } : {}),
      ...(kindFilter !== "all" ? { kind: kindFilter } : {}),
      limit: 300,
    },
    { enabled: isConnected && viewMode === "documents" },
  );
  const threadsQuery = useInkadeThreadBindings(
    {},
    { enabled: isConnected && viewMode === "documents" },
  );
  const highlightsFeed = useMobileHighlightsFeed({
    enabled: isConnected && viewMode === "documents",
  });
  const openTasksQuery = useInkadeTasks(
    { status: "open", limit: 300 },
    { enabled: isConnected && viewMode === "documents" },
  );

  const linkedThreadDocIds = useMemo(() => {
    const ids = new Set<DocumentId>();
    for (const binding of threadsQuery.data ?? []) {
      ids.add(binding.documentId);
    }
    return ids;
  }, [threadsQuery.data]);

  const highlightedDocIds = useMemo(() => {
    const ids = new Set<DocumentId>();
    for (const item of highlightsFeed.items) {
      ids.add(item.documentId);
    }
    return ids;
  }, [highlightsFeed.items]);

  const taskDocIds = useMemo(() => {
    const ids = new Set<DocumentId>();
    for (const task of openTasksQuery.data ?? []) {
      ids.add(task.document.id);
    }
    return ids;
  }, [openTasksQuery.data]);

  const activeSpaces = useMemo(
    () => selectActiveSpaces(spacesQuery.data ?? []),
    [spacesQuery.data],
  );
  const spaceById = useMemo(
    () => new Map<SpaceId, Space>(activeSpaces.map((sp) => [sp.id, sp])),
    [activeSpaces],
  );

  const kindLabels = useMemo<Readonly<Record<DocumentKind, string>>>(
    () => ({
      article: t("mobile.library.kindArticle"),
      outline: t("mobile.library.kindOutline"),
      clip: t("mobile.library.kindClip"),
    }),
    [t],
  );

  const documents = useMemo(
    () =>
      filterAndSortLibraryDocuments(docsQuery.data ?? [], {
        spaceId: selectedSpaceId,
        kind: kindFilter,
        sort: sortMode,
        trashed: false,
        untitledFallback: t("document.untitledPlaceholder"),
      }),
    [docsQuery.data, kindFilter, selectedSpaceId, sortMode, t],
  );

  const viewSegmentOptions = useMemo<readonly MobileSegmentedOption<LibraryViewMode>[]>(
    () => [
      {
        value: "documents",
        label: t("mobile.library.viewDocuments"),
        testID: "library-seg-documents",
      },
      {
        value: "highlights",
        label: t("mobile.library.viewHighlights"),
        testID: "library-seg-highlights",
      },
      {
        value: "trash",
        label: t("mobile.library.viewTrash"),
        testID: "library-seg-trash",
      },
    ],
    [t],
  );

  const hasActiveFilter =
    viewMode === "tasks" || kindFilter !== "all" || sortMode !== "updated";

  const headerActions = useMemo<readonly MobileHeaderAction[]>(
    () => [
      {
        key: "view-filter",
        icon: <Tuning2Icon size={22} color={theme.colors.foreground} />,
        accessibilityLabel: t("mobile.common.viewMode"),
        badgeDot: hasActiveFilter,
        testID: "library-view-filter-btn",
        onPress: () => setViewSheetOpen(true),
      },
      {
        key: "settings",
        icon: <SettingsIcon size={22} color={theme.colors.foreground} />,
        accessibilityLabel: t("mobile.settings.title"),
        testID: "library-settings-btn",
        onPress: () => router.push("/settings"),
      },
    ],
    [hasActiveFilter, t, theme.colors.foreground],
  );

  const handleRefreshDocs = useCallback(() => {
    setRefreshing(true);
    void docsQuery.refetch().finally(() => {
      setRefreshing(false);
    });
  }, [docsQuery]);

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

  const renderDocumentsSurface = (): React.ReactElement => {
    if (docsQuery.isPending && documents.length === 0) {
      return <MobileEmptyState variant="loading" />;
    }
    if (docsQuery.isError && documents.length === 0) {
      return <MobileEmptyState variant="error" onAction={() => void docsQuery.refetch()} />;
    }
    return (
      <LegendList
        data={documents}
        extraData={listExtraData}
        keyExtractor={(item) => item.id}
        estimatedItemSize={88}
        recycleItems
        refreshing={refreshing}
        onRefresh={handleRefreshDocs}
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
  };

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.ground }]}>
      <MobileHeader
        variant="root"
        title={t("mobile.tabs.library")}
        subtitle={viewMode === "tasks" ? t(resolveViewSubtitleKey(viewMode)) : undefined}
        actions={headerActions}
        testID="library-header"
      />

      <View
        style={[
          styles.segmentedWrap,
          { paddingHorizontal: theme.spacing.screenX },
        ]}
      >
        <MobileSegmentedControl
          options={viewSegmentOptions}
          value={viewMode}
          onChange={handleSelectViewMode}
          accessibilityLabel={t("mobile.common.viewMode")}
          testID="library-view-segmented-control"
        />
      </View>

      <View
        style={[
          styles.searchBarWrap,
          { paddingHorizontal: theme.spacing.screenX },
        ]}
      >
        <Pressable
          testID="library-search-trigger"
          accessibilityRole="search"
          accessibilityLabel={t("mobile.search.title")}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            router.push("/search");
          }}
          style={({ pressed }) => [
            styles.searchPill,
            {
              backgroundColor: pressed ? theme.colors.surfaceActive : theme.colors.card,
              borderColor: theme.colors.border,
              borderWidth: theme.borderWidth,
              borderRadius: theme.radii.pill === 0 ? 0 : 12,
            },
          ]}
        >
          <MagnifierIcon size={18} color={theme.colors.mutedForeground} />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
            style={{
              flex: 1,
              fontSize: 15,
              lineHeight: 20,
              color: theme.colors.mutedForeground,
            }}
          >
            {t("mobile.common.searchPlaceholder")}
          </Text>
        </Pressable>
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.chipsScroll}
        contentContainerStyle={[
          styles.chipsContent,
          { paddingHorizontal: theme.spacing.screenX },
        ]}
      >
        <MobileChip
          testID="library-space-all"
          label={t("mobile.library.allSpaces")}
          selected={selectedSpaceId === null}
          onPress={() => setSelectedSpaceId(null)}
        />
        {activeSpaces.map((space) => (
          <MobileChip
            key={space.id}
            testID={`library-space-${space.id}`}
            label={space.name}
            dotColor={resolveSpaceColor(space.color)}
            selected={selectedSpaceId === space.id}
            onPress={() => setSelectedSpaceId(space.id)}
          />
        ))}
      </ScrollView>

      {viewMode === "tasks" ? (
        <View
          style={[
            styles.tasksJumpStrip,
            { paddingHorizontal: theme.spacing.screenX },
          ]}
        >
          <MobileChip
            testID="library-open-full-tasks"
            label={t("mobile.library.viewTasks")}
            tone="accent"
            icon={<SquareArrowRightUpIcon size={15} color={theme.colors.subtleText} />}
            onPress={() => router.push("/tasks")}
          />
        </View>
      ) : null}

      <View style={styles.content}>
        {viewMode === "documents" ? renderDocumentsSurface() : null}
        {viewMode === "highlights" ? (
          <LibraryHighlightsFeed spaceId={selectedSpaceId} spaceById={spaceById} />
        ) : null}
        {viewMode === "tasks" ? <NativeTasksList spaceId={selectedSpaceId} /> : null}
        {viewMode === "trash" ? (
          <LibraryTrashList spaceId={selectedSpaceId} spaceById={spaceById} />
        ) : null}
      </View>

      <LibraryViewSheet
        visible={viewSheetOpen}
        onClose={() => setViewSheetOpen(false)}
        viewMode={viewMode}
        onSelectViewMode={handleSelectViewMode}
        sortMode={sortMode}
        onSelectSortMode={setSortMode}
        kindFilter={kindFilter}
        onSelectKindFilter={setKindFilter}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  segmentedWrap: {
    paddingBottom: 10,
  },
  searchBarWrap: {
    paddingBottom: 10,
  },
  searchPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 48,
    paddingHorizontal: 14,
  },
  chipsScroll: {
    flexGrow: 0,
    flexShrink: 0,
  },
  chipsContent: {
    gap: 8,
    paddingBottom: 12,
    alignItems: "center",
  },
  tasksJumpStrip: {
    flexDirection: "row",
    alignItems: "center",
    paddingBottom: 8,
  },
  content: {
    flex: 1,
  },
  listContent: {
    paddingBottom: 96,
  },
});
