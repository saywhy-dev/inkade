import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { createInkadeSkin, InkadeSkinBoundary, ToastProvider } from "@inkade/ui";
import { IconPackProvider } from "@inkade/ui/icons/packs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import type React from "react";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { navigateWorkspacePath } from "./components/shell/route-meta-resolver.ts";
import { getInkadeClient, subscribeInkadeClient } from "./lib/api.ts";
import { installMobileShellBridge } from "./lib/mobile-shell.ts";
import { useIconPackPreference, useUiSkinId } from "./features/shell/preferences-store.ts";
import { WebSyncProvider } from "./features/sync/index.ts";
import { router } from "./router.tsx";

initInkadeI18n();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: false,
      networkMode: "always",
    },
    mutations: {
      networkMode: "always",
    },
  },
});

export function App(): React.ReactElement {
  const { effectiveUiSkinId } = useUiSkinId();
  const { effectiveIconPackId } = useIconPackPreference();
  const inkadeSkin = useMemo(() => createInkadeSkin({ id: effectiveUiSkinId }), [effectiveUiSkinId]);

  const inkadeClient = useSyncExternalStore(
    subscribeInkadeClient,
    getInkadeClient,
    getInkadeClient,
  );

  useEffect(() => {
    return subscribeInkadeClient(() => {
      queryClient.clear();
      queryClient.getMutationCache().clear();
    });
  }, []);

  useEffect(() => {
    return installMobileShellBridge({
      queryClient,
      navigateToPath: (path) => navigateWorkspacePath(router, path),
    });
  }, []);

  return (
    <InkadeI18nProvider>
      <IconPackProvider packId={effectiveIconPackId}>
        <InkadeSkinBoundary skin={inkadeSkin}>
          <QueryClientProvider client={queryClient}>
            <InkadeSdkProvider client={inkadeClient} queryClient={queryClient}>
              <WebSyncProvider client={inkadeClient} queryClient={queryClient}>
                <ToastProvider>
                  <RouterProvider router={router} />
                </ToastProvider>
              </WebSyncProvider>
            </InkadeSdkProvider>
          </QueryClientProvider>
        </InkadeSkinBoundary>
      </IconPackProvider>
    </InkadeI18nProvider>
  );
}
