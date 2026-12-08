import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInfiniteInkadeDocuments,
  useInkadeSpaces,
  useInkadeThreadBindings,
  useSyncConflicts,
  useSyncEngineState,
} from "@inkade/sdk/react";
import { DangerTriangleIcon } from "@solar-icons/react-native/linear/danger-triangle";
import { router } from "expo-router";
import React, { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { flushOfflineQueueNow } from "../../api/client.ts";
import { OfflineStatusBar } from "../../components/OfflineStatusBar.tsx";
import { resolveOfflineBannerState, selectActiveSpaces } from "../../lib/view-models.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  buildMobileInboxItems,
  computeInboxBadgeCount,
  countWaitingThreads,
  formatTabBadge,
  resolveInboxSpaceId,
} from "./inbox-helpers.ts";

export function useTabsStatusModel() {
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const isOnline = useAppStore((s) => s.isOnline);
  const isSyncingQueue = useAppStore((s) => s.isSyncingQueue);
  const pendingMutationCount = useAppStore((s) => s.pendingMutationCount);
  const deadLetterMutationCount = useAppStore((s) => s.deadLetterMutationCount);

  const spacesQuery = useInkadeSpaces({ enabled: isConnected });
  const docsQuery = useInfiniteInkadeDocuments({}, { enabled: isConnected });
  const threadsQuery = useInkadeThreadBindings({}, { enabled: isConnected });
  const syncState = useSyncEngineState();
  const { conflicts } = useSyncConflicts();

  const activeSpaces = useMemo(
    () => selectActiveSpaces(spacesQuery.data ?? []),
    [spacesQuery.data],
  );
  const inboxSpaceId = useMemo(() => resolveInboxSpaceId(activeSpaces), [activeSpaces]);
  const inboxItems = useMemo(
    () => buildMobileInboxItems(docsQuery.documents, { inboxSpaceId }),
    [docsQuery.documents, inboxSpaceId],
  );
  const conflictCount = Math.max(conflicts.length, syncState?.conflictCount ?? 0);
  const effectiveDeadLetterCount = Math.max(
    deadLetterMutationCount,
    syncState?.deadLetterCount ?? 0,
  );
  const inboxBadgeCount = computeInboxBadgeCount(
    inboxItems,
    conflictCount,
    effectiveDeadLetterCount,
  );
  const waitingThreadsCount = useMemo(
    () => countWaitingThreads(threadsQuery.data ?? []),
    [threadsQuery.data],
  );
  const offlineBanner = resolveOfflineBannerState({
    isOnline,
    isSyncingQueue,
    pendingMutationCount,
    deadLetterMutationCount: effectiveDeadLetterCount,
  });
  const showConflictOnlyBanner = !offlineBanner && conflictCount > 0;

  return {
    inboxBadge: formatTabBadge(inboxBadgeCount),
    threadsBadge: formatTabBadge(waitingThreadsCount),
    offlineBanner,
    conflictCount,
    showConflictOnlyBanner,
    topSafeAreaConsumed: Boolean(offlineBanner || showConflictOnlyBanner),
  };
}

export function TabsStatusBanners({
  topInset,
  offlineBanner,
  showConflictOnlyBanner,
  conflictCount,
}: {
  readonly topInset: number;
  readonly offlineBanner: ReturnType<typeof resolveOfflineBannerState>;
  readonly showConflictOnlyBanner: boolean;
  readonly conflictCount: number;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  return (
    <>
      {offlineBanner ? (
        <View
          style={{
            paddingTop: topInset,
            backgroundColor:
              offlineBanner.tone === "destructive"
                ? theme.colors.destructiveSubtle
                : theme.colors.warningSubtle,
          }}
        >
          <OfflineStatusBar
            onSyncNow={() => void flushOfflineQueueNow(false)}
            onManageDeadLetter={() => router.push("/shell")}
          />
        </View>
      ) : null}

      {showConflictOnlyBanner ? (
        <View
          style={[
            styles.conflictStrip,
            {
              paddingTop: Math.max(topInset, 8) + 6,
              backgroundColor: theme.colors.destructiveSubtle,
              borderBottomColor: theme.colors.hairline,
            },
          ]}
        >
          <View style={styles.conflictLeft}>
            <DangerTriangleIcon size={16} color={theme.colors.destructive} />
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.2}
              style={[styles.conflictText, { color: theme.colors.foreground }]}
            >
              {t("sync.statusConflict", { count: conflictCount })}
            </Text>
          </View>
          <Pressable
            testID="tabs-conflict-banner-btn"
            accessibilityRole="button"
            accessibilityLabel={t("mobile.settings.conflicts")}
            hitSlop={{ top: 10, bottom: 10, left: 8, right: 8 }}
            onPress={() => router.push("/settings?section=conflicts")}
            style={[styles.conflictBtn, { backgroundColor: theme.colors.canvas }]}
          >
            <Text
              maxFontSizeMultiplier={1.2}
              style={[styles.conflictBtnLabel, { color: theme.colors.destructive }]}
            >
              {t("mobile.settings.conflicts")}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  conflictStrip: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingBottom: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  conflictLeft: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8 },
  conflictText: { flex: 1, fontSize: 13, lineHeight: 18, fontWeight: "600" },
  conflictBtn: {
    minHeight: 30,
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  conflictBtnLabel: { fontSize: 13, lineHeight: 17, fontWeight: "600" },
});
