import type { EditorView } from "@tiptap/pm/view";
import type { Editor } from "@tiptap/react";
import type React from "react";
import { findFoldedMatches } from "./case-fold-search.ts";
import {
  dispatchViewClearSearch,
  dispatchViewFindNextMatch,
  dispatchViewFindPreviousMatch,
  dispatchViewSetSearchTerm,
  getSearchReplaceState,
} from "./prosemirror-search.ts";
import {
  dispatchClearSearch,
  dispatchFindNextMatch,
  dispatchFindPreviousMatch,
  dispatchReplaceAllMatches,
  dispatchReplaceCurrentMatch,
  dispatchSetSearchTerm,
} from "./tiptap-search-bridge.ts";

export interface TextareaMatchRange {
  readonly start: number;
  readonly end: number;
}

export interface FindMatchStatus {
  readonly matchCount: number;
  readonly activeIndex: number;
}

export interface FindEngineAdapter {
  readonly id: "tiptap" | "prosemirror" | "textarea" | "dom";
  readonly supportsReplace: boolean;
  setQuery(query: string, caseSensitive: boolean): FindMatchStatus;
  /**
   * Recomputes matches against the current text without moving the caret or stealing focus.
   * Used when the searched text changes while the user is editing inside it (source mode).
   */
  refreshMatches?(query: string, caseSensitive: boolean): FindMatchStatus;
  clear(): void;
  stepNext(): FindMatchStatus | null;
  stepPrev(): FindMatchStatus | null;
  replaceCurrent?(replacement: string): void;
  replaceAll?(replacement: string): void;
  readStatus?(): FindMatchStatus;
  subscribe?(onChange: (status: FindMatchStatus) => void): () => void;
}

const DOM_MARK_ATTR = "data-inkade-dom-search";
const DOM_ACTIVE_ATTR = "data-inkade-dom-search-active";

export function findTextareaMatches(
  text: string,
  query: string,
  caseSensitive: boolean,
): TextareaMatchRange[] {
  // Ranges stay in original code units even when case folding changes the text length (`İ` -> `i̇`).
  return findFoldedMatches(text, query, caseSensitive);
}

function selectTextareaMatch(
  textarea: HTMLTextAreaElement | null,
  match: TextareaMatchRange | undefined,
  restoreFocusTo: HTMLInputElement | null,
): void {
  if (!textarea || !match) return;
  // Never move the caret or pull focus out of a textarea the user is actively typing in; only the
  // match index changes in that case (source-mode typing used to eject the caret on every key).
  if (document.activeElement === textarea) return;
  try {
    textarea.setSelectionRange(match.start, match.end);
    const before = textarea.value.slice(0, match.start);
    const lineCount = before.split("\n").length;
    const lineHeight = Number.parseFloat(window.getComputedStyle(textarea).lineHeight) || 20;
    textarea.scrollTop = Math.max(0, (lineCount - 3) * lineHeight);
  } catch {
    // Ignore selection errors in detached/non-browser environments
  } finally {
    if (restoreFocusTo && document.activeElement !== restoreFocusTo) {
      restoreFocusTo.focus();
    }
  }
}

export function clearDomSearchHighlights(root: HTMLElement | null): void {
  if (!root) return;
  const marks = root.querySelectorAll(`mark[${DOM_MARK_ATTR}]`);
  for (const mark of marks) {
    const parent = mark.parentNode;
    if (!parent) continue;
    parent.replaceChild(document.createTextNode(mark.textContent ?? ""), mark);
    parent.normalize();
  }
}

