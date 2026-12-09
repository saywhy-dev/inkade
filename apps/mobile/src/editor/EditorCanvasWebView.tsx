import {
  type AdeThreadBinding,
  type DocumentHighlight,
  type DocumentRecord,
  type MobileCanvasMode,
  type MobileHostToCanvasMessage,
  type OutlineNode,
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
  appendMobileBridgeSessionToken,
  buildInjectHostMessageScript,
  createMobileBridgeSessionToken,
  dispatchMobileCanvasToHostMessage,
  type MobileCanvasHostEventHandlers,
} from "./editor-canvas-url.ts";
import { resolveMobileExternalLaunchUrl } from "./editor-external-link-policy.ts";
import {
  buildUpdateSignature,
  createCanvasHandle,
  type EditorCanvasWebViewHandle,
} from "./editor-canvas-handle.ts";
import { createCanvasHandshakeGate, planCanvasHandshake } from "./editor-canvas-handshake.ts";
import { useEditorCanvasPool } from "./EditorCanvasPool.tsx";
import { useEditorCanvasEntry } from "./useEditorCanvasEntry.ts";

export type { EditorCanvasWebViewHandle };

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

const MAX_PENDING_CANVAS_FLUSHES = 8;

function pickCanvasHandlers(
  props: EditorCanvasWebViewProps,
  onMarkdownSaved: (markdown: string) => void,
): MobileCanvasHostEventHandlers {
  return {
    ...props,
    onSaveMarkdown: (payload) => {
      onMarkdownSaved(payload.markdown);
      props.onSaveMarkdown?.(payload);
    },
  };
}

/**
 * Offline-capable `Editor-Only` WebView host loading `/mobile-editor/$docId` from bundled
 * `web-dist` (`https://appassets.androidplatform.net` / `inkade-app://localhost`) with
 * typed Bridge v2 messaging and zero-loss AppState/unmount flush.
 */
