import type { AdeThreadBinding, EntityRef } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { LegendList } from "@legendapp/list/react-native";
import { ChatRoundDotsIcon } from "@solar-icons/react-native/linear/chat-round-dots";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import { SettingsIcon } from "@solar-icons/react-native/linear/settings";
import { router, useLocalSearchParams } from "expo-router";
import React, { useCallback, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import {
  MobileButton,
  MobileEmptyState,
  MobileHeader,
  type MobileHeaderAction,
} from "../src/components/native/index.ts";
import { ThreadBindingCard } from "../src/features/threads/ThreadBindingCard.tsx";
import { ThreadDetailSheet } from "../src/features/threads/ThreadDetailSheet.tsx";
import { ThreadsFilterBar } from "../src/features/threads/ThreadsFilterBar.tsx";
import { useThreadsTabState } from "../src/features/threads/useThreadsTabState.ts";
import { triggerSelectionHaptic } from "../src/lib/haptics.ts";
import {
  buildMobileProjectRoutePath,
  buildMobileSpaceRoutePath,
  buildMobileTasksTabRoutePath,
} from "../src/shell/deep-link-mapper.ts";
import { useMobileTheme } from "../src/theme/ThemeProvider.tsx";
import { buildThemeListExtraData } from "../src/theme/tokens.ts";

function ThreadsListEmpty({
  isLoading,
  isError,
  hasBindings,
  isFiltered,
  onRetry,
  onResetFilter,
}: {
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly hasBindings: boolean;
  readonly isFiltered: boolean;
  readonly onRetry: () => void;
  readonly onResetFilter: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  if (isLoading && !hasBindings) return <MobileEmptyState variant="loading" />;
  if (isError && !hasBindings) {
    return <MobileEmptyState variant="error" title={t("inspector.loadFailed")} onAction={onRetry} />;
  }
  return (
    <View testID="threads-empty-state" style={styles.emptyWrap}>
      <MobileEmptyState
        compact
        icon={<ChatRoundDotsIcon size={24} color={theme.colors.mutedForeground} />}
        title={t("mobile.threads.noThreads")}
        description={t("mobile.threads.noThreadsDescription")}
      />
      {isFiltered ? (
        <MobileButton
          testID="threads-empty-reset-btn"
          variant="primary"
          label={t("mobile.threads.resetFilterCta")}
          onPress={onResetFilter}
        />
      ) : null}
    </View>
  );
}

export default function NativeThreadsScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const params = useLocalSearchParams<{
    readonly ade?: string | string[];
    readonly threadId?: string | string[];
  }>();
  const state = useThreadsTabState(params);
  const { setActiveFilter, setAdeFilter } = state;

  const handleResetFilter = useCallback(() => {
    setActiveFilter("all");
    setAdeFilter(null);
  }, [setActiveFilter, setAdeFilter]);

  const handleBack = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace("/(tabs)/daily");
  }, []);

  const headerActions = useMemo<readonly MobileHeaderAction[]>(
    () => [
      {
        key: "search",
        icon: <MagnifierIcon size={21} color={theme.colors.statusIconForeground} />,
        accessibilityLabel: t("mobile.search.title"),
        testID: "threads-search-btn",
        onPress: () => {
          void triggerSelectionHaptic(state.hapticsEnabled);
          router.push("/search");
        },
      },
      {
        key: "settings",
        icon: <SettingsIcon size={21} color={theme.colors.statusIconForeground} />,
        accessibilityLabel: t("mobile.settings.title"),
        testID: "threads-settings-btn",
        onPress: () => {
          void triggerSelectionHaptic(state.hapticsEnabled);
          router.push("/settings");
        },
      },
    ],
    [state.hapticsEnabled, t, theme.colors.statusIconForeground],
  );

  const handleOpenTarget = useCallback((target: EntityRef) => {
    const encodedId = encodeURIComponent(target.entityId);
    if (target.entityType === "document") {
      router.push(`/doc/${encodedId}`);
    } else if (target.entityType === "task") {
      // Dismiss back to the existing Tabs instance (or replace if absent) so we never push a
      // second root-stack `(tabs)` screen above /threads.
      router.dismissTo(buildMobileTasksTabRoutePath({ taskId: target.entityId }));
    } else if (target.entityType === "project") {
      router.push(buildMobileProjectRoutePath(target.entityId));
    } else if (target.entityType === "space") {
      router.push(buildMobileSpaceRoutePath(target.entityId));
    }
  }, []);

  const renderThreadCard = useCallback(
    ({ item }: { readonly item: AdeThreadBinding }) => {
      const spaceTitle = state.spaceNameById.get(item.spaceId);
      return (
        <ThreadBindingCard item={item} spaceTitle={spaceTitle} onSelect={state.setSelectedBinding} />
      );
    },
    [state.setSelectedBinding, state.spaceNameById],
  );

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.canvas }]}>
      <MobileHeader
        variant="detail"
        title={t("mobile.tabs.threads")}
        syncStatus={state.syncStatus}
        actions={headerActions}
        onBack={handleBack}
        testID="threads-header"
      />
      <ThreadsFilterBar
        segmentOptions={state.segmentOptions}
        activeFilter={state.activeFilter}
        adeFilter={state.adeFilter}
        onSelectFilter={state.setActiveFilter}
        onClearAdeFilter={() => state.setAdeFilter(null)}
      />
      <LegendList
        data={state.filteredBindings}
        extraData={buildThemeListExtraData(theme)}
        keyExtractor={(item) => item.id}
        renderItem={renderThreadCard}
        estimatedItemSize={108}
        recycleItems
        refreshing={state.refreshing}
        onRefresh={() => void state.handleRefresh()}
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={
          <ThreadsListEmpty
            isLoading={state.threadsQuery.isLoading}
            isError={state.threadsQuery.isError}
            hasBindings={state.allBindings.length > 0}
            isFiltered={state.allBindings.length > 0 || state.adeFilter !== null}
            onRetry={() => void state.threadsQuery.refetch()}
            onResetFilter={handleResetFilter}
          />
        }
      />
      <ThreadDetailSheet
        binding={state.activeSelectedBinding}
        spaces={state.activeSpaces}
        targetSpaceId={state.activeSelectedTargetSpaceId}
        onClose={() => state.setSelectedBinding(null)}
        onOpenTarget={handleOpenTarget}
        onBindingUpdated={state.setSelectedBinding}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  listContent: { paddingTop: 2, paddingBottom: 24 },
  emptyWrap: { alignItems: "center", gap: 6 },
});
