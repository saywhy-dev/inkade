import { InkadeI18nProvider } from "@inkade/i18n";
import { InkadeAppearanceBoundary, type InkadeAppearanceBoundaryProps } from "@inkade/ui/appearance";
import { ToastProvider, type ToastProviderProps } from "@inkade/ui/primitives";
import type React from "react";
import { useCallback } from "react";
import { createRoot } from "react-dom/client";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { openDocInInkadeTab, type ClipperUiStatus } from "./clipper-ui-helpers.ts";
import { useClipperToastBridge } from "./useClipperToastBridge.ts";
import { useOfflineDeadLetterActions } from "./useOfflineDeadLetterActions.ts";

export function mountClipperPage(view: React.ReactElement): void {
  const rootEl = document.getElementById("root");
  if (rootEl) {
    createRoot(rootEl).render(<InkadeI18nProvider>{view}</InkadeI18nProvider>);
  }
}

type FrameProps = Omit<InkadeAppearanceBoundaryProps, "children"> & {
  readonly toastClassName?: string;
  readonly toastRootStyle?: ToastProviderProps["rootStyle"];
  readonly children: React.ReactNode;
};

export function ClipperPageFrame({ toastClassName, toastRootStyle, children, ...appearance }: FrameProps) {
  return (
    <InkadeAppearanceBoundary {...appearance}>
      <ToastProvider
        {...(toastClassName !== undefined ? { className: toastClassName } : {})}
        {...(toastRootStyle !== undefined ? { rootStyle: toastRootStyle } : {})}
      >
        {children}
      </ToastProvider>
    </InkadeAppearanceBoundary>
  );
}

export function useClipperCaptureShell(
  store: {
    readonly status: ClipperUiStatus | null;
    readonly patch: (partial: { status: ClipperUiStatus | null }) => void;
  },
  isConfigured: boolean,
  options?: { readonly preserveStatus?: boolean | undefined },
) {
  const settings = useClipperSettingsStore((s) => s.settings);
  const settingsLoaded = useClipperSettingsStore((s) => s.settingsLoaded);
  const offlineCount = useClipperSettingsStore((s) => s.offlineCount);
  const deadLetterItems = useClipperSettingsStore((s) => s.deadLetterItems);
  const deadLetterActions = useOfflineDeadLetterActions({
    serverUrl: settings.serverUrl,
    token: settings.token,
    isConfigured,
    onStatus: (status) => store.patch({ status }),
  });
  const clearStatus = useCallback(() => store.patch({ status: null }), [store]);
  const openDoc = useCallback((docId: string) => openDocInInkadeTab(settings, docId), [settings]);
  const { toastActive } = useClipperToastBridge({
    status: store.status,
    onClear: options?.preserveStatus ? undefined : clearStatus,
    onOpenDoc: openDoc,
  });
  return { settings, settingsLoaded, offlineCount, deadLetterItems, deadLetterActions, toastActive };
}
