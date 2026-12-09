import {
  asDocumentId,
  type BatchOutlineNodesResult,
  type DocumentId,
  type OutlineBatchOperation,
  type OutlineNode,
  type OutlineNodeId,
} from "@inkade/core";
import type { ArticleEditorHandle } from "@inkade/editor/article";
import type React from "react";
import { useCallback, useMemo } from "react";
import { useDebounceCallback } from "usehooks-ts";
import type { DirtySaveGuard } from "./mobile-editor-guards.ts";
import { applyOutlineBatchOpsLocally } from "./mobile-editor-mappers.ts";
import { isPreloadDocId, postMobileCanvasMessage } from "./mobile-editor-protocol.ts";
import type { MobileEditorLatestSnapshot } from "./useMobileEditorSelectionActions.ts";

const ARTICLE_AUTOSAVE_DEBOUNCE_MS = 650;

export interface UseMobileEditorSaveActionsParams {
  readonly latestRef: React.RefObject<MobileEditorLatestSnapshot>;
  readonly articleEditorRef: React.RefObject<ArticleEditorHandle | null>;
  readonly dirtySaveGuardRef: React.RefObject<DirtySaveGuard>;
  readonly latestMarkdownRef: React.RefObject<string>;
  readonly localOutlineNodesRef: React.RefObject<readonly OutlineNode[]>;
  readonly setLiveMarkdown: React.Dispatch<React.SetStateAction<string>>;
  readonly setLocalOutlineNodes: React.Dispatch<React.SetStateAction<readonly OutlineNode[]>>;
  readonly setFocusRootId: React.Dispatch<React.SetStateAction<OutlineNodeId | null>>;
  readonly emitDirtyState: (documentId: string, dirty: boolean) => void;
  readonly scheduleSelectionAndTriggerEmit: () => void;
}

function flushDirtyArticleDraft(params: UseMobileEditorSaveActionsParams): boolean {
  const { state: current } = params.latestRef.current;
  if (!current.hasReceivedDocument || current.documentKind === "outline") return false;
  const handle = params.articleEditorRef.current;
  const payload = params.dirtySaveGuardRef.current.flushIfDirty(
    () => handle?.flushMarkdown() ?? params.latestMarkdownRef.current,
    handle?.hasPendingChanges?.() ?? false,
  );
  if (!payload) return false;

  params.latestMarkdownRef.current = payload.markdown;
  postMobileCanvasMessage({
    kind: "save_markdown",
    documentId: payload.documentId,
    markdown: payload.markdown,
    expectedVersion: payload.expectedVersion,
  });
  params.emitDirtyState(payload.documentId, false);
  params.scheduleSelectionAndTriggerEmit();
  return true;
}

function mutateOutlineBatchLocally(
  params: UseMobileEditorSaveActionsParams,
  operations: readonly OutlineBatchOperation[],
): Promise<BatchOutlineNodesResult | void> {
  const { state: current } = params.latestRef.current;
  if (
    operations.length === 0 ||
    !current.hasReceivedDocument ||
    isPreloadDocId(current.documentId)
  ) {
    return Promise.resolve();
  }
  const docId: DocumentId = asDocumentId(current.documentId);
  const localResult = applyOutlineBatchOpsLocally(
    docId,
    params.localOutlineNodesRef.current,
    operations,
  );
  params.localOutlineNodesRef.current = localResult.nodes;
  params.setLocalOutlineNodes(localResult.nodes);
  postMobileCanvasMessage({
    kind: "outline_batch",
    documentId: current.documentId,
    operations: [...operations],
  });
  params.emitDirtyState(current.documentId, false);
  params.scheduleSelectionAndTriggerEmit();
  return Promise.resolve(localResult);
}

