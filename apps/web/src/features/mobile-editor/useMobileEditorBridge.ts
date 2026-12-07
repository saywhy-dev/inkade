import {
  asDocumentId,
  type AdeThreadBinding,
  type BatchOutlineNodesResult,
  type DocumentHighlight,
  type DocumentId,
  type DocumentRecord,
  type HighlightId,
  type MobileCanvasSelectionState,
  type MobileCanvasThemePayload,
  type MobileCanvasTocHeading,
  type MobileCanvasTrigger,
  type MobileHostToCanvasMessage,
  type OutlineBatchOperation,
  type OutlineNode,
  type OutlineNodeId,
} from "@inkade/core";
import type { ArticleEditorHandle } from "@inkade/editor/article";
import type { ProseMirrorOutlineEditorHandle } from "@inkade/editor/outline";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeClient } from "@inkade/sdk/react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useDebounceCallback } from "usehooks-ts";
import { getStoredBearerToken } from "../../lib/api.ts";
import { isBundledMobileRpcBridge } from "../../lib/mobile-shell.ts";
import {
  detectArticleTriggerFromEditor,
  findArticleTipTapEditor,
  readArticleSelectionState,
} from "./mobile-editor-article-commands.ts";
import { dispatchMobileHostMessage } from "./mobile-editor-host-dispatch.ts";
import {
  applyOutlineBatchOpsLocally,
  serializeOutlineNodesToMarkdown,
  toMobileCanvasBindings,
  toMobileCanvasDocumentRecord,
  toMobileCanvasHighlights,
} from "./mobile-editor-mappers.ts";
import {
  detectOutlineTriggerFromDom,
  readOutlineSelectionState,
} from "./mobile-editor-outline-commands.ts";
import {
  applyMobileCanvasTheme,
  createDirtySaveGuard,
  createInitialCanvasDocumentState,
  createScrollDirectionTracker,
  extractTocHeadings,
  isPreloadDocId,
  MOBILE_PRELOAD_DOC_ID,
  parseInitialThemeFromSearch,
  postMobileCanvasMessage,
  registerMobileCanvasBridge,
  type MobileCanvasDocumentState,
} from "./mobile-editor-protocol.ts";
import { useMobileEditorListeners } from "./useMobileEditorListeners.ts";

const ARTICLE_AUTOSAVE_DEBOUNCE_MS = 650;
const SELECTION_STATE_DEBOUNCE_MS = 60;

