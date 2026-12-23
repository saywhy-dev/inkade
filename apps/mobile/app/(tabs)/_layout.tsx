import { PRIMARY_NAV_ITEM_IDS } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Redirect, useRouter, useGlobalSearchParams, usePathname, useSegments } from "expo-router";
import { Tabs } from "expo-router/js-tabs";
import React, { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, Keyboard, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  NativeGlassCanvasHost,
  TopSafeAreaConsumedProvider,
} from "../../src/components/native/index.ts";
import { emitDailyQuickAppendOpen } from "../../src/features/daily/daily-quick-append-signal.ts";
import {
  TabsStatusBanners,
  useTabsStatusModel,
} from "../../src/features/inbox/TabsStatusBanners.tsx";
import { useMobileWidgetSnapshotSync } from "../../src/features/tasks/useTasksWidgetIntegration.ts";
import {
  FloatingCapsuleTabBar,
  resolveActiveMobileTab,
  type MobileTabKey,
} from "../../src/shell/FloatingCapsuleTabBar.tsx";
import {
  getActiveLibraryView,
  shouldShowTabsFloatingFab,
  subscribeActiveLibraryView,
} from "../../src/shell/tab-fab-visibility.ts";
import { resolveMobileGateRedirect } from "../../src/shell/mobile-session-mode.ts";
import { MOBILE_TAB_ROUTES } from "../../src/navigation/mobile-navigation.ts";
import { useAppStore } from "../../src/store/app-store.ts";
import { useMobileTheme } from "../../src/theme/ThemeProvider.tsx";

function ConnectedMobileTabsLayout(): React.ReactElement {
  const router = useRouter();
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
      for (const sub of subs) sub.remove();
    };
  }, []);

  const status = useTabsStatusModel();
  useMobileWidgetSnapshotSync();
  const activeTab = resolveActiveMobileTab(segments, pathname);
  const showFloatingFab = shouldShowTabsFloatingFab({
    segments,
    pathname,
    keyboardVisible,
    libraryView: activeLibraryView ?? globalParams.view,
  });

  const handleSelectTab = useCallback(
    (tab: MobileTabKey) => {
      if (tab === activeTab) return;
      router.navigate(MOBILE_TAB_ROUTES[tab]);
    },
    [router, activeTab],
  );

  const handlePressCapture = useCallback(() => {
    if (activeTab === PRIMARY_NAV_ITEM_IDS.byKey.Daily) {
      emitDailyQuickAppendOpen();
      return;
    }
    router.push("/capture");
  }, [router, activeTab]);

  const handleLongPressCapture = useCallback(() => {
    router.push("/capture?target=daily");
  }, [router]);

  const dockOverlay = (
    <FloatingCapsuleTabBar
      activeTab={activeTab}
      visible={!keyboardVisible}
      showCaptureButton={showFloatingFab}
      inboxBadge={status.inboxBadge}
      onSelectTab={handleSelectTab}
      onPressCapture={handlePressCapture}
      onLongPressCapture={handleLongPressCapture}
    />
  );

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.canvas }]}>
      <TabsStatusBanners
        topInset={insets.top}
        offlineBanner={status.offlineBanner}
        protocolMismatchBlocked={status.protocolMismatchBlocked}
        showConflictOnlyBanner={status.showConflictOnlyBanner}
        conflictCount={status.conflictCount}
        threadAttention={status.threadAttention}
      />
      <TopSafeAreaConsumedProvider consumed={status.topSafeAreaConsumed}>
        <NativeGlassCanvasHost style={styles.tabsHost} overlay={dockOverlay}>
          <Tabs
            tabBar={() => null}
            screenOptions={{
              headerShown: false,
              sceneStyle: { backgroundColor: theme.colors.canvas },
            }}
          >
            <Tabs.Screen name="daily" options={{ title: t("mobile.tabs.daily") }} />
            <Tabs.Screen name="tasks" options={{ title: t("mobile.tabs.tasks") }} />
            <Tabs.Screen name="inbox" options={{ title: t("mobile.tabs.inbox") }} />
            <Tabs.Screen name="library" options={{ title: t("mobile.tabs.library") }} />
          </Tabs>
        </NativeGlassCanvasHost>
      </TopSafeAreaConsumedProvider>
    </View>
  );
}

export default function MobileTabsLayout(): React.ReactElement {
  const { theme } = useMobileTheme();
  const connectionStatus = useAppStore((s) => s.connection.status);
  const sessionMode = useAppStore((s) => s.sessionMode);
  const sessionExpired = useAppStore((s) => s.sessionExpired);

  const redirect = resolveMobileGateRedirect({
    connectionStatus,
    sessionMode,
    sessionExpired,
  });
  if (redirect) {
    return <Redirect href={redirect} />;
  }
  if (
    sessionMode !== "local_only" &&
    sessionMode !== "protocol_blocked" &&
    (connectionStatus === "booting" || connectionStatus === "connecting")
  ) {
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
  container: { flex: 1 },
  loadingScreen: { flex: 1, alignItems: "center", justifyContent: "center" },
  tabsHost: { flex: 1, position: "relative" },
});
