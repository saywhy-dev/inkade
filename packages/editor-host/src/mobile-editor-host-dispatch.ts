import { asDocumentId, DOCUMENT_KINDS, MOBILE_CANVAS_MODES } from "@inkade/core/pure";
import type { OutlineBatchOperation, OutlineNode, OutlineNodeId } from "@inkade/core";
import type {
  MobileCanvasMode,
  MobileCanvasThemePayload,
  MobileCanvasTrigger,
  MobileHostToCanvasMessage,
  MobileScrollAnchor,
} from "@inkade/core/pure";
import type { ArticleEditorHandle, ArticleSelectionRange } from "@inkade/editor/article";
import type { ProseMirrorOutlineEditorHandle } from "@inkade/editor/outline";
import type React from "react";
import {
  executeArticleCommand,
  insertTextAtArticleTrigger,
  scrollToHeadingInContainer,
} from "./mobile-editor-article-commands.ts";
import { calibrateCaretForKeyboardInset } from "./mobile-editor-keyboard-inset.ts";
import type { MobileFindController } from "./mobile-editor-find.ts";
import type { DirtySaveGuard, ScrollDirectionTracker } from "./mobile-editor-guards.ts";
import { toMobileCanvasOutlineNodes } from "./mobile-editor-mappers.ts";
import { executeOutlineCommand } from "./mobile-editor-outline-commands.ts";
import { hydrateMobileCanvasMath } from "./mobile-editor-math-hydration.ts";
import { insertTextAtOutlineTrigger } from "./mobile-editor-outline-selection.ts";
import {
  applyMobileCanvasTheme,
  isPreloadDocId,
  postMobileCanvasMessage,
  resolveMobileCanvasCleanBody,
  syncProseMirrorImeSuppression,
  type MobileCanvasDocumentState,
} from "./bridge-contract.ts";
import {
  applyRewriteToMarkdown,
  applyRewriteToOutlineNodes,
  validateRewriteExpectedVersions,
} from "./mobile-editor-rewrite.ts";
import { captureScrollAnchor } from "./mobile-editor-scroll-anchor.ts";
import type {
  MobileOutlineBatchMutateResult,
} from "./useMobileEditorSaveActions.ts";

export interface HostMessageDispatchContext {
  readonly state: MobileCanvasDocumentState;
  readonly focusRootId: OutlineNodeId | null;
  readonly canvasRoot: HTMLDivElement | null;
  readonly articleHandle: ArticleEditorHandle | null;
  readonly outlineHandle: ProseMirrorOutlineEditorHandle | null;
  readonly dirtySaveGuard: DirtySaveGuard;
  readonly scrollTracker: ScrollDirectionTracker;
  readonly findController: MobileFindController;
  readonly activeTrigger: MobileCanvasTrigger | null;
  readonly localOutlineNodes: readonly OutlineNode[];
  readonly latestMarkdown: string;
  readonly setLocalOutlineNodes: (nodes: readonly OutlineNode[]) => void;
  readonly setLatestMarkdown: (markdown: string) => void;
  readonly setLastDirtyEmitted: (dirty: boolean) => void;
  readonly setTheme: React.Dispatch<React.SetStateAction<MobileCanvasThemePayload>>;
  readonly setFocusRootId: React.Dispatch<React.SetStateAction<OutlineNodeId | null>>;
  readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setLiveMarkdown: React.Dispatch<React.SetStateAction<string>>;
  readonly setState: React.Dispatch<React.SetStateAction<MobileCanvasDocumentState>>;
  readonly flushImmediately: () => void;
  readonly handleArticleSave: (markdown: string, expectedVersion: number) => boolean;
  readonly handleOutlineBatchMutate: (
    operations: readonly OutlineBatchOperation[],
    options?: { readonly expectedVersion?: number | undefined },
  ) => Promise<MobileOutlineBatchMutateResult | void>;
  readonly scheduleScrollAnchorRestore: (
    targetMode: MobileCanvasMode,
    anchor: MobileScrollAnchor,
  ) => void;
  readonly resetTransientBridgeCursors: () => void;
  readonly clearActiveTrigger: () => void;
  readonly handleFocusRootChange: (nextRootId: OutlineNodeId | null) => void;
  readonly scheduleSelectionAndTriggerEmit: () => void;
  readonly imeSuppressed: boolean;
  readonly setImeSuppressed: (suppressed: boolean) => void;
  readonly getLastArticleSelection: () => ArticleSelectionRange | null;
  readonly setLastArticleSelection: (selection: ArticleSelectionRange | null) => void;
  readonly setKeyboardInset: (insetPx: number) => number;
  readonly clearCanvasSelection: () => void;
}

