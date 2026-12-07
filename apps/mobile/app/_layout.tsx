import "../src/storage/runtime-polyfills.ts";
import {
  InkadeI18nProvider,
  setInkadeLocale,
  type InkadeLocale,
  useInkadeTranslation,
} from "@inkade/i18n";
import { QueryClientProvider } from "@tanstack/react-query";
import * as Network from "expo-network";
import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import React, { useEffect, useLayoutEffect, useRef } from "react";
import {
  hasBundledWebDist,
  resolveOfflineShellOrigin,
} from "../modules/inkade-offline-shell/index.ts";
import { Platform, StyleSheet } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import {
  createConfiguredInkadeClient,
  mobileQueryClient,
  purgeMobileLocalSessionData,
  useOfflineSyncController,
} from "../src/api/client.ts";
import { ToastHost } from "../src/components/ToastHost.tsx";
import { EditorCanvasPreloadProvider } from "../src/editor/index.ts";
import { KeyboardHost, MobileSdkSyncProvider } from "../src/providers/index.ts";
import { runMobileAppBootstrap } from "../src/shell/bootstrap-logic.ts";
import { loadCredentials } from "../src/storage/credentials.ts";
import { MOBILE_KV_KEYS } from "../src/storage/keys.ts";
import { readKvString } from "../src/storage/kv.ts";
import {
  createOfflineFallbackWhoami,
  loadCachedWhoami,
} from "../src/store/whoami-cache.ts";
import { useAppStore } from "../src/store/app-store.ts";
import { InkadeMobileThemeProvider, useMobileTheme } from "../src/theme/ThemeProvider.tsx";
import { useMobilePreferencesSync } from "../src/theme/useMobilePreferencesSync.ts";

void SplashScreen.preventAutoHideAsync().catch(() => { /* splash screen may already be hidden */ });

const BOOTSTRAP_WHOAMI_TIMEOUT_MS = 4_000;

function withBootstrapTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error("Bootstrap whoami request timed out");
      err.name = "TimeoutError";
      reject(err);
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

function readStoredLocale(): InkadeLocale | undefined {
  const raw = readKvString(MOBILE_KV_KEYS.locale);
  if (raw === "zh-CN" || raw === "en-US") return raw;
  return undefined;
}

function AppRuntimeBootstrap(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const fallbackErrorRef = useRef(t("common.unknownError"));
  useLayoutEffect(() => {
    fallbackErrorRef.current = t("common.unknownError");
  });

  useOfflineSyncController();
  useMobilePreferencesSync();

  useEffect(() => {
    const savedLocale = readStoredLocale();
    if (savedLocale) {
      setInkadeLocale(savedLocale);
    }
    void hasBundledWebDist()
      .then((available) => {
        useAppStore
          .getState()
          .setBundledShellOrigin(available ? resolveOfflineShellOrigin(Platform.OS) : null);
      })
      .catch(() => {
        // Native module check is best-effort; fall back cleanly to remote server shell.
        useAppStore.getState().setBundledShellOrigin(null);
      });
  }, []);

  useEffect(() => {
    let active = true;
    const bootstrap = async () => {
      try {
        await runMobileAppBootstrap({
          loadCredentials,
          loadCachedWhoami: (creds) =>
            loadCachedWhoami({ baseUrl: creds.baseUrl, authMode: creds.authMode }),
          fetchWhoami: async (creds) => {
            const net = await Network.getNetworkStateAsync().catch(() => null);
            if (net && net.isConnected === false) {
              throw new TypeError("Device is offline");
            }
            return withBootstrapTimeout(
              createConfiguredInkadeClient(creds.baseUrl, creds.authMode, creds.token).auth.whoami(),
              BOOTSTRAP_WHOAMI_TIMEOUT_MS,
            );
          },
          onUnconfigured: () => {
            useAppStore.getState().setConnectionUnconfigured();
          },
          onConnecting: (creds) => {
            useAppStore
              .getState()
              .setConnectionConnecting(creds.baseUrl, creds.authMode, creds.token);
          },
          onConnected: (creds, whoami) => {
            useAppStore.getState().setConnectionReady({
              baseUrl: creds.baseUrl,
              authMode: creds.authMode,
              token: creds.token,
              whoami,
            });
          },
          onAuthError: (message) => {
            void purgeMobileLocalSessionData();
            useAppStore.getState().setConnectionError(message);
          },
          onOfflineFallback: (cachedWhoami, creds) => {
            const offlineWhoami = cachedWhoami ?? createOfflineFallbackWhoami(creds.authMode);
            useAppStore.getState().setConnectionOfflineReady({
              baseUrl: creds.baseUrl,
              authMode: creds.authMode,
              token: creds.token,
              whoami: offlineWhoami,
            });
          },
          fallbackErrorMessage: fallbackErrorRef.current,
          isActive: () => active,
        });
      } finally {
        void SplashScreen.hideAsync().catch(() => { /* splash screen may already be dismissed */ });
      }
    };

    void bootstrap();
    return () => {
      active = false;
    };
  }, []);

  return (
    <>
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: theme.colors.ground },
          animation: "default",
        }}
      >
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="(tabs)" options={{ headerShown: false, animation: "fade" }} />
        <Stack.Screen name="doc/[docId]" options={{ headerShown: false }} />
        <Stack.Screen name="capture" options={{ presentation: "modal", headerShown: false }} />
        <Stack.Screen name="search" options={{ presentation: "modal", headerShown: false }} />
        <Stack.Screen name="tasks" options={{ headerShown: false }} />
        <Stack.Screen name="settings" options={{ headerShown: false }} />
        <Stack.Screen name="shell" options={{ headerShown: false }} />
        <Stack.Screen name="connect" options={{ headerShown: false }} />
      </Stack>
      <ToastHost />
    </>
  );
}

export default function RootLayout(): React.ReactElement {
  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <KeyboardHost>
          <InkadeI18nProvider>
            <InkadeMobileThemeProvider>
              <QueryClientProvider client={mobileQueryClient}>
                <MobileSdkSyncProvider>
                  <EditorCanvasPreloadProvider>
                    <AppRuntimeBootstrap />
                  </EditorCanvasPreloadProvider>
                </MobileSdkSyncProvider>
              </QueryClientProvider>
            </InkadeMobileThemeProvider>
          </InkadeI18nProvider>
        </KeyboardHost>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
});