export interface MobileEditorBridgeController {
  readonly state: MobileCanvasDocumentState;
  readonly theme: MobileCanvasThemePayload;
  readonly effectiveTheme: "light" | "dark";
  readonly docRecord: DocumentRecord;
  readonly highlights: readonly DocumentHighlight[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly outlineNodes: readonly OutlineNode[];
  readonly tocHeadings: readonly MobileCanvasTocHeading[];
  readonly focusRootId: OutlineNodeId | null;
  readonly isDirty: boolean;
  readonly canvasRootRef: React.RefObject<HTMLDivElement | null>;
  readonly articleEditorRef: React.RefObject<ArticleEditorHandle | null>;
  readonly outlineEditorRef: React.RefObject<ProseMirrorOutlineEditorHandle | null>;
  readonly handleArticleChangeMarkdown: (nextMarkdown: string) => void;
  readonly handleArticleDirtyChange: () => void;
  readonly handleArticleSave: (markdown: string, expectedVersion: number) => void;
  readonly handleOutlineBatchMutate: (
    operations: readonly OutlineBatchOperation[],
  ) => Promise<BatchOutlineNodesResult | void>;
  readonly handleFocusRootChange: (nextRootId: OutlineNodeId | null) => void;
  readonly handleNavigateWikilink: (target: string) => void;
  readonly handleOpenBinding: (binding: AdeThreadBinding) => void;
  readonly handleOpenMarginaliaSheet: (highlightId?: HighlightId) => void;
  readonly handleDispatchSelection: (quote: string) => void;
  readonly handleCopyText: (text: string) => void;
  readonly handleOpenExternalUrl: (url: string) => void;
}

export function useMobileEditorBridge(initialDocId: string): MobileEditorBridgeController {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();

  const [state, setState] = useState<MobileCanvasDocumentState>(() =>
    createInitialCanvasDocumentState(initialDocId),
  );
  const [theme, setTheme] = useState<MobileCanvasThemePayload>(() =>
    parseInitialThemeFromSearch(
      typeof window !== "undefined" ? window.location.search : undefined,
    ),
  );
  const [effectiveTheme, setEffectiveTheme] = useState<"light" | "dark">(() =>
    theme.surface === "dark" || theme.surface === "dark-dimmed" ? "dark" : "light",
  );
  const [focusRootId, setFocusRootId] = useState<OutlineNodeId | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const [liveMarkdown, setLiveMarkdown] = useState("");
  const [localOutlineNodes, setLocalOutlineNodes] = useState<readonly OutlineNode[]>([]);

  const canvasRootRef = useRef<HTMLDivElement | null>(null);
  const articleEditorRef = useRef<ArticleEditorHandle | null>(null);
  const outlineEditorRef = useRef<ProseMirrorOutlineEditorHandle | null>(null);

  const dirtySaveGuardRef = useRef(createDirtySaveGuard());
  const scrollTrackerRef = useRef(createScrollDirectionTracker());
  const activeTriggerRef = useRef<MobileCanvasTrigger | null>(null);
  const lastSelectionJsonRef = useRef<string>("");
  const lastTriggerJsonRef = useRef<string>("");
  const lastTocJsonRef = useRef<string>("");
  const lastDirtyEmittedRef = useRef<boolean>(false);
  const lastProgressEmittedRef = useRef<number>(-1);
  const latestMarkdownRef = useRef<string>("");
  const localOutlineNodesRef = useRef<readonly OutlineNode[]>(localOutlineNodes);

  const docRecord = useMemo(() => toMobileCanvasDocumentRecord(state), [state]);
  const highlights = useMemo(
    () => toMobileCanvasHighlights(docRecord.id, state.highlights),
    [docRecord.id, state.highlights],
  );
  const bindings = useMemo(
    () => toMobileCanvasBindings(docRecord.id, state.bindings),
    [docRecord.id, state.bindings],
  );
  const tocHeadings = useMemo(
    () =>
      state.hasReceivedDocument && state.documentKind !== "outline"
        ? extractTocHeadings(liveMarkdown || state.markdown, state.title)
        : [],
    [liveMarkdown, state.documentKind, state.hasReceivedDocument, state.markdown, state.title],
  );

  const latestRef = useRef({ state, focusRootId, isDirty, t, client });

  useLayoutEffect(() => {
    latestRef.current = { state, focusRootId, isDirty, t, client };
    localOutlineNodesRef.current = localOutlineNodes;
  });

  useLayoutEffect(() => {
    setEffectiveTheme(applyMobileCanvasTheme(theme));
  }, [theme]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    root.dataset.mobileEditor = "true";
    return () => {
      delete root.dataset.mobileEditor;
      delete root.dataset.mobileFontSize;
      delete root.dataset.mobileSkin;
      root.style.removeProperty("--inkade-mobile-font-scale");
    };
  }, []);

  const emitDirtyState = useCallback((documentId: string, dirty: boolean): void => {
    setIsDirty(dirty);
    if (!documentId || isPreloadDocId(documentId)) return;
    if (lastDirtyEmittedRef.current === dirty) return;
    lastDirtyEmittedRef.current = dirty;
    postMobileCanvasMessage({ kind: "dirty_state", documentId, dirty });
  }, []);

  const clearActiveTrigger = useCallback((): void => {
    if (activeTriggerRef.current !== null) {
      activeTriggerRef.current = null;
      lastTriggerJsonRef.current = "";
      postMobileCanvasMessage({ kind: "trigger_close" });
    }
  }, []);

