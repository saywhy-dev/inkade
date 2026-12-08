import {
  detectEditorTrigger,
  isSafeExternalUrl,
  normalizeCalloutKind,
  normalizeHighlightColor,
  slugifyTitle,
  todayLocalDateString,
  type MobileCanvasSelectionState,
  type MobileCanvasTrigger,
  type MobileEditorCommand,
} from "@inkade/core";
import type { ArticleEditorHandle } from "@inkade/editor/article";
import { extractTagTrigger } from "@inkade/editor/outline";

interface TipTapPosLike {
  readonly pos: number;
  readonly depth: number;
  readonly parentOffset: number;
  readonly parent: {
    readonly isTextblock: boolean;
    readonly textBetween: (from: number, to: number) => string;
  };
  readonly index: (depth: number) => number;
  readonly before: (depth: number) => number;
  readonly start: (depth?: number) => number;
}

interface TipTapNodeLike {
  readonly nodeSize: number;
  readonly childCount: number;
  readonly content: { readonly size: number };
  readonly child: (index: number) => TipTapNodeLike;
}

interface TipTapTransactionLike {
  readonly delete: (from: number, to: number) => TipTapTransactionLike;
  readonly deleteSelection: () => TipTapTransactionLike;
  readonly insert: (pos: number, content: TipTapNodeLike) => TipTapTransactionLike;
  readonly setMeta: (key: unknown, value: unknown) => TipTapTransactionLike;
  readonly scrollIntoView: () => TipTapTransactionLike;
}

interface TipTapChainLike {
  readonly focus: () => TipTapChainLike;
  readonly blur: () => TipTapChainLike;
  readonly setTextSelection?: (
    position: number | { readonly from: number; readonly to: number },
  ) => TipTapChainLike;
  readonly toggleBold: () => TipTapChainLike;
  readonly toggleItalic: () => TipTapChainLike;
  readonly toggleStrike: () => TipTapChainLike;
  readonly toggleCode: () => TipTapChainLike;
  readonly toggleHeading: (attrs: { readonly level: 1 | 2 | 3 }) => TipTapChainLike;
  readonly toggleBulletList: () => TipTapChainLike;
  readonly toggleOrderedList: () => TipTapChainLike;
  readonly toggleTaskList: () => TipTapChainLike;
  readonly toggleBlockquote: () => TipTapChainLike;
  readonly toggleCodeBlock: () => TipTapChainLike;
  readonly setHorizontalRule: () => TipTapChainLike;
  readonly sinkListItem: (typeName: string) => TipTapChainLike;
  readonly liftListItem: (typeName: string) => TipTapChainLike;
  readonly undo: () => TipTapChainLike;
  readonly redo: () => TipTapChainLike;
  readonly insertContent: (content: unknown) => TipTapChainLike;
  readonly insertContentAt: (
    range: { readonly from: number; readonly to: number },
    content: unknown,
  ) => TipTapChainLike;
  readonly insertTable?: (options?: {
    readonly rows?: number;
    readonly cols?: number;
    readonly withHeaderRow?: boolean;
  }) => TipTapChainLike;
  readonly setMark: (typeOrName: string, attributes?: Record<string, unknown>) => TipTapChainLike;
  readonly unsetMark: (typeOrName: string) => TipTapChainLike;
  readonly splitBlock: () => TipTapChainLike;
  readonly setHardBreak?: () => TipTapChainLike;
  readonly joinBackward?: () => TipTapChainLike;
  readonly extendMarkRange: (typeOrName: string) => TipTapChainLike;
  readonly setLink?: (attributes: { readonly href: string }) => TipTapChainLike;
  readonly unsetLink?: () => TipTapChainLike;
  readonly run: () => boolean;
}

interface TipTapCanLike {
  readonly undo: () => boolean;
  readonly redo: () => boolean;
  readonly sinkListItem: (typeName: string) => boolean;
  readonly liftListItem: (typeName: string) => boolean;
}

