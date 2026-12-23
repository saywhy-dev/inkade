import type { EffectiveTheme } from "@inkade/core/pure";
import {
  MOBILE_BRIDGE_PROTOCOL_VERSION,
  MOBILE_SURFACE_THEMES,
} from "@inkade/core/pure";
import type { MobileCanvasThemePayload, MobileHostToCanvasMessage } from "@inkade/core";
import type { ArticleEditorHandle } from "@inkade/editor/article";
import type React from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MobileFindController } from "./mobile-editor-find.ts";
import { clearKeyboardInset } from "./mobile-editor-keyboard-inset.ts";
import {
  applyMobileCanvasTheme,
  isPreloadDocId,
  MOBILE_PRELOAD_DOC_ID,
  parseInitialThemeFromSearch,
  postMobileCanvasMessage,
  registerMobileCanvasBridge,
  registerMobileCanvasNativeSink,
  resolveMobileBridgeSessionToken,
  type MobileCanvasDocumentState,
} from "./bridge-contract.ts";

export interface UseMobileEditorHostSyncParams {
  readonly initialDocId: string;
  readonly state: MobileCanvasDocumentState;
  readonly latestStateRef: React.RefObject<{ readonly state: MobileCanvasDocumentState }>;
  readonly canvasRootRef: React.RefObject<HTMLDivElement | null>;
  readonly articleEditorRef: React.RefObject<ArticleEditorHandle | null>;
  readonly findControllerRef: React.RefObject<MobileFindController>;
  readonly handleIncomingHostMessage: (msg: MobileHostToCanvasMessage) => void;
}

function closeMobileFindOnUnmount(
  findController: MobileFindController,
  canvasRootRef: React.RefObject<HTMLDivElement | null>,
  latestStateRef: React.RefObject<{ readonly state: MobileCanvasDocumentState }>,
  articleEditorRef: React.RefObject<ArticleEditorHandle | null>,
): void {
  const { state: latestState } = latestStateRef.current;
  findController.close(
    {
      canvasRoot: canvasRootRef.current,
      documentKind: latestState.documentKind,
      mode: latestState.mode,
      articleHandle: articleEditorRef.current,
    },
    { silent: true },
  );
}

export function useMobileEditorHostSync({
  initialDocId,
  state,
  latestStateRef,
  canvasRootRef,
  articleEditorRef,
  findControllerRef,
  handleIncomingHostMessage,
}: UseMobileEditorHostSyncParams): {
  readonly theme: MobileCanvasThemePayload;
  readonly setTheme: React.Dispatch<React.SetStateAction<MobileCanvasThemePayload>>;
  readonly effectiveTheme: EffectiveTheme;
} {
  const [theme, setTheme] = useState<MobileCanvasThemePayload>(() =>
    parseInitialThemeFromSearch(
      typeof window !== "undefined" ? window.location.search : undefined,
    ),
  );
  const [effectiveTheme, setEffectiveTheme] = useState<EffectiveTheme>(() =>
    theme.surface === MOBILE_SURFACE_THEMES.byKey.Dark ||
    theme.surface === MOBILE_SURFACE_THEMES.byKey.DarkDimmed
      ? "dark"
      : "light",
  );

  // Always dispatch through the newest handler while the handshake effect stays mount-scoped.
  const handlerRef = useRef(handleIncomingHostMessage);
  useLayoutEffect(() => {
    handlerRef.current = handleIncomingHostMessage;
  }, [handleIncomingHostMessage]);

  useLayoutEffect(() => {
    setEffectiveTheme(applyMobileCanvasTheme(theme));
  }, [theme]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    const findController = findControllerRef.current;
    root.dataset.mobileEditor = "true";
    return () => {
      closeMobileFindOnUnmount(findController, canvasRootRef, latestStateRef, articleEditorRef);
      delete root.dataset.mobileEditor;
      delete root.dataset.mobileFontSize;
      root.style.removeProperty("--inkade-mobile-font-scale");
      clearKeyboardInset(root);
    };
  }, [articleEditorRef, canvasRootRef, findControllerRef, latestStateRef]);

  useEffect(() => {
    const activeQuery = findControllerRef.current.getQuery();
    if (!activeQuery || !state.hasReceivedDocument) return;
    findControllerRef.current.setQuery(activeQuery, {
      canvasRoot: canvasRootRef.current,
      documentKind: state.documentKind,
      mode: state.mode,
      articleHandle: articleEditorRef.current,
    });
  }, [
    articleEditorRef,
    canvasRootRef,
    findControllerRef,
    state.documentId,
    state.documentKind,
    state.hasReceivedDocument,
    state.mode,
  ]);

  // One handshake per mounted canvas / document cycle. The ready emission must never depend on
  // re-render churn: a repeated `ready` makes the native host reply `hello` + `init`, which would
  // reset dirty state, local outline nodes, and quietly cancel the 650ms autosave debounce.
  useEffect(() => {
    const cleanupBridge = registerMobileCanvasBridge((message) => handlerRef.current(message));
    const cleanupSink = registerMobileCanvasNativeSink();
    const readyDocId = isPreloadDocId(initialDocId) ? MOBILE_PRELOAD_DOC_ID : initialDocId;
    const sessionToken = resolveMobileBridgeSessionToken(window.location.search);
    postMobileCanvasMessage({
      kind: "ready",
      documentId: readyDocId,
      protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
      ...(sessionToken ? { sessionToken } : {}),
    });
    return () => {
      cleanupBridge();
      cleanupSink();
    };
  }, [initialDocId]);

  return { theme, setTheme, effectiveTheme };
}
