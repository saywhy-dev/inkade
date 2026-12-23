import { asDocumentId, DOCUMENT_KINDS, MOBILE_BRIDGE_MAX_MARKDOWN_LENGTH } from "@inkade/core/pure";
import type {
  BatchOutlineNodesResult,
  DocumentId,
  OutlineBatchOperation,
  OutlineNode,
  OutlineNodeId,
} from "@inkade/core";
import type { ArticleEditorHandle } from "@inkade/editor/article";
import type React from "react";
import { useCallback, useMemo } from "react";
import { useDebounceCallback } from "usehooks-ts";
import type { DirtySaveGuard } from "./mobile-editor-guards.ts";
import { applyOutlineBatchOpsLocally } from "./mobile-editor-mappers.ts";
import { isPreloadDocId, postMobileCanvasMessage } from "./bridge-contract.ts";
import type { MobileEditorLatestSnapshot } from "./useMobileEditorSelectionActions.ts";

const ARTICLE_AUTOSAVE_DEBOUNCE_MS = 650;

/**
 * Why a canvas-side save never reached the native host. Both cases keep the document dirty so the
 * host cannot report a save that the editor still holds in memory.
 */
export type MobileSaveDeliveryFailure = "payload_too_large" | "delivery_failed";

export interface MobileSaveDeliveryReport {
  readonly documentId: string;
  readonly failure: MobileSaveDeliveryFailure | null;
}

export type MobileOutlineBatchMutateStatus = "applied" | "version_mismatch" | "delivery_failed";

export interface MobileOutlineBatchMutateResult extends BatchOutlineNodesResult {
  readonly status: MobileOutlineBatchMutateStatus;
}

function buildOutlineMutationFailureResult(
  documentId: DocumentId,
  nodes: readonly OutlineNode[],
  status: Exclude<MobileOutlineBatchMutateStatus, "applied">,
): MobileOutlineBatchMutateResult {
  return {
    status,
    documentId,
    tempIdMap: {},
    created: [],
    updated: [],
    moved: [],
    deletedIds: [],
    nodes,
  };
}

function deliverArticleMarkdown(payload: {
  readonly documentId: string;
  readonly markdown: string;
  readonly expectedVersion: number;
}): MobileSaveDeliveryFailure | null {
  if (payload.markdown.length > MOBILE_BRIDGE_MAX_MARKDOWN_LENGTH) return "payload_too_large";
  const delivered = postMobileCanvasMessage({
    kind: "save_markdown",
    documentId: payload.documentId,
    markdown: payload.markdown,
    expectedVersion: payload.expectedVersion,
  });
  return delivered ? null : "delivery_failed";
}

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
  readonly reportSaveDelivery: (report: MobileSaveDeliveryReport) => void;
}

function flushDirtyArticleDraft(params: UseMobileEditorSaveActionsParams): boolean {
  const { state: current } = params.latestRef.current;
  if (!current.hasReceivedDocument || current.documentKind === DOCUMENT_KINDS.byKey.Outline) return false;
  const handle = params.articleEditorRef.current;
  const payload = params.dirtySaveGuardRef.current.flushIfDirty(
    () => handle?.flushMarkdown() ?? params.latestMarkdownRef.current,
    handle?.hasPendingChanges() ?? false,
  );
  if (!payload) return false;

  params.latestMarkdownRef.current = payload.markdown;
  const failure = deliverArticleMarkdown(payload);
  if (failure) {
    // The save never left the canvas: keep the buffer dirty so no UI claims it was persisted.
    params.dirtySaveGuardRef.current.recordDraft(payload.markdown);
    params.emitDirtyState(payload.documentId, true);
    params.reportSaveDelivery({ documentId: payload.documentId, failure });
    return false;
  }
  params.reportSaveDelivery({ documentId: payload.documentId, failure: null });
  params.emitDirtyState(payload.documentId, false);
  params.scheduleSelectionAndTriggerEmit();
  return true;
}