export interface TipTapEditorLike {
  readonly isDestroyed: boolean;
  readonly isEditable: boolean;
  readonly state: {
    readonly doc: TipTapNodeLike;
    readonly selection: {
      readonly from: number;
      readonly to: number;
      readonly empty: boolean;
      readonly $from: TipTapPosLike;
    };
    readonly tr: TipTapTransactionLike;
  };
  readonly view: {
    readonly dom: HTMLElement;
    readonly dispatch: (tr: TipTapTransactionLike) => void;
    readonly focus: () => void;
  };
  readonly commands: {
    readonly focus: (position?: "start" | "end" | number | boolean) => boolean;
    readonly blur: () => boolean;
  };
  readonly isActive: (name: string, attributes?: Record<string, unknown>) => boolean;
  readonly can: () => TipTapCanLike;
  readonly chain: () => TipTapChainLike;
  readonly on: (event: string, callback: () => void) => void;
  readonly off: (event: string, callback: () => void) => void;
}

interface ProseMirrorDomWithTipTap extends HTMLElement {
  readonly editor?: TipTapEditorLike | undefined;
}

export function findArticleTipTapEditor(
  container: HTMLElement | null,
): TipTapEditorLike | null {
  if (!container) return null;
  const pmEl = container.querySelector<ProseMirrorDomWithTipTap>(".ProseMirror");
  const editor = pmEl?.editor;
  if (!editor || editor.isDestroyed) return null;
  return editor;
}

export interface ArticleSelectionRange {
  readonly from: number;
  readonly to: number;
}

export interface ExecuteArticleCommandOptions {
  readonly preserveBlur?: boolean | undefined;
  readonly savedSelection?: ArticleSelectionRange | null | undefined;
}

function shouldRestoreArticleSelection(
  editor: TipTapEditorLike,
  savedSelection: ArticleSelectionRange | null | undefined,
): savedSelection is ArticleSelectionRange {
  if (!savedSelection) return false;
  const docSize = editor.state.doc.content.size;
  if (
    savedSelection.from < 0 ||
    savedSelection.to < savedSelection.from ||
    savedSelection.to > docSize
  ) {
    return false;
  }
  const current = editor.state.selection;
  if (current.from === savedSelection.from && current.to === savedSelection.to) {
    return false;
  }
  if (current.empty && savedSelection.to > savedSelection.from) {
    return true;
  }
  return current.empty && current.from <= 1 && savedSelection.from > 1;
}

function startArticleChain(
  editor: TipTapEditorLike,
  preserveBlur: boolean,
  savedSelection?: ArticleSelectionRange | null,
): TipTapChainLike {
  const chain = editor.chain();
  if (!preserveBlur) {
    return chain.focus();
  }
  if (
    typeof chain.setTextSelection === "function" &&
    shouldRestoreArticleSelection(editor, savedSelection)
  ) {
    return chain.setTextSelection({ from: savedSelection.from, to: savedSelection.to });
  }
  return chain;
}

function restoreSelectionIfNeededBeforeDirectTx(
  editor: TipTapEditorLike,
  preserveBlur: boolean,
  savedSelection?: ArticleSelectionRange | null,
): void {
  if (!preserveBlur || !shouldRestoreArticleSelection(editor, savedSelection)) return;
  const chain = editor.chain();
  if (typeof chain.setTextSelection === "function") {
    chain.setTextSelection({ from: savedSelection.from, to: savedSelection.to }).run();
  }
}

function blurDocumentActiveElement(): void {
  if (typeof document !== "undefined" && document.activeElement instanceof HTMLElement) {
    document.activeElement.blur();
  }
}

function moveArticleTopLevelBlock(
  editor: TipTapEditorLike,
  direction: "up" | "down",
  preserveBlur: boolean,
  savedSelection?: ArticleSelectionRange | null,
): boolean {
  restoreSelectionIfNeededBeforeDirectTx(editor, preserveBlur, savedSelection);
  const { state, view } = editor;
  const { $from } = state.selection;
  if ($from.depth < 1) return false;

  const blockIndex = $from.index(0);
  const swapIndex = direction === "up" ? blockIndex - 1 : blockIndex + 1;
  if (swapIndex < 0 || swapIndex >= state.doc.childCount) return false;

  const currentPos = $from.before(1);
  const currentNode = state.doc.child(blockIndex);
  const swapNode = state.doc.child(swapIndex);

  let tr = state.tr;
  if (direction === "up") {
    const prevPos = currentPos - swapNode.nodeSize;
    tr = tr.delete(currentPos, currentPos + currentNode.nodeSize).insert(prevPos, currentNode);
  } else {
    const afterNextPos = currentPos + currentNode.nodeSize + swapNode.nodeSize;
    tr = tr.insert(afterNextPos, currentNode).delete(currentPos, currentPos + currentNode.nodeSize);
  }
  view.dispatch(tr.scrollIntoView());
  if (!preserveBlur) {
    view.focus();
  }
  return true;
}

