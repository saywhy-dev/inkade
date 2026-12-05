import type { Node as PmNode } from "@tiptap/pm/model";
import {
  Plugin,
  PluginKey,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

export interface SearchMatchRange {
  readonly from: number;
  readonly to: number;
}

export interface SearchReplacePluginState {
  readonly query: string;
  readonly caseSensitive: boolean;
  readonly activeIndex: number;
  readonly matches: readonly SearchMatchRange[];
  readonly decorations: DecorationSet;
}

export const searchReplacePluginKey = new PluginKey<SearchReplacePluginState>(
  "inkadeSearchReplace",
);

interface SearchMetaAction {
  readonly type: "setQuery" | "setActiveIndex" | "clear";
  readonly query?: string | undefined;
  readonly caseSensitive?: boolean | undefined;
  readonly activeIndex?: number | undefined;
}

/**
 * Finds all non-overlapping matches of `query` within each textblock of a ProseMirror document,
 * mapping text offsets accurately across inline marks (bold, links, code) to ProseMirror positions.
 */
export function findSearchMatches(
  doc: PmNode,
  query: string,
  caseSensitive = false,
): readonly SearchMatchRange[] {
  if (!query) {
    return [];
  }

  const needle = caseSensitive ? query : query.toLowerCase();
  if (!needle) {
    return [];
  }

  const results: SearchMatchRange[] = [];

  doc.descendants((node, pos) => {
    if (!node.isTextblock) {
      return true;
    }

    const chars: string[] = [];
    const positions: number[] = [];
    const blockStart = pos + 1;

    node.descendants((child, childOffset) => {
      const absPos = blockStart + childOffset;
      if (child.isText && child.text) {
        for (let i = 0; i < child.text.length; i += 1) {
          chars.push(child.text[i]!);
          positions.push(absPos + i);
        }
      } else if (child.isLeaf) {
        chars.push("\uFFFC");
        positions.push(absPos);
      }
      return false;
    });

    if (chars.length === 0) {
      return false;
    }

    const rawText = chars.join("");
    const haystack = caseSensitive ? rawText : rawText.toLowerCase();

    let offset = 0;
    while (offset <= haystack.length - needle.length) {
      const idx = haystack.indexOf(needle, offset);
      if (idx === -1) {
        break;
      }
      const startPos = positions[idx];
      const endPos = positions[idx + needle.length - 1];
      if (startPos !== undefined && endPos !== undefined) {
        results.push({
          from: startPos,
          to: endPos + 1,
        });
      }
      offset = idx + Math.max(1, needle.length);
    }

    return false;
  });

  return results;
}

function buildSearchDecorations(
  doc: PmNode,
  matches: readonly SearchMatchRange[],
  activeIndex: number,
): DecorationSet {
  if (matches.length === 0) {
    return DecorationSet.empty;
  }
  const decorations = matches.map((match, idx) =>
    Decoration.inline(match.from, match.to, {
      class:
        idx === activeIndex
          ? "inkade-search-match inkade-search-match-active"
          : "inkade-search-match",
      "data-search-match-index": String(idx),
    }),
  );
  return DecorationSet.create(doc, decorations);
}

function normalizeActiveIndex(requested: number, count: number): number {
  if (count <= 0) {
    return -1;
  }
  if (requested < 0) {
    return ((requested % count) + count) % count;
  }
  return requested % count;
}

/**
 * Pure ProseMirror search-highlight plugin usable by both TipTap ArticleEditor
 * and raw ProseMirrorOutlineEditor without mutating ProseMirror-owned DOM nodes.
 */
export function createSearchReplacePlugin(): Plugin<SearchReplacePluginState> {
  return new Plugin<SearchReplacePluginState>({
    key: searchReplacePluginKey,
    state: {
      init(): SearchReplacePluginState {
        return {
          query: "",
          caseSensitive: false,
          activeIndex: -1,
          matches: [],
          decorations: DecorationSet.empty,
        };
      },
      apply(tr, value, _oldState, newState): SearchReplacePluginState {
        const meta = tr.getMeta(searchReplacePluginKey) as SearchMetaAction | undefined;
        let query = value.query;
        let caseSensitive = value.caseSensitive;
        let requestedIndex = value.activeIndex;
        let needsRecompute = tr.docChanged;

        if (meta) {
          if (meta.type === "clear") {
            return {
              query: "",
              caseSensitive: value.caseSensitive,
              activeIndex: -1,
              matches: [],
              decorations: DecorationSet.empty,
            };
          }
          if (meta.type === "setQuery") {
            const nextQuery = meta.query ?? "";
            const nextCase = meta.caseSensitive ?? value.caseSensitive;
            if (nextQuery !== query || nextCase !== caseSensitive) {
              query = nextQuery;
              caseSensitive = nextCase;
              needsRecompute = true;
            }
            if (meta.activeIndex !== undefined) {
              requestedIndex = meta.activeIndex;
              needsRecompute = true;
            } else if (needsRecompute) {
              requestedIndex = nextQuery ? 0 : -1;
            }
          } else if (meta.type === "setActiveIndex") {
            requestedIndex = meta.activeIndex ?? 0;
            const nextActive = normalizeActiveIndex(requestedIndex, value.matches.length);
            return {
              ...value,
              activeIndex: nextActive,
              decorations: buildSearchDecorations(newState.doc, value.matches, nextActive),
            };
          }
        }

        if (!needsRecompute) {
          return value;
        }

        if (!query) {
          return {
            query: "",
            caseSensitive,
            activeIndex: -1,
            matches: [],
            decorations: DecorationSet.empty,
          };
        }

        const matches = findSearchMatches(newState.doc, query, caseSensitive);
        const activeIndex = normalizeActiveIndex(
          requestedIndex < 0 ? 0 : requestedIndex,
          matches.length,
        );
        return {
          query,
          caseSensitive,
          activeIndex,
          matches,
          decorations: buildSearchDecorations(newState.doc, matches, activeIndex),
        };
      },
    },
    props: {
      decorations(state) {
        return searchReplacePluginKey.getState(state)?.decorations ?? null;
      },
    },
  });
}

export function getSearchReplaceState(state: EditorState): SearchReplacePluginState {
  return (
    searchReplacePluginKey.getState(state) ?? {
      query: "",
      caseSensitive: false,
      activeIndex: -1,
      matches: [],
      decorations: DecorationSet.empty,
    }
  );
}

export function setSearchQueryTransaction(
  tr: Transaction,
  query: string,
  caseSensitive = false,
  activeIndex?: number,
): Transaction {
  return tr
    .setMeta("addToHistory", false)
    .setMeta(searchReplacePluginKey, {
      type: "setQuery",
      query,
      caseSensitive,
      activeIndex,
    } satisfies SearchMetaAction);
}

export function stepSearchMatchTransaction(
  state: EditorState,
  delta: 1 | -1,
): Transaction | null {
  const current = getSearchReplaceState(state);
  if (current.matches.length === 0) {
    return null;
  }
  const base = current.activeIndex < 0 ? 0 : current.activeIndex;
  const nextIndex = normalizeActiveIndex(base + delta, current.matches.length);
  const match = current.matches[nextIndex];
  const tr = state.tr
    .setMeta("addToHistory", false)
    .setMeta(searchReplacePluginKey, {
      type: "setActiveIndex",
      activeIndex: nextIndex,
    } satisfies SearchMetaAction);
  if (match) {
    tr.setSelection(TextSelection.create(tr.doc, match.from, match.to)).scrollIntoView();
  }
  return tr;
}

export function replaceActiveMatchTransaction(
  state: EditorState,
  replacement: string,
): Transaction | null {
  const current = getSearchReplaceState(state);
  if (current.matches.length === 0) {
    return null;
  }
  const idx = current.activeIndex >= 0 ? current.activeIndex : 0;
  const match = current.matches[idx];
  if (!match) {
    return null;
  }
  const tr = state.tr;
  if (replacement.length > 0) {
    tr.replaceWith(match.from, match.to, state.schema.text(replacement));
  } else {
    tr.delete(match.from, match.to);
  }
  tr.setMeta(searchReplacePluginKey, {
    type: "setQuery",
    query: current.query,
    caseSensitive: current.caseSensitive,
    activeIndex: idx,
  } satisfies SearchMetaAction);
  return tr;
}

export function replaceAllMatchesTransaction(
  state: EditorState,
  replacement: string,
): Transaction | null {
  const current = getSearchReplaceState(state);
  if (current.matches.length === 0) {
    return null;
  }
  const tr = state.tr;
  for (let i = current.matches.length - 1; i >= 0; i -= 1) {
    const match = current.matches[i]!;
    if (replacement.length > 0) {
      tr.replaceWith(match.from, match.to, state.schema.text(replacement));
    } else {
      tr.delete(match.from, match.to);
    }
  }
  tr.setMeta(searchReplacePluginKey, {
    type: "setQuery",
    query: current.query,
    caseSensitive: current.caseSensitive,
    activeIndex: 0,
  } satisfies SearchMetaAction);
  return tr;
}

export function scrollActiveViewSearchMatchIntoView(
  view: EditorView,
  stateOverride?: EditorState,
): void {
  if (typeof window === "undefined") return;
  const runScroll = (): void => {
    try {
      const dom = view.dom;
      if (!dom) return;
      const activeEl = dom.querySelector<HTMLElement>(".inkade-search-match-active");
      if (activeEl && typeof activeEl.scrollIntoView === "function") {
        activeEl.scrollIntoView({ block: "center", behavior: "auto" });
        return;
      }
      const st = getSearchReplaceState(stateOverride ?? view.state);
      const activeMatch = st.matches[st.activeIndex];
      if (!activeMatch) return;
      const resolved = view.domAtPos(activeMatch.from);
      const el =
        resolved.node instanceof HTMLElement ? resolved.node : resolved.node?.parentElement;
      if (el && typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ block: "center", behavior: "auto" });
      }
    } catch {
      // Ignore if editor view is detached or destroyed
    }
  };
  runScroll();
  if (typeof globalThis.requestAnimationFrame === "function") {
    globalThis.requestAnimationFrame(runScroll);
  }
}

