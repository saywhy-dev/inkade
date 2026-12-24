import type {
  AdeThreadBinding,
  DocumentRecord,
  EntityCommentRecord,
  OutlineNode,
} from "@inkade/core";
import {
  MOBILE_PAPER_MODES,
  type MobileCanvasMode,
  type MobileHostToCanvasMessage,
} from "@inkade/core/pure";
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
import { AppState, Linking, StyleSheet, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { classifyWebViewNavigation } from "../shell/web-shell-bridge.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import {
  CanvasBridgeSessionController,
  type CanvasInitState,
} from "./canvas-bridge-session-controller.ts";
import { DocumentFirstFrameVeil } from "./DocumentFirstFrameVeil.tsx";
import { CanvasInitErrorOverlay, CanvasRecoveryBanner } from "./EditorCanvasOverlays.tsx";
import { type CanvasFlushTimeoutInfo } from "./editor-canvas-flush.ts";
import {
  buildUpdateSignature,
  createCanvasHandle,
  type EditorCanvasWebViewHandle,
} from "./editor-canvas-handle.ts";
import {
  clearOutgoingRecoverySnapshotIfMatches,
  consumeRecoveryRebuildSlot,
  DIRTY_LIVENESS_PROBE_DELAY_MS,
  DIRTY_LIVENESS_PROBE_REASON,
  persistAllRecoveryDraftSnapshots,
  resolveRecoveryTimeoutAction,
  updateOutgoingRecoveryDraft,
  upsertOutgoingRecoverySnapshot,
  type OutgoingRecoverySnapshot,
} from "./editor-canvas-recovery.ts";
import {
  appendMobileBridgeSessionToken,
  buildInjectHostMessageScript,
  type MobileCanvasHostEventHandlers,
} from "./editor-canvas-url.ts";
import { resolveMobileExternalLaunchUrl } from "./editor-external-link-policy.ts";
import { useEditorCanvasSessionFence } from "./EditorCanvasSessionFence.tsx";
import { useEditorCanvasEntry } from "./useEditorCanvasEntry.ts";

export type { CanvasInitState, EditorCanvasWebViewHandle };

export interface EditorCanvasWebViewProps extends MobileCanvasHostEventHandlers {
  readonly document: DocumentRecord;
  readonly outlineNodes?: readonly OutlineNode[] | undefined;
  readonly comments?: readonly EntityCommentRecord[] | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly mode: MobileCanvasMode;
  readonly isDirty: boolean;
  readonly displayTitle?: string | undefined;
  readonly outlineLoading?: boolean | undefined;
  readonly hasDeepLinkAnchor?: boolean | undefined;
  readonly suppressLoadingOverlay?: boolean | undefined;
  readonly onBeforeDocumentSwitch?:
    | ((fromDocId: string, toDocId: string) => Promise<void> | void)
    | undefined;
  readonly onCanvasReset?: (() => void) | undefined;
  readonly onInitStateChange?: ((state: CanvasInitState) => void) | undefined;
  readonly onLoadError?: ((message: string) => void) | undefined;
  readonly testID?: string | undefined;
}

function pickCanvasHandlers(
  props: EditorCanvasWebViewProps,
  onDraftUpdated: (payload: {
    readonly documentId: string;
    readonly markdown: string;
    readonly expectedVersion: number;
  }) => void,
): MobileCanvasHostEventHandlers {
  return {
    ...props,
    onSaveMarkdown: (payload) => {
      onDraftUpdated(payload);
      props.onSaveMarkdown?.(payload);
    },
    onDraftSnapshot: (payload) => {
      onDraftUpdated(payload);
      props.onDraftSnapshot?.(payload);
    },
  };
}

/**
 * Offline-capable `Editor-Only` WebView host loading `/mobile-editor/$docId` from bundled
 * `web-dist` (`https://appassets.androidplatform.net` / `inkade-app://localhost`) with
 * typed Bridge v2 messaging delegated to `CanvasBridgeSessionController`.
 */