  const emitSelectionAndTriggerNow = useCallback((): void => {
    const { state: current, focusRootId: currentFocusRoot, isDirty: dirty, t: translate } =
      latestRef.current;
    if (!current.hasReceivedDocument || current.mode !== "edit") {
      clearActiveTrigger();
      return;
    }

    let nextState: MobileCanvasSelectionState;
    let nextTrigger: MobileCanvasTrigger | null;
    if (current.documentKind === "outline") {
      nextState = readOutlineSelectionState({
        container: canvasRootRef.current,
        outlineNodes: localOutlineNodesRef.current,
        focusRootId: currentFocusRoot,
        rootTitle: current.title,
        untitledLabel: translate("common.untitled"),
        undoAriaLabel: translate("outline.undo"),
        redoAriaLabel: translate("outline.redo"),
        isDirty: dirty,
      });
      nextTrigger = detectOutlineTriggerFromDom(canvasRootRef.current);
    } else {
      const editor = findArticleTipTapEditor(canvasRootRef.current);
      nextState = readArticleSelectionState(editor, dirty);
      nextTrigger = detectArticleTriggerFromEditor(editor);
    }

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
  }, [clearActiveTrigger]);

  const scheduleSelectionAndTriggerEmit = useDebounceCallback(
    emitSelectionAndTriggerNow,
    SELECTION_STATE_DEBOUNCE_MS,
  );

  const flushArticleIfDirty = useCallback((): boolean => {
    const { state: current } = latestRef.current;
    if (!current.hasReceivedDocument || current.documentKind === "outline") return false;
    const handle = articleEditorRef.current;
    const payload = dirtySaveGuardRef.current.flushIfDirty(
      () => handle?.flushMarkdown() ?? latestMarkdownRef.current,
      handle?.hasPendingChanges?.() ?? false,
    );
    if (!payload) return false;

    latestMarkdownRef.current = payload.markdown;
    postMobileCanvasMessage({
      kind: "save_markdown",
      documentId: payload.documentId,
      markdown: payload.markdown,
      expectedVersion: payload.expectedVersion,
    });
    emitDirtyState(payload.documentId, false);
    scheduleSelectionAndTriggerEmit();
    return true;
  }, [emitDirtyState, scheduleSelectionAndTriggerEmit]);

  const flushArticleDebounced = useDebounceCallback(
    flushArticleIfDirty,
    ARTICLE_AUTOSAVE_DEBOUNCE_MS,
  );

  const flushImmediately = useCallback((): void => {
    flushArticleDebounced.cancel();
    flushArticleIfDirty();
  }, [flushArticleDebounced, flushArticleIfDirty]);

  const handleClearTriggerOnModeExit = useCallback((): void => {
    scheduleSelectionAndTriggerEmit.cancel();
    clearActiveTrigger();
  }, [clearActiveTrigger, scheduleSelectionAndTriggerEmit]);

  useMobileEditorListeners({
    documentId: state.documentId,
    documentKind: state.documentKind,
    mode: state.mode,
    hasReceivedDocument: state.hasReceivedDocument,
    tocHeadings,
    canvasRootRef,
    scrollTrackerRef,
    lastTocJsonRef,
    lastProgressEmittedRef,
    onFlushBeforeBackground: flushImmediately,
    onSelectionActivity: scheduleSelectionAndTriggerEmit,
    onClearActiveTrigger: handleClearTriggerOnModeExit,
  });

  const handleArticleDirtyChange = useCallback((): void => {
    const { state: current } = latestRef.current;
    if (!current.hasReceivedDocument || isPreloadDocId(current.documentId)) return;
    dirtySaveGuardRef.current.markDirty();
    emitDirtyState(current.documentId, true);
    scheduleSelectionAndTriggerEmit();
  }, [emitDirtyState, scheduleSelectionAndTriggerEmit]);

