import type { AdeThreadBinding, EntityRef } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { LegendList } from "@legendapp/list/react-native";
import { ChatRoundDotsIcon } from "@solar-icons/react-native/linear/chat-round-dots";
import { CloseIcon } from "@solar-icons/react-native/linear/close";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import { SettingsIcon } from "@solar-icons/react-native/linear/settings";
import { router, useLocalSearchParams } from "expo-router";
import React, { useCallback, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import {
  MobileChip,
  MobileEmptyState,
  MobileHeader,
  MobileSegmentedControl,
  type MobileHeaderAction,
} from "../../src/components/native/index.ts";
import { ThreadBindingCard } from "../../src/features/threads/ThreadBindingCard.tsx";
import { ThreadDetailSheet } from "../../src/features/threads/ThreadDetailSheet.tsx";
import { useThreadsTabState } from "../../src/features/threads/useThreadsTabState.ts";
import { triggerSelectionHaptic } from "../../src/lib/haptics.ts";
import { useMobileTheme } from "../../src/theme/ThemeProvider.tsx";
import { buildThemeListExtraData } from "../../src/theme/tokens.ts";

function ThreadsListEmpty({
  isLoading,
  isError,
  hasBindings,
  onRetry,
}: {
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly hasBindings: boolean;
  readonly onRetry: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  if (isLoading && !hasBindings) return <MobileEmptyState variant="loading" />;
  if (isError && !hasBindings) {
    return <MobileEmptyState variant="error" title={t("inspector.loadFailed")} onAction={onRetry} />;
  }
  return (
    <MobileEmptyState
      icon={<ChatRoundDotsIcon size={24} color={theme.colors.mutedForeground} />}
      title={t("mobile.threads.noThreads")}
    />
  );
}

export default function NativeThreadsTabScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const params = useLocalSearchParams<{
    readonly ade?: string | string[];
    readonly threadId?: string | string[];
  }>();
  const state = useThreadsTabState(params);

  const headerActions = useMemo<readonly MobileHeaderAction[]>(
    () => [
      {
        key: "search",
        icon: <MagnifierIcon size={21} color={theme.colors.statusIconForeground} />,
        accessibilityLabel: t("mobile.search.title"),
        onPress: () => {
          void triggerSelectionHaptic(state.hapticsEnabled);
          router.push("/search");
        },
      },
      {
        key: "settings",
        icon: <SettingsIcon size={21} color={theme.colors.statusIconForeground} />,
        accessibilityLabel: t("mobile.settings.title"),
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
    if (target.entityType === "document") router.push(`/doc/${encodedId}`);
    else if (target.entityType === "task") router.push(`/tasks?taskId=${encodedId}`);
    else if (target.entityType === "project") router.push(`/tasks?projectId=${encodedId}`);
    else if (target.entityType === "space") router.push(`/(tabs)/library?spaceId=${encodedId}`);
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
        variant="root"
        title={t("mobile.tabs.threads")}
        syncStatus={state.syncStatus}
        actions={headerActions}
        testID="threads-header"
      />
      <View style={[styles.segmentedWrap, { paddingHorizontal: theme.spacing.screenX }]}>
        <MobileSegmentedControl
          variant="chips"
          options={state.segmentOptions}
          value={state.activeFilter}
          onChange={state.setActiveFilter}
          accessibilityLabel={t("mobile.tabs.threads")}
          testID="threads-segmented-control"
        />
      </View>
      {state.adeFilter ? (
        <View style={[styles.adeFilterBar, { paddingHorizontal: theme.spacing.screenX }]}>
          <MobileChip
            testID="threads-ade-filter-chip"
            label={state.adeFilter}
            selected
            tone="accent"
            icon={<CloseIcon size={14} color={theme.colors.actionTint} />}
            onPress={() => state.setAdeFilter(null)}
          />
        </View>
      ) : null}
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
            onRetry={() => void state.threadsQuery.refetch()}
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
  segmentedWrap: { paddingBottom: 8 },
  adeFilterBar: { flexDirection: "row", alignItems: "center", paddingTop: 8, paddingBottom: 4 },
  listContent: { paddingTop: 2, paddingBottom: 112 },
});