function buildFindTarget(ctx: HostMessageDispatchContext) {
  return {
    canvasRoot: ctx.canvasRoot,
    documentKind: ctx.state.documentKind,
    mode: ctx.state.mode,
    articleHandle: ctx.articleHandle,
  };
}

function isSameLoadedDocument(
  prev: MobileCanvasDocumentState,
  nextDocumentId: string,
): boolean {
  return (
    prev.hasReceivedDocument &&
    !isPreloadDocId(prev.documentId) &&
    !isPreloadDocId(nextDocumentId) &&
    prev.documentId === nextDocumentId
  );
}

function handleInitMessage(
  msg: Extract<MobileHostToCanvasMessage, { readonly kind: "init" }>,
  ctx: HostMessageDispatchContext,
): void {
  const prev = ctx.state;
  const hasUnsavedEdits = ctx.dirtySaveGuard.isDirty();

  // A stale `init` for the document already on screen (spurious `hello`+`init` replay after a
  // re-render) must never clobber live canvas edits: flush them and keep the local buffer.
  if (hasUnsavedEdits && isSameLoadedDocument(prev, msg.documentId)) {
    ctx.flushImmediately();
    return;
  }
  // Switching documents keeps the outgoing document's draft: flush before replacing the buffer.
  if (hasUnsavedEdits) ctx.flushImmediately();

  const cleanBody = resolveMobileCanvasCleanBody(msg.documentKind, msg.markdown, msg.title);
  const initSummaries =
    msg.documentKind === DOCUMENT_KINDS.byKey.Outline &&
    msg.outlineNodes !== undefined &&
    msg.outlineNodes.length === 0 &&
    msg.markdown.trim().length > 0
      ? undefined
      : msg.outlineNodes;
  const nextOutlineNodes =
    msg.documentKind === DOCUMENT_KINDS.byKey.Outline
      ? toMobileCanvasOutlineNodes(asDocumentId(msg.documentId), initSummaries, msg.markdown)
      : [];
  void hydrateMobileCanvasMath(cleanBody);

  ctx.dirtySaveGuard.syncClean(msg.documentId, msg.version, cleanBody);
  ctx.findController.close(buildFindTarget(ctx), { silent: true });
  ctx.setLatestMarkdown(cleanBody);
  ctx.setLocalOutlineNodes(nextOutlineNodes);
  ctx.setLastDirtyEmitted(false);
  ctx.resetTransientBridgeCursors();
  ctx.setKeyboardInset(0);

  ctx.setTheme(msg.theme);
  ctx.setFocusRootId(null);
  ctx.setIsDirty(false);
  ctx.setLiveMarkdown(msg.markdown);
  ctx.setState({
    documentId: msg.documentId,
    title: msg.title,
    documentKind: msg.documentKind,
    markdown: msg.markdown,
    version: msg.version,
    sourceUrl: msg.sourceUrl ?? null,
    mode: msg.mode,
    bindings: msg.bindings,
    comments: msg.comments,
    outlineNodes: msg.outlineNodes,
    hasReceivedDocument: true,
  });
}