  const handleArticleChangeMarkdown = useCallback(
    (nextMarkdown: string): void => {
      const { state: current } = latestRef.current;
      if (!current.hasReceivedDocument || isPreloadDocId(current.documentId)) return;
      latestMarkdownRef.current = nextMarkdown;
      setLiveMarkdown(nextMarkdown);
      dirtySaveGuardRef.current.recordDraft(nextMarkdown);
      emitDirtyState(current.documentId, true);
      flushArticleDebounced();
    },
    [emitDirtyState, flushArticleDebounced],
  );

  const handleArticleSave = useCallback(
    (markdown: string, expectedVersion: number): void => {
      const { state: current } = latestRef.current;
      if (!current.hasReceivedDocument || isPreloadDocId(current.documentId)) return;
      flushArticleDebounced.cancel();
      latestMarkdownRef.current = markdown;
      setLiveMarkdown(markdown);
      dirtySaveGuardRef.current.syncClean(current.documentId, expectedVersion, markdown);
      postMobileCanvasMessage({
        kind: "save_markdown",
        documentId: current.documentId,
        markdown,
        expectedVersion,
      });
      emitDirtyState(current.documentId, false);
      scheduleSelectionAndTriggerEmit();
    },
    [emitDirtyState, flushArticleDebounced, scheduleSelectionAndTriggerEmit],
  );

  const handleOutlineBatchMutate = useCallback(
    async (
      operations: readonly OutlineBatchOperation[],
    ): Promise<BatchOutlineNodesResult | void> => {
      const { state: current, client: activeClient } = latestRef.current;
      if (
        operations.length === 0 ||
        !current.hasReceivedDocument ||
        isPreloadDocId(current.documentId)
      ) {
        return;
      }
      const docId: DocumentId = asDocumentId(current.documentId);
      if (isBundledMobileRpcBridge() || Boolean(getStoredBearerToken())) {
        try {
          const result = await activeClient.outlineNodes.batch({
            documentId: docId,
            operations: [...operations],
          });
          localOutlineNodesRef.current = result.nodes;
          setLocalOutlineNodes(result.nodes);
          postMobileCanvasMessage({ kind: "outline_mutated", documentId: current.documentId });
          emitDirtyState(current.documentId, false);
          scheduleSelectionAndTriggerEmit();
          return result;
        } catch {
          /* Offline or host-managed canvas falls back to local deterministic op application. */
        }
      }

      const localResult = applyOutlineBatchOpsLocally(docId, localOutlineNodesRef.current, operations);
      localOutlineNodesRef.current = localResult.nodes;
      setLocalOutlineNodes(localResult.nodes);
      const serializedMarkdown = serializeOutlineNodesToMarkdown(localResult.nodes);
      latestMarkdownRef.current = serializedMarkdown;
      postMobileCanvasMessage({
        kind: "save_markdown",
        documentId: current.documentId,
        markdown: serializedMarkdown,
        expectedVersion: current.version,
      });
      postMobileCanvasMessage({ kind: "outline_mutated", documentId: current.documentId });
      emitDirtyState(current.documentId, false);
      scheduleSelectionAndTriggerEmit();
      return localResult;
    },
    [emitDirtyState, scheduleSelectionAndTriggerEmit],
  );

  const handleFocusRootChange = useCallback(
    (nextRootId: OutlineNodeId | null): void => {
      setFocusRootId(nextRootId);
      scheduleSelectionAndTriggerEmit();
    },
    [scheduleSelectionAndTriggerEmit],
  );

  const resetTransientBridgeCursors = useCallback((): void => {
    lastSelectionJsonRef.current = "";
    lastTriggerJsonRef.current = "";
    lastTocJsonRef.current = "";
    lastProgressEmittedRef.current = -1;
    activeTriggerRef.current = null;
    scrollTrackerRef.current.reset(0);
    if (typeof window !== "undefined") {
      window.scrollTo?.(0, 0);
    }
  }, []);

