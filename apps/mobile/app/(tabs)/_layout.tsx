import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeDocuments,
  useInkadeSpaces,
  useInkadeThreadBindings,
  useSyncConflicts,
  useSyncEngineState,
} from "@inkade/sdk/react";
import { BookBookmarkIcon as BookBookmarkBoldIcon } from "@solar-icons/react-native/bold/book-bookmark";
import { CalendarMinimalisticIcon as CalendarMinimalisticBoldIcon } from "@solar-icons/react-native/bold/calendar-minimalistic";
import { ChatRoundDotsIcon as ChatRoundDotsBoldIcon } from "@solar-icons/react-native/bold/chat-round-dots";
import { InboxIcon as InboxBoldIcon } from "@solar-icons/react-native/bold/inbox";
import { BookBookmarkIcon } from "@solar-icons/react-native/linear/book-bookmark";
import { CalendarMinimalisticIcon } from "@solar-icons/react-native/linear/calendar-minimalistic";
import { ChatRoundDotsIcon } from "@solar-icons/react-native/linear/chat-round-dots";
import { DangerTriangleIcon } from "@solar-icons/react-native/linear/danger-triangle";
import { InboxIcon } from "@solar-icons/react-native/linear/inbox";
import { Redirect, router, useGlobalSearchParams, usePathname, useSegments } from "expo-router";
import { Tabs } from "expo-router/js-tabs";
import React, { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, Keyboard, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { flushOfflineQueueNow } from "../../src/api/client.ts";
import {
  MobileFloatingFab,
  TopSafeAreaConsumedProvider,
} from "../../src/components/native/index.ts";
import { OfflineStatusBar } from "../../src/components/OfflineStatusBar.tsx";
import {
  buildMobileInboxItems,
  computeInboxBadgeCount,
  countWaitingThreads,
  formatTabBadge,
  resolveInboxSpaceId,
} from "../../src/features/inbox/inbox-helpers.ts";
import { triggerSelectionHaptic } from "../../src/lib/haptics.ts";
import { resolveOfflineBannerState, selectActiveSpaces } from "../../src/lib/view-models.ts";
import {
  getActiveLibraryView,
  shouldShowTabsFloatingFab,
  subscribeActiveLibraryView,
} from "../../src/shell/tab-fab-visibility.ts";
import { useAppStore } from "../../src/store/app-store.ts";
import { useMobileTheme } from "../../src/theme/ThemeProvider.tsx";

const TAB_BAR_CONTENT_HEIGHT = 60;
const TAB_ICON_SIZE = 24;

function resolveTabIconColor(color: unknown, fallback: string): string {
  return typeof color === "string" && color.length > 0 ? color : fallback;
}

function ConnectedMobileTabsLayout(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const segments = useSegments();
  const pathname = usePathname();
  const globalParams = useGlobalSearchParams<{ view?: string | string[] }>();
  const activeLibraryView = useSyncExternalStore(
    subscribeActiveLibraryView,
    getActiveLibraryView,
    getActiveLibraryView,
  );
  const [keyboardVisible, setKeyboardVisible] = useState(false);

  useEffect(() => {
    const subs = [
      Keyboard.addListener("keyboardWillShow", () => setKeyboardVisible(true)),
      Keyboard.addListener("keyboardDidShow", () => setKeyboardVisible(true)),
      Keyboard.addListener("keyboardWillHide", () => setKeyboardVisible(false)),
      Keyboard.addListener("keyboardDidHide", () => setKeyboardVisible(false)),
    ];
    return () => {
      for (const sub of subs) {
        sub.remove();
      }
    };
  }, []);

  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const isOnline = useAppStore((s) => s.isOnline);
  const isSyncingQueue = useAppStore((s) => s.isSyncingQueue);
  const pendingMutationCount = useAppStore((s) => s.pendingMutationCount);
  const deadLetterMutationCount = useAppStore((s) => s.deadLetterMutationCount);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const spacesQuery = useInkadeSpaces({ enabled: isConnected });
  const docsQuery = useInkadeDocuments({ limit: 300 }, { enabled: isConnected });
  const threadsQuery = useInkadeThreadBindings({}, { enabled: isConnected });
  const syncState = useSyncEngineState();
  const { conflicts } = useSyncConflicts();

  const activeSpaces = useMemo(
    () => selectActiveSpaces(spacesQuery.data ?? []),
    [spacesQuery.data],
  );
  const inboxSpaceId = useMemo(() => resolveInboxSpaceId(activeSpaces), [activeSpaces]);
  const inboxItems = useMemo(
    () => buildMobileInboxItems(docsQuery.data ?? [], { inboxSpaceId }),
    [docsQuery.data, inboxSpaceId],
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

  const inboxBadge = formatTabBadge(inboxBadgeCount);
  const threadsBadge = formatTabBadge(waitingThreadsCount);

  const offlineBanner = resolveOfflineBannerState({
    isOnline,
    isSyncingQueue,
    pendingMutationCount,
    deadLetterMutationCount: effectiveDeadLetterCount,
  });
  const showConflictOnlyBanner = !offlineBanner && conflictCount > 0;
  const topSafeAreaConsumed = Boolean(offlineBanner || showConflictOnlyBanner);
  const showFloatingFab = shouldShowTabsFloatingFab({
    segments,
    pathname,
    keyboardVisible,
    libraryView: activeLibraryView ?? globalParams.view,
  });

  const bottomInset = Math.max(insets.bottom, 6);
  const totalTabBarHeight = TAB_BAR_CONTENT_HEIGHT + bottomInset;

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.canvas }]}>
      {offlineBanner ? (
        <View
          style={{
            paddingTop: insets.top,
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
              paddingTop: Math.max(insets.top, 8) + 6,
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
            style={[
              styles.conflictBtn,
              { backgroundColor: theme.colors.canvas },
            ]}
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

      <TopSafeAreaConsumedProvider consumed={topSafeAreaConsumed}>
        <View style={styles.tabsHost}>
          <Tabs
            screenListeners={{
              tabPress: () => {
                void triggerSelectionHaptic(hapticsEnabled);
              },
            }}
            screenOptions={{
              headerShown: false,
              sceneStyle: {
                backgroundColor: theme.colors.canvas,
              },
              tabBarActiveTintColor: theme.colors.actionTint,
              tabBarInactiveTintColor: theme.colors.mutedForeground,
              tabBarHideOnKeyboard: true,
              tabBarStyle: {
                height: totalTabBarHeight,
                paddingTop: 6,
                paddingBottom: bottomInset,
                backgroundColor: theme.colors.canvas,
                borderTopColor: theme.colors.hairline,
                borderTopWidth: StyleSheet.hairlineWidth,
                elevation: 0,
                shadowOpacity: 0,
              },
              tabBarLabelStyle: {
                fontSize: 12,
                lineHeight: 15,
                fontWeight: "600",
                marginTop: 2,
              },
              tabBarBadgeStyle: {
                backgroundColor: theme.colors.actionTint,
                color: theme.colors.actionTintOnSolid,
                fontSize: 11,
                fontWeight: "700",
                minWidth: 18,
                height: 18,
                borderRadius: 9,
                lineHeight: 14,
                borderWidth: 2,
                borderColor: theme.colors.canvas,
              },
            }}
          >
            <Tabs.Screen
              name="daily"
              options={{
                title: t("mobile.tabs.daily"),
                tabBarIcon: ({ color, focused }) => {
                  const iconColor = resolveTabIconColor(
                    color,
                    focused ? theme.colors.actionTint : theme.colors.mutedForeground,
                  );
                  return focused ? (
                    <CalendarMinimalisticBoldIcon size={TAB_ICON_SIZE} color={iconColor} />
                  ) : (
                    <CalendarMinimalisticIcon size={TAB_ICON_SIZE} color={iconColor} />
                  );
                },
              }}
            />
            <Tabs.Screen
              name="inbox"
              options={{
                title: t("mobile.tabs.inbox"),
                ...(inboxBadge !== undefined ? { tabBarBadge: inboxBadge } : {}),
                tabBarIcon: ({ color, focused }) => {
                  const iconColor = resolveTabIconColor(
                    color,
                    focused ? theme.colors.actionTint : theme.colors.mutedForeground,
                  );
                  return focused ? (
                    <InboxBoldIcon size={TAB_ICON_SIZE} color={iconColor} />
                  ) : (
                    <InboxIcon size={TAB_ICON_SIZE} color={iconColor} />
                  );
                },
              }}
            />
            <Tabs.Screen
              name="library"
              options={{
                title: t("mobile.tabs.library"),
                tabBarIcon: ({ color, focused }) => {
                  const iconColor = resolveTabIconColor(
                    color,
                    focused ? theme.colors.actionTint : theme.colors.mutedForeground,
                  );
                  return focused ? (
                    <BookBookmarkBoldIcon size={TAB_ICON_SIZE} color={iconColor} />
                  ) : (
                    <BookBookmarkIcon size={TAB_ICON_SIZE} color={iconColor} />
                  );
                },
              }}
            />
            <Tabs.Screen
              name="threads"
              options={{
                title: t("mobile.tabs.threads"),
                ...(threadsBadge !== undefined ? { tabBarBadge: threadsBadge } : {}),
                tabBarIcon: ({ color, focused }) => {
                  const iconColor = resolveTabIconColor(
                    color,
                    focused ? theme.colors.actionTint : theme.colors.mutedForeground,
                  );
                  return focused ? (
                    <ChatRoundDotsBoldIcon size={TAB_ICON_SIZE} color={iconColor} />
                  ) : (
                    <ChatRoundDotsIcon size={TAB_ICON_SIZE} color={iconColor} />
                  );
                },
              }}
            />
          </Tabs>

          {showFloatingFab ? (
            <MobileFloatingFab
              testID="tabs-capture-fab"
              bottomOffset={totalTabBarHeight + 14}
              onPress={() => router.push("/capture")}
              onLongPress={() => router.push("/capture?voice=1")}
            />
          ) : null}
        </View>
      </TopSafeAreaConsumedProvider>
    </View>
  );
}

export default function MobileTabsLayout(): React.ReactElement {
  const { theme } = useMobileTheme();
  const connectionStatus = useAppStore((s) => s.connection.status);

  if (connectionStatus === "unconfigured" || connectionStatus === "error") {
    return <Redirect href="/connect" />;
  }

  if (connectionStatus === "booting" || connectionStatus === "connecting") {
    return (
      <View
        testID="tabs-auth-loading"
        style={[styles.loadingScreen, { backgroundColor: theme.colors.canvas }]}
      >
        <ActivityIndicator size="large" color={theme.colors.actionTint} />
      </View>
    );
  }

  return <ConnectedMobileTabsLayout />;
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  loadingScreen: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  tabsHost: {
    flex: 1,
    position: "relative",
  },
  conflictStrip: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingBottom: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  conflictLeft: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  conflictText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  conflictBtn: {
    minHeight: 30,
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  conflictBtnLabel: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "600",
  },
});
