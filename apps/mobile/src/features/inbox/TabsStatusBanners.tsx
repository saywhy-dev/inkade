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
import { StyleSheet, Text, View } from "react-native";
import { flushOfflineQueueNow } from "../../api/client.ts";
import { MobileButton } from "../../components/native/index.ts";
import { OfflineStatusBar } from "../../components/OfflineStatusBar.tsx";
import { resolveOfflineBannerState, selectActiveSpaces } from "../../lib/view-models.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  buildMobileInboxItems,
  computeInboxBadgeCount,
  countThreadAttention,
  formatTabBadge,
  resolveInboxSpaceId,
  resolveThreadAlertPresentation,
  type ThreadAttentionCounts,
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
  const threadAttention = useMemo(
    () => countThreadAttention(threadsQuery.data ?? []),
    [threadsQuery.data],
  );
  const inboxBadgeCount = computeInboxBadgeCount(
    inboxItems,
    conflictCount,
    effectiveDeadLetterCount,
    threadAttention.total,
  );
  const protocolMismatchBlocked = Boolean(syncState?.protocolMismatchBlocked);
  const offlineBanner = protocolMismatchBlocked
    ? null
    : resolveOfflineBannerState({
        isOnline,
        isSyncingQueue,
        pendingMutationCount,
        deadLetterMutationCount: effectiveDeadLetterCount,
      });
  const showConflictOnlyBanner = !protocolMismatchBlocked && !offlineBanner && conflictCount > 0;
  const showThreadAlertBanner = !protocolMismatchBlocked && threadAttention.total > 0;

  return {
    inboxBadge: formatTabBadge(inboxBadgeCount),
    threadAttention,
    showThreadAlertBanner,
    offlineBanner,
    protocolMismatchBlocked,
    conflictCount,
    showConflictOnlyBanner,
    topSafeAreaConsumed: Boolean(
      protocolMismatchBlocked ||
        offlineBanner ||
        showConflictOnlyBanner ||
        showThreadAlertBanner,
    ),
  };
}

function ThreadAlertStrip({
  topInset,
  attention,
}: {
  readonly topInset: number;
  readonly attention: ThreadAttentionCounts;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const presentation = resolveThreadAlertPresentation(attention);
  const accent = theme.colors[presentation.accentColor];
  const message = t(presentation.messageKey, {
    waiting: attention.waiting,
    failed: attention.failed,
  });
  return (
    <View
      testID="tabs-thread-alert-banner"
      style={[
        styles.alertStrip,
        {
          paddingTop: Math.max(topInset, 8) + 6,
          backgroundColor: theme.colors[presentation.backgroundColor],
          borderBottomColor: theme.colors.hairline,
        },
      ]}
    >
      <View style={styles.alertLeft}>
        <DangerTriangleIcon size={16} color={accent} />
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
          style={[styles.alertText, { color: theme.colors.foreground }]}
        >
          {message}
        </Text>
      </View>
      <MobileButton
        testID="tabs-thread-alert-btn"
        size="sm"
        variant="ghost"
        label={t("mobile.tabs.threadAlertAction")}
        onPress={() => router.push("/threads")}
        style={styles.compactStripBtn}
      />
    </View>
  );
}

export function TabsStatusBanners({
  topInset,
  offlineBanner,
  protocolMismatchBlocked = false,
  showConflictOnlyBanner,
  conflictCount,
  threadAttention,
}: {
  readonly topInset: number;
  readonly offlineBanner: ReturnType<typeof resolveOfflineBannerState>;
  readonly protocolMismatchBlocked?: boolean | undefined;
  readonly showConflictOnlyBanner: boolean;
  readonly conflictCount: number;
  readonly threadAttention: ThreadAttentionCounts;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const showThreadAlertBanner = !protocolMismatchBlocked && threadAttention.total > 0;
  const threadAlertTopInset =
    protocolMismatchBlocked || offlineBanner || showConflictOnlyBanner ? 0 : topInset;

  return (
    <>
      {protocolMismatchBlocked ? (
        <View
          testID="tabs-protocol-mismatch-banner"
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
              {t("sync.statusError")}
            </Text>
          </View>
          <MobileButton
            testID="tabs-protocol-mismatch-settings-btn"
            size="sm"
            variant="destructive"
            label={t("sync.actionOpenSettings")}
            onPress={() => router.push("/settings?section=sync")}
            style={styles.compactStripBtn}
          />
        </View>
      ) : null}

      {offlineBanner ? (
        <View
          style={{
            paddingTop: topInset,
            backgroundColor: theme.colors.subtleSurface,
          }}
        >
          <OfflineStatusBar
            onSyncNow={() => void flushOfflineQueueNow(false)}
            onManageDeadLetter={() => router.push("/settings?section=deadletter")}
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
          <MobileButton
            testID="tabs-conflict-banner-btn"
            size="sm"
            variant="destructive"
            label={t("mobile.settings.conflicts")}
            onPress={() => router.push("/settings?section=conflicts")}
            style={styles.compactStripBtn}
          />
        </View>
      ) : null}

      {showThreadAlertBanner ? (
        <ThreadAlertStrip topInset={threadAlertTopInset} attention={threadAttention} />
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
  compactStripBtn: { minHeight: 30, paddingVertical: 4, paddingHorizontal: 10 },
  alertStrip: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingBottom: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  alertLeft: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8 },
  alertText: { flex: 1, fontSize: 13, lineHeight: 18, fontWeight: "600" },
});