function clampTableDimension(raw: unknown, fallback: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  return Math.max(2, Math.min(10, Math.round(raw)));
}

function isSafeLinkHref(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/") || trimmed.startsWith("#")) return true;
  return isSafeExternalUrl(trimmed);
}

function executeArticleBackspace(
  editor: TipTapEditorLike,
  preserveBlur: boolean,
  savedSelection?: ArticleSelectionRange | null,
): boolean {
  restoreSelectionIfNeededBeforeDirectTx(editor, preserveBlur, savedSelection);
  const { state, view } = editor;
  const { selection } = state;
  if (!selection.empty) {
    view.dispatch(state.tr.deleteSelection().scrollIntoView());
    if (!preserveBlur) {
      view.focus();
    }
    return true;
  }

  const { $from } = selection;
  if ($from.parentOffset > 0) {
    const beforeText = $from.parent.textBetween(0, $from.parentOffset);
    const lastCode = beforeText.charCodeAt(beforeText.length - 1);
    const prevCode = beforeText.length >= 2 ? beforeText.charCodeAt(beforeText.length - 2) : 0;
    const isSurrogatePair =
      lastCode >= 0xdc00 && lastCode <= 0xdfff && prevCode >= 0xd800 && prevCode <= 0xdbff;
    const step = isSurrogatePair ? 2 : 1;
    const delFrom = Math.max($from.start(), selection.from - step);
    view.dispatch(state.tr.delete(delFrom, selection.from).scrollIntoView());
    if (!preserveBlur) {
      view.focus();
    }
    return true;
  }

  const chain = startArticleChain(editor, preserveBlur, savedSelection);
  if (typeof chain.joinBackward === "function") {
    return chain.joinBackward().run();
  }
  return false;
}

function executeArticleEditLink(
  editor: TipTapEditorLike,
  payload?: Readonly<Record<string, unknown>>,
  preserveBlur = false,
  savedSelection?: ArticleSelectionRange | null,
): boolean {
  restoreSelectionIfNeededBeforeDirectTx(editor, preserveBlur, savedSelection);
  const chain = startArticleChain(editor, preserveBlur, savedSelection);
  const rawHref = typeof payload?.href === "string" ? payload.href.trim() : undefined;
  const remove = payload?.remove === true || rawHref === "";
  if (remove) {
    const extended = chain.extendMarkRange("link");
    if (typeof extended.unsetLink === "function") {
      return extended.unsetLink().run();
    }
    return extended.unsetMark("link").run();
  }

  if (rawHref !== undefined) {
    if (!isSafeLinkHref(rawHref)) return false;
    const { selection } = editor.state;
    if (selection.empty) {
      const label =
        typeof payload?.text === "string" && payload.text.trim() ? payload.text.trim() : rawHref;
      return chain
        .insertContent({
          type: "text",
          text: label,
          marks: [{ type: "link", attrs: { href: rawHref } }],
        })
        .run();
    }
    const extended = chain.extendMarkRange("link");
    if (typeof extended.setLink === "function") {
      return extended.setLink({ href: rawHref }).run();
    }
    return extended.setMark("link", { href: rawHref }).run();
  }

  if (editor.isActive("link")) {
    const extended = chain.extendMarkRange("link");
    if (typeof extended.unsetLink === "function") {
      return extended.unsetLink().run();
    }
    return extended.unsetMark("link").run();
  }

  const { selection } = editor.state;
  if (!selection.empty && selection.$from.parent.isTextblock) {
    const startOffset = selection.$from.parentOffset;
    const endOffset = startOffset + (selection.to - selection.from);
    const selectedText = selection.$from.parent.textBetween(startOffset, endOffset).trim();
    if (isSafeLinkHref(selectedText)) {
      if (typeof chain.setLink === "function") {
        return chain.setLink({ href: selectedText }).run();
      }
      return chain.setMark("link", { href: selectedText }).run();
    }
  }
  return false;
}