function handleDocumentUpdateMessage(
  msg: Extract<MobileHostToCanvasMessage, { readonly kind: "document_update" }>,
  ctx: HostMessageDispatchContext,
): void {
  const prev = ctx.state;
  const switchedDoc = prev.documentId !== msg.documentId;
  if (switchedDoc) ctx.flushImmediately();

  const nextKind = msg.documentKind ?? prev.documentKind;
  const nextMode = msg.mode ?? prev.mode;
  const cleanBody = resolveMobileCanvasCleanBody(nextKind, msg.markdown, msg.title);
  const preserveSyntheticFallback =
    !switchedDoc &&
    nextKind === DOCUMENT_KINDS.byKey.Outline &&
    msg.outlineNodes !== undefined &&
    msg.outlineNodes.length === 0 &&
    msg.markdown.trim().length > 0 &&
    ctx.localOutlineNodes.some((node) => node.id.startsWith("nod_canvas_"));
  const nextOutlineNodes =
    nextKind === DOCUMENT_KINDS.byKey.Outline
      ? preserveSyntheticFallback
        ? ctx.localOutlineNodes
        : toMobileCanvasOutlineNodes(
            asDocumentId(msg.documentId),
            msg.outlineNodes ?? (switchedDoc ? undefined : prev.outlineNodes),
            msg.markdown,
          )
      : [];

  void hydrateMobileCanvasMath(cleanBody);
  if (switchedDoc || !ctx.dirtySaveGuard.isDirty()) {
    ctx.dirtySaveGuard.syncClean(msg.documentId, msg.version, cleanBody);
    ctx.setLatestMarkdown(cleanBody);
    ctx.setIsDirty(false);
    ctx.setLastDirtyEmitted(false);
  }
  if (switchedDoc) {
    ctx.findController.close(buildFindTarget(ctx), { silent: true });
    ctx.setFocusRootId(null);
    ctx.clearCanvasSelection();
    if (nextMode === MOBILE_CANVAS_MODES.byKey.Read) {
      handleImeSuppressedMessage(false, ctx);
      ctx.setKeyboardInset(0);
    }
    if (ctx.canvasRoot) {
      for (const pm of ctx.canvasRoot.querySelectorAll<HTMLElement>(".ProseMirror")) {
        pm.blur();
      }
    }
    if (typeof document !== "undefined" && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    ctx.resetTransientBridgeCursors();
    if (nextMode === MOBILE_CANVAS_MODES.byKey.Edit) {
      ctx.scheduleSelectionAndTriggerEmit();
    }
  } else if (nextMode === MOBILE_CANVAS_MODES.byKey.Read && prev.mode !== MOBILE_CANVAS_MODES.byKey.Read) {
    handleImeSuppressedMessage(false, ctx);
    ctx.setKeyboardInset(0);
  }

  ctx.setLocalOutlineNodes(nextOutlineNodes);
  ctx.setLiveMarkdown(msg.markdown);
  ctx.setState((current) => ({
    ...current,
    documentId: msg.documentId,
    title: msg.title,
    documentKind: nextKind,
    markdown: msg.markdown,
    version: msg.version,
    sourceUrl:
      msg.sourceUrl !== undefined ? msg.sourceUrl : switchedDoc ? null : current.sourceUrl,
    mode: msg.mode ?? current.mode,
    bindings: msg.bindings ?? (switchedDoc ? [] : current.bindings),
    comments: msg.comments ?? (switchedDoc ? [] : current.comments),
    outlineNodes: preserveSyntheticFallback
      ? current.outlineNodes
      : (msg.outlineNodes ?? (switchedDoc ? undefined : current.outlineNodes)),
    hasReceivedDocument: true,
  }));
}

function handleImeSuppressedMessage(
  suppressed: boolean,
  ctx: HostMessageDispatchContext,
): void {
  if (suppressed) {
    const selectionRange = ctx.articleHandle?.getSelectionRange() ?? null;
    if (selectionRange) {
      ctx.setLastArticleSelection(selectionRange);
    }
    ctx.setImeSuppressed(true);
    ctx.articleHandle?.setImeSuppressed(true);
    syncProseMirrorImeSuppression(ctx.canvasRoot, true);
    if (ctx.canvasRoot) {
      for (const pm of ctx.canvasRoot.querySelectorAll<HTMLElement>(".ProseMirror")) {
        pm.blur();
      }
    }
    if (typeof document !== "undefined" && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    return;
  }

  ctx.setImeSuppressed(false);
  ctx.articleHandle?.setImeSuppressed(false);
  syncProseMirrorImeSuppression(ctx.canvasRoot, false);
  ctx.setLastArticleSelection(null);
}

function handleExecCommandMessage(
  msg: Extract<MobileHostToCanvasMessage, { readonly kind: "exec_command" }>,
  ctx: HostMessageDispatchContext,
): void {
  if (!ctx.state.hasReceivedDocument) return;
  const preserveBlur = ctx.imeSuppressed || msg.payload?.preserveBlur === true;
  if (ctx.state.documentKind === DOCUMENT_KINDS.byKey.Outline) {
    executeOutlineCommand({
      container: ctx.canvasRoot,
      command: msg.command,
      payload: msg.payload,
      outlineNodes: ctx.localOutlineNodes,
      focusRootId: ctx.focusRootId,
      onZoomToNode: ctx.handleFocusRootChange,
      outlineHandle: ctx.outlineHandle,
      preserveBlur,
    });
  } else {
    executeArticleCommand(ctx.articleHandle, msg.command, msg.payload, {
      preserveBlur,
      savedSelection: ctx.getLastArticleSelection(),
    });
    if (preserveBlur) {
      const nextSelection = ctx.articleHandle?.getSelectionRange() ?? null;
      if (nextSelection) {
        ctx.setLastArticleSelection(nextSelection);
      }
    }
  }
  ctx.scheduleSelectionAndTriggerEmit();
}

function handleInsertAtTriggerMessage(
  msg: Extract<MobileHostToCanvasMessage, { readonly kind: "insert_at_trigger" }>,
  ctx: HostMessageDispatchContext,
): void {
  if (!ctx.state.hasReceivedDocument) return;
  const insertInput = {
    text: msg.text,
    replaceFrom: msg.replaceFrom,
    replaceTo: msg.replaceTo,
    activeTrigger: ctx.activeTrigger,
  };
  if (ctx.state.documentKind === DOCUMENT_KINDS.byKey.Outline) {
    insertTextAtOutlineTrigger(ctx.canvasRoot, insertInput);
  } else {
    insertTextAtArticleTrigger(ctx.articleHandle, insertInput);
  }
  ctx.clearActiveTrigger();
  ctx.scheduleSelectionAndTriggerEmit();
}

function postRewriteApplied(
  msg: Extract<MobileHostToCanvasMessage, { readonly kind: "apply_rewrite" }>,
  payload:
    | { readonly applied: true; readonly markdown?: string }
    | { readonly applied: false; readonly error: string },
): void {
  postMobileCanvasMessage({
    kind: "rewrite_applied",
    documentId: msg.documentId,
    ...(msg.requestId ? { requestId: msg.requestId } : {}),
    ...payload,
  });
}

async function handleApplyRewriteMessage(
  msg: Extract<MobileHostToCanvasMessage, { readonly kind: "apply_rewrite" }>,
  ctx: HostMessageDispatchContext,
): Promise<void> {
  if (!ctx.state.hasReceivedDocument || ctx.state.documentId !== msg.documentId) {
    postRewriteApplied(msg, { applied: false, error: "DOCUMENT_MISMATCH" });
    return;
  }

  const rawExpectedVersion =
    "expectedVersion" in msg && typeof msg.expectedVersion === "number"
      ? msg.expectedVersion
      : undefined;
  const versionCheck = validateRewriteExpectedVersions(
    ctx.state.version,
    rawExpectedVersion,
    msg.requestId,
  );
  if (!versionCheck.ok) {
    postRewriteApplied(msg, { applied: false, error: versionCheck.error });
    return;
  }

  if (ctx.state.documentKind === DOCUMENT_KINDS.byKey.Outline) {
    const result = applyRewriteToOutlineNodes({
      documentId: asDocumentId(ctx.state.documentId),
      nodes: ctx.localOutlineNodes,
      originalText: msg.originalText,
      rewrittenText: msg.rewrittenText,
      prefixContext: msg.prefixContext,
      suffixContext: msg.suffixContext,
    });
    if (!result.applied) {
      postRewriteApplied(msg, { applied: false, error: result.error ?? "MATCH_NOT_FOUND" });
      return;
    }
    const batchResult = await ctx.handleOutlineBatchMutate(result.operations, {
      expectedVersion: versionCheck.expectedVersion,
    });
    if (!batchResult) {
      postRewriteApplied(msg, { applied: false, error: "DELIVERY_FAILED" });
      return;
    }
    if (batchResult.status === "version_mismatch") {
      postRewriteApplied(msg, { applied: false, error: "VERSION_MISMATCH" });
      return;
    }
    if (batchResult.status === "delivery_failed") {
      postRewriteApplied(msg, { applied: false, error: "DELIVERY_FAILED" });
      return;
    }
    postRewriteApplied(msg, { applied: true });
    return;
  }

  // In edit mode, prefer a single ProseMirror transaction so a single history-isolated
  // replacement can be reverted in place without touching unrelated undo history.
  if (ctx.state.mode === MOBILE_CANVAS_MODES.byKey.Edit && ctx.articleHandle?.replaceExactTextSingleTx) {
    const txResult = ctx.articleHandle.replaceExactTextSingleTx({
      originalText: msg.originalText,
      rewrittenText: msg.rewrittenText,
      prefixContext: msg.prefixContext,
      suffixContext: msg.suffixContext,
    }) as
      | {
          readonly applied: true;
          readonly appliedFrom?: number | undefined;
          readonly appliedTo?: number | undefined;
          readonly originalText?: string | undefined;
          readonly replacementText?: string | undefined;
          readonly revert?: (() => { readonly reverted: boolean }) | undefined;
        }
      | { readonly applied: false; readonly error: string };
    if (txResult.applied) {
      const nextMarkdown = ctx.articleHandle.flushMarkdown();
      const delivered = ctx.handleArticleSave(nextMarkdown, versionCheck.expectedVersion);
      if (!delivered) {
        const revertResult = txResult.revert?.() ?? { reverted: false };
        if (!revertResult.reverted) {
          postRewriteApplied(msg, { applied: false, error: "ROLLBACK_FAILED" });
          return;
        }
        const restoredMarkdown = ctx.articleHandle.flushMarkdown();
        ctx.setLatestMarkdown(restoredMarkdown);
        ctx.setLiveMarkdown(restoredMarkdown);
        ctx.dirtySaveGuard.recordDraft(restoredMarkdown);
        ctx.setState((prev) => ({ ...prev, markdown: restoredMarkdown }));
        postRewriteApplied(msg, { applied: false, error: "DELIVERY_FAILED" });
        return;
      }
      ctx.setState((prev) => ({ ...prev, markdown: nextMarkdown }));
      postRewriteApplied(msg, { applied: true, markdown: nextMarkdown });
      return;
    }
    if (txResult.error === "AMBIGUOUS_MATCH" || txResult.error === "EMPTY_REPLACEMENT") {
      postRewriteApplied(msg, { applied: false, error: txResult.error });
      return;
    }
  }

  const currentMarkdown =
    (ctx.state.mode === MOBILE_CANVAS_MODES.byKey.Edit ? ctx.articleHandle?.flushMarkdown() : undefined) ||
    ctx.latestMarkdown ||
    ctx.state.markdown;
  const result = applyRewriteToMarkdown({
    markdown: currentMarkdown,
    originalText: msg.originalText,
    rewrittenText: msg.rewrittenText,
    prefixContext: msg.prefixContext,
    suffixContext: msg.suffixContext,
  });
  if (!result.applied) {
    postRewriteApplied(msg, { applied: false, error: result.error ?? "MATCH_NOT_FOUND" });
    return;
  }

  const delivered = ctx.handleArticleSave(result.nextMarkdown, versionCheck.expectedVersion);
  if (!delivered) {
    postRewriteApplied(msg, { applied: false, error: "DELIVERY_FAILED" });
    return;
  }
  ctx.setState((prev) => ({ ...prev, markdown: result.nextMarkdown }));
  postRewriteApplied(msg, { applied: true, markdown: result.nextMarkdown });
}

function handleSetModeMessage(
  msg: Extract<MobileHostToCanvasMessage, { readonly kind: "set_mode" }>,
  ctx: HostMessageDispatchContext,
): void {
  const isModeTransition = ctx.state.mode !== msg.mode;
  const shouldPreserveScroll = msg.preserveScroll !== false;
  const capturedAnchor =
    isModeTransition && shouldPreserveScroll
      ? (msg.scrollAnchor ?? captureScrollAnchor(ctx.canvasRoot))
      : null;
  if (ctx.state.mode === MOBILE_CANVAS_MODES.byKey.Edit && msg.mode === MOBILE_CANVAS_MODES.byKey.Read) {
    ctx.flushImmediately();
  }
  if (msg.mode === MOBILE_CANVAS_MODES.byKey.Read) {
    ctx.setKeyboardInset(0);
  }
  if (capturedAnchor) {
    ctx.scheduleScrollAnchorRestore(msg.mode, capturedAnchor);
    postMobileCanvasMessage({
      kind: "scroll_anchor_updated",
      documentId: ctx.state.documentId,
      mode: msg.mode,
      anchor: capturedAnchor,
    });
  } else {
    let initialScrollY = 0;
    if (typeof window !== "undefined") {
      initialScrollY = window.scrollY;
    }
    ctx.scrollTracker.reset(initialScrollY);
  }
  ctx.setState((prev) => (prev.mode === msg.mode ? prev : { ...prev, mode: msg.mode }));
}

function handleSetPdfStudyViewMessage(
  msg: Extract<MobileHostToCanvasMessage, { readonly kind: "set_pdf_study_view" }>,
): void {
  if (typeof document !== "undefined" && document.documentElement?.dataset) {
    document.documentElement.dataset.pdfStudyView = msg.activeView;
    if (msg.page !== undefined) {
      document.documentElement.dataset.pdfStudyPage = String(msg.page);
    } else {
      delete document.documentElement.dataset.pdfStudyPage;
    }
  }
  postMobileCanvasMessage({
    kind: "pdf_study_toggled",
    activeView: msg.activeView,
    ...(msg.page !== undefined ? { page: msg.page } : {}),
  });
}

function handleSetKeyboardInsetMessage(
  msg: Extract<MobileHostToCanvasMessage, { readonly kind: "set_keyboard_inset" }>,
  ctx: HostMessageDispatchContext,
): void {
  if (!ctx.state.hasReceivedDocument || ctx.state.mode !== MOBILE_CANVAS_MODES.byKey.Edit) {
    ctx.setKeyboardInset(0);
    return;
  }
  const appliedInsetPx = ctx.setKeyboardInset(msg.insetPx);
  calibrateCaretForKeyboardInset({ insetPx: appliedInsetPx });
}

export function dispatchMobileHostMessage(
  msg: MobileHostToCanvasMessage,
  ctx: HostMessageDispatchContext,
): void {
  switch (msg.kind) {
    case "hello":
    case "rotate_session_token":
      return;
    case "init":
      handleInitMessage(msg, ctx);
      return;
    case "theme_change":
      ctx.setTheme(msg.theme);
      applyMobileCanvasTheme(msg.theme, { freezeTransitions: true });
      return;
    case "document_update":
      handleDocumentUpdateMessage(msg, ctx);
      return;
    case "set_mode":
      handleSetModeMessage(msg, ctx);
      return;
    case "apply_rewrite":
      void handleApplyRewriteMessage(msg, ctx);
      return;
    case "set_pdf_study_view":
      handleSetPdfStudyViewMessage(msg);
      return;
    case "set_keyboard_inset":
      handleSetKeyboardInsetMessage(msg, ctx);
      return;
    case "clear_selection":
      ctx.clearCanvasSelection();
      return;
    case "set_ime_suppressed":
      handleImeSuppressedMessage(msg.suppressed, ctx);
      return;
    case "exec_command":
      handleExecCommandMessage(msg, ctx);
      return;
    case "insert_at_trigger":
      handleInsertAtTriggerMessage(msg, ctx);
      return;
    case "scroll_to_heading":
      scrollToHeadingInContainer(ctx.canvasRoot, msg.headingId);
      return;
    case "flush_now":
      ctx.flushImmediately();
      return;
    case "find_set_query":
      if (ctx.state.hasReceivedDocument) {
        ctx.findController.setQuery(msg.query, buildFindTarget(ctx));
      }
      return;
    case "find_step":
      if (ctx.state.hasReceivedDocument) {
        ctx.findController.step(msg.direction, buildFindTarget(ctx));
      }
      return;
    case "find_close":
      ctx.findController.close(buildFindTarget(ctx));
      return;
  }
}
