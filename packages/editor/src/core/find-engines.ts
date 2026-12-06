import type { EditorView } from "@tiptap/pm/view";
import type { Editor } from "@tiptap/react";
import type React from "react";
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
  if (!query || !text) return [];
  const needle = caseSensitive ? query : query.toLowerCase();
  const hay = caseSensitive ? text : text.toLowerCase();
  const matches: TextareaMatchRange[] = [];
  let start = 0;
  while (start <= hay.length - needle.length) {
    const idx = hay.indexOf(needle, start);
    if (idx === -1) break;
    matches.push({ start: idx, end: idx + needle.length });
    start = idx + Math.max(1, needle.length);
  }
  return matches;
}

function selectTextareaMatch(
  textarea: HTMLTextAreaElement | null,
  match: TextareaMatchRange | undefined,
  restoreFocusTo: HTMLInputElement | null,
): void {
  if (!textarea || !match) return;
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

  const needle = caseSensitive ? query : query.toLowerCase();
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
      const value = node.nodeValue ?? "";
      if (!value) return NodeFilter.FILTER_REJECT;
      const hay = caseSensitive ? value : value.toLowerCase();
      return hay.includes(needle) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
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
    const hay = caseSensitive ? raw : raw.toLowerCase();
    let start = 0;
    const frag = document.createDocumentFragment();
    let changed = false;

    while (start <= hay.length - needle.length) {
      const idx = hay.indexOf(needle, start);
      if (idx === -1) break;
      changed = true;
      if (idx > start) {
        frag.appendChild(document.createTextNode(raw.slice(start, idx)));
      }
      const mark = document.createElement("mark");
      mark.setAttribute(DOM_MARK_ATTR, "true");
      mark.className = "inkade-search-match";
      mark.textContent = raw.slice(idx, idx + needle.length);
      frag.appendChild(mark);
      createdMarks.push(mark);
      start = idx + Math.max(1, needle.length);
    }

    if (changed) {
      if (start < raw.length) {
        frag.appendChild(document.createTextNode(raw.slice(start)));
      }
      textNode.parentNode?.replaceChild(frag, textNode);
    }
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
      matches = findTextareaMatches(getText(), query, caseSensitive);
      return matches.length > 0 ? activateIndex(0) : { matchCount: 0, activeIndex: -1 };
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