export function applyDomHighlights(
  root: HTMLElement | null,
  query: string,
  caseSensitive: boolean,
): HTMLElement[] {
  clearDomSearchHighlights(root);
  if (!root || !query) {
    return [];
  }

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parentEl = node.parentElement;
      if (!parentEl) return NodeFilter.FILTER_REJECT;
      // Invariant: NEVER mutate live ProseMirror-owned DOM; use prosemirrorView/editor targets instead.
      if (
        parentEl.closest(".ProseMirror") ||
        parentEl.closest("[data-inkade-ui-overlay]") ||
        parentEl.closest('[data-testid="document-find-bar"]')
      ) {
        return NodeFilter.FILTER_REJECT;
      }
      const tag = parentEl.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "TEXTAREA" || tag === "INPUT") {
        return NodeFilter.FILTER_REJECT;
      }
      return node.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    },
  });

  const textNodes: Text[] = [];
  let curr = walker.nextNode();
  while (curr) {
    textNodes.push(curr as Text);
    curr = walker.nextNode();
  }

  const createdMarks: HTMLElement[] = [];
  for (const textNode of textNodes) {
    const raw = textNode.nodeValue ?? "";
    // Folding runs once per candidate text node; ranges index the original string.
    const matches = findFoldedMatches(raw, query, caseSensitive);
    if (matches.length === 0) continue;
    let start = 0;
    const frag = document.createDocumentFragment();

    for (const match of matches) {
      if (match.start > start) {
        frag.appendChild(document.createTextNode(raw.slice(start, match.start)));
      }
      const mark = document.createElement("mark");
      mark.setAttribute(DOM_MARK_ATTR, "true");
      mark.className = "inkade-search-match";
      mark.textContent = raw.slice(match.start, match.end);
      frag.appendChild(mark);
      createdMarks.push(mark);
      start = match.end;
    }

    if (start < raw.length) {
      frag.appendChild(document.createTextNode(raw.slice(start)));
    }
    textNode.parentNode?.replaceChild(frag, textNode);
  }

  return createdMarks;
}

export function createTiptapFindEngine(editor: Editor): FindEngineAdapter {
  const readStatus = (): FindMatchStatus => {
    const st = getSearchReplaceState(editor.state);
    return { matchCount: st.matches.length, activeIndex: st.activeIndex };
  };
  return {
    id: "tiptap",
    supportsReplace: true,
    setQuery(query, caseSensitive) {
      if (editor.isDestroyed) return { matchCount: 0, activeIndex: -1 };
      dispatchSetSearchTerm(editor, query, caseSensitive);
      return readStatus();
    },
    clear() {
      if (!editor.isDestroyed) dispatchClearSearch(editor);
    },
    stepNext() {
      if (editor.isDestroyed) return null;
      dispatchFindNextMatch(editor);
      return readStatus();
    },
    stepPrev() {
      if (editor.isDestroyed) return null;
      dispatchFindPreviousMatch(editor);
      return readStatus();
    },
    replaceCurrent(replacement) {
      if (!editor.isDestroyed) dispatchReplaceCurrentMatch(editor, replacement);
    },
    replaceAll(replacement) {
      if (!editor.isDestroyed) dispatchReplaceAllMatches(editor, replacement);
    },
    readStatus,
    subscribe(onChange) {
      if (editor.isDestroyed) return () => {};
      const handleTx = () => onChange(readStatus());
      editor.on("transaction", handleTx);
      return () => {
        editor.off("transaction", handleTx);
      };
    },
  };
}

export function createProseMirrorFindEngine(view: EditorView): FindEngineAdapter {
  const readStatus = (): FindMatchStatus => {
    const st = getSearchReplaceState(view.state);
    return { matchCount: st.matches.length, activeIndex: st.activeIndex };
  };
  return {
    id: "prosemirror",
    supportsReplace: false,
    setQuery(query, caseSensitive) {
      if (view.isDestroyed) return { matchCount: 0, activeIndex: -1 };
      dispatchViewSetSearchTerm(view, query, caseSensitive);
      return readStatus();
    },
    clear() {
      if (!view.isDestroyed) dispatchViewClearSearch(view);
    },
    stepNext() {
      if (view.isDestroyed) return null;
      dispatchViewFindNextMatch(view);
      return readStatus();
    },
    stepPrev() {
      if (view.isDestroyed) return null;
      dispatchViewFindPreviousMatch(view);
      return readStatus();
    },
    readStatus,
  };
}

