import type { OutlineNode } from "@inkade/core";
import type {
  MobileCanvasMode,
  MobileCanvasThemePayload,
  MobileCanvasTrigger,
  MobileScrollAnchor,
} from "@inkade/core/pure";
import type { ArticleEditorHandle, ArticleSelectionRange } from "@inkade/editor/article";
import type { ProseMirrorOutlineEditorHandle } from "@inkade/editor/outline";
import type React from "react";
import { useCallback, useMemo, useRef } from "react";
import { createMobileFindController } from "./mobile-editor-find.ts";
import { createDirtySaveGuard, createScrollDirectionTracker } from "./mobile-editor-guards.ts";

export function useMobileEditorBridgeRefs() {
  const canvasRootRef = useRef<HTMLDivElement | null>(null);
  const articleEditorRef = useRef<ArticleEditorHandle | null>(null);
  const outlineEditorRef = useRef<ProseMirrorOutlineEditorHandle | null>(null);
  const dirtySaveGuardRef = useRef(createDirtySaveGuard());
  const scrollTrackerRef = useRef(createScrollDirectionTracker());
  const findControllerRef = useRef(createMobileFindController());
  const activeTriggerRef = useRef<MobileCanvasTrigger | null>(null);
  const imeSuppressedRef = useRef<boolean>(false);
  const lastArticleSelectionRef = useRef<ArticleSelectionRange | null>(null);
  const keyboardInsetPxRef = useRef<number>(0);
  const lastSelectionJsonRef = useRef<string>("");
  const lastTriggerJsonRef = useRef<string>("");
  const lastTocJsonRef = useRef<string>("");
  const lastDirtyEmittedRef = useRef<boolean>(false);
  const lastProgressEmittedRef = useRef<number>(-1);
  const latestMarkdownRef = useRef<string>("");
  const localOutlineNodesRef = useRef<readonly OutlineNode[]>([]);
  const setThemeRef = useRef<React.Dispatch<React.SetStateAction<MobileCanvasThemePayload>>>(() => {});
  const pendingScrollAnchorRef = useRef<{
    readonly targetMode: MobileCanvasMode;
    readonly anchor: MobileScrollAnchor;
  } | null>(null);

  const resetTransientBridgeCursors = useCallback((): void => {
    lastSelectionJsonRef.current = "";
    lastTriggerJsonRef.current = "";
    lastTocJsonRef.current = "";
    lastProgressEmittedRef.current = -1;
    activeTriggerRef.current = null;
    lastArticleSelectionRef.current = null;
    pendingScrollAnchorRef.current = null;
    scrollTrackerRef.current.reset(0);
    if (canvasRootRef.current) {
      canvasRootRef.current.scrollTop = 0;
    }
    if (typeof document !== "undefined") {
      if (document.documentElement) document.documentElement.scrollTop = 0;
      if (document.body) document.body.scrollTop = 0;
    }
    if (typeof window !== "undefined") {
      window.scrollTo?.(0, 0);
    }
  }, []);

  return useMemo(
    () => ({
      canvasRootRef,
      articleEditorRef,
      outlineEditorRef,
      dirtySaveGuardRef,
      scrollTrackerRef,
      findControllerRef,
      activeTriggerRef,
      imeSuppressedRef,
      lastArticleSelectionRef,
      keyboardInsetPxRef,
      lastSelectionJsonRef,
      lastTriggerJsonRef,
      lastTocJsonRef,
      lastDirtyEmittedRef,
      lastProgressEmittedRef,
      latestMarkdownRef,
      localOutlineNodesRef,
      pendingScrollAnchorRef,
      setThemeRef,
      resetTransientBridgeCursors,
    }),
    [
      activeTriggerRef,
      articleEditorRef,
      canvasRootRef,
      dirtySaveGuardRef,
      findControllerRef,
      imeSuppressedRef,
      lastArticleSelectionRef,
      keyboardInsetPxRef,
      lastDirtyEmittedRef,
      lastProgressEmittedRef,
      lastSelectionJsonRef,
      lastTocJsonRef,
      lastTriggerJsonRef,
      latestMarkdownRef,
      localOutlineNodesRef,
      outlineEditorRef,
      pendingScrollAnchorRef,
      resetTransientBridgeCursors,
      scrollTrackerRef,
      setThemeRef,
    ],
  );
}

export type MobileEditorBridgeRefs = ReturnType<typeof useMobileEditorBridgeRefs>;
