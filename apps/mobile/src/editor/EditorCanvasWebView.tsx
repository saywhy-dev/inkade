import type {
  AdeThreadBinding,
  DocumentHighlight,
  DocumentRecord,
  MobileCanvasMode,
  MobileCanvasThemePayload,
  MobileEditorCommand,
  MobileHostToCanvasMessage,
  OutlineNode,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ActivityIndicator, AppState, Linking, StyleSheet, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { classifyWebViewNavigation } from "../shell/web-shell-bridge.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import {
  toMobileCanvasDocumentUpdateMessage,
  toMobileCanvasInitMessage,
} from "./editor-canvas-mappers.ts";
import {
  buildInjectHostMessageScript,
  dispatchMobileCanvasToHostMessage,
  type MobileCanvasHostEventHandlers,
} from "./editor-canvas-protocol.ts";
import { useEditorCanvasPool } from "./EditorCanvasPool.tsx";
import { tryHandleEditorWebViewRpc, useEditorCanvasEntry } from "./useEditorCanvasEntry.ts";

export interface EditorCanvasWebViewHandle {
  readonly sendMessage: (message: MobileHostToCanvasMessage) => void;
  readonly flushNow: (requestId?: string) => void;
  readonly execCommand: (
    command: MobileEditorCommand,
    payload?: Readonly<Record<string, unknown>>,
  ) => void;
  readonly insertAtTrigger: (
    text: string,
    replaceFrom?: number,
    replaceTo?: number,
  ) => void;
  readonly scrollToHeading: (headingId: string) => void;
  readonly setMode: (mode: MobileCanvasMode) => void;
  readonly setImeSuppressed: (suppressed: boolean) => void;
  readonly syncTheme: (theme: MobileCanvasThemePayload) => void;
  readonly findSetQuery: (query: string) => void;
  readonly findStep: (direction: "next" | "prev") => void;
  readonly findClose: () => void;
}

export interface EditorCanvasWebViewProps extends MobileCanvasHostEventHandlers {
  readonly document: DocumentRecord;
  readonly outlineNodes?: readonly OutlineNode[] | undefined;
  readonly highlights?: readonly DocumentHighlight[] | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly mode: MobileCanvasMode;
  readonly isDirty: boolean;
  readonly onLoadError?: ((message: string) => void) | undefined;
  readonly testID?: string | undefined;
}

function buildUpdateSignature(input: {
  readonly document: DocumentRecord;
  readonly outlineNodes?: readonly OutlineNode[] | undefined;
  readonly highlights?: readonly DocumentHighlight[] | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
}): string {
  const outlineCount = input.outlineNodes?.length ?? 0;
  const outlineLatest = input.outlineNodes?.[outlineCount - 1]?.updatedAt ?? "";
  const hlKey = (input.highlights ?? []).map((h) => `${h.id}:${h.updatedAt}`).join(",");
  const bindingKey = (input.bindings ?? []).map((b) => `${b.id}:${b.status}:${b.lastSyncedAt}`).join(",");
  return `${input.document.id}|${input.document.version}|${input.document.title}|${input.document.contentMarkdown.length}|${outlineCount}:${outlineLatest}|${hlKey}|${bindingKey}`;
}

/**
 * Offline-capable `Editor-Only` WebView host loading `/mobile-editor/$docId` from bundled
 * `web-dist` (`https://appassets.androidplatform.net` / `inkade-app://localhost`) with
 * Keychain-backed native RPC bridge, typed Bridge v2 messaging, and zero-loss AppState/unmount flush.
 */