function useMobileOutlineSaveActions(params: UseMobileEditorSaveActionsParams) {
  const {
    latestRef,
    articleEditorRef,
    dirtySaveGuardRef,
    latestMarkdownRef,
    localOutlineNodesRef,
    setLiveMarkdown,
    setLocalOutlineNodes,
    setFocusRootId,
    emitDirtyState,
    scheduleSelectionAndTriggerEmit,
  } = params;

  const handleOutlineBatchMutate = useCallback(
    (operations: readonly OutlineBatchOperation[]): Promise<BatchOutlineNodesResult | void> =>
      mutateOutlineBatchLocally(
        {
          latestRef,
          articleEditorRef,
          dirtySaveGuardRef,
          latestMarkdownRef,
          localOutlineNodesRef,
          setLiveMarkdown,
          setLocalOutlineNodes,
          setFocusRootId,
          emitDirtyState,
          scheduleSelectionAndTriggerEmit,
        },
        operations,
      ),
    [
      articleEditorRef,
      dirtySaveGuardRef,
      emitDirtyState,
      latestMarkdownRef,
      latestRef,
      localOutlineNodesRef,
      scheduleSelectionAndTriggerEmit,
      setFocusRootId,
      setLiveMarkdown,
      setLocalOutlineNodes,
    ],
  );

  const handleFocusRootChange = useCallback(
    (nextRootId: OutlineNodeId | null): void => {
      setFocusRootId(nextRootId);
      scheduleSelectionAndTriggerEmit();
    },
    [scheduleSelectionAndTriggerEmit, setFocusRootId],
  );

  return useMemo(
    () => ({ handleOutlineBatchMutate, handleFocusRootChange }),
    [handleFocusRootChange, handleOutlineBatchMutate],
  );
}

export function useMobileEditorSaveActions(params: UseMobileEditorSaveActionsParams) {
  const {
    latestRef,
    articleEditorRef,
    dirtySaveGuardRef,
    latestMarkdownRef,
    localOutlineNodesRef,
    setLiveMarkdown,
    setLocalOutlineNodes,
    setFocusRootId,
    emitDirtyState,
    scheduleSelectionAndTriggerEmit,
  } = params;
  const outlineActions = useMobileOutlineSaveActions(params);

  const flushArticleIfDirty = useCallback(
    (): boolean =>
      flushDirtyArticleDraft({
        latestRef, articleEditorRef, dirtySaveGuardRef, latestMarkdownRef, localOutlineNodesRef,
        setLiveMarkdown, setLocalOutlineNodes, setFocusRootId, emitDirtyState, scheduleSelectionAndTriggerEmit,
      }),
    [
      articleEditorRef, dirtySaveGuardRef, emitDirtyState, latestMarkdownRef, latestRef,
      localOutlineNodesRef, scheduleSelectionAndTriggerEmit, setFocusRootId, setLiveMarkdown, setLocalOutlineNodes,
    ],
  );

  const flushArticleDebounced = useDebounceCallback(
    flushArticleIfDirty,
    ARTICLE_AUTOSAVE_DEBOUNCE_MS,
  );

  const flushImmediately = useCallback((): void => {
    flushArticleDebounced.cancel();
    flushArticleIfDirty();
  }, [flushArticleDebounced, flushArticleIfDirty]);

  const handleArticleDirtyChange = useCallback((): void => {
    const { state: current } = latestRef.current;
    if (!current.hasReceivedDocument || isPreloadDocId(current.documentId)) return;
    dirtySaveGuardRef.current.markDirty();
    emitDirtyState(current.documentId, true);
    scheduleSelectionAndTriggerEmit();
  }, [dirtySaveGuardRef, emitDirtyState, latestRef, scheduleSelectionAndTriggerEmit]);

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
    [dirtySaveGuardRef, emitDirtyState, flushArticleDebounced, latestMarkdownRef, latestRef, setLiveMarkdown],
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
    [dirtySaveGuardRef, emitDirtyState, flushArticleDebounced, latestMarkdownRef, latestRef, scheduleSelectionAndTriggerEmit, setLiveMarkdown],
  );

  return useMemo(
    () => ({
      flushImmediately,
      handleArticleDirtyChange,
      handleArticleChangeMarkdown,
      handleArticleSave,
      ...outlineActions,
    }),
    [
      flushImmediately,
      handleArticleChangeMarkdown,
      handleArticleDirtyChange,
      handleArticleSave,
      outlineActions,
    ],
  );
}
