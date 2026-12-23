import { inkadeQueryKeys } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { useOptionalSyncEngine } from "@inkade/client-runtime";
import { QueryClient, QueryClientContext, QueryClientProvider } from "@tanstack/react-query";
import type React from "react";
import { useContext, useLayoutEffect, useState } from "react";
import { useQuickCapturePageSession } from "../features/capture/use-quick-capture-session.ts";
import { WebSyncProvider } from "../features/sync/WebSyncProvider.tsx";
import { QuickCapturePageContent, type QuickCaptureMode } from "./QuickCapturePageContent.tsx";

export type { QuickCaptureMode };

export interface QuickCapturePageProps {
  readonly chromeless?: boolean | undefined;
}

export function QuickCapturePage({ chromeless = false }: QuickCapturePageProps): React.ReactElement {
  const session = useQuickCapturePageSession();
  const parentQueryClient = useContext(QueryClientContext);
  const existingSync = useOptionalSyncEngine();
  const [fallbackQueryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: false, networkMode: "always" },
          mutations: { networkMode: "always" },
        },
      }),
  );
  const effectiveQueryClient = parentQueryClient ?? fallbackQueryClient;
  const hasConnectionCreds = session.hasConnectionCreds;

  useLayoutEffect(() => {
    if (session.whoami) {
      effectiveQueryClient.setQueryData(inkadeQueryKeys.whoami(), session.whoami);
    }
  }, [effectiveQueryClient, session.whoami]);

  const inner = <QuickCapturePageContent chromeless={chromeless} session={session} />;
  const syncedInner =
    !existingSync && hasConnectionCreds ? (
      <WebSyncProvider
        client={session.client}
        queryClient={effectiveQueryClient}
        syncProtocolMismatchFlag={false}
      >
        {inner}
      </WebSyncProvider>
    ) : (
      inner
    );
  const sdkInner = (
    <InkadeSdkProvider client={session.client} queryClient={effectiveQueryClient}>
      {syncedInner}
    </InkadeSdkProvider>
  );

  if (parentQueryClient) return sdkInner;
  return <QueryClientProvider client={effectiveQueryClient}>{sdkInner}</QueryClientProvider>;
}