  const handleIncomingHostMessage = useCallback(
    (msg: MobileHostToCanvasMessage): void => {
      const { state: current, focusRootId: currentFocusRoot, t: translate } = latestRef.current;
      dispatchMobileHostMessage(msg, {
        state: current,
        focusRootId: currentFocusRoot,
        undoAriaLabel: translate("outline.undo"),
        redoAriaLabel: translate("outline.redo"),
        canvasRoot: canvasRootRef.current,
        articleHandle: articleEditorRef.current,
        outlineHandle: outlineEditorRef.current,
        dirtySaveGuard: dirtySaveGuardRef.current,
        scrollTracker: scrollTrackerRef.current,
        activeTrigger: activeTriggerRef.current,
        localOutlineNodes: localOutlineNodesRef.current,
        setLocalOutlineNodes: (nodes) => {
          localOutlineNodesRef.current = nodes;
          setLocalOutlineNodes(nodes);
        },
        setLatestMarkdown: (md) => {
          latestMarkdownRef.current = md;
        },
        setLastDirtyEmitted: (dirty) => {
          lastDirtyEmittedRef.current = dirty;
        },
        setTheme,
        setFocusRootId,
        setIsDirty,
        setLiveMarkdown,
        setState,
        cancelDebouncedSave: () => flushArticleDebounced.cancel(),
        flushImmediately,
        resetTransientBridgeCursors,
        clearActiveTrigger,
        handleFocusRootChange,
        scheduleSelectionAndTriggerEmit,
      });
    },
    [
      clearActiveTrigger,
      flushArticleDebounced,
      flushImmediately,
      handleFocusRootChange,
      resetTransientBridgeCursors,
      scheduleSelectionAndTriggerEmit,
    ],
  );

  useEffect(() => {
    const cleanup = registerMobileCanvasBridge(handleIncomingHostMessage);
    const readyDocId = isPreloadDocId(initialDocId) ? MOBILE_PRELOAD_DOC_ID : initialDocId;
    postMobileCanvasMessage({ kind: "ready", documentId: readyDocId });
    return cleanup;
  }, [handleIncomingHostMessage, initialDocId]);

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

  const handleOpenMarginaliaSheet = useCallback((highlightId?: HighlightId): void => {
    const { state: current } = latestRef.current;
    if (!current.hasReceivedDocument || isPreloadDocId(current.documentId)) return;
    postMobileCanvasMessage({
      kind: "open_marginalia_sheet",
      documentId: current.documentId,
      ...(highlightId ? { highlightId } : {}),
    });
  }, []);

  const handleDispatchSelection = useCallback((quote: string): void => {
    const trimmed = quote.trim();
    const { state: current } = latestRef.current;
    if (!trimmed || !current.hasReceivedDocument || isPreloadDocId(current.documentId)) return;
    postMobileCanvasMessage({
      kind: "dispatch_selection",
      quote: trimmed,
      documentId: current.documentId,
    });
  }, []);

  const handleCopyText = useCallback((text: string): void => {
    postMobileCanvasMessage({ kind: "copy_text", text });
  }, []);

  const handleOpenExternalUrl = useCallback((url: string): void => {
    postMobileCanvasMessage({ kind: "open_external_url", url });
  }, []);

  return {
    state,
    theme,
    effectiveTheme,
    docRecord,
    highlights,
    bindings,
    outlineNodes: localOutlineNodes,
    tocHeadings,
    focusRootId,
    isDirty,
    canvasRootRef,
    articleEditorRef,
    outlineEditorRef,
    handleArticleChangeMarkdown,
    handleArticleDirtyChange,
    handleArticleSave,
    handleOutlineBatchMutate,
    handleFocusRootChange,
    handleNavigateWikilink,
    handleOpenBinding,
    handleOpenMarginaliaSheet,
    handleDispatchSelection,
    handleCopyText,
    handleOpenExternalUrl,
  };
}