export const EditorCanvasWebView = forwardRef<EditorCanvasWebViewHandle, EditorCanvasWebViewProps>(
  function EditorCanvasWebView(props, ref) {
    const {
      document,
      outlineNodes,
      comments,
      bindings,
      mode,
      isDirty,
      displayTitle,
      outlineLoading,
      hasDeepLinkAnchor,
      suppressLoadingOverlay,
      onInitStateChange,
      onLoadError,
      testID,
    } = props;
    const { t } = useInkadeTranslation();
    const { theme } = useMobileTheme();
    const sessionFence = useEditorCanvasSessionFence();
    const [mountDocId] = useState(document.id);
    const entry = useEditorCanvasEntry(mountDocId);
    const webViewRef = useRef<WebView<object> | null>(null);
    const outgoingDirtySnapshotsRef = useRef<Map<string, OutgoingRecoverySnapshot>>(new Map());
    const isDirtyRef = useRef(isDirty);
    const dirtyTrackingDocIdRef = useRef(document.id);
    const pendingSwitchFlushDocIdRef = useRef<string | null>(null);
    const appliedFenceEpochRef = useRef(sessionFence.fenceEpoch);
    const unmountedRef = useRef(false);
    const recoveryAttemptsRef = useRef(0);
    const dirtyProbeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const dirtyProbeFiredForCycleRef = useRef(false);
    const handleFlushTimeoutRef = useRef<(info: CanvasFlushTimeoutInfo) => void>(() => undefined);
    const triggerBoundedRecoveryRef = useRef<() => void>(() => undefined);
    const onInitStateChangeRef = useRef(onInitStateChange);
    const onLoadErrorRef = useRef(onLoadError);
    const fenceActionsRef = useRef({
      recordDocReuse: sessionFence.recordDocReuse,
      markPrewarmed: sessionFence.markPrewarmed,
    });
    const latestPropsRef = useRef({
      document,
      outlineNodes,
      comments,
      bindings,
      mode,
      themePayload: entry.themePayload,
      activeOrigin: entry.activeOrigin,
      isDirty,
    });
    const handlersRef = useRef<MobileCanvasHostEventHandlers>({});

    const [recoveryExhausted, setRecoveryExhausted] = useState(false);

    const setViewStateRef = useRef<
      ((next: {
        readonly canvasReady: boolean;
        readonly initState: CanvasInitState;
        readonly urlBridgeToken: string;
        readonly reloadAttempt: number;
      }) => void) | null
    >(null);
    const [controller] = useState(
      () =>
        new CanvasBridgeSessionController({
          initialDocument: {
            id: document.id,
            contentMarkdown: document.contentMarkdown,
            version: document.version,
          },
          injectMessage: (message, sessionToken) => {
            webViewRef.current?.injectJavaScript(
              buildInjectHostMessageScript(message, { sessionToken }),
            );
          },
          getDocContext: () => latestPropsRef.current,
          getHandlers: () => handlersRef.current,
          isActiveForeground: () => AppState.currentState === "active",
          onStateChange: (next) => {
            setViewStateRef.current?.({
              canvasReady: next.canvasReady,
              initState: next.initState,
              urlBridgeToken: next.urlBridgeToken,
              reloadAttempt: next.reloadAttempt,
            });
          },
          onInitStateChange: (next) => onInitStateChangeRef.current?.(next),
          onCanvasReset: () => {
            dirtyProbeFiredForCycleRef.current = false;
            if (dirtyProbeTimerRef.current !== null) {
              clearTimeout(dirtyProbeTimerRef.current);
              dirtyProbeTimerRef.current = null;
            }
            handlersRef.current.onCanvasReset?.();
          },
          onLoadError: (message) => onLoadErrorRef.current?.(message),
          onFlushTimeout: (info) => handleFlushTimeoutRef.current(info),
          onBridgeAuthMismatchActive: () => triggerBoundedRecoveryRef.current(),
          onPrewarmed: (origin) => fenceActionsRef.current.markPrewarmed(origin),
          onBeforeDocumentSwitch: (fromDocId, toDocId) =>
            handlersRef.current.onBeforeDocumentSwitch?.(fromDocId, toDocId),
          onRecordDocReuse: (fromDocId, toDocId) =>
            fenceActionsRef.current.recordDocReuse(fromDocId, toDocId),
        }),
    );
    const [viewState, setViewState] = useState(() => {
      const initial = controller.getState();
      return {
        canvasReady: initial.canvasReady,
        initState: initial.initState,
        urlBridgeToken: initial.urlBridgeToken,
        reloadAttempt: initial.reloadAttempt,
      };
    });
    const { canvasReady, initState, urlBridgeToken, reloadAttempt } = viewState;

    const clearDirtyProbeTimer = useCallback((): void => {
      if (dirtyProbeTimerRef.current !== null) {
        clearTimeout(dirtyProbeTimerRef.current);
        dirtyProbeTimerRef.current = null;
      }
    }, []);

    const recordCanvasDraftSnapshot = useCallback(
      (payload: {
        readonly documentId: string;
        readonly markdown: string;
        readonly expectedVersion: number;
      }): void => {
        updateOutgoingRecoveryDraft(outgoingDirtySnapshotsRef.current, payload);
        controller.recordDraftSnapshot(payload);
      },
      [controller],
    );

    const persistLatestRecoveryDraft = useCallback((): void => {
      const activeDoc = latestPropsRef.current.document;
      const lastDraft = controller.getLastDraft();
      const latestMarkdown =
        lastDraft.documentId === activeDoc.id ? lastDraft.markdown : activeDoc.contentMarkdown;
      const baseVersion =
        lastDraft.documentId === activeDoc.id ? lastDraft.version : activeDoc.version;
      persistAllRecoveryDraftSnapshots(outgoingDirtySnapshotsRef.current, {
        document: activeDoc,
        latestMarkdown,
        baseVersion,
        isDirty: isDirtyRef.current,
      });
    }, [controller]);

    const retryCanvasLoad = useCallback((): void => {
      clearDirtyProbeTimer();
      dirtyProbeFiredForCycleRef.current = false;
      controller.resetSession({ incrementReload: true });
    }, [clearDirtyProbeTimer, controller]);

    const triggerBoundedRecovery = useCallback((): void => {
      persistLatestRecoveryDraft();
      const slot = consumeRecoveryRebuildSlot(recoveryAttemptsRef.current);
      recoveryAttemptsRef.current = slot.nextAttempts;
      if (slot.allowed) {
        retryCanvasLoad();
        return;
      }
      setRecoveryExhausted(true);
    }, [persistLatestRecoveryDraft, retryCanvasLoad]);

    const handleFlushTimeout = useCallback(
      (info: CanvasFlushTimeoutInfo): void => {
        const action = resolveRecoveryTimeoutAction({
          reason: info.reason,
          appState: AppState.currentState,
          unmounted: unmountedRef.current,
          canvasReady: controller.isReady(),
        });
        if (action === "persist_and_recover") {
          triggerBoundedRecovery();
          return;
        }
        persistLatestRecoveryDraft();
      },
      [controller, persistLatestRecoveryDraft, triggerBoundedRecovery],
    );

    useLayoutEffect(() => {
      if (dirtyTrackingDocIdRef.current !== document.id && isDirtyRef.current) {
        pendingSwitchFlushDocIdRef.current = dirtyTrackingDocIdRef.current;
        const prevDoc = latestPropsRef.current.document;
        const lastDraft = controller.getLastDraft();
        upsertOutgoingRecoverySnapshot(outgoingDirtySnapshotsRef.current, {
          document: prevDoc,
          markdown:
            lastDraft.documentId === prevDoc.id ? lastDraft.markdown : prevDoc.contentMarkdown,
          version: lastDraft.documentId === prevDoc.id ? lastDraft.version : prevDoc.version,
          isDirty: isDirtyRef.current,
        });
      }
      dirtyTrackingDocIdRef.current = document.id;
      isDirtyRef.current = isDirty;
      latestPropsRef.current = {
        document,
        outlineNodes,
        comments,
        bindings,
        mode,
        themePayload: entry.themePayload,
        activeOrigin: entry.activeOrigin,
        isDirty,
      };
      handlersRef.current = pickCanvasHandlers(props, recordCanvasDraftSnapshot);
      fenceActionsRef.current = {
        recordDocReuse: sessionFence.recordDocReuse,
        markPrewarmed: sessionFence.markPrewarmed,
      };
      onInitStateChangeRef.current = onInitStateChange;
      onLoadErrorRef.current = onLoadError;
      handleFlushTimeoutRef.current = handleFlushTimeout;
      triggerBoundedRecoveryRef.current = triggerBoundedRecovery;
    });

    useLayoutEffect(() => {
      setViewStateRef.current = setViewState;
    }, [setViewState]);

    const sendMessage = useCallback(
      (message: MobileHostToCanvasMessage): void => {
        if (!webViewRef.current && controller.isReady()) return;
        controller.sendMessage(message);
      },
      [controller],
    );

    const flushNow = useCallback(
      (reason?: string): Promise<boolean> => {
        if (!webViewRef.current) return Promise.resolve(false);
        return controller.flushNow(reason);
      },
      [controller],
    );

    useImperativeHandle(ref, () => createCanvasHandle(sendMessage, flushNow), [
      flushNow,
      sendMessage,
    ]);

    useEffect(
      () => () => {
        unmountedRef.current = true;
      },
      [],
    );

    const { isReusableInStack: fenceReusable, registerActiveDoc: registerFenceDoc } = sessionFence;
    useEffect(() => {
      if (fenceReusable) {
        registerFenceDoc(document.id);
      }
    }, [document.id, fenceReusable, registerFenceDoc]);

    useEffect(() => {
      if (appliedFenceEpochRef.current === sessionFence.fenceEpoch) return;
      appliedFenceEpochRef.current = sessionFence.fenceEpoch;
      clearDirtyProbeTimer();
      dirtyProbeFiredForCycleRef.current = false;
      outgoingDirtySnapshotsRef.current.clear();
      controller.resetSession();
    }, [clearDirtyProbeTimer, controller, sessionFence.fenceEpoch]);

    useEffect(() => {
      if (!fenceReusable || !entry.isReadyToMount || initState !== "loading") return;
      controller.armHandshakeWatchdog();
      return () => {
        controller.clearHandshakeWatchdog();
      };
    }, [controller, entry.isReadyToMount, fenceReusable, initState, reloadAttempt]);

    const handleManualRetry = useCallback((): void => {
      setRecoveryExhausted(false);
      retryCanvasLoad();
    }, [retryCanvasLoad]);

    useEffect(() => {
      clearDirtyProbeTimer();
      if (!isDirty) {
        dirtyProbeFiredForCycleRef.current = false;
        return;
      }
      if (
        !canvasReady ||
        !fenceReusable ||
        AppState.currentState !== "active" ||
        dirtyProbeFiredForCycleRef.current
      ) {
        return;
      }
      dirtyProbeTimerRef.current = setTimeout(() => {
        dirtyProbeTimerRef.current = null;
        if (
          unmountedRef.current ||
          !controller.isReady() ||
          !isDirtyRef.current ||
          AppState.currentState !== "active"
        ) {
          return;
        }
        dirtyProbeFiredForCycleRef.current = true;
        void controller.flushNow(DIRTY_LIVENESS_PROBE_REASON);
      }, DIRTY_LIVENESS_PROBE_DELAY_MS);
      return clearDirtyProbeTimer;
    }, [canvasReady, clearDirtyProbeTimer, controller, fenceReusable, isDirty]);

    useEffect(() => {
      if (canvasReady && controller.getInitializedDocId() === document.id) {
        sendMessage({ kind: "theme_change", theme: entry.themePayload });
      }
    }, [canvasReady, controller, document.id, entry.themePayload, sendMessage]);

    useEffect(() => {
      if (canvasReady && controller.getInitializedDocId() === document.id) {
        sendMessage({ kind: "set_mode", mode, preserveScroll: true });
      }
    }, [canvasReady, controller, document.id, mode, sendMessage]);

    const updateSig = useMemo(
      () => buildUpdateSignature({ document, outlineNodes, comments, bindings }),
      [bindings, comments, document, outlineNodes],
    );

    useEffect(() => {
      if (!canvasReady || !fenceReusable) return;
      const outgoingDocId = controller.getInitializedDocId();
      const dirtyAtSwitch =
        isDirtyRef.current ||
        (outgoingDocId !== null && pendingSwitchFlushDocIdRef.current === outgoingDocId);
      if (outgoingDocId !== document.id) {
        pendingSwitchFlushDocIdRef.current = null;
      }
      const outgoingSnapshot =
        outgoingDocId !== null ? outgoingDirtySnapshotsRef.current.get(outgoingDocId) : undefined;
      controller.handleDocumentSync({
        snapshot: {
          document,
          outlineNodes,
          comments,
          bindings,
          mode: latestPropsRef.current.mode,
          themePayload: latestPropsRef.current.themePayload,
          activeOrigin: latestPropsRef.current.activeOrigin,
          isDirty: isDirtyRef.current,
        },
        updateSig,
        dirtyAtSwitch,
        outgoingSnapshot,
        onClearOutgoingSnapshot: (docId, expected) => {
          clearOutgoingRecoverySnapshotIfMatches(outgoingDirtySnapshotsRef.current, docId, expected);
        },
      });
    }, [
      bindings,
      canvasReady,
      comments,
      controller,
      document,
      fenceReusable,
      outlineNodes,
      updateSig,
    ]);

    useEffect(() => {
      const sub = AppState.addEventListener("change", (nextState) => {
        if ((nextState === "background" || nextState === "inactive") && isDirtyRef.current) {
          void flushNow("appstate_background");
          return;
        }
        if (nextState === "active" && isDirtyRef.current) {
          void flushNow("appstate_resume_retry");
        }
      });
      return () => {
        sub.remove();
        clearDirtyProbeTimer();
        if (isDirtyRef.current) void flushNow("unmount");
        controller.destroy();
      };
    }, [clearDirtyProbeTimer, controller, flushNow]);

    const handleWebMessage = useCallback(
      (event: WebViewMessageEvent): void => {
        controller.handleWebMessageData(event.nativeEvent.data);
      },
      [controller],
    );

    const canvasBg =
      theme.paperMode === MOBILE_PAPER_MODES.byKey.Sepia
        ? theme.colors.paper.background
        : theme.colors.canvas;

    if (!sessionFence.isReusableInStack) {
      return null;
    }

    const firstFrameVeil = !suppressLoadingOverlay ? (
      <DocumentFirstFrameVeil
        document={document}
        displayTitle={displayTitle?.trim() || document.title}
        mode={mode}
        outlineNodes={outlineNodes}
        outlineLoading={outlineLoading}
        hasDeepLinkAnchor={hasDeepLinkAnchor}
        onOpenWikilink={handlersRef.current.onNavigateWikilink}
        onOpenLink={handlersRef.current.onOpenExternalUrl}
      />
    ) : null;

    if (!entry.isReadyToMount || !entry.connectedBaseUrl || !entry.entryUri) {
      return (
        <View testID={testID} style={[styles.container, { backgroundColor: canvasBg }]}>
          {firstFrameVeil}
        </View>
      );
    }

    const baseUrl = entry.connectedBaseUrl;
    const canvasUri = appendMobileBridgeSessionToken(entry.entryUri, urlBridgeToken);
    return (
      <View testID={testID} style={[styles.container, { backgroundColor: canvasBg }]}>
        <WebView<object>
          key={`${entry.activeOrigin ?? baseUrl}:${sessionFence.fenceEpoch}:${reloadAttempt}`}
          ref={webViewRef}
          source={{
            uri: canvasUri,
            ...(entry.authHeaders ? { headers: entry.authHeaders } : {}),
          }}
          originWhitelist={["*"]}
          style={[styles.webView, { backgroundColor: canvasBg }]}
          androidLayerType="hardware"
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
          onLoadStart={() => controller.handleLoadStart()}
          onMessage={handleWebMessage}
          onError={(evt) => {
            controller.handleLoadError(
              evt.nativeEvent.description || t("mobile.offline.bannerOffline"),
            );
          }}
          onHttpError={(evt) => {
            controller.handleHttpError(
              evt.nativeEvent.statusCode,
              evt.nativeEvent.description || String(evt.nativeEvent.statusCode),
            );
          }}
        />
        {recoveryExhausted ? <CanvasRecoveryBanner onRetry={handleManualRetry} /> : null}
        {!canvasReady && initState === "loading" ? firstFrameVeil : null}
        {!canvasReady && (initState === "timeout" || initState === "error") ? (
          <CanvasInitErrorOverlay
            kind={initState}
            backgroundColor={canvasBg}
            onRetry={handleManualRetry}
          />
        ) : null}
      </View>
    );
  },
);

const styles = StyleSheet.create({
  container: { flex: 1, position: "relative" },
  webView: { flex: 1 },
});
