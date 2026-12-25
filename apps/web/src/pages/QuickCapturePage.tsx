import { detectTauriRuntime, getLocalSidecarStatus } from "@inkade/desktop/bridge";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { useOptionalSyncEngine } from "@inkade/client-runtime";
import { InlineCallout, resolveUserFacingError } from "@inkade/ui";
import { QueryClient, QueryClientContext, QueryClientProvider } from "@tanstack/react-query";
import type React from "react";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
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
import { setSidecarSecret } from "../lib/api.ts";
import { readDesktopModePreference } from "../lib/desktop-runtime.ts";
import { QuickCapturePageContent, QuickCapturePageHeader, type QuickCaptureMode } from "./QuickCapturePageContent.tsx";

export type { QuickCaptureMode };

export interface QuickCapturePageProps {
  readonly chromeless?: boolean | undefined;
}

const COLD_START_SIDECAR_RETRY_MS = 300;
const COLD_START_SIDECAR_MAX_ATTEMPTS = 6;

function focusPrimaryQuickCaptureInput(root: HTMLElement | null): void {
  if (!root) return;
  const active = document.activeElement;
  if (
    active instanceof HTMLElement &&
    root.contains(active) &&
    active.matches("input:not([type='hidden']), textarea, [contenteditable='true']")
  ) {
    return;
  }
  let target = root.querySelector<HTMLElement>(
    '[data-testid="quick-capture-page-composer"] .ProseMirror',
  );
  if (!target) {
    target = root.querySelector<HTMLElement>('.ProseMirror[contenteditable="true"]');
  }
  if (!target) {
    target = root.querySelector<HTMLElement>('input:not([type="hidden"]):not([disabled])');
  }
  target?.focus();
}

function useQuickCaptureColdStartSync(
  hasConnectionCreds: boolean,
  shellRef: React.RefObject<HTMLDivElement | null>,
  showSettings: boolean,
): string | null {
  const [coldStartError, setColdStartError] = useState<string | null>(null);

  useEffect(() => {
    const handleFocus = (): void => {
      if (showSettings) return;
      focusPrimaryQuickCaptureInput(shellRef.current);
    };
    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
  }, [shellRef, showSettings]);

  useEffect(() => {
    if (hasConnectionCreds || detectTauriRuntime() === null) {
      setColdStartError(null);
      return;
    }
    if (readDesktopModePreference() === "remote") return;
    let cancelled = false;
    let timerId: number | null = null;
    let attempts = 0;

    const pollSidecar = async (): Promise<void> => {
      if (cancelled || attempts >= COLD_START_SIDECAR_MAX_ATTEMPTS) return;
      attempts += 1;
      try {
        const status = await getLocalSidecarStatus();
        if (cancelled) return;
        if (status.running && status.url) {
          setSidecarSecret(status.secret);
          setColdStartError(null);
          window.dispatchEvent(new Event("focus"));
          return;
        }
      } catch (err) {
        if (!cancelled && attempts >= COLD_START_SIDECAR_MAX_ATTEMPTS) {
          setColdStartError(resolveUserFacingError(err).description);
          return;
        }
      }
      if (!cancelled && attempts < COLD_START_SIDECAR_MAX_ATTEMPTS) {
        timerId = window.setTimeout(() => void pollSidecar(), COLD_START_SIDECAR_RETRY_MS);
      }
    };

    timerId = window.setTimeout(() => void pollSidecar(), COLD_START_SIDECAR_RETRY_MS);
    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [hasConnectionCreds]);

  return coldStartError;
}

export function QuickCapturePage({ chromeless = false }: QuickCapturePageProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const session = useQuickCapturePageSession();
  const parentQueryClient = useContext(QueryClientContext);
  const existingSync = useOptionalSyncEngine();
  const shellRef = useRef<HTMLDivElement | null>(null);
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

  const coldStartError = useQuickCaptureColdStartSync(
    hasConnectionCreds,
    shellRef,
    session.connState.showSettings,
  );

  useLayoutEffect(() => {
    if (session.whoami) {
      effectiveQueryClient.setQueryData(inkadeQueryKeys.whoami(), session.whoami);
    }
  }, [effectiveQueryClient, session.whoami]);

  const coldStartNotice = coldStartError ? (
    <div className="shrink-0 px-3.5 pt-2">
      <InlineCallout role="alert" testId="quick-capture-sidecar-error" tone="danger">
        {t("desktop.statusErrorPrefix", { message: coldStartError })}
      </InlineCallout>
    </div>
  ) : null;
  const content = (
    <QuickCapturePageContent chromeless={chromeless} hideHeader={chromeless} session={session} />
  );
  const inner = chromeless ? (
    <div
      className="flex h-screen w-full flex-col overflow-hidden rounded-xl border border-border/80 bg-background text-foreground shadow-lg"
      data-chromeless="true"
      data-slot="quick-capture-shell"
      ref={shellRef}
    >
      <div
        aria-hidden="true"
        className="flex h-3.5 w-full shrink-0 cursor-grab select-none items-center justify-center border-b border-border/40 bg-card/75 active:cursor-grabbing"
        data-tauri-drag-region=""
        data-testid="quick-capture-drag-region"
        title={t("desktop.quickCaptureDragRegion")}
      >
        <span className="pointer-events-none h-1 w-9 rounded-full bg-muted-foreground/30" />
      </div>
      <div className="shrink-0 border-b border-border/40 bg-background px-3.5 py-2">
        <QuickCapturePageHeader onToggleSettings={session.toggleSettings} />
      </div>
      {coldStartNotice}
      <div
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain [&_[data-slot=quick-capture-page]]:min-h-full [&_[data-slot=quick-capture-page]]:bg-transparent"
        data-testid="quick-capture-scroll-body"
      >
        {content}
      </div>
    </div>
  ) : (
    <div className="min-h-screen w-full" data-slot="quick-capture-shell" ref={shellRef}>
      {coldStartNotice}
      {content}
    </div>
  );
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
