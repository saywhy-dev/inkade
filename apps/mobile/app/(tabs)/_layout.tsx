import { useInkadeTranslation } from "@inkade/i18n";
import { Redirect, router, useGlobalSearchParams, usePathname, useSegments } from "expo-router";
import { Tabs } from "expo-router/js-tabs";
import React, { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, Keyboard, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  NativeGlassCanvasHost,
  TopSafeAreaConsumedProvider,
} from "../../src/components/native/index.ts";
import {
  TabsStatusBanners,
  useTabsStatusModel,
} from "../../src/features/inbox/TabsStatusBanners.tsx";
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
import { useAppStore } from "../../src/store/app-store.ts";
import { useMobileTheme } from "../../src/theme/ThemeProvider.tsx";

const TAB_ROUTES: Readonly<
  Record<MobileTabKey, "/(tabs)/daily" | "/(tabs)/inbox" | "/(tabs)/library" | "/(tabs)/threads">
> = {
  daily: "/(tabs)/daily",
  inbox: "/(tabs)/inbox",
  library: "/(tabs)/library",
  threads: "/(tabs)/threads",
};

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
      for (const sub of subs) sub.remove();
    };
  }, []);

  const status = useTabsStatusModel();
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
      router.navigate(TAB_ROUTES[tab]);
    },
    [activeTab],
  );

  const dockOverlay = (
    <FloatingCapsuleTabBar
      activeTab={activeTab}
      visible={!keyboardVisible}
      showCaptureButton={showFloatingFab}
      inboxBadge={status.inboxBadge}
      threadsBadge={status.threadsBadge}
      onSelectTab={handleSelectTab}
      onPressCapture={() => router.push("/capture")}
      onLongPressCapture={() => router.push("/capture?voice=1")}
    />
  );

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.canvas }]}>
      <TabsStatusBanners
        topInset={insets.top}
        offlineBanner={status.offlineBanner}
        showConflictOnlyBanner={status.showConflictOnlyBanner}
        conflictCount={status.conflictCount}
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
            <Tabs.Screen name="inbox" options={{ title: t("mobile.tabs.inbox") }} />
            <Tabs.Screen name="library" options={{ title: t("mobile.tabs.library") }} />
            <Tabs.Screen name="threads" options={{ title: t("mobile.tabs.threads") }} />
          </Tabs>
        </NativeGlassCanvasHost>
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
  container: { flex: 1 },
  loadingScreen: { flex: 1, alignItems: "center", justifyContent: "center" },
  tabsHost: { flex: 1, position: "relative" },
});
