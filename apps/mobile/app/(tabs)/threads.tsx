import type { AdeThreadBinding, DocumentId, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeDocuments,
  useInkadeSpaces,
  useInkadeThreadBindings,
  useSyncEngineState,
} from "@inkade/sdk/react";
import { LegendList } from "@legendapp/list/react-native";
import { ChatRoundDotsIcon } from "@solar-icons/react-native/linear/chat-round-dots";
import { CloseIcon } from "@solar-icons/react-native/linear/close";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import { SettingsIcon } from "@solar-icons/react-native/linear/settings";
import { router, useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import {
  MobileChip,
  MobileEmptyState,
  MobileHeader,
  MobileSegmentedControl,
  type MobileHeaderAction,
  type MobileSegmentedOption,
} from "../../src/components/native/index.ts";
import { resolveMobileSyncDotStatus } from "../../src/features/daily/daily-helpers.ts";
import { ThreadBindingCard } from "../../src/features/threads/ThreadBindingCard.tsx";
import { ThreadDetailSheet } from "../../src/features/threads/ThreadDetailSheet.tsx";
import {
  countThreadsByFilter,
  filterAndSortThreadBindings,
  findThreadBindingByDeepLink,
  resolveThreadFilterLabelKey,
  THREAD_FILTER_TABS,
  type ThreadFilterTab,
} from "../../src/features/threads/threads-helpers.ts";
import { formatErrorMessage } from "../../src/lib/errors.ts";
import { triggerSelectionHaptic } from "../../src/lib/haptics.ts";
import { selectActiveSpaces } from "../../src/lib/view-models.ts";
import { useAppStore } from "../../src/store/app-store.ts";
import { useMobileTheme } from "../../src/theme/ThemeProvider.tsx";
import { buildThemeListExtraData } from "../../src/theme/tokens.ts";

function firstParam(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

export default function NativeThreadsTabScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const isOnline = useAppStore((s) => s.isOnline);
  const isSyncingQueue = useAppStore((s) => s.isSyncingQueue);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const params = useLocalSearchParams<{
    readonly ade?: string | string[];
    readonly threadId?: string | string[];
  }>();
  const paramAde = firstParam(params.ade)?.trim() || null;
  const paramThreadId = firstParam(params.threadId)?.trim() || undefined;

  const [activeFilter, setActiveFilter] = useState<ThreadFilterTab>("all");
  const [adeFilter, setAdeFilter] = useState<string | null>(paramAde);
  const [selectedBinding, setSelectedBinding] = useState<AdeThreadBinding | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const openedDeepLinkThreadRef = useRef<string | null>(null);

  useEffect(() => {
    setAdeFilter(paramAde);
  }, [paramAde]);

  const syncState = useSyncEngineState();
  const threadsQuery = useInkadeThreadBindings();
  const spacesQuery = useInkadeSpaces({ enabled: isConnected });
  const docsQuery = useInkadeDocuments({ limit: 300 }, { enabled: isConnected });

  const activeSpaces = useMemo(
    () => selectActiveSpaces(spacesQuery.data ?? []),
    [spacesQuery.data],
  );
  const spaceNameById = useMemo(
    () => new Map<SpaceId, string>(activeSpaces.map((space) => [space.id, space.name])),
    [activeSpaces],
  );
  const docSpaceById = useMemo(
    () => new Map<DocumentId, SpaceId>((docsQuery.data ?? []).map((doc) => [doc.id, doc.spaceId])),
    [docsQuery.data],
  );

  const allBindings = useMemo(() => threadsQuery.data ?? [], [threadsQuery.data]);
  const adeScopedBindings = useMemo(
    () =>
      adeFilter
        ? allBindings.filter((b) => b.adeKind.toLowerCase() === adeFilter.toLowerCase())
        : allBindings,
    [adeFilter, allBindings],
  );
  const counts = useMemo(() => countThreadsByFilter(adeScopedBindings), [adeScopedBindings]);
  const filteredBindings = useMemo(
    () => filterAndSortThreadBindings(allBindings, activeFilter, adeFilter),
    [activeFilter, adeFilter, allBindings],
  );

  useEffect(() => {
    if (!paramThreadId || allBindings.length === 0) return;
    if (openedDeepLinkThreadRef.current === paramThreadId) return;
    const match = findThreadBindingByDeepLink(allBindings, paramThreadId, paramAde ?? undefined);
    if (match) {
      openedDeepLinkThreadRef.current = paramThreadId;
      setSelectedBinding(match);
    }
  }, [allBindings, paramAde, paramThreadId]);

  const activeSelectedBinding = useMemo(() => {
    if (!selectedBinding) return null;
    return allBindings.find((b) => b.id === selectedBinding.id) ?? selectedBinding;
  }, [allBindings, selectedBinding]);
  const activeSelectedDocSpaceId = activeSelectedBinding
    ? (docSpaceById.get(activeSelectedBinding.documentId) ?? null)
    : null;

  const syncStatus = resolveMobileSyncDotStatus({
    isOnline,
    syncPhase: syncState?.phase,
    conflictCount: syncState?.conflictCount ?? 0,
    isSyncingQueue,
  });

  const headerActions = useMemo<readonly MobileHeaderAction[]>(
    () => [
      {
        key: "search",
        icon: <MagnifierIcon size={21} color={theme.colors.statusIconForeground} />,
        accessibilityLabel: t("mobile.search.title"),
        onPress: () => {
          void triggerSelectionHaptic(hapticsEnabled);
          router.push("/search");
        },
      },
      {
        key: "settings",
        icon: <SettingsIcon size={21} color={theme.colors.statusIconForeground} />,
        accessibilityLabel: t("mobile.settings.title"),
        onPress: () => {
          void triggerSelectionHaptic(hapticsEnabled);
          router.push("/settings");
        },
      },
    ],
    [hapticsEnabled, t, theme.colors.statusIconForeground],
  );

  const handleRefresh = useCallback(async (): Promise<void> => {
    setRefreshing(true);
    try {
      await threadsQuery.refetch();
    } catch (error) {
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    } finally {
      setRefreshing(false);
    }
  }, [showToast, t, threadsQuery]);

  const handleOpenDocument = useCallback((documentId: DocumentId): void => {
    router.push(`/doc/${documentId}`);
  }, []);

  const handleSelectBinding = useCallback((binding: AdeThreadBinding): void => {
    setSelectedBinding(binding);
  }, []);

  const segmentOptions = useMemo<readonly MobileSegmentedOption<ThreadFilterTab>[]>(
    () =>
      THREAD_FILTER_TABS.map((tab) => ({
        value: tab,
        label: t(resolveThreadFilterLabelKey(tab)),
        count: counts[tab] > 0 ? counts[tab] : undefined,
        testID: `threads-seg-${tab}`,
      })),
    [counts, t],
  );

  const renderThreadCard = useCallback(
    ({ item }: { readonly item: AdeThreadBinding }) => {
      const spaceId = docSpaceById.get(item.documentId);
      const spaceTitle = spaceId ? spaceNameById.get(spaceId) : undefined;
      return (
        <ThreadBindingCard
          item={item}
          spaceTitle={spaceTitle}
          onSelect={handleSelectBinding}
        />
      );
    },
    [docSpaceById, handleSelectBinding, spaceNameById],
  );

  const listThemeKey = buildThemeListExtraData(theme);

  const emptyComponent = useMemo(() => {
    if (threadsQuery.isLoading && allBindings.length === 0) {
      return <MobileEmptyState variant="loading" />;
    }
    if (threadsQuery.isError && allBindings.length === 0) {
      return (
        <MobileEmptyState
          variant="error"
          title={t("inspector.loadFailed")}
          onAction={() => void threadsQuery.refetch()}
        />
      );
    }
    return (
      <MobileEmptyState
        icon={<ChatRoundDotsIcon size={24} color={theme.colors.mutedForeground} />}
        title={t("mobile.threads.noThreads")}
      />
    );
  }, [allBindings.length, t, theme.colors.mutedForeground, threadsQuery]);

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.canvas }]}>
      <MobileHeader
        variant="root"
        title={t("mobile.tabs.threads")}
        syncStatus={syncStatus}
        actions={headerActions}
        testID="threads-header"
      />

      <View
        style={[
          styles.segmentedWrap,
          { paddingHorizontal: theme.spacing.screenX },
        ]}
      >
        <MobileSegmentedControl
          variant="chips"
          options={segmentOptions}
          value={activeFilter}
          onChange={setActiveFilter}
          accessibilityLabel={t("mobile.tabs.threads")}
          testID="threads-segmented-control"
        />
      </View>

      {adeFilter ? (
        <View
          style={[
            styles.adeFilterBar,
            { paddingHorizontal: theme.spacing.screenX },
          ]}
        >
          <MobileChip
            testID="threads-ade-filter-chip"
            label={adeFilter}
            selected
            tone="accent"
            icon={<CloseIcon size={14} color={theme.colors.actionTint} />}
            onPress={() => setAdeFilter(null)}
          />
        </View>
      ) : null}

      <LegendList
        data={filteredBindings}
        extraData={listThemeKey}
        keyExtractor={(item) => item.id}
        renderItem={renderThreadCard}
        estimatedItemSize={108}
        recycleItems
        refreshing={refreshing}
        onRefresh={() => void handleRefresh()}
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={emptyComponent}
      />

      <ThreadDetailSheet
        binding={activeSelectedBinding}
        spaces={activeSpaces}
        documentSpaceId={activeSelectedDocSpaceId}
        onClose={() => setSelectedBinding(null)}
        onOpenDocument={handleOpenDocument}
        onBindingUpdated={(updated) => setSelectedBinding(updated)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  segmentedWrap: {
    paddingBottom: 8,
  },
  adeFilterBar: {
    flexDirection: "row",
    alignItems: "center",
    paddingTop: 8,
    paddingBottom: 4,
  },
  listContent: {
    paddingTop: 2,
    paddingBottom: 112,
  },
});
