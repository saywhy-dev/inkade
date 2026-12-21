import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n";
import { isInkadeApiError } from "@inkade/sdk";
import {
  DEFAULT_QUERY_GC_TIME_MS,
  InkadeSdkProvider,
  installBoundedDocumentDetailCache,
} from "@inkade/sdk/react";
import { createInkadeSkin, InkadeSkinBoundary, ToastProvider } from "@inkade/ui";
import { IconPackProvider } from "@inkade/ui/icons/packs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { detectPlatform, HotkeysProvider } from "@tanstack/react-hotkeys";
import { RouterProvider } from "@tanstack/react-router";
import type React from "react";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { AppErrorBoundary } from "./components/AppErrorBoundary.tsx";
import { getInkadeClient, subscribeInkadeClient } from "./lib/api.ts";
import { resolveCurrentEmbedConfig } from "./lib/embed-config.ts";
import { sessionConnectivityStore } from "./lib/session-connectivity-store.ts";
import { formatSyncLifecycleError } from "./lib/sync-runtime/web-session-fence.ts";
import { reconcileWebPersistedFenceOnBoot } from "./lib/sync-runtime/web-session-lifecycle.ts";
import {
  useCustomHotkeysPreference,
  useIconPackPreference,
  useUiSkinId,
} from "./features/shell/preferences-store.ts";
import { APP_HOTKEYS } from "./features/shell/app-hotkeys.ts";
import { router } from "./router.tsx";
import { createWebRouterContext } from "./router/router-context.ts";

initInkadeI18n();

const DEFAULT_HOTKEYS_OPTIONS = { platform: detectPlatform() } as const;

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      gcTime: DEFAULT_QUERY_GC_TIME_MS,
      refetchOnWindowFocus: false,
      networkMode: "always",
      retry: (failureCount, error) => {
        if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
        if (isInkadeApiError(error) && error.status >= 400 && error.status < 500) return false;
        return failureCount < 1;
      },
      retryDelay: 350,
    },
    mutations: {
      networkMode: "always",
    },
  },
});

installBoundedDocumentDetailCache(queryClient);

export function App(): React.ReactElement {
  const { effectiveUiSkinId } = useUiSkinId();
  const { effectiveIconPackId } = useIconPackPreference();
  const [customHotkeys, setCustomHotkeys] = useCustomHotkeysPreference();
  const inkadeSkin = useMemo(() => createInkadeSkin({ id: effectiveUiSkinId }), [effectiveUiSkinId]);
  const routerContext = useMemo(() => createWebRouterContext(queryClient), []);

  const inkadeClient = useSyncExternalStore(
    subscribeInkadeClient,
    getInkadeClient,
    getInkadeClient,
  );

  useEffect(() => {
    if (!resolveCurrentEmbedConfig().embed) {
      void reconcileWebPersistedFenceOnBoot().catch((error: unknown) => {
        sessionConnectivityStore.setSyncPurgeError(formatSyncLifecycleError(error));
      });
    }
    return subscribeInkadeClient(() => {
      queryClient.clear();
      queryClient.getMutationCache().clear();
    });
  }, []);

  return (
    <InkadeI18nProvider>
      <IconPackProvider packId={effectiveIconPackId}>
        <InkadeSkinBoundary skin={inkadeSkin}>
          <AppErrorBoundary>
            <QueryClientProvider client={queryClient}>
              <InkadeSdkProvider client={inkadeClient} queryClient={queryClient}>
                <ToastProvider>
                  <HotkeysProvider
                    appHotkeys={APP_HOTKEYS}
                    customHotkeys={customHotkeys}
                    defaultOptions={DEFAULT_HOTKEYS_OPTIONS}
                    onCustomHotkeysChange={setCustomHotkeys}
                  >
                    <RouterProvider context={routerContext} router={router} />
                  </HotkeysProvider>
                </ToastProvider>
              </InkadeSdkProvider>
            </QueryClientProvider>
          </AppErrorBoundary>
        </InkadeSkinBoundary>
      </IconPackProvider>
    </InkadeI18nProvider>
  );
}
