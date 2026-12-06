import { useInkadeTranslation } from "@inkade/i18n";
import { router } from "expo-router";
import { StatusBar } from "expo-status-bar";
import React from "react";
import { ActivityIndicator, Linking, Platform, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import { flushOfflineQueueNow } from "../src/api/client.ts";
import { OfflineStatusBar } from "../src/components/OfflineStatusBar.tsx";
import { WebUnavailableOverlay } from "../src/components/WebUnavailableOverlay.tsx";
import { useWebShellController } from "../src/shell/useWebShellController.ts";
import { classifyWebViewNavigation } from "../src/shell/web-shell-bridge.ts";
import { useMobileTheme } from "../src/theme/ThemeProvider.tsx";

export default function WebWorkspaceScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();

  const {
    connected,
    targetUrl,
    isBundledOffline,
    bundledOrigin,
    bootstrapScript,
    effectiveIsDark,
    effectiveBg,
    reloadNonce,
    keyboardVisible,
    retrying,
    fallbackView,
    webViewRef,
    setCanGoBack,
    setLoadError,
    webReady,
    handleWebMessage,
    handleRetryLoad,
  } = useWebShellController();

  if (!connected || !targetUrl) {
    return <View style={[styles.container, { backgroundColor: effectiveBg }]} />;
  }

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: effectiveBg,
          paddingTop: insets.top,
          paddingBottom: keyboardVisible && Platform.OS === "android" ? 0 : insets.bottom,
        },
      ]}
    >
      <StatusBar style={effectiveIsDark ? "light" : "dark"} />
      <OfflineStatusBar
        onManageDeadLetter={() => router.push("/shell")}
        onSyncNow={() => void flushOfflineQueueNow(false)}
      />

      <View style={styles.webWrap}>
        <WebView<object>
          key={`${bundledOrigin ?? connected.baseUrl}:${reloadNonce}`}
          ref={webViewRef}
          source={{
            uri: targetUrl,
            ...(!isBundledOffline && connected.authMode === "token" && connected.token
              ? { headers: { Authorization: `Bearer ${connected.token}` } }
              : {}),
          }}
          originWhitelist={["*"]}
          style={[styles.webview, { backgroundColor: effectiveBg }]}
          injectedJavaScriptBeforeContentLoaded={bootstrapScript}
          injectedJavaScriptBeforeContentLoadedForMainFrameOnly
          javaScriptEnabled
          domStorageEnabled
          sharedCookiesEnabled
          thirdPartyCookiesEnabled
          allowsBackForwardNavigationGestures
          allowsInlineMediaPlayback
          pullToRefreshEnabled
          setSupportMultipleWindows={false}
          startInLoadingState
          onNavigationStateChange={(navState) => setCanGoBack(navState.canGoBack)}
          onShouldStartLoadWithRequest={(req) => {
            const policy = classifyWebViewNavigation(req.url, connected.baseUrl, {
              bundledOrigin,
            });
            if (policy === "allow_in_webview") return true;
            if (policy === "open_external") {
              void Linking.openURL(req.url).catch(() => { /* unsupported external URL scheme */ });
            }
            return false;
          }}
          onMessage={(evt) => {
            void handleWebMessage(evt);
          }}
          onError={(evt) =>
            setLoadError({
              message: evt.nativeEvent.description || t("mobile.offline.bannerOffline"),
            })
          }
          onHttpError={(evt) => {
            if (!webReady && evt.nativeEvent.statusCode >= 400) {
              setLoadError({
                code: evt.nativeEvent.statusCode,
                message: evt.nativeEvent.description || String(evt.nativeEvent.statusCode),
              });
            }
          }}
          renderLoading={() => (
            <View style={[styles.loadingOverlay, { backgroundColor: effectiveBg }]}>
              <ActivityIndicator size="large" color={theme.colors.primary} />
              <Text style={[styles.loadingText, { color: theme.colors.mutedForeground }]}>
                {t("mobile.shell.webLoading")}
              </Text>
            </View>
          )}
        />

        {fallbackView.showFallbackOverlay ? (
          <WebUnavailableOverlay
            baseUrl={connected.baseUrl}
            errorReason={fallbackView.errorReason}
            retrying={retrying}
            onOpenQuickCapture={() =>
              router.push({ pathname: "/capture", params: { target: "daily" } })
            }
            onRetryLoad={() => void handleRetryLoad()}
            onOpenShellControls={() => router.push("/shell")}
          />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  webWrap: { flex: 1, position: "relative" },
  webview: { flex: 1 },
  loadingOverlay: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
  },
  loadingText: { fontSize: 13.5 },
});