export function executeArticleCommand(
  editor: TipTapEditorLike | null,
  command: MobileEditorCommand,
  fallbackHandle?: ArticleEditorHandle | null,
  payload?: Readonly<Record<string, unknown>>,
  options?: ExecuteArticleCommandOptions,
): boolean {
  if (!editor || editor.isDestroyed) {
    if (command === "focus") {
      fallbackHandle?.focusEnd();
      return Boolean(fallbackHandle);
    }
    if (command === "blur") {
      blurDocumentActiveElement();
      return true;
    }
    return false;
  }

  const preserveBlur = Boolean(options?.preserveBlur || payload?.preserveBlur === true);
  const savedSelection = options?.savedSelection;
  const chain = (): TipTapChainLike => startArticleChain(editor, preserveBlur, savedSelection);

  switch (command) {
    case "bold":
      return chain().toggleBold().run();
    case "italic":
      return chain().toggleItalic().run();
    case "strike":
      return chain().toggleStrike().run();
    case "code":
      return chain().toggleCode().run();
    case "heading1":
      return chain().toggleHeading({ level: 1 }).run();
    case "heading2":
      return chain().toggleHeading({ level: 2 }).run();
    case "heading3":
      return chain().toggleHeading({ level: 3 }).run();
    case "bulletList":
      return chain().toggleBulletList().run();
    case "orderedList":
      return chain().toggleOrderedList().run();
    case "taskList":
      return chain().toggleTaskList().run();
    case "blockquote":
      return chain().toggleBlockquote().run();
    case "codeBlock":
      return chain().toggleCodeBlock().run();
    case "horizontalRule":
    case "insert_divider":
      return chain().setHorizontalRule().run();
    case "insert_date": {
      const rawDate =
        typeof payload?.date === "string" && payload.date.trim()
          ? payload.date.trim()
          : todayLocalDateString();
      if (payload?.asWikilink === true) {
        return chain()
          .insertContent([
            { type: "inkadeWikilink", attrs: { target: rawDate } },
            { type: "text", text: " " },
          ])
          .run();
      }
      return chain().insertContent(rawDate).run();
    }
    case "insert_table": {
      const tableChain = chain();
      if (typeof tableChain.insertTable !== "function") return false;
      return tableChain
        .insertTable({
          rows: clampTableDimension(payload?.rows, 3),
          cols: clampTableDimension(payload?.cols, 3),
          withHeaderRow: true,
        })
        .run();
    }
    case "insert_callout": {
      const kind = normalizeCalloutKind(typeof payload?.kind === "string" ? payload.kind : "note");
      return chain()
        .insertContent({
          type: "inkadeCallout",
          attrs: { kind },
          content: [{ type: "paragraph" }],
        })
        .run();
    }
    case "toggle_highlight": {
      if (payload?.clear === true || payload?.color === null) {
        return chain().unsetMark("inkadeHighlight").run();
      }
      const explicitColor = typeof payload?.color === "string" ? payload.color : undefined;
      const color = normalizeHighlightColor(explicitColor);
      const isAlreadyActive = explicitColor
        ? editor.isActive("inkadeHighlight", { color })
        : editor.isActive("inkadeHighlight");
      if (isAlreadyActive) {
        return chain().unsetMark("inkadeHighlight").run();
      }
      return chain().setMark("inkadeHighlight", { color }).run();
    }
    case "backspace":
      return executeArticleBackspace(editor, preserveBlur, savedSelection);
    case "insert_newline": {
      const newlineChain = chain();
      if (payload?.hard === true && typeof newlineChain.setHardBreak === "function") {
        return newlineChain.setHardBreak().run();
      }
      if (editor.isActive("codeBlock")) {
        return newlineChain.insertContent("\n").run();
      }
      return newlineChain.splitBlock().run();
    }
    case "edit_link":
      return executeArticleEditLink(editor, payload, preserveBlur, savedSelection);
    case "indent":
      if (editor.can().sinkListItem("taskItem")) {
        return chain().sinkListItem("taskItem").run();
      }
      if (editor.can().sinkListItem("listItem")) {
        return chain().sinkListItem("listItem").run();
      }
      return false;
    case "outdent":
      if (editor.can().liftListItem("taskItem")) {
        return chain().liftListItem("taskItem").run();
      }
      if (editor.can().liftListItem("listItem")) {
        return chain().liftListItem("listItem").run();
      }
      return false;
    case "moveUp":
      return moveArticleTopLevelBlock(editor, "up", preserveBlur, savedSelection);
    case "moveDown":
      return moveArticleTopLevelBlock(editor, "down", preserveBlur, savedSelection);
    case "undo":
      return chain().undo().run();
    case "redo":
      return chain().redo().run();
    case "focus":
      return editor.commands.focus();
    case "blur": {
      const ok = editor.commands.blur();
      editor.view.dom.blur();
      blurDocumentActiveElement();
      return ok;
    }
    case "zoomIn":
    case "zoomOut":
      return false;
  }
}