export const EditorCanvasWebView = forwardRef<EditorCanvasWebViewHandle, EditorCanvasWebViewProps>(
  function EditorCanvasWebView(props, ref) {
    const { document, outlineNodes, highlights, bindings, mode, isDirty, onLoadError, testID } = props;
    const { t } = useInkadeTranslation();
    const { theme } = useMobileTheme();
    const pool = useEditorCanvasPool();
    const [mountDocId] = useState(document.id);
    const [bridgeSessionToken] = useState(createMobileBridgeSessionToken);
    const entry = useEditorCanvasEntry(mountDocId);
    const webViewRef = useRef<WebView<object> | null>(null);
    const canvasReadyRef = useRef(false);
    const handshakeGateRef = useRef(createCanvasHandshakeGate());
    const initializedDocIdRef = useRef<string | null>(null);
    const pendingMessagesRef = useRef<MobileHostToCanvasMessage[]>([]);
    const lastCanvasMarkdownRef = useRef(document.contentMarkdown);
    const lastUpdateSigRef = useRef("");
    const isDirtyRef = useRef(isDirty);
    const flushSeqRef = useRef(0);
    const pendingFlushIdsRef = useRef(new Set<string>());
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
      handlersRef.current = pickCanvasHandlers(props, (markdown) => {
        lastCanvasMarkdownRef.current = markdown;
      });
    });

    const injectMessageNow = useCallback(
      (message: MobileHostToCanvasMessage): void => {
        webViewRef.current?.injectJavaScript(
          buildInjectHostMessageScript(message, { sessionToken: bridgeSessionToken }),
        );
      },
      [bridgeSessionToken],
    );

    const sendMessage = useCallback(
      (message: MobileHostToCanvasMessage): void => {
        if (message.kind === "document_update") {
          lastCanvasMarkdownRef.current = message.markdown;
        }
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
        const nextRequestId = requestId ?? `flush_${flushSeqRef.current}`;
        pendingFlushIdsRef.current.add(nextRequestId);
        // A frozen canvas JS thread can leave flushes unacknowledged forever: keep the ledger
        // bounded so recovery paths stay observable instead of leaking ids.
        while (pendingFlushIdsRef.current.size > MAX_PENDING_CANVAS_FLUSHES) {
          const oldest = pendingFlushIdsRef.current.values().next().value;
          if (oldest === undefined) break;
          pendingFlushIdsRef.current.delete(oldest);
        }
        injectMessageNow({ kind: "flush_now", requestId: nextRequestId });
      },
      [injectMessageNow],
    );

    useImperativeHandle(ref, () => createCanvasHandle(sendMessage, flushNow), [flushNow, sendMessage]);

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
        injectMessageNow(
          hadInitialized
            ? toMobileCanvasDocumentUpdateMessage({ document, bindings, highlights, outlineNodes })
            : toMobileCanvasInitMessage({
                document,
                theme: latestPropsRef.current.themePayload,
                mode: latestPropsRef.current.mode,
                bindings,
                highlights,
                outlineNodes,
              }),
        );
        return;
      }
      if (updateSig === lastUpdateSigRef.current) return;
      if (isDirtyRef.current && document.contentMarkdown === lastCanvasMarkdownRef.current) return;
      lastUpdateSigRef.current = updateSig;
      lastCanvasMarkdownRef.current = document.contentMarkdown;
      injectMessageNow(toMobileCanvasDocumentUpdateMessage({ document, bindings, highlights, outlineNodes }));
    }, [bindings, canvasReady, document, highlights, injectMessageNow, outlineNodes, updateSig]);

    useEffect(() => {
      const sub = AppState.addEventListener("change", (nextState) => {
        if ((nextState === "background" || nextState === "inactive") && isDirtyRef.current) {
          flushNow("appstate_background");
          return;
        }
        // Unacknowledged background flushes mean the canvas never persisted the draft, so retry
        // once the JS thread resumes instead of silently dropping the user's edits.
        if (nextState === "active" && isDirtyRef.current && pendingFlushIdsRef.current.size > 0) {
          flushNow("appstate_resume_retry");
        }
      });
      return () => {
        sub.remove();
        if (isDirtyRef.current) flushNow("unmount");
      };
    }, [flushNow]);

    const handleWebMessage = useCallback(
      (event: WebViewMessageEvent): void => {
        try {
          dispatchMobileCanvasToHostMessage(event.nativeEvent.data, {
            ...handlersRef.current,
            onFlushAck: (ack) => {
              pendingFlushIdsRef.current.delete(ack.requestId);
              handlersRef.current.onFlushAck?.(ack);
            },
            onReady: (readyDocId) => {
              canvasReadyRef.current = true;
              setCanvasReady(true);
              handlersRef.current.onReady?.(readyDocId);
              const snap = latestPropsRef.current;
              // Depth-in-depth for DEF-01: a replayed `ready` inside one page/document cycle is
              // absorbed here, so a duplicate handshake can never re-send `hello` + `init` and wipe
              // the canvas's live dirty buffer. A real reload resets the gate in `onLoadStart`.
              const plan = planCanvasHandshake({
                gate: handshakeGateRef.current,
                readyDocumentId: readyDocId,
                sessionToken: bridgeSessionToken,
                init: toMobileCanvasInitMessage({
                  document: snap.document,
                  theme: snap.themePayload,
                  mode: snap.mode,
                  bindings: snap.bindings,
                  highlights: snap.highlights,
                  outlineNodes: snap.outlineNodes,
                }),
                queued: pendingMessagesRef.current,
              });
              if (!plan.accept) return;
              if (snap.activeOrigin) pool.markPrewarmed(snap.activeOrigin);
              initializedDocIdRef.current = snap.document.id;
              lastCanvasMarkdownRef.current = snap.document.contentMarkdown;
              lastUpdateSigRef.current = buildUpdateSignature(snap);
              pendingMessagesRef.current = [];
              for (const message of [...plan.messages, ...plan.drained]) injectMessageNow(message);
            },
          });
        } catch {
          /* Malformed untrusted WebView payloads are dropped at the bridge boundary. */
        }
      },
      [bridgeSessionToken, injectMessageNow, pool],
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
    const canvasUri = appendMobileBridgeSessionToken(entry.entryUri, bridgeSessionToken);
    return (
      <View testID={testID} style={[styles.container, { backgroundColor: canvasBg }]}>
        <WebView<object>
          key={entry.activeOrigin ?? baseUrl}
          ref={webViewRef}
          source={{
            uri: canvasUri,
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
              const launchUrl = resolveMobileExternalLaunchUrl(req.url);
              if (launchUrl !== null) {
                void Linking.openURL(launchUrl).catch(() => {
                  /* Unsupported external URL scheme on device */
                });
              }
            }
            return false;
          }}
          onLoadStart={() => {
            // A loading page (reload / origin switch / crash recovery) starts a new handshake
            // cycle: drop the ready claim and any flush ids the dead context can never ack.
            canvasReadyRef.current = false;
            handshakeGateRef.current.reset();
            pendingFlushIdsRef.current.clear();
            setCanvasReady(false);
          }}
          onMessage={handleWebMessage}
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
