import { formatRelativeTime, type AdeThreadBinding, type DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeThreadBindings, useSyncEngineState } from "@inkade/sdk/react";
import { LegendList } from "@legendapp/list/react-native";
import { ChatRoundDotsIcon } from "@solar-icons/react-native/linear/chat-round-dots";
import { DocumentTextIcon } from "@solar-icons/react-native/linear/document-text";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import { SettingsIcon } from "@solar-icons/react-native/linear/settings";
import { router } from "expo-router";
import React, { useCallback, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import {
  MobileChip,
  MobileEmptyState,
  MobileHeader,
  NativeInlineMarkdown,
  type MobileHeaderAction,
} from "../../src/components/native/index.ts";
import { resolveMobileSyncDotStatus } from "../../src/features/daily/daily-helpers.ts";
import { ThreadDetailSheet } from "../../src/features/threads/ThreadDetailSheet.tsx";
import {
  buildThreadDiffViewModel,
  countThreadsByFilter,
  filterAndSortThreadBindings,
  resolveThreadFilterLabelKey,
  resolveThreadStatusLabelKey,
  THREAD_FILTER_TABS,
  type ThreadFilterTab,
} from "../../src/features/threads/threads-helpers.ts";
import { formatErrorMessage } from "../../src/lib/errors.ts";
import { triggerSelectionHaptic } from "../../src/lib/haptics.ts";
import { useAppStore } from "../../src/store/app-store.ts";
import { useMobileTheme } from "../../src/theme/ThemeProvider.tsx";

export default function NativeThreadsTabScreen(): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const locale = i18n.language || "en-US";
  const { theme } = useMobileTheme();
  const isOnline = useAppStore((s) => s.isOnline);
  const isSyncingQueue = useAppStore((s) => s.isSyncingQueue);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const [activeFilter, setActiveFilter] = useState<ThreadFilterTab>("all");
  const [selectedBinding, setSelectedBinding] = useState<AdeThreadBinding | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const syncState = useSyncEngineState();
  const threadsQuery = useInkadeThreadBindings();

  const allBindings = useMemo(() => threadsQuery.data ?? [], [threadsQuery.data]);
  const counts = useMemo(() => countThreadsByFilter(allBindings), [allBindings]);
  const filteredBindings = useMemo(
    () => filterAndSortThreadBindings(allBindings, activeFilter),
    [activeFilter, allBindings],
  );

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
        icon: <MagnifierIcon size={21} color={theme.colors.foreground} />,
        accessibilityLabel: t("mobile.search.title"),
        onPress: () => {
          void triggerSelectionHaptic(hapticsEnabled);
          router.push("/search");
        },
      },
      {
        key: "settings",
        icon: <SettingsIcon size={21} color={theme.colors.foreground} />,
        accessibilityLabel: t("mobile.settings.title"),
        onPress: () => {
          void triggerSelectionHaptic(hapticsEnabled);
          router.push("/settings");
        },
      },
    ],
    [hapticsEnabled, t, theme.colors.foreground],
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

  const renderThreadCard = useCallback(
    ({ item }: { readonly item: AdeThreadBinding }) => {
      const tone = theme.colors.ade[item.status];
      const statusLabel = t(resolveThreadStatusLabelKey(item.status));
      const hasDiff = buildThreadDiffViewModel(item) !== null;
      const syncedAgo = formatRelativeTime(item.lastSyncedAt, { locale });

      return (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={item.title}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            setSelectedBinding(item);
          }}
          style={({ pressed }) => [
            styles.card,
            {
              backgroundColor: theme.colors.card,
              borderColor: item.unreadResult ? theme.colors.primary : theme.colors.border,
              borderWidth: theme.borderWidth,
              borderRadius: theme.radii.card,
              opacity: pressed ? 0.85 : 1,
            },
          ]}
        >
          <View style={styles.cardTopRow}>
            <View
              style={[
                styles.statusPill,
                {
                  backgroundColor: tone.bg,
                  borderRadius: theme.radii.pill,
                },
              ]}
            >
              <View style={[styles.statusDot, { backgroundColor: tone.dot }]} />
              <Text style={[styles.statusPillText, { color: tone.text }]}>{statusLabel}</Text>
            </View>

            <Text style={[styles.timeText, { color: theme.colors.mutedForeground }]}>
              {syncedAgo}
            </Text>
          </View>

          <Text
            numberOfLines={2}
            maxFontSizeMultiplier={theme.typography.rowTitle.maxFontSizeMultiplier}
            style={[
              styles.cardTitle,
              {
                color: theme.colors.foreground,
                fontSize: theme.typography.rowTitle.fontSize,
                lineHeight: theme.typography.rowTitle.lineHeight,
                fontWeight: theme.typography.rowTitle.fontWeight,
              },
            ]}
          >
            {item.title}
          </Text>

          {item.lastSummary ? (
            <NativeInlineMarkdown
              text={item.lastSummary}
              variant="secondary"
              numberOfLines={2}
              color={theme.colors.mutedForeground}
            />
          ) : null}

          <View style={styles.cardFooter}>
            <View
              style={[
                styles.docPill,
                {
                  backgroundColor: theme.colors.muted,
                  borderRadius: theme.radii.pill,
                },
              ]}
            >
              <DocumentTextIcon size={14} color={theme.colors.mutedForeground} />
              <Text
                numberOfLines={1}
                style={[styles.docPillText, { color: theme.colors.foreground }]}
              >
                {item.documentTitle || item.documentId}
              </Text>
            </View>

            {hasDiff ? (
              <View
                style={[
                  styles.diffBadge,
                  {
                    backgroundColor: theme.colors.subtle,
                    borderRadius: theme.radii.pill,
                  },
                ]}
              >
                <Text style={[styles.diffBadgeText, { color: theme.colors.subtleText }]}>
                  {t("mobile.threads.diffReview")}
                </Text>
              </View>
            ) : null}
          </View>
        </Pressable>
      );
    },
    [hapticsEnabled, locale, t, theme],
  );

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
    <View style={[styles.container, { backgroundColor: theme.colors.ground }]}>
      <MobileHeader
        variant="root"
        title={t("mobile.tabs.threads")}
        syncStatus={syncStatus}
        actions={headerActions}
      />

      <View
        style={[
          styles.filterBar,
          { borderBottomColor: theme.colors.border },
        ]}
      >
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={[
            styles.filterRow,
            { paddingHorizontal: theme.spacing.screenX },
          ]}
        >
          {THREAD_FILTER_TABS.map((tab) => (
            <MobileChip
              key={tab}
              label={t(resolveThreadFilterLabelKey(tab))}
              count={counts[tab]}
              selected={activeFilter === tab}
              onPress={() => setActiveFilter(tab)}
            />
          ))}
        </ScrollView>
      </View>

      <LegendList
        data={filteredBindings}
        keyExtractor={(item) => item.id}
        renderItem={renderThreadCard}
        estimatedItemSize={148}
        recycleItems
        refreshing={refreshing}
        onRefresh={() => void handleRefresh()}
        contentContainerStyle={[
          styles.listContent,
          { paddingHorizontal: theme.spacing.screenX },
        ]}
        ListEmptyComponent={emptyComponent}
      />

      <ThreadDetailSheet
        binding={selectedBinding}
        onClose={() => setSelectedBinding(null)}
        onOpenDocument={handleOpenDocument}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  filterBar: {
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  filterRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  listContent: {
    paddingTop: 14,
    paddingBottom: 32,
  },
  card: {
    padding: 14,
    gap: 10,
    marginBottom: 12,
  },
  cardTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  statusPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  statusPillText: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "600",
  },
  timeText: {
    fontSize: 13,
    lineHeight: 17,
  },
  cardTitle: {
    letterSpacing: -0.1,
  },
  cardFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginTop: 2,
  },
  docPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    flexShrink: 1,
  },
  docPillText: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "500",
    flexShrink: 1,
  },
  diffBadge: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    flexShrink: 0,
  },
  diffBadgeText: {
    fontSize: 13,
    lineHeight: 16,
    fontWeight: "600",
  },
});
