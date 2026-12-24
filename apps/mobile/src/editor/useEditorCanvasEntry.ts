import type { MobileCanvasThemePayload } from "@inkade/core/pure";
import { useInkadeLocale } from "@inkade/i18n";
import { useEffect, useMemo, useRef } from "react";
import { Platform, useWindowDimensions } from "react-native";
import {
  hasBundledWebDist,
  resolveOfflineShellOrigin,
} from "../../modules/inkade-offline-shell/index.ts";
import {
  buildMobileEditorBootstrapScript,
  resolveWebViewShellEntry,
} from "../shell/web-shell-bridge.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import {
  buildMobileEditorUrl,
  buildThemePayloadFromMobileTheme,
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
 * / `inkade-app://localhost` or remote fallback), zero-flash theme URL, and lean editor bootstrap
 * script (zero token-in-JS / zero `window.fetch` override) for active editor WebViews.
 */
export function useEditorCanvasEntry(docId: string): MobileEditorEntryConfig {
  const { locale } = useInkadeLocale();
  const { theme } = useMobileTheme();
  const systemFontScale = useWindowDimensions().fontScale;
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

  const themePayload = useMemo(
    () => buildThemePayloadFromMobileTheme(theme, { fontScale: systemFontScale }),
    [systemFontScale, theme],
  );
  const initialThemeRef = useRef(themePayload);

  const entryUri = useMemo(() => {
    if (!activeOrigin) return null;
    return buildMobileEditorUrl(activeOrigin, docId, initialThemeRef.current);
  }, [activeOrigin, docId]);

  const bootstrapScript = useMemo(() => {
    if (!entryResolution) return "";
    return buildMobileEditorBootstrapScript({
      platform: Platform.OS,
      locale,
    });
  }, [entryResolution, locale]);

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
