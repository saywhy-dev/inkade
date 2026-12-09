import {
  MOBILE_BRIDGE_PROTOCOL_VERSION,
  type MobileCanvasThemePayload,
  type MobileHostToCanvasMessage,
} from "@inkade/core";
import type { ArticleEditorHandle } from "@inkade/editor/article";
import type React from "react";
import { useEffect, useLayoutEffect, useState } from "react";
import type { MobileFindController } from "./mobile-editor-find.ts";
import {
  applyMobileCanvasTheme,
  isPreloadDocId,
  MOBILE_PRELOAD_DOC_ID,
  parseInitialThemeFromSearch,
  postMobileCanvasMessage,
  registerMobileCanvasBridge,
  resolveMobileBridgeSessionToken,
  type MobileCanvasDocumentState,
} from "./mobile-editor-protocol.ts";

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
  readonly effectiveTheme: "light" | "dark";
} {
  const [theme, setTheme] = useState<MobileCanvasThemePayload>(() =>
    parseInitialThemeFromSearch(
      typeof window !== "undefined" ? window.location.search : undefined,
    ),
  );
  const [effectiveTheme, setEffectiveTheme] = useState<"light" | "dark">(() =>
    theme.surface === "dark" || theme.surface === "dark-dimmed" ? "dark" : "light",
  );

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
      delete root.dataset.mobileSkin;
      root.style.removeProperty("--inkade-mobile-font-scale");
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

  useEffect(() => {
    const cleanup = registerMobileCanvasBridge(handleIncomingHostMessage);
    const readyDocId = isPreloadDocId(initialDocId) ? MOBILE_PRELOAD_DOC_ID : initialDocId;
    const sessionToken = resolveMobileBridgeSessionToken(window.location.search);
    postMobileCanvasMessage({
      kind: "ready",
      documentId: readyDocId,
      protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
      ...(sessionToken ? { sessionToken } : {}),
    });
    return cleanup;
  }, [handleIncomingHostMessage, initialDocId]);

  return { theme, setTheme, effectiveTheme };
}