export const EditorCanvasWebView = forwardRef<EditorCanvasWebViewHandle, EditorCanvasWebViewProps>(
  function EditorCanvasWebView(
    {
      document,
      outlineNodes,
      highlights,
      bindings,
      mode,
      isDirty,
      onReady,
      onSaveMarkdown,
      onSelectionState,
      onTriggerOpen,
      onTriggerClose,
      onTocUpdated,
      onScrollDirection,
      onScrollProgress,
      onDirtyState,
      onNavigateWikilink,
      onOpenAdeBinding,
      onOpenMarginaliaSheet,
      onDispatchSelection,
      onCopyText,
      onOpenExternalUrl,
      onOutlineBatch,
      onOutlineMutated,
      onRequestAiQuickView,
      onFindMatches,
      onOpenLibraryView,
      onLoadError,
      testID,
    },
    ref,
  ) {
    const { t } = useInkadeTranslation();
    const { theme } = useMobileTheme();
    const pool = useEditorCanvasPool();
    const [mountDocId] = useState(document.id);
    const entry = useEditorCanvasEntry(mountDocId);

    const webViewRef = useRef<WebView<object> | null>(null);
    const canvasReadyRef = useRef(false);
    const initializedDocIdRef = useRef<string | null>(null);
    const pendingMessagesRef = useRef<MobileHostToCanvasMessage[]>([]);
    const lastCanvasMarkdownRef = useRef(document.contentMarkdown);
    const lastUpdateSigRef = useRef("");
    const isDirtyRef = useRef(isDirty);
    const flushSeqRef = useRef(0);
    const [canvasReady, setCanvasReady] = useState(false);

    const latestPropsRef = useRef({
      document,
      outlineNodes,
      highlights,
      bindings,
      mode,
      themePayload: entry.themePayload,
      activeOrigin: entry.activeOrigin,
    });
    const handlersRef = useRef<MobileCanvasHostEventHandlers>({});

    useLayoutEffect(() => {
      isDirtyRef.current = isDirty;
      latestPropsRef.current = {
        document,
        outlineNodes,
        highlights,
        bindings,
        mode,
        themePayload: entry.themePayload,
        activeOrigin: entry.activeOrigin,
      };
      handlersRef.current = {
        onReady,
        onSaveMarkdown: (payload) => {
          lastCanvasMarkdownRef.current = payload.markdown;
          onSaveMarkdown?.(payload);
        },
        onSelectionState,
        onTriggerOpen,
        onTriggerClose,
        onTocUpdated,
        onScrollDirection,
        onScrollProgress,
        onDirtyState,
        onNavigateWikilink,
        onOpenAdeBinding,
        onOpenMarginaliaSheet,
        onDispatchSelection,
        onCopyText,
        onOpenExternalUrl,
        onOutlineBatch,
        onOutlineMutated,
        onRequestAiQuickView,
        onFindMatches,
        onOpenLibraryView,
      };
    });

    const injectMessageNow = useCallback((message: MobileHostToCanvasMessage): void => {
      webViewRef.current?.injectJavaScript(buildInjectHostMessageScript(message));
    }, []);

    const sendMessage = useCallback(
      (message: MobileHostToCanvasMessage): void => {
        if (!canvasReadyRef.current || !webViewRef.current) {
          pendingMessagesRef.current = [...pendingMessagesRef.current.slice(-24), message];
          return;
        }
        injectMessageNow(message);
      },
      [injectMessageNow],
    );

    const flushNow = useCallback(
      (requestId?: string): void => {
        if (!canvasReadyRef.current || !webViewRef.current) return;
        flushSeqRef.current += 1;
        injectMessageNow({
          kind: "flush_now",
          requestId: requestId ?? `flush_${flushSeqRef.current}`,
        });
      },
      [injectMessageNow],
    );

    useImperativeHandle(
      ref,
      () => ({
        sendMessage,
        flushNow,
        execCommand: (command, payload) => {
          sendMessage({ kind: "exec_command", command, ...(payload ? { payload } : {}) });
        },
        insertAtTrigger: (text, replaceFrom, replaceTo) => {
          sendMessage({
            kind: "insert_at_trigger",
            text,
            ...(replaceFrom !== undefined ? { replaceFrom } : {}),
            ...(replaceTo !== undefined ? { replaceTo } : {}),
          });
        },
        scrollToHeading: (headingId) => sendMessage({ kind: "scroll_to_heading", headingId }),
        setMode: (nextMode) => sendMessage({ kind: "set_mode", mode: nextMode }),
        setImeSuppressed: (suppressed) => sendMessage({ kind: "set_ime_suppressed", suppressed }),
        syncTheme: (nextTheme) => sendMessage({ kind: "theme_change", theme: nextTheme }),
        findSetQuery: (query) => sendMessage({ kind: "find_set_query", query }),
        findStep: (direction) => sendMessage({ kind: "find_step", direction }),
        findClose: () => sendMessage({ kind: "find_close" }),
      }),
      [flushNow, sendMessage],
    );

    useEffect(() => {
      if (canvasReady) injectMessageNow({ kind: "theme_change", theme: entry.themePayload });
    }, [canvasReady, entry.themePayload, injectMessageNow]);

    useEffect(() => {
      if (canvasReady) injectMessageNow({ kind: "set_mode", mode });
    }, [canvasReady, injectMessageNow, mode]);

    const updateSig = useMemo(
      () => buildUpdateSignature({ document, outlineNodes, highlights, bindings }),
      [bindings, document, highlights, outlineNodes],
    );

    useEffect(() => {
      if (!canvasReady) return;
      if (initializedDocIdRef.current !== document.id) {
        const hadInitialized = initializedDocIdRef.current !== null;
        initializedDocIdRef.current = document.id;
        lastCanvasMarkdownRef.current = document.contentMarkdown;
        lastUpdateSigRef.current = updateSig;
        if (hadInitialized) {
          injectMessageNow(
            toMobileCanvasDocumentUpdateMessage({ document, bindings, highlights, outlineNodes }),
          );
        } else {
          injectMessageNow(
            toMobileCanvasInitMessage({
              document,
              theme: latestPropsRef.current.themePayload,
              mode: latestPropsRef.current.mode,
              bindings,
              highlights,
              outlineNodes,
            }),
          );
        }
        return;
      }

      if (updateSig === lastUpdateSigRef.current) return;
      if (isDirtyRef.current && document.contentMarkdown === lastCanvasMarkdownRef.current) return;
      lastUpdateSigRef.current = updateSig;
      lastCanvasMarkdownRef.current = document.contentMarkdown;
      injectMessageNow(
        toMobileCanvasDocumentUpdateMessage({ document, bindings, highlights, outlineNodes }),
      );
    }, [bindings, canvasReady, document, highlights, injectMessageNow, outlineNodes, updateSig]);

    useEffect(() => {
      const sub = AppState.addEventListener("change", (nextState) => {
        if ((nextState === "background" || nextState === "inactive") && isDirtyRef.current) {
          flushNow("appstate_background");
        }
      });
      return () => {
        sub.remove();
        if (isDirtyRef.current) flushNow("unmount");
      };
    }, [flushNow]);

    const handleWebMessage = useCallback(
      async (event: WebViewMessageEvent): Promise<void> => {
        const raw = event.nativeEvent.data;
        try {
          if (await tryHandleEditorWebViewRpc(raw, webViewRef)) return;
          dispatchMobileCanvasToHostMessage(raw, {
            ...handlersRef.current,
            onReady: (readyDocId) => {
              canvasReadyRef.current = true;
              setCanvasReady(true);
              const snap = latestPropsRef.current;
              if (snap.activeOrigin) pool.markPrewarmed(snap.activeOrigin);
              initializedDocIdRef.current = snap.document.id;
              lastCanvasMarkdownRef.current = snap.document.contentMarkdown;
              lastUpdateSigRef.current = buildUpdateSignature(snap);
              injectMessageNow(
                toMobileCanvasInitMessage({
                  document: snap.document,
                  theme: snap.themePayload,
                  mode: snap.mode,
                  bindings: snap.bindings,
                  highlights: snap.highlights,
                  outlineNodes: snap.outlineNodes,
                }),
              );
              const queued = pendingMessagesRef.current;
              pendingMessagesRef.current = [];
              for (const msg of queued) injectMessageNow(msg);
              handlersRef.current.onReady?.(readyDocId);
            },
          });
        } catch {
          /* Malformed untrusted WebView payloads are dropped at the bridge boundary. */
        }
      },
      [injectMessageNow, pool],
    );

    const canvasBg =
      theme.paperMode === "sepia" ? theme.colors.paper.background : theme.colors.canvas;

    if (!entry.isReadyToMount || !entry.connectedBaseUrl || !entry.entryUri) {
      return (
        <View style={[styles.container, styles.center, { backgroundColor: canvasBg }]}>
          <ActivityIndicator color={theme.colors.actionTint} />
        </View>
      );
    }

    const baseUrl = entry.connectedBaseUrl;

    return (
      <View testID={testID} style={[styles.container, { backgroundColor: canvasBg }]}>
        <WebView<object>
          key={entry.activeOrigin ?? baseUrl}
          ref={webViewRef}
          source={{
            uri: entry.entryUri,
            ...(entry.authHeaders ? { headers: entry.authHeaders } : {}),
          }}
          originWhitelist={["*"]}
          style={[styles.webView, { backgroundColor: canvasBg }]}
          injectedJavaScriptBeforeContentLoaded={entry.bootstrapScript}
          injectedJavaScriptBeforeContentLoadedForMainFrameOnly
          javaScriptEnabled
          domStorageEnabled
          sharedCookiesEnabled
          thirdPartyCookiesEnabled
          allowsInlineMediaPlayback
          nestedScrollEnabled
          scrollEnabled
          bounces={false}
          overScrollMode="content"
          hideKeyboardAccessoryView
          keyboardDisplayRequiresUserAction={false}
          setSupportMultipleWindows={false}
          onShouldStartLoadWithRequest={(req) => {
            const policy = classifyWebViewNavigation(req.url, baseUrl, {
              bundledOrigin: entry.bundledOrigin,
            });
            if (policy === "allow_in_webview") return true;
            if (policy === "open_external") {
              void Linking.openURL(req.url).catch(() => {
                /* Unsupported external URL scheme on device */
              });
            }
            return false;
          }}
          onMessage={(evt) => {
            void handleWebMessage(evt);
          }}
          onError={(evt) => {
            onLoadError?.(evt.nativeEvent.description || t("mobile.offline.bannerOffline"));
          }}
          onHttpError={(evt) => {
            if (!canvasReadyRef.current && evt.nativeEvent.statusCode >= 400) {
              onLoadError?.(evt.nativeEvent.description || String(evt.nativeEvent.statusCode));
            }
          }}
        />
        {!canvasReady ? (
          <View pointerEvents="none" style={[styles.loadingOverlay, { backgroundColor: canvasBg }]}>
            <ActivityIndicator size="small" color={theme.colors.actionTint} />
          </View>
        ) : null}
      </View>
    );
  },
);

const styles = StyleSheet.create({
  container: { flex: 1, position: "relative" },
  center: { alignItems: "center", justifyContent: "center" },
  webView: { flex: 1 },
  loadingOverlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: "center",
    justifyContent: "center",
  },
});
