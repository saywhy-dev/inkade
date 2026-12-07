import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { StyleSheet, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { classifyWebViewNavigation } from "../shell/web-shell-bridge.ts";
import {
  buildInjectHostMessageScript,
  dispatchMobileCanvasToHostMessage,
  MOBILE_EDITOR_PRELOAD_DOC_ID,
} from "./editor-canvas-protocol.ts";
import { tryHandleEditorWebViewRpc, useEditorCanvasEntry } from "./useEditorCanvasEntry.ts";

export interface EditorCanvasPoolContextValue {
  readonly isProviderMounted: boolean;
  readonly isPrewarmed: boolean;
  readonly prewarmedOrigin: string | null;
  readonly isBundledOffline: boolean;
  readonly markPrewarmed: (origin: string) => void;
}

const DEFAULT_POOL_CONTEXT: EditorCanvasPoolContextValue = {
  isProviderMounted: false,
  isPrewarmed: false,
  prewarmedOrigin: null,
  isBundledOffline: false,
  markPrewarmed: () => {
    /* Standalone mode when EditorCanvasPreloadProvider is not mounted. */
  },
};

const EditorCanvasPoolContext = createContext<EditorCanvasPoolContextValue>(DEFAULT_POOL_CONTEXT);

function isBunTestRuntime(): boolean {
  return typeof (globalThis as { readonly Bun?: unknown }).Bun !== "undefined";
}

export interface EditorCanvasPreloadProviderProps {
  readonly children: React.ReactNode;
  readonly enabled?: boolean | undefined;
}

/**
 * Keeps a single 1x1 hidden WebView prewarmed at `/mobile-editor/preload` once the user's
 * connection and offline shell origin resolve, warming Chromium/WKWebView bytecode & TipTap
 * chunks so opening any document detail screen renders with near-zero cold start.
 */
export function EditorCanvasPreloadProvider({
  children,
  enabled = true,
}: EditorCanvasPreloadProviderProps): React.ReactElement {
  const entry = useEditorCanvasEntry(MOBILE_EDITOR_PRELOAD_DOC_ID);
  const webViewRef = useRef<WebView<object> | null>(null);
  const [prewarmState, setPrewarmState] = useState<{
    readonly ready: boolean;
    readonly origin: string | null;
  }>({ ready: false, origin: null });

  useEffect(() => {
    if (!entry.activeOrigin) {
      setPrewarmState({ ready: false, origin: null });
    }
  }, [entry.activeOrigin]);

  useEffect(() => {
    if (!prewarmState.ready || !webViewRef.current) return;
    webViewRef.current.injectJavaScript(
      buildInjectHostMessageScript({ kind: "theme_change", theme: entry.themePayload }),
    );
  }, [entry.themePayload, prewarmState.ready]);

  const markPrewarmed = useCallback((origin: string) => {
    setPrewarmState({ ready: true, origin });
  }, []);

  const handlePrewarmMessage = useCallback(
    async (event: WebViewMessageEvent): Promise<void> => {
      const raw = event.nativeEvent.data;
      try {
        if (await tryHandleEditorWebViewRpc(raw, webViewRef)) return;
        dispatchMobileCanvasToHostMessage(raw, {
          onReady: () => {
            if (entry.activeOrigin) {
              setPrewarmState({ ready: true, origin: entry.activeOrigin });
            }
          },
        });
      } catch {
        /* Prewarm bridge errors are non-fatal and must never disrupt foreground navigation. */
      }
    },
    [entry.activeOrigin],
  );

  const shouldMountPrewarmWebView =
    enabled && !isBunTestRuntime() && entry.isReadyToMount && Boolean(entry.connectedBaseUrl);

  const contextValue = useMemo<EditorCanvasPoolContextValue>(
    () => ({
      isProviderMounted: true,
      isPrewarmed: prewarmState.ready && prewarmState.origin === entry.activeOrigin,
      prewarmedOrigin: prewarmState.origin,
      isBundledOffline: entry.isBundledOffline,
      markPrewarmed,
    }),
    [entry.activeOrigin, entry.isBundledOffline, markPrewarmed, prewarmState],
  );

  return (
    <EditorCanvasPoolContext.Provider value={contextValue}>
      {children}
      {shouldMountPrewarmWebView && entry.connectedBaseUrl && entry.entryUri ? (
        <View pointerEvents="none" style={styles.prewarmHost} accessibilityElementsHidden>
          <WebView<object>
            key={entry.activeOrigin ?? "preload"}
            ref={webViewRef}
            source={{
              uri: entry.entryUri,
              ...(entry.authHeaders ? { headers: entry.authHeaders } : {}),
            }}
            originWhitelist={["*"]}
            injectedJavaScriptBeforeContentLoaded={entry.bootstrapScript}
            injectedJavaScriptBeforeContentLoadedForMainFrameOnly
            javaScriptEnabled
            domStorageEnabled
            sharedCookiesEnabled
            thirdPartyCookiesEnabled
            setSupportMultipleWindows={false}
            onShouldStartLoadWithRequest={(req) =>
              classifyWebViewNavigation(req.url, entry.connectedBaseUrl!, {
                bundledOrigin: entry.bundledOrigin,
              }) === "allow_in_webview"
            }
            onMessage={(evt) => {
              void handlePrewarmMessage(evt);
            }}
            style={styles.prewarmWebView}
          />
        </View>
      ) : null}
    </EditorCanvasPoolContext.Provider>
  );
}

/**
 * Reads the current prewarmed editor canvas pool state. Safe to call even before Wave 4
 * mounts `<EditorCanvasPreloadProvider>` in `app/_layout.tsx`.
 */
export function useEditorCanvasPool(): EditorCanvasPoolContextValue {
  return useContext(EditorCanvasPoolContext);
}

const styles = StyleSheet.create({
  prewarmHost: {
    position: "absolute",
    width: 1,
    height: 1,
    left: -16,
    top: -16,
    opacity: 0,
    overflow: "hidden",
  },
  prewarmWebView: {
    width: 1,
    height: 1,
    backgroundColor: "transparent",
  },
});
