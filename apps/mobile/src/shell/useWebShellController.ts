import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { router } from "expo-router";
import * as SystemUI from "expo-system-ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BackHandler, Keyboard, Linking, Platform } from "react-native";
import type { WebView, WebViewMessageEvent } from "react-native-webview";
import {
  createConfiguredInkadeClient,
  flushOfflineQueueNow,
  mobileQueryClient,
} from "../api/client.ts";
import { triggerImpactHaptic, triggerOutcomeHaptic, triggerSelectionHaptic } from "../lib/haptics.ts";
import { resolveWebFallbackViewState, type WebLoadError } from "../lib/view-models.ts";
import { clearCredentials } from "../storage/credentials.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import { handleMobileWebShellMessage } from "./bootstrap-logic.ts";
import { buildWebShellBootstrapScript, resolveShellRouteUrl } from "./web-shell-bridge.ts";

export type WebViewInstance = WebView<object>;

export function useWebShellController() {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const { theme, setSurfacePreference, setAccentPreset } = useMobileTheme();

  const connection = useAppStore((s) => s.connection);
  const isOnline = useAppStore((s) => s.isOnline);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const webSurfaceBg = useAppStore((s) => s.webSurfaceBg);
  const webSurfaceIsDark = useAppStore((s) => s.webSurfaceIsDark);
  const pendingWebPath = useAppStore((s) => s.pendingWebPath);
  const consumePendingWebPath = useAppStore((s) => s.consumePendingWebPath);
  const webRefreshNonce = useAppStore((s) => s.webRefreshNonce);
  const setWebSurfaceTheme = useAppStore((s) => s.setWebSurfaceTheme);

  const webViewRef = useRef<WebViewInstance | null>(null);
  const lastRefreshRef = useRef(webRefreshNonce);
  const canGoBackRef = useRef(false);

  const [shellUi, setShellUi] = useState<{
    readonly initialPath: string;
    readonly reloadNonce: number;
    readonly keyboardVisible: boolean;
  }>(() => ({
    initialPath: pendingWebPath ?? "/daily",
    reloadNonce: 0,
    keyboardVisible: false,
  }));

  const [loadState, setLoadState] = useState<{
    readonly webReady: boolean;
    readonly webError: WebLoadError | null;
    readonly retrying: boolean;
  }>({
    webReady: false,
    webError: null,
    retrying: false,
  });

  const effectiveIsDark = webSurfaceIsDark ?? theme.isDark;
  const effectiveBg = webSurfaceBg ?? theme.colors.background;

  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(effectiveBg).catch(() => { /* native root background sync is best-effort */ });
  }, [effectiveBg]);

  useEffect(() => {
    const showSub = Keyboard.addListener("keyboardDidShow", () =>
      setShellUi((prev) => ({ ...prev, keyboardVisible: true })),
    );
    const hideSub = Keyboard.addListener("keyboardDidHide", () =>
      setShellUi((prev) => ({ ...prev, keyboardVisible: false })),
    );
    const backSub =
      Platform.OS === "android"
        ? BackHandler.addEventListener("hardwareBackPress", () => {
            if (canGoBackRef.current && webViewRef.current) {
              webViewRef.current.goBack();
              return true;
            }
            return false;
          })
        : null;
    return () => {
      showSub.remove();
      hideSub.remove();
      backSub?.remove();
    };
  }, []);

  useEffect(() => {
    if (connection.status !== "booting" && connection.status !== "connected") {
      router.replace("/connect");
    }
  }, [connection.status]);

  useEffect(() => {
    if (!pendingWebPath) return;
    if (loadState.webReady && webViewRef.current) {
      const payload = JSON.stringify({ path: pendingWebPath });
      webViewRef.current.injectJavaScript(
        `window.dispatchEvent(new CustomEvent("inkade:mobile-shell-navigate", { detail: ${payload} })); true;`,
      );
    } else {
      setShellUi((prev) => ({ ...prev, initialPath: pendingWebPath }));
    }
    consumePendingWebPath();
  }, [pendingWebPath, loadState.webReady, consumePendingWebPath]);

  useEffect(() => {
    if (webRefreshNonce === lastRefreshRef.current) return;
    lastRefreshRef.current = webRefreshNonce;
    if (loadState.webReady && webViewRef.current) {
      webViewRef.current.injectJavaScript(
        `window.dispatchEvent(new CustomEvent("inkade:mobile-shell-refresh")); true;`,
      );
    }
  }, [webRefreshNonce, loadState.webReady]);

  const connected = connection.status === "connected" ? connection : null;
  const connectedAuthMode = connected?.authMode;
  const connectedToken = connected?.token;
  const connectedBaseUrl = connected?.baseUrl;

  const bootstrapScript = useMemo(() => {
    if (!connectedAuthMode) return "";
    return buildWebShellBootstrapScript({
      authMode: connectedAuthMode,
      token: connectedToken,
      platform: Platform.OS,
      locale,
    });
  }, [connectedAuthMode, connectedToken, locale]);

  const targetUrl = useMemo(
    () => (connectedBaseUrl ? resolveShellRouteUrl(connectedBaseUrl, shellUi.initialPath) : null),
    [connectedBaseUrl, shellUi.initialPath],
  );

  const handleWebMessage = useCallback(
    async (event: WebViewMessageEvent): Promise<void> => {
      try {
        await handleMobileWebShellMessage(event.nativeEvent.data, {
          onReady: () => {
            setLoadState((prev) => ({ ...prev, webReady: true, webError: null }));
            useAppStore.getState().setIsOnline(true);
          },
          onServerUnreachable: (message) => {
            setLoadState((prev) => ({ ...prev, webReady: false, webError: { message } }));
            useAppStore.getState().setIsOnline(false);
          },
          onThemeSync: (payload) => {
            setWebSurfaceTheme(payload.isDark, payload.backgroundColor);
            if (payload.surface) setSurfacePreference(payload.surface);
            if (payload.accent) setAccentPreset(payload.accent);
          },
          onOpenNativeCapture: (params) => {
            void triggerImpactHaptic(hapticsEnabled, "light");
            router.push({
              pathname: "/capture",
              params: {
                ...(params.target ? { target: params.target } : {}),
                ...(params.text ? { text: params.text } : {}),
                ...(params.url ? { url: params.url } : {}),
                ...(params.title ? { title: params.title } : {}),
              },
            });
          },
          onOpenShellSettings: () => {
            void triggerSelectionHaptic(hapticsEnabled);
            router.push("/shell");
          },
          clearCredentials,
          onSignOutComplete: () => {
            mobileQueryClient.clear();
            useAppStore.getState().clearConnection();
            router.replace("/connect");
          },
          openExternalUrl: async (url) => {
            await Linking.openURL(url);
          },
          onHaptic: (style) => {
            if (style === "selection") {
              void triggerSelectionHaptic(hapticsEnabled);
            } else if (style === "light") {
              void triggerImpactHaptic(hapticsEnabled, "light");
            } else {
              void triggerOutcomeHaptic(hapticsEnabled, style);
            }
          },
          offlineFallbackMessage: t("mobile.offline.bannerOffline"),
        });
      } catch {
        // Ignore unexpected bridge dispatch errors from untrusted WebView messages.
      }
    },
    [hapticsEnabled, setAccentPreset, setSurfacePreference, setWebSurfaceTheme, t],
  );

  const handleRetryLoad = useCallback(async (): Promise<void> => {
    if (loadState.retrying || !connected) return;
    setLoadState({ webReady: false, webError: null, retrying: true });
    try {
      const client = createConfiguredInkadeClient(
        connected.baseUrl,
        connected.authMode,
        connected.token,
      );
      const whoami = await client.auth.whoami();
      useAppStore.getState().setConnectionReady({
        baseUrl: connected.baseUrl,
        authMode: connected.authMode,
        ...(connected.token ? { token: connected.token } : {}),
        whoami,
      });
      void flushOfflineQueueNow(true);
      setShellUi((prev) => ({ ...prev, reloadNonce: prev.reloadNonce + 1 }));
      setLoadState((prev) => ({ ...prev, retrying: false }));
    } catch (error) {
      useAppStore.getState().setIsOnline(false);
      setLoadState({
        webReady: false,
        retrying: false,
        webError: {
          message: error instanceof Error ? error.message : t("mobile.offline.bannerOffline"),
        },
      });
    }
  }, [connected, loadState.retrying, t]);

  const fallbackView = resolveWebFallbackViewState(
    loadState.webError,
    isOnline,
    loadState.webReady,
    t("mobile.offline.bannerOffline"),
  );

  return {
    connected,
    targetUrl,
    bootstrapScript,
    effectiveIsDark,
    effectiveBg,
    reloadNonce: shellUi.reloadNonce,
    keyboardVisible: shellUi.keyboardVisible,
    retrying: loadState.retrying,
    fallbackView,
    webViewRef,
    setCanGoBack: (next: boolean) => {
      canGoBackRef.current = next;
    },
    setLoadError: (error: WebLoadError) =>
      setLoadState((prev) => ({ ...prev, webReady: false, webError: error })),
    webReady: loadState.webReady,
    handleWebMessage,
    handleRetryLoad,
  };
}
