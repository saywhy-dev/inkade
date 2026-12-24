import type {
  AdeThreadBinding,
  EntityCommentId,
  OutlineNode,
  OutlineNodeId,
} from "@inkade/core";
import type {
  MobileCanvasSelectionState,
  MobileCanvasTrigger,
  MobileSelectionIntent,
} from "@inkade/core/pure";
import type { ArticleEditorHandle } from "@inkade/editor/article";
import type { ProseMirrorOutlineEditorHandle } from "@inkade/editor/outline";
import type React from "react";
import { useCallback, useMemo } from "react";
import { useDebounceCallback } from "usehooks-ts";
import {
  detectArticleTriggerFromHandle,
  readArticleSelectionState,
} from "./mobile-editor-article-commands.ts";
import {
  detectOutlineTriggerFromDom,
  readOutlineSelectionState,
} from "./mobile-editor-outline-selection.ts";
import {
  isPreloadDocId,
  postMobileCanvasMessage,
  postMobileCanvasRequestEditMode,
  type MobileCanvasDocumentState,
} from "./bridge-contract.ts";
import { DOCUMENT_KINDS, MOBILE_CANVAS_MODES, CORE_ENTITY_TYPES } from "@inkade/core/pure";

const SELECTION_STATE_DEBOUNCE_MS = 60;

export interface MobileEditorLatestSnapshot {
  readonly state: MobileCanvasDocumentState;
  readonly focusRootId: OutlineNodeId | null;
  readonly isDirty: boolean;
  readonly t: (key: "common.untitled") => string;
}

const EMPTY_OUTLINE_HISTORY_STATE = { canUndo: false, canRedo: false } as const;

function readCurrentCanvasSelection(
  snapshot: MobileEditorLatestSnapshot,
  canvasRoot: HTMLDivElement | null,
  articleHandle: ArticleEditorHandle | null,
  outlineHandle: ProseMirrorOutlineEditorHandle | null,
  localOutlineNodes: readonly OutlineNode[],
): {
  readonly nextState: MobileCanvasSelectionState;
  readonly nextTrigger: MobileCanvasTrigger | null;
} {
  const { state: current, focusRootId, isDirty, t } = snapshot;
  if (current.documentKind === DOCUMENT_KINDS.byKey.Outline) {
    return {
      nextState: readOutlineSelectionState({
        container: canvasRoot,
        outlineNodes: localOutlineNodes,
        focusRootId,
        rootTitle: current.title,
        untitledLabel: t("common.untitled"),
        historyState: outlineHandle?.readHistoryState() ?? EMPTY_OUTLINE_HISTORY_STATE,
        isDirty,
      }),
      nextTrigger: detectOutlineTriggerFromDom(canvasRoot),
    };
  }
  return {
    nextState: readArticleSelectionState(articleHandle, isDirty),
    nextTrigger: detectArticleTriggerFromHandle(articleHandle),
  };
}

export function useMobileEditorHostCallbacks(
  latestRef: React.RefObject<MobileEditorLatestSnapshot>,
) {
  const handleNavigateWikilink = useCallback((target: string): void => {
    const trimmed = target.trim();
    if (!trimmed) return;
    postMobileCanvasMessage({ kind: "navigate_wikilink", target: trimmed });
  }, []);

  const handleOpenBinding = useCallback((binding: AdeThreadBinding): void => {
    postMobileCanvasMessage({
      kind: "open_ade_binding",
      bindingId: binding.id,
      deepLink: binding.deepLink,
    });
  }, []);

  const handleOpenMarginaliaSheet = useCallback(
    (commentId?: EntityCommentId): void => {
      const { state: current } = latestRef.current;
      if (!current.hasReceivedDocument || isPreloadDocId(current.documentId)) return;
      postMobileCanvasMessage({
        kind: "open_marginalia_sheet",
        documentId: current.documentId,
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        entityId: current.documentId,
        ...(commentId ? { commentId } : {}),
      });
    },
    [latestRef],
  );

  const handleDispatchSelection = useCallback(
    (quote: string, intent?: MobileSelectionIntent): void => {
      const trimmed = quote.trim();
      const { state: current } = latestRef.current;
      if (!trimmed || !current.hasReceivedDocument || isPreloadDocId(current.documentId)) return;
      postMobileCanvasMessage({
        kind: "dispatch_selection",
        quote: trimmed,
        documentId: current.documentId,
        ...(intent ? { intent } : {}),
      });
    },
    [latestRef],
  );

  const handleRequestEditMode = useCallback((): void => {
    const { state: current } = latestRef.current;
    if (!current.hasReceivedDocument || isPreloadDocId(current.documentId)) return;
    if (
      current.mode !== MOBILE_CANVAS_MODES.byKey.Read ||
      (current.documentKind !== DOCUMENT_KINDS.byKey.Article && current.documentKind !== DOCUMENT_KINDS.byKey.Outline)
    ) {
      return;
    }
    postMobileCanvasRequestEditMode(current.documentId);
  }, [latestRef]);

  const handleCopyText = useCallback((text: string): void => {
    postMobileCanvasMessage({ kind: "copy_text", text });
  }, []);

  const handleOpenExternalUrl = useCallback((url: string): void => {
    postMobileCanvasMessage({ kind: "open_external_url", url });
  }, []);

  return useMemo(
    () => ({
      handleNavigateWikilink,
      handleOpenBinding,
      handleOpenMarginaliaSheet,
      handleDispatchSelection,
      handleRequestEditMode,
      handleCopyText,
      handleOpenExternalUrl,
    }),
    [
      handleCopyText,
      handleDispatchSelection,
      handleNavigateWikilink,
      handleOpenBinding,
      handleOpenMarginaliaSheet,
      handleOpenExternalUrl,
      handleRequestEditMode,
    ],
  );
}

