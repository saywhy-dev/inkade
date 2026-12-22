import "../src/storage/runtime-polyfills.ts";
import {
  InkadeI18nProvider,
  setInkadeLocale,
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
  createMobileSessionProbeClient,
  getMobileLifecycleGeneration,
  handleMobileBootstrapAuthError,
  mobileQueryClient,
  reconcileMobileSessionFenceOnStartup,
  setMobileSyncOnline,
  useOfflineSyncController,
} from "../src/api/client.ts";
import { ToastHost } from "../src/components/ToastHost.tsx";
import { useOfflineVoiceQueueFlush } from "../src/capture/offline-voice-queue.ts";
import { EditorCanvasSessionFenceProvider } from "../src/editor/index.ts";
import { KeyboardHost, MobileSdkSyncProvider } from "../src/providers/index.ts";
import {
  readStoredLocale,
  withBootstrapTimeout,
} from "../src/shell/app-bootstrap-helpers.ts";
import { ActivitySurfaceContext, useActivitySurface } from "../src/shell/activity-recovery.ts";
import { runMobileAppBootstrap } from "../src/shell/bootstrap-logic.ts";
import { loadCredentials } from "../src/storage/credentials.ts";
import {
  createOfflineFallbackWhoami,
  loadCachedWhoami,
} from "../src/store/whoami-cache.ts";
import { useAppStore } from "../src/store/app-store.ts";
import { InkadeMobileThemeProvider, useMobileTheme } from "../src/theme/ThemeProvider.tsx";
import { useMobilePreferencesSync } from "../src/theme/useMobilePreferencesSync.ts";

void SplashScreen.preventAutoHideAsync().catch(() => { /* splash screen may already be hidden */ });

const BOOTSTRAP_SESSION_TIMEOUT_MS = 6_000;

function AppRuntimeBootstrap(): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const { surface, ready, setReady } = useActivitySurface();
  const fallbackErrorRef = useRef(t("common.unknownError"));
  useLayoutEffect(() => {
    fallbackErrorRef.current = t("common.unknownError");
  });

  useOfflineSyncController();
  useMobilePreferencesSync();
  useOfflineVoiceQueueFlush();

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
        await reconcileMobileSessionFenceOnStartup();
        const outcome = await runMobileAppBootstrap({
          loadCredentials,
          loadCachedWhoami: (creds) =>
            loadCachedWhoami({ baseUrl: creds.baseUrl, authMode: creds.authMode }),
          queryClient: mobileQueryClient,
          fetchSessionBoot: async (creds) => {
            const net = await Network.getNetworkStateAsync().catch(() => null);
            if (net && net.isConnected === false) {
              throw new TypeError("Device is offline");
            }
            return withBootstrapTimeout(
              createMobileSessionProbeClient(
                creds.baseUrl,
                creds.authMode,
                creds.token,
                undefined,
                BOOTSTRAP_SESSION_TIMEOUT_MS,
              ).bootstrap.sessionBoot(),
              BOOTSTRAP_SESSION_TIMEOUT_MS,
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
            const store = useAppStore.getState();
            store.setConnectionReady({ baseUrl: creds.baseUrl, authMode: creds.authMode, token: creds.token, whoami });
            store.setIsOnline(true);
            setMobileSyncOnline(true);
          },
          onAuthError: async (message, details) => {
            await handleMobileBootstrapAuthError(message, details);
          },
          getLifecycleGeneration: getMobileLifecycleGeneration,
          onOfflineFallback: (cachedWhoami, creds) => {
            const offlineWhoami =
              cachedWhoami ??
              createOfflineFallbackWhoami(creds.authMode, useAppStore.getState().activeWorkspaceId);
            useAppStore.getState().setConnectionOfflineReady({
              baseUrl: creds.baseUrl,
              authMode: creds.authMode,
              token: creds.token,
              whoami: offlineWhoami,
            });
          },
          fallbackErrorMessage: fallbackErrorRef.current,
          isActive: () => active && (!surface || surface.active),
        });
        if (active && surface?.active) await surface.initialize(outcome.kind === "connected");
      } finally {
        if (active && (!surface || surface.active)) {
          setReady(true);
          void SplashScreen.hideAsync().catch(() => { /* splash screen may already be dismissed */ });
        }
      }
    };

    void bootstrap();
    return () => {
      active = false;
    };
  }, [setReady, surface]);

  if (!ready) return null;
  return (
    <ActivitySurfaceContext.Provider value={surface}>
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: theme.colors.canvas },
          animation: "default",
        }}
      >
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="(tabs)" options={{ headerShown: false, animation: "fade" }} />
        <Stack.Screen name="doc/[docId]" options={{ headerShown: false }} />
        <Stack.Screen name="capture" options={{ presentation: "modal", headerShown: false }} />
        <Stack.Screen name="search" options={{ presentation: "modal", headerShown: false }} />
        <Stack.Screen name="trash" options={{ headerShown: false }} />
        <Stack.Screen name="tasks" options={{ headerShown: false }} />
        <Stack.Screen name="task/[taskId]" options={{ headerShown: false }} />
        <Stack.Screen name="space/[spaceId]" options={{ headerShown: false }} />
        <Stack.Screen name="project/[projectId]" options={{ headerShown: false }} />
        <Stack.Screen name="+not-found" options={{ headerShown: false }} />
        <Stack.Screen name="settings" options={{ headerShown: false }} />
        <Stack.Screen name="settings/appearance" options={{ headerShown: false }} />
        <Stack.Screen name="settings/reading" options={{ headerShown: false }} />
        <Stack.Screen name="settings/workspace" options={{ headerShown: false }} />
        <Stack.Screen name="settings/create-workspace" options={{ headerShown: false }} />
        <Stack.Screen name="settings/sync" options={{ headerShown: false }} />
        <Stack.Screen name="settings/conflicts" options={{ headerShown: false }} />
        <Stack.Screen name="connect" options={{ headerShown: false }} />
      </Stack>
      <ToastHost />
    </ActivitySurfaceContext.Provider>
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
                  <EditorCanvasSessionFenceProvider>
                    <AppRuntimeBootstrap />
                  </EditorCanvasSessionFenceProvider>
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
