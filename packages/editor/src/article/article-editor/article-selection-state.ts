import { detectEditorTrigger, MOBILE_CANVAS_TRIGGER_KINDS } from "@inkade/core/pure";
import type { MobileCanvasSelectionState, MobileCanvasTrigger } from "@inkade/core/pure";
import type { Editor } from "@tiptap/react";
import { searchReplacePluginKey } from "../../core/tiptap-search-bridge.ts";
import type {
  ArticleFindMatchReport,
  ArticleFindOptions,
  ArticleImeSuppressionOptions,
  ArticleSelectionRange,
} from "../types.ts";
import { blurDocumentActiveElement } from "./article-command-helpers.ts";

const TRACKED_INLINE_MARKS = ["bold", "italic", "strike", "code"] as const;
const ARTICLE_TAG_TRIGGER_RE = /(?:^|[\s(])#([a-zA-Z0-9_/\-\u4e00-\u9fa5]*)$/;

export function createEmptyArticleSelectionState(isDirty: boolean): MobileCanvasSelectionState {
  return {
    activeMarks: [],
    activeBlock: null,
    isOutline: false,
    canIndent: false,
    canOutdent: false,
    canMoveUp: false,
    canMoveDown: false,
    canUndo: false,
    canRedo: false,
    zoomBreadcrumb: [],
    isDirty,
  };
}

function resolveActiveBlock(editor: Editor): string | null {
  if (editor.isActive("heading", { level: 1 })) return "heading1";
  if (editor.isActive("heading", { level: 2 })) return "heading2";
  if (editor.isActive("heading", { level: 3 })) return "heading3";
  if (editor.isActive("taskList")) return "taskList";
  if (editor.isActive("bulletList")) return "bulletList";
  if (editor.isActive("orderedList")) return "orderedList";
  if (editor.isActive("blockquote")) return "blockquote";
  if (editor.isActive("codeBlock")) return "codeBlock";
  if (editor.isActive("paragraph")) return "paragraph";
  return null;
}

function normalizeWrappedIndex(requested: number, total: number): number {
  if (total <= 0) return -1;
  return ((requested % total) + total) % total;
}

function toMatchReport(activeIndex: number, total: number): ArticleFindMatchReport {
  if (total <= 0 || activeIndex < 0) {
    return { current: 0, total: 0 };
  }
  return { current: activeIndex + 1, total };
}

function scrollActiveFindMatch(editor: Editor, behavior: ScrollBehavior = "smooth"): void {
  const activeEl = editor.view.dom.querySelector<HTMLElement>(".inkade-search-match-active");
  if (activeEl && typeof activeEl.scrollIntoView === "function") {
    activeEl.scrollIntoView({ behavior, block: "center" });
  }
}

export function readArticleEditorSelectionRange(editor: Editor | null): ArticleSelectionRange | null {
  if (!editor || editor.isDestroyed) return null;
  const { from, to } = editor.state.selection;
  return { from, to };
}

export function setArticleEditorSelectionRange(
  editor: Editor | null,
  range: ArticleSelectionRange,
): boolean {
  if (!editor || editor.isDestroyed) return false;
  const docSize = editor.state.doc.content.size;
  const from = Math.max(0, Math.min(range.from, docSize));
  const to = Math.max(from, Math.min(range.to, docSize));
  return editor.chain().setTextSelection({ from, to }).run();
}

export function readArticleEditorSelectionState(
  editor: Editor | null,
  isDirty = false,
): MobileCanvasSelectionState {
  if (!editor || editor.isDestroyed) {
    return createEmptyArticleSelectionState(isDirty);
  }

  const activeMarks: string[] = TRACKED_INLINE_MARKS.filter((mark) => editor.isActive(mark));
  if (editor.isActive("inkadeHighlight")) {
    activeMarks.push("highlight");
  }
  if (editor.isActive("link")) {
    activeMarks.push("link");
  }

  const can = editor.can();
  const { $from } = editor.state.selection;
  const blockIndex = $from.depth >= 1 ? $from.index(0) : -1;

  return {
    activeMarks,
    activeBlock: resolveActiveBlock(editor),
    isOutline: false,
    canIndent: can.sinkListItem("taskItem") || can.sinkListItem("listItem"),
    canOutdent: can.liftListItem("taskItem") || can.liftListItem("listItem"),
    canMoveUp: blockIndex > 0,
    canMoveDown: blockIndex >= 0 && blockIndex < editor.state.doc.childCount - 1,
    canUndo: can.undo(),
    canRedo: can.redo(),
    zoomBreadcrumb: [],
    isDirty,
  };
}

export function detectArticleEditorTrigger(editor: Editor | null): MobileCanvasTrigger | null {
  if (!editor || editor.isDestroyed || !editor.isEditable) return null;
  const { selection } = editor.state;
  if (!selection.empty) return null;
  const { $from } = selection;
  if (!$from.parent.isTextblock) return null;

  const textBefore = $from.parent.textBetween(0, $from.parentOffset);
  const coreTrigger = detectEditorTrigger(textBefore, $from.pos);
  if (coreTrigger) {
    return {
      kind: coreTrigger.kind,
      query: coreTrigger.query,
      from: coreTrigger.rangeFrom,
      to: coreTrigger.rangeTo,
    };
  }

  const tagMatch = ARTICLE_TAG_TRIGGER_RE.exec(textBefore);
  if (tagMatch) {
    const hashOffset = tagMatch[0].indexOf("#");
    const startIndex = tagMatch.index + hashOffset;
    const startPos = Math.max(0, $from.pos - ($from.parentOffset - startIndex));
    return {
      kind: MOBILE_CANVAS_TRIGGER_KINDS.byKey.Tag,
      query: tagMatch[1] ?? "",
      from: startPos,
      to: $from.pos,
    };
  }

  return null;
}

export function setArticleEditorFindQuery(
  editor: Editor | null,
  query: string,
  options?: ArticleFindOptions,
): ArticleFindMatchReport {
  if (!editor || editor.isDestroyed) {
    return { current: 0, total: 0 };
  }
  const caseSensitive = Boolean(options?.caseSensitive);
  const tr = editor.state.tr
    .setMeta("addToHistory", false)
    .setMeta(searchReplacePluginKey, {
      type: query ? "setQuery" : "clear",
      ...(query ? { query, caseSensitive, activeIndex: 0 } : {}),
    });
  editor.view.dispatch(tr);

  const pluginState = searchReplacePluginKey.getState(editor.state);
  const total = pluginState?.matches.length ?? 0;
  const activeIndex = pluginState?.activeIndex ?? -1;
  if (total > 0) {
    scrollActiveFindMatch(editor, options?.scrollBehavior ?? "smooth");
  }
  return toMatchReport(activeIndex, total);
}

export function stepArticleEditorFindMatch(
  editor: Editor | null,
  direction: "next" | "prev",
  options?: { readonly scrollBehavior?: ScrollBehavior | undefined },
): ArticleFindMatchReport {
  if (!editor || editor.isDestroyed) {
    return { current: 0, total: 0 };
  }
  const currentState = searchReplacePluginKey.getState(editor.state);
  const total = currentState?.matches.length ?? 0;
  if (total <= 0) {
    return { current: 0, total: 0 };
  }
  const base = currentState && currentState.activeIndex >= 0 ? currentState.activeIndex : 0;
  const delta = direction === "next" ? 1 : -1;
  const nextIndex = normalizeWrappedIndex(base + delta, total);
  const tr = editor.state.tr
    .setMeta("addToHistory", false)
    .setMeta(searchReplacePluginKey, {
      type: "setActiveIndex",
      activeIndex: nextIndex,
    });
  editor.view.dispatch(tr);
  scrollActiveFindMatch(editor, options?.scrollBehavior ?? "smooth");
  return toMatchReport(nextIndex, total);
}

export function clearArticleEditorFind(editor: Editor | null): void {
  if (!editor || editor.isDestroyed) return;
  const tr = editor.state.tr
    .setMeta("addToHistory", false)
    .setMeta(searchReplacePluginKey, { type: "clear" });
  editor.view.dispatch(tr);
}

export function setArticleEditorImeSuppressed(
  editor: Editor | null,
  suppressed: boolean,
  options?: ArticleImeSuppressionOptions,
): void {
  if (!editor || editor.isDestroyed) return;
  const dom = editor.view.dom;
  if (suppressed) {
    dom.setAttribute("inputmode", "none");
    dom.setAttribute("data-ime-suppressed", "true");
    if (options?.suppressContentEditable) {
      dom.setAttribute("contenteditable", "false");
    }
    editor.commands.blur();
    dom.blur();
    blurDocumentActiveElement();
    return;
  }

  dom.removeAttribute("inputmode");
  dom.removeAttribute("data-ime-suppressed");
  if (options?.suppressContentEditable || dom.getAttribute("contenteditable") === "false") {
    dom.setAttribute("contenteditable", editor.isEditable ? "true" : "false");
  }
}

export function subscribeArticleEditorSelection(
  editor: Editor | null,
  listener: () => void,
): () => void {
  if (!editor || editor.isDestroyed) {
    return () => {
      // No active editor instance to detach from.
    };
  }
  editor.on("selectionUpdate", listener);
  editor.on("transaction", listener);
  return () => {
    if (!editor.isDestroyed) {
      editor.off("selectionUpdate", listener);
      editor.off("transaction", listener);
    }
  };
}
