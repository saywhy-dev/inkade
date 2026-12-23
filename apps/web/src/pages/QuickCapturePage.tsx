import { inkadeQueryKeys } from "@inkade/sdk";
import { InkadeSdkProvider, useOptionalSyncEngine } from "@inkade/sdk/react";
import { QueryClient, QueryClientContext, QueryClientProvider } from "@tanstack/react-query";
import type React from "react";
import { useContext, useEffect, useLayoutEffect, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { useShallow } from "zustand/react/shallow";
import { useQuickCapturePageSession } from "../features/capture/use-quick-capture-session.ts";
import { syncAppearanceSnapshotToDocument } from "../features/shell/preferences/appearance-dom-sync.ts";
import { PREFERS_DARK_QUERY } from "../features/shell/preferences/preferences-types.ts";
import {
  USER_PREFERENCES_STORAGE_KEY,
  usePreferencesStore,
} from "../features/shell/preferences-store.ts";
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
  const canMatchMedia = typeof window !== "undefined" && typeof window.matchMedia === "function";
  const systemIsDark = useMediaQuery(PREFERS_DARK_QUERY, {
    initializeWithValue: canMatchMedia,
  });
  const appearanceSlice = usePreferencesStore(
    useShallow((s) => ({
      themePreference: s.themePreference,
      surfaceTheme: s.surfaceTheme,
      preferredLightSurface: s.preferredLightSurface,
      preferredDarkSurface: s.preferredDarkSurface,
      accentPreset: s.accentPreset,
      shellStyle: s.shellStyle,
      typesetPreset: s.typesetPreset,
      motionProfile: s.motionProfile,
      paper: s.preferences.reader.paper,
      fontFamily: s.preferences.reader.fontFamily,
      measure: s.preferences.reader.measure,
    })),
  );

  useLayoutEffect(() => {
    syncAppearanceSnapshotToDocument(usePreferencesStore.getState());
  }, [appearanceSlice, systemIsDark]);

  useEffect(() => {
    const handleStorage = (event: StorageEvent): void => {
      if (event.key === null || event.key === USER_PREFERENCES_STORAGE_KEY) {
        void usePreferencesStore.persist.rehydrate();
        syncAppearanceSnapshotToDocument(usePreferencesStore.getState());
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);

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
