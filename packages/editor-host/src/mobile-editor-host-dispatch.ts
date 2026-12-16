import {
  asDocumentId,
  type MobileCanvasThemePayload,
  type MobileCanvasTrigger,
  type MobileHostToCanvasMessage,
  type OutlineNode,
  type OutlineNodeId,
} from "@inkade/core";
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
  resolveMobileCanvasCleanBody,
  syncProseMirrorImeSuppression,
  type MobileCanvasDocumentState,
} from "./bridge-contract.ts";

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
  readonly setLocalOutlineNodes: (nodes: readonly OutlineNode[]) => void;
  readonly setLatestMarkdown: (markdown: string) => void;
  readonly setLastDirtyEmitted: (dirty: boolean) => void;
  readonly setTheme: React.Dispatch<React.SetStateAction<MobileCanvasThemePayload>>;
  readonly setFocusRootId: React.Dispatch<React.SetStateAction<OutlineNodeId | null>>;
  readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setLiveMarkdown: React.Dispatch<React.SetStateAction<string>>;
  readonly setState: React.Dispatch<React.SetStateAction<MobileCanvasDocumentState>>;
  readonly flushImmediately: () => void;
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
  const nextOutlineNodes =
    msg.documentKind === "outline"
      ? toMobileCanvasOutlineNodes(asDocumentId(msg.documentId), msg.outlineNodes, msg.markdown)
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
  const cleanBody = resolveMobileCanvasCleanBody(nextKind, msg.markdown, msg.title);
  const nextOutlineNodes =
    nextKind === "outline"
      ? toMobileCanvasOutlineNodes(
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
    ctx.resetTransientBridgeCursors();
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
    bindings: msg.bindings ?? (switchedDoc ? [] : current.bindings),
    comments: msg.comments ?? (switchedDoc ? [] : current.comments),
    outlineNodes: msg.outlineNodes ?? (switchedDoc ? undefined : current.outlineNodes),
    hasReceivedDocument: true,
  }));
}

function handleImeSuppressedMessage(
  suppressed: boolean,
  ctx: HostMessageDispatchContext,
): void {
  if (suppressed) {
    const selectionRange = ctx.articleHandle?.getSelectionRange?.() ?? null;
    if (selectionRange) {
      ctx.setLastArticleSelection(selectionRange);
    }
    ctx.setImeSuppressed(true);
    ctx.articleHandle?.setImeSuppressed?.(true);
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
  ctx.articleHandle?.setImeSuppressed?.(false);
  syncProseMirrorImeSuppression(ctx.canvasRoot, false);
  ctx.setLastArticleSelection(null);
}

function handleExecCommandMessage(
  msg: Extract<MobileHostToCanvasMessage, { readonly kind: "exec_command" }>,
  ctx: HostMessageDispatchContext,
): void {
  if (!ctx.state.hasReceivedDocument) return;
  const preserveBlur = ctx.imeSuppressed || msg.payload?.preserveBlur === true;
  if (ctx.state.documentKind === "outline") {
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
      const nextSelection = ctx.articleHandle?.getSelectionRange?.() ?? null;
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
  if (ctx.state.documentKind === "outline") {
    insertTextAtOutlineTrigger(ctx.canvasRoot, insertInput);
  } else {
    insertTextAtArticleTrigger(ctx.articleHandle, insertInput);
  }
  ctx.clearActiveTrigger();
  ctx.scheduleSelectionAndTriggerEmit();
}

export function dispatchMobileHostMessage(
  msg: MobileHostToCanvasMessage,
  ctx: HostMessageDispatchContext,
): void {
  switch (msg.kind) {
    case "hello":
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
      if (ctx.state.mode === "edit" && msg.mode === "read") {
        ctx.flushImmediately();
      }
      if (msg.mode === "read") {
        ctx.setKeyboardInset(0);
      }
      ctx.scrollTracker.reset(typeof window !== "undefined" ? window.scrollY : 0);
      ctx.setState((prev) => (prev.mode === msg.mode ? prev : { ...prev, mode: msg.mode }));
      return;
    case "set_keyboard_inset": {
      if (!ctx.state.hasReceivedDocument || ctx.state.mode !== "edit") {
        ctx.setKeyboardInset(0);
        return;
      }
      const appliedInsetPx = ctx.setKeyboardInset(msg.insetPx);
      calibrateCaretForKeyboardInset({ insetPx: appliedInsetPx });
      return;
    }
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
