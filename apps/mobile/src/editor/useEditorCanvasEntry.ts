import type { MobileCanvasThemePayload } from "@inkade/core";
import { useInkadeLocale } from "@inkade/i18n";
import type React from "react";
import { useEffect, useMemo, useRef } from "react";
import { Platform } from "react-native";
import type { WebView } from "react-native-webview";
import {
  hasBundledWebDist,
  resolveOfflineShellOrigin,
} from "../../modules/inkade-offline-shell/index.ts";
import {
  getActiveMobileSyncStores,
  getSharedMobileNativeTransport,
  refreshPendingMutationCount,
} from "../api/client.ts";
import {
  handleWebViewBridgeRequest,
  isWebViewBridgeRequest,
} from "../api/native-http-bridge.ts";
import {
  buildWebShellBootstrapScript,
  resolveWebViewShellEntry,
} from "../shell/web-shell-bridge.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import {
  buildMobileEditorUrl,
  buildThemePayloadFromMobileTheme,
  escapeBridgeInlineJson,
} from "./editor-canvas-protocol.ts";

export interface MobileEditorEntryConfig {
  readonly connectedBaseUrl: string | null;
  readonly authHeaders: Readonly<Record<string, string>> | undefined;
  readonly activeOrigin: string | null;
  readonly bundledOrigin: string | null;
  readonly isBundledOffline: boolean;
  readonly entryUri: string | null;
  readonly bootstrapScript: string;
  readonly themePayload: MobileCanvasThemePayload;
  readonly isReadyToMount: boolean;
}

/**
 * Shared hook resolving the offline-first WebView entry origin (`appassets.androidplatform.net`
 * / `inkade-app://localhost` or remote fallback), zero-flash theme URL, and Keychain-backed
 * native RPC bootstrap script for both prewarmed and active editor WebViews.
 */
export function useEditorCanvasEntry(docId: string): MobileEditorEntryConfig {
  const { locale } = useInkadeLocale();
  const { theme } = useMobileTheme();
  const connection = useAppStore((s) => s.connection);
  const bundledShellOrigin = useAppStore((s) => s.bundledShellOrigin);
  const bundledShellResolved = useAppStore((s) => s.bundledShellResolved);
  const setBundledShellOrigin = useAppStore((s) => s.setBundledShellOrigin);

  useEffect(() => {
    if (bundledShellResolved) return;
    let active = true;
    void hasBundledWebDist()
      .then((available) => {
        if (!active) return;
        setBundledShellOrigin(available ? resolveOfflineShellOrigin(Platform.OS) : null);
      })
      .catch(() => {
        if (active) {
          setBundledShellOrigin(null);
        }
      });
    return () => {
      active = false;
    };
  }, [bundledShellResolved, setBundledShellOrigin]);

  const connected = connection.status === "connected" ? connection : null;
  const connectedBaseUrl = connected?.baseUrl ?? null;
  const connectedAuthMode = connected?.authMode ?? null;
  const connectedToken = connected?.token ?? null;
  const connectedWhoami = connected?.whoami;

  const entryResolution = useMemo(() => {
    if (!connectedBaseUrl || !bundledShellResolved) return null;
    return resolveWebViewShellEntry({
      serverBaseUrl: connectedBaseUrl,
      platform: Platform.OS,
      bundledShellOrigin,
      initialPath: `/mobile-editor/${encodeURIComponent(docId)}`,
    });
  }, [bundledShellOrigin, bundledShellResolved, connectedBaseUrl, docId]);

  const activeOrigin = useMemo(() => {
    if (!entryResolution) return null;
    if (entryResolution.bundledOrigin) return entryResolution.bundledOrigin;
    return connectedBaseUrl?.trim().replace(/\/+$/, "") ?? null;
  }, [connectedBaseUrl, entryResolution]);

  const themePayload = useMemo(() => buildThemePayloadFromMobileTheme(theme), [theme]);
  const initialThemeRef = useRef(themePayload);

  const entryUri = useMemo(() => {
    if (!activeOrigin) return null;
    return buildMobileEditorUrl(activeOrigin, docId, initialThemeRef.current);
  }, [activeOrigin, docId]);

  const bootstrapScript = useMemo(() => {
    if (!connectedAuthMode || !entryResolution) return "";
    return buildWebShellBootstrapScript({
      authMode: connectedAuthMode,
      token: connectedToken,
      platform: Platform.OS,
      locale,
      enableNativeRpcBridge: entryResolution.isBundledOffline,
      offlineShellOrigin: entryResolution.bundledOrigin,
      serverOrigin: connectedBaseUrl,
      cachedWhoami: connectedWhoami,
    });
  }, [
    connectedAuthMode,
    connectedBaseUrl,
    connectedToken,
    connectedWhoami,
    entryResolution,
    locale,
  ]);

  const authHeaders = useMemo(
    () =>
      !entryResolution?.isBundledOffline &&
      connectedAuthMode === "token" &&
      connectedToken
        ? { Authorization: `Bearer ${connectedToken}` }
        : undefined,
    [connectedAuthMode, connectedToken, entryResolution?.isBundledOffline],
  );

  return {
    connectedBaseUrl,
    authHeaders,
    activeOrigin,
    bundledOrigin: entryResolution?.bundledOrigin ?? null,
    isBundledOffline: entryResolution?.isBundledOffline ?? false,
    entryUri,
    bootstrapScript,
    themePayload,
    isReadyToMount: Boolean(connectedBaseUrl && entryUri && bootstrapScript),
  };
}

/**
 * Intercepts and resolves native RPC requests (`http_request`, SQLite FTS5/replica/outbox)
 * coming from an editor WebView, injecting `inkade:mobile-bridge-response` back cleanly.
 */
export async function tryHandleEditorWebViewRpc(
  rawData: string,
  webViewRef: React.RefObject<WebView<object> | null>,
): Promise<boolean> {
  if (!isWebViewBridgeRequest(rawData)) {
    return false;
  }
  const bridgeResponse = await handleWebViewBridgeRequest(rawData, {
    transport: getSharedMobileNativeTransport(),
    getStores: getActiveMobileSyncStores,
    onOutboxChanged: async () => {
      await refreshPendingMutationCount();
    },
  });
  if (bridgeResponse && webViewRef.current) {
    const safeDetail = escapeBridgeInlineJson(bridgeResponse);
    webViewRef.current.injectJavaScript(
      `window.dispatchEvent(new CustomEvent("inkade:mobile-bridge-response", { detail: ${safeDetail} })); true;`,
    );
  }
  return true;
}