function mutateOutlineBatchLocally(
  params: UseMobileEditorSaveActionsParams,
  operations: readonly OutlineBatchOperation[],
  options?: { readonly expectedVersion?: number | undefined },
): Promise<MobileOutlineBatchMutateResult | void> {
  const { state: current } = params.latestRef.current;
  if (
    operations.length === 0 ||
    !current.hasReceivedDocument ||
    isPreloadDocId(current.documentId)
  ) {
    return Promise.resolve();
  }
  const docId: DocumentId = asDocumentId(current.documentId);
  if (options?.expectedVersion !== undefined && current.version !== options.expectedVersion) {
    return Promise.resolve(
      buildOutlineMutationFailureResult(
        docId,
        params.localOutlineNodesRef.current,
        "version_mismatch",
      ),
    );
  }
  const localResult = applyOutlineBatchOpsLocally(
    docId,
    params.localOutlineNodesRef.current,
    operations,
  );
  params.localOutlineNodesRef.current = localResult.nodes;
  params.setLocalOutlineNodes(localResult.nodes);
  const delivered = postMobileCanvasMessage({
    kind: "outline_batch",
    documentId: current.documentId,
    operations: [...operations],
  });
  if (!delivered) {
    params.emitDirtyState(current.documentId, true);
    params.reportSaveDelivery({ documentId: current.documentId, failure: "delivery_failed" });
    return Promise.resolve({ ...localResult, status: "delivery_failed" });
  }
  params.reportSaveDelivery({ documentId: current.documentId, failure: null });
  params.emitDirtyState(current.documentId, false);
  params.scheduleSelectionAndTriggerEmit();
  return Promise.resolve({ ...localResult, status: "applied" });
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
    reportSaveDelivery,
  } = params;

  const handleOutlineBatchMutate = useCallback(
    (
      operations: readonly OutlineBatchOperation[],
      options?: { readonly expectedVersion?: number | undefined },
    ): Promise<MobileOutlineBatchMutateResult | void> =>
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
          reportSaveDelivery,
        },
        operations,
        options,
      ),
    [
      articleEditorRef,
      dirtySaveGuardRef,
      emitDirtyState,
      latestMarkdownRef,
      latestRef,
      localOutlineNodesRef,
      reportSaveDelivery,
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
    reportSaveDelivery,
  } = params;
  const outlineActions = useMobileOutlineSaveActions(params);

  const flushArticleIfDirty = useCallback(
    (): boolean =>
      flushDirtyArticleDraft({
        latestRef, articleEditorRef, dirtySaveGuardRef, latestMarkdownRef, localOutlineNodesRef,
        setLiveMarkdown, setLocalOutlineNodes, setFocusRootId, emitDirtyState, scheduleSelectionAndTriggerEmit,
        reportSaveDelivery,
      }),
    [
      articleEditorRef, dirtySaveGuardRef, emitDirtyState, latestMarkdownRef, latestRef,
      localOutlineNodesRef, reportSaveDelivery, scheduleSelectionAndTriggerEmit, setFocusRootId,
      setLiveMarkdown, setLocalOutlineNodes,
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
    (markdown: string, expectedVersion: number): boolean => {
      const { state: current } = latestRef.current;
      if (!current.hasReceivedDocument || isPreloadDocId(current.documentId)) return false;
      flushArticleDebounced.cancel();
      latestMarkdownRef.current = markdown;
      setLiveMarkdown(markdown);
      const failure = deliverArticleMarkdown({
        documentId: current.documentId,
        markdown,
        expectedVersion,
      });
      if (failure) {
        dirtySaveGuardRef.current.recordDraft(markdown);
        emitDirtyState(current.documentId, true);
        reportSaveDelivery({ documentId: current.documentId, failure });
        return false;
      }
      dirtySaveGuardRef.current.syncClean(current.documentId, expectedVersion, markdown);
      reportSaveDelivery({ documentId: current.documentId, failure: null });
      emitDirtyState(current.documentId, false);
      scheduleSelectionAndTriggerEmit();
      return true;
    },
    [dirtySaveGuardRef, emitDirtyState, flushArticleDebounced, latestMarkdownRef, latestRef, reportSaveDelivery, scheduleSelectionAndTriggerEmit, setLiveMarkdown],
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
