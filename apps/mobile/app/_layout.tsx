import "../src/storage/runtime-polyfills.ts";
import {
  InkadeI18nProvider,
  setInkadeLocale,
  type InkadeLocale,
  useInkadeTranslation,
} from "@inkade/i18n";
import { QueryClientProvider } from "@tanstack/react-query";
import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import React, { useEffect } from "react";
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
  useOfflineSyncController,
} from "../src/api/client.ts";
import { ToastHost } from "../src/components/ToastHost.tsx";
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

void SplashScreen.preventAutoHideAsync().catch(() => { /* splash screen may already be hidden */ });

function readStoredLocale(): InkadeLocale | undefined {
  const raw = readKvString(MOBILE_KV_KEYS.locale);
  if (raw === "zh-CN" || raw === "en-US") return raw;
  return undefined;
}

function AppRuntimeBootstrap(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  useOfflineSyncController();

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
          loadCachedWhoami,
          fetchWhoami: (creds) =>
            createConfiguredInkadeClient(creds.baseUrl, creds.authMode, creds.token).auth.whoami(),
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
          fallbackErrorMessage: t("common.unknownError"),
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
  }, [t]);

  return (
    <>
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: theme.colors.ground },
          animation: "default",
        }}
      >
        <Stack.Screen name="index" />
        <Stack.Screen name="connect" />
        <Stack.Screen name="web" />
        <Stack.Screen name="capture" options={{ presentation: "modal" }} />
        <Stack.Screen name="shell" options={{ presentation: "modal" }} />
      </Stack>
      <ToastHost />
    </>
  );
}

export default function RootLayout(): React.ReactElement {
  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <InkadeI18nProvider>
          <InkadeMobileThemeProvider>
            <QueryClientProvider client={mobileQueryClient}>
              <AppRuntimeBootstrap />
            </QueryClientProvider>
          </InkadeMobileThemeProvider>
        </InkadeI18nProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
});
