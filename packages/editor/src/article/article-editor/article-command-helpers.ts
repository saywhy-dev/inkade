import {
  isSafeExternalUrl,
  normalizeHighlightColor,
  todayLocalDateString,
} from "@inkade/core";
import type { Editor } from "@tiptap/react";
import type { ArticleSelectionRange } from "../types.ts";

export type ArticleEditorChain = ReturnType<Editor["chain"]>;

function shouldRestoreSelection(
  editor: Editor,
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

export function startCommandChain(
  editor: Editor,
  preserveBlur: boolean,
  savedSelection?: ArticleSelectionRange | null,
): ArticleEditorChain {
  const chain = editor.chain();
  if (!preserveBlur) {
    return chain.focus();
  }
  if (
    typeof chain.setTextSelection === "function" &&
    shouldRestoreSelection(editor, savedSelection)
  ) {
    return chain.setTextSelection({ from: savedSelection.from, to: savedSelection.to });
  }
  return chain;
}

export function restoreSelectionBeforeDirectTx(
  editor: Editor,
  preserveBlur: boolean,
  savedSelection?: ArticleSelectionRange | null,
): void {
  if (!preserveBlur || !shouldRestoreSelection(editor, savedSelection)) return;
  const chain = editor.chain();
  if (typeof chain.setTextSelection === "function") {
    chain.setTextSelection({ from: savedSelection.from, to: savedSelection.to }).run();
  }
}

export function blurDocumentActiveElement(): void {
  if (typeof document !== "undefined" && document.activeElement instanceof HTMLElement) {
    document.activeElement.blur();
  }
}

export function clampTableDimension(raw: unknown, fallback: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  return Math.max(2, Math.min(10, Math.round(raw)));
}

function isSafeLinkHref(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/") || trimmed.startsWith("#")) return true;
  return isSafeExternalUrl(trimmed);
}

export function moveTopLevelBlock(
  editor: Editor,
  direction: "up" | "down",
  preserveBlur: boolean,
  savedSelection?: ArticleSelectionRange | null,
): boolean {
  restoreSelectionBeforeDirectTx(editor, preserveBlur, savedSelection);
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

export function executeBackspace(
  editor: Editor,
  preserveBlur: boolean,
  savedSelection?: ArticleSelectionRange | null,
): boolean {
  restoreSelectionBeforeDirectTx(editor, preserveBlur, savedSelection);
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

  const chain = startCommandChain(editor, preserveBlur, savedSelection);
  if (typeof chain.joinBackward === "function") {
    return chain.joinBackward().run();
  }
  return false;
}

function unsetLinkMark(chain: ArticleEditorChain): boolean {
  const extended = chain.extendMarkRange("link");
  if (typeof extended.unsetLink === "function") {
    return extended.unsetLink().run();
  }
  return extended.unsetMark("link").run();
}

function setLinkMark(chain: ArticleEditorChain, href: string): boolean {
  if (typeof chain.setLink === "function") {
    return chain.setLink({ href }).run();
  }
  return chain.setMark("link", { href }).run();
}

export function executeEditLink(
  editor: Editor,
  payload: Readonly<Record<string, unknown>> | undefined,
  preserveBlur: boolean,
  savedSelection?: ArticleSelectionRange | null,
): boolean {
  restoreSelectionBeforeDirectTx(editor, preserveBlur, savedSelection);
  const chain = startCommandChain(editor, preserveBlur, savedSelection);
  const rawHref = typeof payload?.href === "string" ? payload.href.trim() : undefined;
  const remove = payload?.remove === true || rawHref === "";
  if (remove) {
    return unsetLinkMark(chain);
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
    return setLinkMark(chain.extendMarkRange("link"), rawHref);
  }

  if (editor.isActive("link")) {
    return unsetLinkMark(chain);
  }

  const { selection } = editor.state;
  if (!selection.empty && selection.$from.parent.isTextblock) {
    const startOffset = selection.$from.parentOffset;
    const endOffset = startOffset + (selection.to - selection.from);
    const selectedText = selection.$from.parent.textBetween(startOffset, endOffset).trim();
    if (isSafeLinkHref(selectedText)) {
      return setLinkMark(chain, selectedText);
    }
  }
  return false;
}

export function executeInsertDate(
  chain: ArticleEditorChain,
  payload: Readonly<Record<string, unknown>> | undefined,
): boolean {
  const rawDate =
    typeof payload?.date === "string" && payload.date.trim()
      ? payload.date.trim()
      : todayLocalDateString();
  if (payload?.asWikilink === true) {
    return chain
      .insertContent([
        { type: "inkadeWikilink", attrs: { target: rawDate } },
        { type: "text", text: " " },
      ])
      .run();
  }
  return chain.insertContent(rawDate).run();
}

export function executeToggleHighlight(
  editor: Editor,
  chain: ArticleEditorChain,
  payload: Readonly<Record<string, unknown>> | undefined,
): boolean {
  if (payload?.clear === true || payload?.color === null) {
    return chain.unsetMark("inkadeHighlight").run();
  }
  const explicitColor = typeof payload?.color === "string" ? payload.color : undefined;
  const color = normalizeHighlightColor(explicitColor);
  const isAlreadyActive = explicitColor
    ? editor.isActive("inkadeHighlight", { color })
    : editor.isActive("inkadeHighlight");
  if (isAlreadyActive) {
    return chain.unsetMark("inkadeHighlight").run();
  }
  return chain.setMark("inkadeHighlight", { color }).run();
}

export function executeInsertNewline(
  editor: Editor,
  chain: ArticleEditorChain,
  payload: Readonly<Record<string, unknown>> | undefined,
): boolean {
  if (payload?.hard === true && typeof chain.setHardBreak === "function") {
    return chain.setHardBreak().run();
  }
  if (editor.isActive("codeBlock")) {
    return chain.insertContent("\n").run();
  }
  return chain.splitBlock().run();
}

export function executeListIndent(
  editor: Editor,
  direction: "indent" | "outdent",
  createChain: () => ArticleEditorChain,
): boolean {
  const can = editor.can();
  if (direction === "indent") {
    if (can.sinkListItem("taskItem")) return createChain().sinkListItem("taskItem").run();
    if (can.sinkListItem("listItem")) return createChain().sinkListItem("listItem").run();
    return false;
  }
  if (can.liftListItem("taskItem")) return createChain().liftListItem("taskItem").run();
  if (can.liftListItem("listItem")) return createChain().liftListItem("listItem").run();
  return false;
}