const WIKILINK_INSERT_RE = /^\[\[([^[\]]+)\]\]\s*$/;

export function insertTextAtArticleTrigger(
  editor: TipTapEditorLike | null,
  input: {
    readonly text: string;
    readonly replaceFrom?: number | undefined;
    readonly replaceTo?: number | undefined;
    readonly activeTrigger?: MobileCanvasTrigger | null | undefined;
  },
): boolean {
  if (!editor || editor.isDestroyed) return false;
  const docSize = editor.state.doc.content.size;
  const sel = editor.state.selection;
  const rawFrom = input.replaceFrom ?? input.activeTrigger?.from ?? sel.from;
  const rawTo = input.replaceTo ?? input.activeTrigger?.to ?? sel.to;
  const from = Math.max(0, Math.min(rawFrom, docSize));
  const to = Math.max(from, Math.min(rawTo, docSize));

  const wikiMatch = WIKILINK_INSERT_RE.exec(input.text.trim());
  if (wikiMatch?.[1]) {
    return editor
      .chain()
      .focus()
      .insertContentAt({ from, to }, [
        { type: "inkadeWikilink", attrs: { target: wikiMatch[1] } },
        { type: "text", text: " " },
      ])
      .run();
  }

  return editor.chain().focus().insertContentAt({ from, to }, input.text).run();
}

const TRACKED_INLINE_MARKS = ["bold", "italic", "strike", "code"] as const;

function resolveArticleActiveBlock(editor: TipTapEditorLike): string | null {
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

export function readArticleSelectionState(
  editor: TipTapEditorLike | null,
  isDirty: boolean,
): MobileCanvasSelectionState {
  if (!editor || editor.isDestroyed) {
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
    activeBlock: resolveArticleActiveBlock(editor),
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

export function detectArticleTriggerFromEditor(
  editor: TipTapEditorLike | null,
): MobileCanvasTrigger | null {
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

  const tagTrigger = extractTagTrigger(textBefore, $from.parentOffset);
  if (tagTrigger) {
    const startPos = Math.max(0, $from.pos - ($from.parentOffset - tagTrigger.startIndex));
    return {
      kind: "tag",
      query: tagTrigger.query,
      from: startPos,
      to: $from.pos,
    };
  }

  return null;
}

/**
 * Scrolls to a heading by exact `id` (Read Mode `rehype-slug`) or by matching
 * slugified heading text in order (Edit Mode TipTap headings without DOM `id`s).
 */
export function scrollToHeadingInContainer(
  container: HTMLElement | null,
  headingId: string,
): boolean {
  const trimmed = headingId.trim();
  if (!trimmed) return false;

  const byId = typeof document !== "undefined" ? document.getElementById(trimmed) : null;
  if (byId && (!container || container.contains(byId))) {
    byId.scrollIntoView?.({ behavior: "smooth", block: "start" });
    return true;
  }

  if (!container) return false;
  const headings = container.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6");
  const seenSlugs = new Map<string, number>();

  for (const el of headings) {
    if (el.id === trimmed) {
      el.scrollIntoView?.({ behavior: "smooth", block: "start" });
      return true;
    }
    const baseSlug = slugifyTitle(el.textContent?.trim() || "section") || "section";
    const count = seenSlugs.get(baseSlug) ?? 0;
    seenSlugs.set(baseSlug, count + 1);
    const candidateSlug = count === 0 ? baseSlug : `${baseSlug}-${count}`;
    if (candidateSlug === trimmed) {
      el.scrollIntoView?.({ behavior: "smooth", block: "start" });
      return true;
    }
  }

  return false;
}
