import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInfiniteInkadeDocuments,
  useInkadeBriefingRuns,
  useInkadeInboxFeed,
  useInkadeThreadBindings,
  useSyncConflicts,
  useSyncEngineState,
} from "@inkade/sdk/react";
import { useRouter } from "expo-router";
import { navigateToTab } from "../../navigation/mobile-navigation.ts";
import React, { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { flushOfflineQueueNow } from "../../api/client.ts";
import {
  MobileBanner,
  type MobileBannerItem,
  type MobileBannerTone,
} from "../../components/native/index.ts";
import { resolveOfflineBannerState } from "../../lib/view-models.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  countMobileInboxPending,
  countThreadAttention,
  extractMobileInboxFeed,
  formatTabBadge,
  mergeMobileInboxDocs,
  resolveThreadAlertPresentation,
  type ThreadAttentionCounts,
} from "./inbox-helpers.ts";

const BANNER_PRIORITY = {
  protocolMismatch: 100,
  sessionExpired: 95,
  offline: 90,
  conflict: 80,
  threadAlert: 70,
} as const;

export function useTabsStatusModel() {
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const viewerUserId = useAppStore((s) => {
    if (s.connection.status !== "connected") return null;
    return s.connection.whoami.userId ? s.connection.whoami.userId : null;
  });
  const isOnline = useAppStore((s) => s.isOnline);
  const isSyncingQueue = useAppStore((s) => s.isSyncingQueue);
  const pendingMutationCount = useAppStore((s) => s.pendingMutationCount);
  const deadLetterMutationCount = useAppStore((s) => s.deadLetterMutationCount);

  const docsQuery = useInfiniteInkadeDocuments({}, { enabled: isConnected });
  const threadsQuery = useInkadeThreadBindings({}, { enabled: isConnected });
  const briefingRunsQuery = useInkadeBriefingRuns({ limit: 50 }, { enabled: isConnected });
  const inboxFeedQuery = useInkadeInboxFeed(
    { limit: 50, includeRead: true },
    { enabled: isConnected },
  );
  const syncState = useSyncEngineState();
  const { conflicts } = useSyncConflicts();

  const feedExtracted = useMemo(
    () => extractMobileInboxFeed(inboxFeedQuery.data),
    [inboxFeedQuery.data],
  );
  const allDocs = useMemo(
    () => mergeMobileInboxDocs(docsQuery.documents, feedExtracted.docs),
    [docsQuery.documents, feedExtracted.docs],
  );
  const pendingInboxCount = useMemo(
    () =>
      countMobileInboxPending({
        docs: allDocs,
        bindings: threadsQuery.data ?? [],
        briefingRuns: briefingRunsQuery.data ?? [],
        commentReplies: feedExtracted.commentReplies,
        syncConflicts: conflicts,
        viewerUserId,
      }),
    [
      allDocs,
      briefingRunsQuery.data,
      conflicts,
      feedExtracted.commentReplies,
      threadsQuery.data,
      viewerUserId,
    ],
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
  const inboxBadgeCount =
    pendingInboxCount + Math.max(0, effectiveDeadLetterCount);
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
  // Ordinary pending confirmations stay as a single Inbox tab badge (no stacked top banner);
  // only real execution failures escalate to the top alert banner.
  const showThreadAlertBanner = !protocolMismatchBlocked && threadAttention.failed > 0;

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

function resolveThreadBannerTone(attention: ThreadAttentionCounts): MobileBannerTone {
  const presentation = resolveThreadAlertPresentation(attention);
  if (presentation.tone === "waiting") return "warning";
  return "destructive";
}

function buildThreadAlertMessage(
  attention: ThreadAttentionCounts,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  const presentation = resolveThreadAlertPresentation(attention);
  return t(presentation.messageKey, {
    waiting: attention.waiting,
    failed: attention.failed,
  });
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
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const sessionExpired = useAppStore((s) => s.sessionExpired);

  const banners = useMemo<readonly MobileBannerItem[]>(() => {
    const candidates: MobileBannerItem[] = [];
    if (protocolMismatchBlocked) {
      candidates.push({
        key: "protocol-mismatch",
        message: t("mobile.offline.protocolBlockedNotice"),
        tone: "destructive",
        priority: BANNER_PRIORITY.protocolMismatch,
        actionLabel: t("sync.actionOpenSettings"),
        actionTestID: "tabs-protocol-mismatch-settings-btn",
        onAction: () => router.push("/settings/sync"),
        testID: "tabs-protocol-mismatch-banner",
      });
    }
    if (sessionExpired) {
      candidates.push({
        key: "session-expired",
        message: t("mobile.connect.reauthRequiredBanner"),
        tone: "destructive",
        priority: BANNER_PRIORITY.sessionExpired,
        actionLabel: t("mobile.connect.reauthButton"),
        actionTestID: "tabs-reauth-banner-btn",
        onAction: () => router.push("/connect"),
        testID: "tabs-reauth-banner",
      });
    }
    if (offlineBanner) {
      const message = offlineBanner.messageParams
        ? t(offlineBanner.messageKey, offlineBanner.messageParams)
        : t(offlineBanner.messageKey);
      let actionLabel: string | undefined;
      let onAction: (() => void) | undefined;
      if (offlineBanner.showManageDeadLetter) {
        actionLabel = t("mobile.offline.manageDeadLetter");
        onAction = () => router.push("/settings/sync");
      } else if (offlineBanner.showSyncNow) {
        actionLabel = t("mobile.offline.syncNow");
        onAction = () => void flushOfflineQueueNow(false);
      }
      candidates.push({
        key: "offline",
        message,
        tone: offlineBanner.tone,
        priority: BANNER_PRIORITY.offline,
        ...(actionLabel ? { actionLabel } : {}),
        ...(onAction ? { onAction } : {}),
        actionTestID: "tabs-offline-banner-action",
        testID: "tabs-offline-banner",
      });
    }
    if (showConflictOnlyBanner) {
      candidates.push({
        key: "conflict",
        message: t("sync.statusConflict", { count: conflictCount }),
        tone: "destructive",
        priority: BANNER_PRIORITY.conflict,
        actionLabel: t("mobile.settings.conflicts"),
        actionTestID: "tabs-conflict-banner-btn",
        onAction: () => router.push("/settings/conflicts"),
        testID: "tabs-conflict-banner",
      });
    }
    if (!protocolMismatchBlocked && threadAttention.failed > 0) {
      candidates.push({
        key: "thread-alert",
        message: buildThreadAlertMessage(threadAttention, t),
        tone: resolveThreadBannerTone(threadAttention),
        priority: BANNER_PRIORITY.threadAlert,
        actionLabel: t("mobile.tabs.threadAlertAction"),
        actionTestID: "tabs-thread-alert-btn",
        onAction: () => navigateToTab(router, "inbox"),
        testID: "tabs-thread-alert-banner",
      });
    }
    return candidates;
  }, [
    router,
    conflictCount,
    offlineBanner,
    protocolMismatchBlocked,
    sessionExpired,
    showConflictOnlyBanner,
    t,
    threadAttention,
  ]);

  if (banners.length === 0) {
    return (
      <View
        testID="tabs-sync-healthy-dot"
        pointerEvents="none"
        style={[
          styles.healthyDot,
          { top: Math.max(topInset, 8), backgroundColor: theme.colors.success },
        ]}
      />
    );
  }

  return (
    <View
      style={[
        styles.bannerHost,
        {
          paddingTop: topInset,
          backgroundColor: theme.colors.canvas,
        },
      ]}
    >
      <MobileBanner banners={banners} />
    </View>
  );
}

const styles = StyleSheet.create({
  bannerHost: {
    paddingHorizontal: 14,
    paddingBottom: 8,
  },
  healthyDot: {
    position: "absolute",
    right: 16,
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
});