export function useMobileEditorSelectionActions(params: {
  readonly latestRef: React.RefObject<MobileEditorLatestSnapshot>;
  readonly canvasRootRef: React.RefObject<HTMLDivElement | null>;
  readonly articleEditorRef: React.RefObject<ArticleEditorHandle | null>;
  readonly activeTriggerRef: React.RefObject<MobileCanvasTrigger | null>;
  readonly lastSelectionJsonRef: React.RefObject<string>;
  readonly lastTriggerJsonRef: React.RefObject<string>;
  readonly lastDirtyEmittedRef: React.RefObject<boolean>;
  readonly localOutlineNodesRef: React.RefObject<readonly OutlineNode[]>;
  readonly outlineEditorRef: React.RefObject<ProseMirrorOutlineEditorHandle | null>;
  readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
}) {
  const {
    latestRef,
    canvasRootRef,
    articleEditorRef,
    outlineEditorRef,
    activeTriggerRef,
    lastSelectionJsonRef,
    lastTriggerJsonRef,
    lastDirtyEmittedRef,
    localOutlineNodesRef,
    setIsDirty,
  } = params;

  const emitDirtyState = useCallback(
    (documentId: string, dirty: boolean): void => {
      setIsDirty(dirty);
      if (!documentId || isPreloadDocId(documentId)) return;
      if (lastDirtyEmittedRef.current === dirty) return;
      lastDirtyEmittedRef.current = dirty;
      postMobileCanvasMessage({ kind: "dirty_state", documentId, dirty });
    },
    [lastDirtyEmittedRef, setIsDirty],
  );

  const clearActiveTrigger = useCallback((): void => {
    if (activeTriggerRef.current !== null) {
      activeTriggerRef.current = null;
      lastTriggerJsonRef.current = "";
      postMobileCanvasMessage({ kind: "trigger_close" });
    }
  }, [activeTriggerRef, lastTriggerJsonRef]);

  const emitSelectionAndTriggerNow = useCallback((): void => {
    const snapshot = latestRef.current;
    if (!snapshot.state.hasReceivedDocument || snapshot.state.mode !== MOBILE_CANVAS_MODES.byKey.Edit) {
      clearActiveTrigger();
      return;
    }

    const { nextState, nextTrigger } = readCurrentCanvasSelection(
      snapshot,
      canvasRootRef.current,
      articleEditorRef.current,
      outlineEditorRef.current,
      localOutlineNodesRef.current,
    );

    const selectionJson = JSON.stringify(nextState);
    if (selectionJson !== lastSelectionJsonRef.current) {
      lastSelectionJsonRef.current = selectionJson;
      postMobileCanvasMessage({ kind: "selection_state", state: nextState });
    }

    const triggerJson = nextTrigger ? JSON.stringify(nextTrigger) : "";
    if (triggerJson !== lastTriggerJsonRef.current) {
      lastTriggerJsonRef.current = triggerJson;
      activeTriggerRef.current = nextTrigger;
      if (nextTrigger) {
        postMobileCanvasMessage({ kind: "trigger_open", trigger: nextTrigger });
      } else {
        postMobileCanvasMessage({ kind: "trigger_close" });
      }
    }
  }, [
    activeTriggerRef,
    articleEditorRef,
    canvasRootRef,
    clearActiveTrigger,
    lastSelectionJsonRef,
    lastTriggerJsonRef,
    latestRef,
    localOutlineNodesRef,
    outlineEditorRef,
  ]);

  const scheduleSelectionAndTriggerEmit = useDebounceCallback(
    emitSelectionAndTriggerNow,
    SELECTION_STATE_DEBOUNCE_MS,
  );

  const handleClearTriggerOnModeExit = useCallback((): void => {
    scheduleSelectionAndTriggerEmit.cancel();
    clearActiveTrigger();
  }, [clearActiveTrigger, scheduleSelectionAndTriggerEmit]);

  return useMemo(
    () => ({
      emitDirtyState,
      clearActiveTrigger,
      scheduleSelectionAndTriggerEmit,
      handleClearTriggerOnModeExit,
    }),
    [clearActiveTrigger, emitDirtyState, handleClearTriggerOnModeExit, scheduleSelectionAndTriggerEmit],
  );
}