export function createTextareaFindEngine(params: {
  readonly textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  readonly getText: () => string;
  readonly onTextChange?: ((next: string) => void) | undefined;
  readonly getRestoreFocusEl?: (() => HTMLInputElement | null) | undefined;
}): FindEngineAdapter {
  const { textareaRef, getText, onTextChange, getRestoreFocusEl } = params;
  let matches: TextareaMatchRange[] = [];
  let activeIndex = -1;
  let lastQuery = "";
  let lastCaseSensitive = false;

  const recomputeMatches = (): void => {
    matches = findTextareaMatches(getText(), lastQuery, lastCaseSensitive);
  };

  const activateIndex = (nextIdx: number): FindMatchStatus => {
    if (matches.length === 0) {
      activeIndex = -1;
      return { matchCount: 0, activeIndex: -1 };
    }
    const normalized = ((nextIdx % matches.length) + matches.length) % matches.length;
    activeIndex = normalized;
    selectTextareaMatch(
      textareaRef.current,
      matches[normalized],
      getRestoreFocusEl?.() ?? null,
    );
    return { matchCount: matches.length, activeIndex: normalized };
  };

  return {
    id: "textarea",
    supportsReplace: Boolean(onTextChange),
    setQuery(query, caseSensitive) {
      lastQuery = query;
      lastCaseSensitive = caseSensitive;
      recomputeMatches();
      return matches.length > 0 ? activateIndex(0) : { matchCount: 0, activeIndex: -1 };
    },
    refreshMatches(query, caseSensitive) {
      lastQuery = query;
      lastCaseSensitive = caseSensitive;
      recomputeMatches();
      if (matches.length === 0) {
        activeIndex = -1;
        return { matchCount: 0, activeIndex: -1 };
      }
      // Clamp only: the caret and focus stay exactly where the user left them.
      activeIndex = activeIndex >= 0 ? Math.min(activeIndex, matches.length - 1) : -1;
      return { matchCount: matches.length, activeIndex };
    },
    clear() {
      matches = [];
      activeIndex = -1;
    },
    stepNext() {
      return activateIndex((activeIndex < 0 ? 0 : activeIndex) + 1);
    },
    stepPrev() {
      return activateIndex((activeIndex <= 0 ? 0 : activeIndex) - 1);
    },
    replaceCurrent(replacement) {
      if (!onTextChange || matches.length === 0) return;
      const text = getText();
      const idx = activeIndex >= 0 ? activeIndex : 0;
      const match = matches[idx];
      if (!match) return;
      onTextChange(text.slice(0, match.start) + replacement + text.slice(match.end));
    },
    replaceAll(replacement) {
      if (!onTextChange || matches.length === 0) return;
      let next = getText();
      for (let i = matches.length - 1; i >= 0; i -= 1) {
        const m = matches[i]!;
        next = next.slice(0, m.start) + replacement + next.slice(m.end);
      }
      onTextChange(next);
    },
  };
}

export function createDomFindEngine(
  containerRef?: React.RefObject<HTMLElement | null>,
): FindEngineAdapter {
  let marks: HTMLElement[] = [];
  let activeIndex = -1;

  const activateMark = (nextIdx: number): FindMatchStatus => {
    if (marks.length === 0) {
      activeIndex = -1;
      return { matchCount: 0, activeIndex: -1 };
    }
    const normalized = ((nextIdx % marks.length) + marks.length) % marks.length;
    for (let i = 0; i < marks.length; i += 1) {
      const m = marks[i]!;
      if (i === normalized) {
        m.classList.add("inkade-search-match-active");
        m.setAttribute(DOM_ACTIVE_ATTR, "true");
        m.scrollIntoView({ block: "center", behavior: "smooth" });
      } else {
        m.classList.remove("inkade-search-match-active");
        m.removeAttribute(DOM_ACTIVE_ATTR);
      }
    }
    activeIndex = normalized;
    return { matchCount: marks.length, activeIndex: normalized };
  };

  return {
    id: "dom",
    supportsReplace: false,
    setQuery(query, caseSensitive) {
      marks = applyDomHighlights(containerRef?.current ?? null, query, caseSensitive);
      if (marks.length > 0) {
        return activateMark(0);
      }
      activeIndex = -1;
      return { matchCount: 0, activeIndex: -1 };
    },
    clear() {
      clearDomSearchHighlights(containerRef?.current ?? null);
      marks = [];
      activeIndex = -1;
    },
    stepNext() {
      return activateMark((activeIndex < 0 ? 0 : activeIndex) + 1);
    },
    stepPrev() {
      return activateMark((activeIndex <= 0 ? 0 : activeIndex) - 1);
    },
  };
}
