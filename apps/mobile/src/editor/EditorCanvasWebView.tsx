import {
  type AdeThreadBinding,
  type DocumentRecord,
  type EntityCommentRecord,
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
import { AppState, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { classifyWebViewNavigation } from "../shell/web-shell-bridge.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import { DocumentFirstFrameVeil } from "./DocumentFirstFrameVeil.tsx";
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
import {
  createCanvasFlushLedger,
  type CanvasFlushTimeoutInfo,
} from "./editor-canvas-flush.ts";
import {
  consumeRecoveryRebuildSlot,
  DIRTY_LIVENESS_PROBE_DELAY_MS,
  DIRTY_LIVENESS_PROBE_REASON,
  persistRecoveryDraftSnapshot,
  resolveRecoveryTimeoutAction,
} from "./editor-canvas-recovery.ts";
import { resolveMobileExternalLaunchUrl } from "./editor-external-link-policy.ts";
import {
  buildUpdateSignature,
  createCanvasHandle,
  type EditorCanvasWebViewHandle,
} from "./editor-canvas-handle.ts";
import {
  CANVAS_HANDSHAKE_TIMEOUT_MS,
  createCanvasHandshakeGate,
  createCanvasHandshakeWatchdog,
  planCanvasHandshake,
} from "./editor-canvas-handshake.ts";
import { useEditorCanvasSessionFence } from "./EditorCanvasSessionFence.tsx";
import { useEditorCanvasEntry } from "./useEditorCanvasEntry.ts";

export type { EditorCanvasWebViewHandle };
export type CanvasInitState = "loading" | "ready" | "timeout" | "error";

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
 * typed Bridge v2 messaging and zero-loss AppState/unmount flush.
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
    const [urlBridgeToken, setUrlBridgeToken] = useState(createMobileBridgeSessionToken);
    const activeTokenRef = useRef(urlBridgeToken);
    const entry = useEditorCanvasEntry(mountDocId);
    const webViewRef = useRef<WebView<object> | null>(null);
    const canvasReadyRef = useRef(false);
    const handshakeGateRef = useRef(createCanvasHandshakeGate());
    const initializedDocIdRef = useRef<string | null>(null);
    const pendingMessagesRef = useRef<MobileHostToCanvasMessage[]>([]);
    const lastCanvasMarkdownRef = useRef(document.contentMarkdown);
    const lastDraftDocIdRef = useRef<string>(document.id);
    const lastDraftVersionRef = useRef(document.version);
    const outgoingDirtySnapshotRef = useRef<{
      document: DocumentRecord;
      markdown: string;
      version: number;
      isDirty: boolean;
    } | null>(null);
    const lastUpdateSigRef = useRef("");
    const isDirtyRef = useRef(isDirty);
    const dirtyTrackingDocIdRef = useRef(document.id);
    const pendingSwitchFlushDocIdRef = useRef<string | null>(null);
    const appliedFenceEpochRef = useRef(sessionFence.fenceEpoch);
    const unmountedRef = useRef(false);
    const recoveryAttemptsRef = useRef(0);
    const dirtyProbeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const dirtyProbeFiredForCycleRef = useRef(false);
    const retryCanvasLoadRef = useRef<() => void>(() => undefined);
    const handleFlushTimeoutRef = useRef<(info: CanvasFlushTimeoutInfo) => void>(() => undefined);
    const fenceActionsRef = useRef({
      recordDocReuse: sessionFence.recordDocReuse,
    });
    const switchGenerationRef = useRef(0);
    const rotationSeqRef = useRef(0);
    const pendingRotationRef = useRef<{
      readonly requestId: string;
      readonly nextToken: string;
      readonly documentUpdate: MobileHostToCanvasMessage;
      readonly timer: ReturnType<typeof setTimeout>;
    } | null>(null);
    const [canvasReady, setCanvasReady] = useState(false);
    const [initState, setInitState] = useState<CanvasInitState>("loading");
    const [reloadAttempt, setReloadAttempt] = useState(0);
    const [recoveryExhausted, setRecoveryExhausted] = useState(false);
    const watchdogRef = useRef<ReturnType<typeof createCanvasHandshakeWatchdog> | null>(null);
    const onInitStateChangeRef = useRef(onInitStateChange);

    const updateInitState = useCallback((next: CanvasInitState): void => {
      setInitState(next);
      onInitStateChangeRef.current?.(next);
    }, []);

    const latestPropsRef = useRef({
      document,
      outlineNodes,
      comments,
      bindings,
      mode,
      themePayload: entry.themePayload,
      activeOrigin: entry.activeOrigin,
    });
    const handlersRef = useRef<MobileCanvasHostEventHandlers>({});

    const recordCanvasDraftSnapshot = useCallback(
      (payload: {
        readonly documentId: string;
        readonly markdown: string;
        readonly expectedVersion: number;
      }): void => {
        if (outgoingDirtySnapshotRef.current?.document.id === payload.documentId) {
          outgoingDirtySnapshotRef.current.markdown = payload.markdown;
          outgoingDirtySnapshotRef.current.version = payload.expectedVersion;
        }
        if (
          payload.documentId === latestPropsRef.current.document.id ||
          payload.documentId === lastDraftDocIdRef.current
        ) {
          lastDraftDocIdRef.current = payload.documentId;
          lastCanvasMarkdownRef.current = payload.markdown;
          lastDraftVersionRef.current = payload.expectedVersion;
        }
      },
      [],
    );

    const persistLatestRecoveryDraft = useCallback((reason?: string): void => {
      const isSwitchReason = reason === "doc_switch" || reason === "session_fence_doc_switch";
      const outgoing = isSwitchReason ? outgoingDirtySnapshotRef.current : null;
      if (outgoing) {
        persistRecoveryDraftSnapshot({
          document: outgoing.document,
          latestMarkdown: outgoing.markdown,
          baseVersion: outgoing.version,
          isDirty: outgoing.isDirty,
        });
        return;
      }
      const activeDoc = latestPropsRef.current.document;
      const latestMarkdown =
        lastDraftDocIdRef.current === activeDoc.id
          ? lastCanvasMarkdownRef.current
          : activeDoc.contentMarkdown;
      const baseVersion =
        lastDraftDocIdRef.current === activeDoc.id
          ? lastDraftVersionRef.current
          : activeDoc.version;
      persistRecoveryDraftSnapshot({
        document: activeDoc,
        latestMarkdown,
        baseVersion,
        isDirty: isDirtyRef.current,
      });
    }, []);

    const clearDirtyProbeTimer = useCallback((): void => {
      if (dirtyProbeTimerRef.current !== null) {
        clearTimeout(dirtyProbeTimerRef.current);
        dirtyProbeTimerRef.current = null;
      }
    }, []);

    const triggerBoundedRecovery = useCallback(
      (reason: string): void => {
        persistLatestRecoveryDraft(reason);
        const slot = consumeRecoveryRebuildSlot(recoveryAttemptsRef.current);
        recoveryAttemptsRef.current = slot.nextAttempts;
        if (slot.allowed) {
          retryCanvasLoadRef.current();
          return;
        }
        setRecoveryExhausted(true);
      },
      [persistLatestRecoveryDraft],
    );

    const handleFlushTimeout = useCallback(
      (info: CanvasFlushTimeoutInfo): void => {
        const action = resolveRecoveryTimeoutAction({
          reason: info.reason,
          appState: AppState.currentState,
          unmounted: unmountedRef.current,
          canvasReady: canvasReadyRef.current,
        });
        if (action === "persist_and_recover") {
          triggerBoundedRecovery(info.reason ?? "flush_timeout");
          return;
        }
        persistLatestRecoveryDraft(info.reason);
      },
      [persistLatestRecoveryDraft, triggerBoundedRecovery],
    );

    useLayoutEffect(() => {
      if (dirtyTrackingDocIdRef.current !== document.id && isDirtyRef.current) {
        pendingSwitchFlushDocIdRef.current = dirtyTrackingDocIdRef.current;
        const prevDoc = latestPropsRef.current.document;
        outgoingDirtySnapshotRef.current = {
          document: prevDoc,
          markdown:
            lastDraftDocIdRef.current === prevDoc.id
              ? lastCanvasMarkdownRef.current
              : prevDoc.contentMarkdown,
          version:
            lastDraftDocIdRef.current === prevDoc.id
              ? lastDraftVersionRef.current
              : prevDoc.version,
          isDirty: isDirtyRef.current,
        };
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
      };
      handlersRef.current = pickCanvasHandlers(props, recordCanvasDraftSnapshot);
      fenceActionsRef.current = {
        recordDocReuse: sessionFence.recordDocReuse,
      };
      onInitStateChangeRef.current = onInitStateChange;
      handleFlushTimeoutRef.current = handleFlushTimeout;
    });

    const clearPendingRotation = useCallback((): void => {
      if (pendingRotationRef.current) {
        clearTimeout(pendingRotationRef.current.timer);
        pendingRotationRef.current = null;
      }
    }, []);

    const injectMessageNow = useCallback(
      (message: MobileHostToCanvasMessage, tokenOverride?: string): void => {
        webViewRef.current?.injectJavaScript(
          buildInjectHostMessageScript(message, {
            sessionToken: tokenOverride ?? activeTokenRef.current,
          }),
        );
      },
      [],
    );

    const flushLedger = useMemo(
      () =>
        createCanvasFlushLedger({
          send: (message) => injectMessageNow(message),
          onTimeout: (info) => handleFlushTimeoutRef.current(info),
        }),
      [injectMessageNow],
    );

    const sendMessage = useCallback(
      (message: MobileHostToCanvasMessage): void => {
        if (message.kind === "document_update") {
          lastDraftDocIdRef.current = message.documentId;
          lastCanvasMarkdownRef.current = message.markdown;
          lastDraftVersionRef.current = message.version;
        }
        if (
          !canvasReadyRef.current ||
          !webViewRef.current ||
          pendingRotationRef.current !== null
        ) {
          pendingMessagesRef.current = [...pendingMessagesRef.current.slice(-24), message];
          return;
        }
        injectMessageNow(message);
      },
      [injectMessageNow],
    );

    const flushNow = useCallback(
      (reason?: string): Promise<boolean> => {
        if (!canvasReadyRef.current || !webViewRef.current) return Promise.resolve(false);
        return flushLedger.request(reason);
      },
      [flushLedger],
    );

    useImperativeHandle(ref, () => createCanvasHandle(sendMessage, flushNow), [flushNow, sendMessage]);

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
      switchGenerationRef.current += 1;
      clearPendingRotation();
      clearDirtyProbeTimer();
      dirtyProbeFiredForCycleRef.current = false;
      outgoingDirtySnapshotRef.current = null;
      watchdogRef.current?.clear();
      canvasReadyRef.current = false;
      initializedDocIdRef.current = null;
      handshakeGateRef.current.reset();
      flushLedger.settleAll(false);
      pendingMessagesRef.current = [];
      const freshToken = createMobileBridgeSessionToken();
      activeTokenRef.current = freshToken;
      setUrlBridgeToken(freshToken);
      setCanvasReady(false);
      updateInitState("loading");
      handlersRef.current.onCanvasReset?.();
    }, [clearDirtyProbeTimer, clearPendingRotation, flushLedger, sessionFence.fenceEpoch, updateInitState]);

    useEffect(() => {
      if (!sessionFence.isReusableInStack || !entry.isReadyToMount || initState !== "loading") return;
      const watchdog = createCanvasHandshakeWatchdog(CANVAS_HANDSHAKE_TIMEOUT_MS);
      watchdogRef.current = watchdog;
      watchdog.arm(() => {
        if (!canvasReadyRef.current) updateInitState("timeout");
      });
      return () => {
        watchdog.clear();
        if (watchdogRef.current === watchdog) watchdogRef.current = null;
      };
    }, [entry.isReadyToMount, initState, sessionFence.isReusableInStack, reloadAttempt, updateInitState]);

    const retryCanvasLoad = useCallback((): void => {
      switchGenerationRef.current += 1;
      clearPendingRotation();
      clearDirtyProbeTimer();
      dirtyProbeFiredForCycleRef.current = false;
      watchdogRef.current?.clear();
      canvasReadyRef.current = false;
      initializedDocIdRef.current = null;
      handshakeGateRef.current.reset();
      flushLedger.settleAll(false);
      pendingMessagesRef.current = [];
      const freshToken = createMobileBridgeSessionToken();
      activeTokenRef.current = freshToken;
      setUrlBridgeToken(freshToken);
      setCanvasReady(false);
      updateInitState("loading");
      setReloadAttempt((attempt) => attempt + 1);
      handlersRef.current.onCanvasReset?.();
    }, [clearDirtyProbeTimer, clearPendingRotation, flushLedger, updateInitState]);

    useLayoutEffect(() => {
      retryCanvasLoadRef.current = retryCanvasLoad;
    }, [retryCanvasLoad]);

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
          !canvasReadyRef.current ||
          !isDirtyRef.current ||
          AppState.currentState !== "active"
        ) {
          return;
        }
        dirtyProbeFiredForCycleRef.current = true;
        void flushLedger.request(DIRTY_LIVENESS_PROBE_REASON);
      }, DIRTY_LIVENESS_PROBE_DELAY_MS);
      return clearDirtyProbeTimer;
    }, [canvasReady, clearDirtyProbeTimer, fenceReusable, flushLedger, isDirty]);

    useEffect(() => {
      if (canvasReady && initializedDocIdRef.current === document.id) {
        sendMessage({ kind: "theme_change", theme: entry.themePayload });
      }
    }, [canvasReady, document.id, entry.themePayload, sendMessage]);

    useEffect(() => {
      if (canvasReady && initializedDocIdRef.current === document.id) {
        sendMessage({ kind: "set_mode", mode, preserveScroll: true });
      }
    }, [canvasReady, document.id, mode, sendMessage]);

    const updateSig = useMemo(
      () => buildUpdateSignature({ document, outlineNodes, comments, bindings }),
      [bindings, comments, document, outlineNodes],
    );

    useEffect(() => {
      if (!canvasReady || !fenceReusable) return;
      if (initializedDocIdRef.current !== document.id) {
        const outgoingDocId = initializedDocIdRef.current;
        const hadInitialized = outgoingDocId !== null;
        const dirtyAtSwitch =
          isDirtyRef.current ||
          (outgoingDocId !== null && pendingSwitchFlushDocIdRef.current === outgoingDocId);
        pendingSwitchFlushDocIdRef.current = null;
        const targetMode = latestPropsRef.current.mode;
        initializedDocIdRef.current = document.id;
        lastDraftDocIdRef.current = document.id;
        lastCanvasMarkdownRef.current = document.contentMarkdown;
        lastDraftVersionRef.current = document.version;
        lastUpdateSigRef.current = updateSig;
        if (!hadInitialized) {
          injectMessageNow(
            toMobileCanvasInitMessage({
              document,
              theme: latestPropsRef.current.themePayload,
              mode: targetMode,
              bindings,
              comments,
              outlineNodes,
            }),
          );
          return;
        }
        const gen = ++switchGenerationRef.current;
        clearPendingRotation();
        const updateMessage = toMobileCanvasDocumentUpdateMessage({
          document,
          mode: targetMode,
          bindings,
          comments,
          outlineNodes,
        });
        void (async () => {
          if (dirtyAtSwitch) {
            await flushLedger.request("session_fence_doc_switch");
          }
          await handlersRef.current.onBeforeDocumentSwitch?.(outgoingDocId, document.id);
          if (
            unmountedRef.current ||
            switchGenerationRef.current !== gen ||
            !canvasReadyRef.current ||
            !webViewRef.current
          ) {
            return;
          }
          outgoingDirtySnapshotRef.current = null;
          const nextToken = createMobileBridgeSessionToken();
          rotationSeqRef.current += 1;
          const requestId = `rot_${rotationSeqRef.current}`;
          const timer = setTimeout(() => {
            if (pendingRotationRef.current?.requestId === requestId) {
              pendingRotationRef.current = null;
              retryCanvasLoad();
            }
          }, 1500);
          pendingRotationRef.current = {
            requestId,
            nextToken,
            documentUpdate: updateMessage,
            timer,
          };
          fenceActionsRef.current.recordDocReuse(outgoingDocId, document.id);
          injectMessageNow({
            kind: "rotate_session_token",
            sessionToken: nextToken,
            requestId,
          });
        })();
        return;
      }
      if (updateSig === lastUpdateSigRef.current) return;
      if (isDirtyRef.current && document.contentMarkdown === lastCanvasMarkdownRef.current) return;
      lastUpdateSigRef.current = updateSig;
      lastDraftDocIdRef.current = document.id;
      lastCanvasMarkdownRef.current = document.contentMarkdown;
      lastDraftVersionRef.current = document.version;
      sendMessage(
        toMobileCanvasDocumentUpdateMessage({
          document,
          mode: latestPropsRef.current.mode,
          bindings,
          comments,
          outlineNodes,
        }),
      );
    }, [
      bindings,
      canvasReady,
      clearPendingRotation,
      comments,
      document,
      flushLedger,
      injectMessageNow,
      outlineNodes,
      fenceReusable,
      retryCanvasLoad,
      sendMessage,
      updateSig,
    ]);

    useEffect(() => {
      const sub = AppState.addEventListener("change", (nextState) => {
        if ((nextState === "background" || nextState === "inactive") && isDirtyRef.current) {
          void flushNow("appstate_background");
          return;
        }
        // A background flush that never acked (frozen canvas JS thread) leaves the draft unsaved:
        // retry once the JS thread resumes instead of silently dropping the user's edits.
        if (nextState === "active" && isDirtyRef.current) {
          void flushNow("appstate_resume_retry");
        }
      });
      return () => {
        sub.remove();
        clearDirtyProbeTimer();
        // Unmount destroys the WebView before any injected flush can run, so the ack-gated flush
        // resolves as unacknowledged here and the crash-draft fallback persists the latest draft.
        if (isDirtyRef.current) void flushNow("unmount");
        clearPendingRotation();
        flushLedger.settleAll(false);
      };
    }, [clearDirtyProbeTimer, clearPendingRotation, flushLedger, flushNow]);

    const handleWebMessage = useCallback(
      (event: WebViewMessageEvent): void => {
        try {
          dispatchMobileCanvasToHostMessage(event.nativeEvent.data, {
            ...handlersRef.current,
            onFlushAck: (ack) => {
              flushLedger.acknowledge(ack.requestId);
              handlersRef.current.onFlushAck?.(ack);
            },
            onBridgeAuthMismatch: (mismatch) => {
              handlersRef.current.onBridgeAuthMismatch?.(mismatch);
              if (!unmountedRef.current && AppState.currentState === "active") {
                triggerBoundedRecovery("bridge_auth_mismatch");
              }
            },
            onSessionTokenRotated: (ack) => {
              const pending = pendingRotationRef.current;
              if (!pending || pending.requestId !== ack.requestId) return;
              clearTimeout(pending.timer);
              pendingRotationRef.current = null;
              if (!ack.ok) {
                retryCanvasLoad();
                return;
              }
              activeTokenRef.current = pending.nextToken;
              injectMessageNow(pending.documentUpdate, pending.nextToken);
              const queued = pendingMessagesRef.current;
              pendingMessagesRef.current = [];
              for (const message of queued) {
                injectMessageNow(message, pending.nextToken);
              }
              handlersRef.current.onSessionTokenRotated?.(ack);
            },
            onRuntimeError: (runtimeError) => {
              clearPendingRotation();
              watchdogRef.current?.clear();
              canvasReadyRef.current = false;
              initializedDocIdRef.current = null;
              handshakeGateRef.current.reset();
              flushLedger.settleAll(false);
              setCanvasReady(false);
              updateInitState("error");
              handlersRef.current.onCanvasReset?.();
              onLoadError?.(runtimeError.error);
            },
            onReady: (readyDocId) => {
              watchdogRef.current?.clear();
              const snap = latestPropsRef.current;
              // Depth-in-depth for DEF-01: a replayed `ready` inside one page/document cycle is
              // absorbed here, so a duplicate handshake can never re-send `hello` + `init` and wipe
              // the canvas's live dirty buffer. A real reload resets the gate in `onLoadStart`.
              const plan = planCanvasHandshake({
                gate: handshakeGateRef.current,
                readyDocumentId: readyDocId,
                sessionToken: activeTokenRef.current,
                init: toMobileCanvasInitMessage({
                  document: snap.document,
                  theme: snap.themePayload,
                  mode: snap.mode,
                  bindings: snap.bindings,
                  comments: snap.comments,
                  outlineNodes: snap.outlineNodes,
                }),
                queued: pendingMessagesRef.current,
              });
              if (!plan.accept) return;
              if (snap.activeOrigin) sessionFence.markPrewarmed(snap.activeOrigin);
              initializedDocIdRef.current = snap.document.id;
              if (!isDirtyRef.current || lastDraftDocIdRef.current !== snap.document.id) {
                lastDraftDocIdRef.current = snap.document.id;
                lastCanvasMarkdownRef.current = snap.document.contentMarkdown;
                lastDraftVersionRef.current = snap.document.version;
              }
              lastUpdateSigRef.current = buildUpdateSignature(snap);
              pendingMessagesRef.current = [];
              for (const message of [...plan.messages, ...plan.drained]) injectMessageNow(message);
              canvasReadyRef.current = true;
              setCanvasReady(true);
              updateInitState("ready");
              handlersRef.current.onReady?.(readyDocId);
            },
          });
        } catch {
          /* Malformed untrusted WebView payloads are dropped at the bridge boundary. */
        }
      },
      [
        clearPendingRotation,
        flushLedger,
        injectMessageNow,
        onLoadError,
        retryCanvasLoad,
        sessionFence,
        triggerBoundedRecovery,
        updateInitState,
      ],
    );

    const canvasBg =
      theme.paperMode === "sepia" ? theme.colors.paper.background : theme.colors.canvas;

    // Security & lifecycle gate: immediately destroy/unmount the WebView on app background,
    // workspace switch, sign-out, or 401 TOKEN_REVOKED so zero cross-account residue stays alive.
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
          // Hardware layer keeps the WebView's GPU content cached as a HWUI texture layer so
          // InkadeAndroidGlassTargetView hostNode replay never re-rasterizes Chromium tiles.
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
          onLoadStart={() => {
            // A loading page (reload / origin switch / crash recovery) starts a new handshake
            // cycle: drop the ready claim and settle flushes the dead context can never ack.
            clearPendingRotation();
            clearDirtyProbeTimer();
            dirtyProbeFiredForCycleRef.current = false;
            canvasReadyRef.current = false;
            initializedDocIdRef.current = null;
            handshakeGateRef.current.reset();
            flushLedger.settleAll(false);
            setCanvasReady(false);
            updateInitState("loading");
            handlersRef.current.onCanvasReset?.();
          }}
          onMessage={handleWebMessage}
          onError={(evt) => {
            if (!canvasReadyRef.current) updateInitState("error");
            onLoadError?.(evt.nativeEvent.description || t("mobile.offline.bannerOffline"));
          }}
          onHttpError={(evt) => {
            if (!canvasReadyRef.current && evt.nativeEvent.statusCode >= 400) {
              updateInitState("error");
              onLoadError?.(evt.nativeEvent.description || String(evt.nativeEvent.statusCode));
            }
          }}
        />
        {recoveryExhausted ? (
          <View
            testID="editor-canvas-recovery-warning"
            accessibilityRole="alert"
            style={[
              styles.recoveryBanner,
              {
                backgroundColor: theme.colors.warningWash,
                borderBottomColor: theme.colors.warningBorder,
              },
            ]}
          >
            <Text style={[styles.recoveryText, { color: theme.colors.foreground }]}>
              {t("mobile.editor.recoveryUnsavedBanner")}
            </Text>
            <Pressable
              testID="editor-canvas-recovery-retry"
              accessibilityRole="button"
              onPress={handleManualRetry}
              style={({ pressed }) => [
                styles.recoveryRetryButton,
                {
                  backgroundColor: pressed
                    ? theme.colors.actionTintSubtle
                    : theme.colors.actionTint,
                },
              ]}
            >
              <Text style={[styles.recoveryRetryLabel, { color: theme.colors.actionTintOnSolid }]}>
                {t("mobile.editor.retryLoad")}
              </Text>
            </Pressable>
          </View>
        ) : null}
        {!canvasReady && initState === "loading" ? firstFrameVeil : null}
        {!canvasReady && (initState === "timeout" || initState === "error") ? (
          <View
            testID="editor-canvas-init-error"
            style={[styles.initOverlay, { backgroundColor: canvasBg }]}
          >
            <Text style={[styles.initTitle, { color: theme.colors.foreground }]}>
              {t(
                initState === "timeout"
                  ? "mobile.editor.initTimeoutTitle"
                  : "mobile.editor.initFailedTitle",
              )}
            </Text>
            <Text style={[styles.initDescription, { color: theme.colors.mutedForeground }]}>
              {t(
                initState === "timeout"
                  ? "mobile.editor.initTimeoutDesc"
                  : "mobile.editor.initFailedDesc",
              )}
            </Text>
            <Pressable
              testID="editor-canvas-retry"
              accessibilityRole="button"
              onPress={handleManualRetry}
              style={({ pressed }) => [
                styles.retryButton,
                { backgroundColor: pressed ? theme.colors.actionTintSubtle : theme.colors.actionTint },
              ]}
            >
              <Text style={[styles.retryLabel, { color: theme.colors.actionTintOnSolid }]}>
                {t("mobile.editor.retryLoad")}
              </Text>
            </Pressable>
          </View>
        ) : null}
      </View>
    );
  },
);

const styles = StyleSheet.create({
  container: { flex: 1, position: "relative" },
  webView: { flex: 1 },
  initOverlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 28,
    gap: 10,
  },
  initTitle: {
    fontSize: 16,
    fontWeight: "600",
    textAlign: "center",
  },
  initDescription: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
  },
  retryButton: {
    marginTop: 6,
    minHeight: 44,
    paddingHorizontal: 18,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  retryLabel: {
    fontSize: 14,
    fontWeight: "600",
  },
  recoveryBanner: {
    position: "absolute",
    top: 0,
    right: 0,
    left: 0,
    zIndex: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  recoveryText: {
    flex: 1,
    fontSize: 12.5,
    lineHeight: 17,
  },
  recoveryRetryButton: {
    minHeight: 36,
    paddingHorizontal: 12,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  recoveryRetryLabel: {
    fontSize: 13,
    fontWeight: "600",
  },
});