export function dispatchViewSetSearchTerm(
  view: EditorView,
  query: string,
  caseSensitive = false,
  stateOverride?: EditorState,
): void {
  const state = stateOverride ?? view.state;
  const tr = setSearchQueryTransaction(state.tr, query, caseSensitive, query ? 0 : -1);
  const matches = findSearchMatches(state.doc, query, caseSensitive);
  if (matches.length > 0) {
    const first = matches[0]!;
    tr.setSelection(TextSelection.create(tr.doc, first.from, first.to)).scrollIntoView();
  }
  view.dispatch(tr);
  if (matches.length > 0) {
    scrollActiveViewSearchMatchIntoView(view, stateOverride);
  }
}

export function dispatchViewClearSearch(view: EditorView, stateOverride?: EditorState): void {
  const state = stateOverride ?? view.state;
  view.dispatch(
    state.tr
      .setMeta("addToHistory", false)
      .setMeta(searchReplacePluginKey, {
        type: "clear",
      } satisfies SearchMetaAction),
  );
}

export function dispatchViewFindNextMatch(view: EditorView, stateOverride?: EditorState): boolean {
  const state = stateOverride ?? view.state;
  const tr = stepSearchMatchTransaction(state, 1);
  if (!tr) return false;
  view.dispatch(tr);
  scrollActiveViewSearchMatchIntoView(view, stateOverride);
  return true;
}

export function dispatchViewFindPreviousMatch(
  view: EditorView,
  stateOverride?: EditorState,
): boolean {
  const state = stateOverride ?? view.state;
  const tr = stepSearchMatchTransaction(state, -1);
  if (!tr) return false;
  view.dispatch(tr);
  scrollActiveViewSearchMatchIntoView(view, stateOverride);
  return true;
}
