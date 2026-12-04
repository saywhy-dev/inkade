import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { ToastProvider } from "@inkade/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import type React from "react";
import { useEffect, useSyncExternalStore } from "react";
import { getInkadeClient, subscribeInkadeClient } from "./lib/api.ts";
import { installMobileShellBridge } from "./lib/mobile-shell.ts";
import { router } from "./router.tsx";

initInkadeI18n();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: false,
    },
  },
});

export function App(): React.ReactElement {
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
      navigateToPath: (path) => {
        void router.navigate({ to: path as never });
      },
    });
  }, []);

  return (
    <InkadeI18nProvider>
      <QueryClientProvider client={queryClient}>
        <InkadeSdkProvider client={inkadeClient} queryClient={queryClient}>
          <ToastProvider position="bottom-right">
            <RouterProvider router={router} />
          </ToastProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>
    </InkadeI18nProvider>
  );
}
