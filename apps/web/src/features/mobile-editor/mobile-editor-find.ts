import type { DocumentKind, MobileCanvasMode } from "@inkade/core";
import { searchReplacePluginKey } from "@inkade/editor/article";
import {
  findArticleTipTapEditor,
  type TipTapEditorLike,
} from "./mobile-editor-article-commands.ts";
import { postMobileCanvasMessage } from "./mobile-editor-protocol.ts";

type SearchPluginEditorState = Parameters<typeof searchReplacePluginKey.getState>[0];

const MOBILE_FIND_MARK_ATTR = "data-inkade-mobile-find";
const MOBILE_FIND_ACTIVE_ATTR = "data-inkade-mobile-find-active";
const OUTLINE_FIND_MATCH_ATTR = "data-mobile-find-match";
const OUTLINE_FIND_ACTIVE_ATTR = "data-mobile-find-active";
const CSS_HIGHLIGHT_ALL = "inkade-find";
const CSS_HIGHLIGHT_ACTIVE = "inkade-find-active";

export interface MobileFindMatchReport {
  readonly current: number;
  readonly total: number;
}

export interface MobileFindTarget {
  readonly canvasRoot: HTMLElement | null;
  readonly documentKind: DocumentKind;
  readonly mode: MobileCanvasMode;
}

interface OutlineMatchEntry {
  readonly range: Range;
  readonly itemEl: HTMLElement | null;
  readonly scrollEl: HTMLElement | null;
}

interface CssHighlightRegistryLike {
  readonly set: (name: string, highlight: unknown) => void;
  readonly delete: (name: string) => void;
}

type HighlightConstructorLike = new (...ranges: AbstractRange[]) => unknown;

function getCssHighlightRuntime(): {
  readonly registry: CssHighlightRegistryLike;
  readonly HighlightCtor: HighlightConstructorLike;
} | null {
  if (typeof globalThis === "undefined") return null;
  const g = globalThis as unknown as {
    readonly CSS?: { readonly highlights?: CssHighlightRegistryLike | undefined } | undefined;
    readonly Highlight?: HighlightConstructorLike | undefined;
  };
  if (
    g.CSS?.highlights &&
    typeof g.CSS.highlights.set === "function" &&
    typeof g.CSS.highlights.delete === "function" &&
    typeof g.Highlight === "function"
  ) {
    return { registry: g.CSS.highlights, HighlightCtor: g.Highlight };
  }
  return null;
}

function clearCssCustomHighlights(): void {
  const runtime = getCssHighlightRuntime();
  if (!runtime) return;
  try {
    runtime.registry.delete(CSS_HIGHLIGHT_ALL);
    runtime.registry.delete(CSS_HIGHLIGHT_ACTIVE);
  } catch {
    // Ignore unsupported highlight cleanup in restricted WebViews.
  }
}

function clearDomFindMarks(root: HTMLElement | null): void {
  if (!root || typeof document === "undefined") return;
  const marks = root.querySelectorAll<HTMLElement>(`mark[${MOBILE_FIND_MARK_ATTR}]`);
  for (const mark of marks) {
    const parent = mark.parentNode;
    if (!parent) continue;
    parent.replaceChild(document.createTextNode(mark.textContent ?? ""), mark);
    parent.normalize();
  }
}

function clearOutlineFindAttrs(root: HTMLElement | null): void {
  clearCssCustomHighlights();
  if (!root) return;
  const matched = root.querySelectorAll<HTMLElement>(
    `[${OUTLINE_FIND_MATCH_ATTR}], [${OUTLINE_FIND_ACTIVE_ATTR}]`,
  );
  for (const el of matched) {
    el.removeAttribute(OUTLINE_FIND_MATCH_ATTR);
    el.removeAttribute(OUTLINE_FIND_ACTIVE_ATTR);
  }
}

function clearTipTapFind(editor: TipTapEditorLike | null): void {
  if (!editor || editor.isDestroyed) return;
  const tr = editor.state.tr
    .setMeta("addToHistory", false)
    .setMeta(searchReplacePluginKey, { type: "clear" });
  editor.view.dispatch(tr);
}

function normalizeWrappedIndex(requested: number, total: number): number {
  if (total <= 0) return -1;
  return ((requested % total) + total) % total;
}

function toMatchReport(activeIndex: number, total: number): MobileFindMatchReport {
  if (total <= 0 || activeIndex < 0) {
    return { current: 0, total: 0 };
  }
  return { current: activeIndex + 1, total };
}

function scrollElementSmoothCenter(el: HTMLElement | null): void {
  if (!el || typeof el.scrollIntoView !== "function") return;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
}

function applyArticleReadDomHighlights(root: HTMLElement | null, query: string): HTMLElement[] {
  clearDomFindMarks(root);
  if (!root || !query || typeof document === "undefined") return [];

  const needle = query.toLowerCase();
  const showText = typeof NodeFilter !== "undefined" ? NodeFilter.SHOW_TEXT : 4;
  const accept = typeof NodeFilter !== "undefined" ? NodeFilter.FILTER_ACCEPT : 1;
  const reject = typeof NodeFilter !== "undefined" ? NodeFilter.FILTER_REJECT : 2;
  const skip = typeof NodeFilter !== "undefined" ? NodeFilter.FILTER_SKIP : 3;

  const walker = document.createTreeWalker(root, showText, {
    acceptNode(node) {
      const parentEl = node.parentElement;
      if (!parentEl) return reject;
      if (
        parentEl.closest(".ProseMirror") ||
        parentEl.closest("[data-inkade-ui-overlay]") ||
        parentEl.closest('[data-testid="document-find-bar"]')
      ) {
        return reject;
      }
      const tag = parentEl.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "TEXTAREA" || tag === "INPUT") {
        return reject;
      }
      const value = node.nodeValue ?? "";
      if (!value) return reject;
      return value.toLowerCase().includes(needle) ? accept : skip;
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
    const hay = raw.toLowerCase();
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
      mark.setAttribute(MOBILE_FIND_MARK_ATTR, "true");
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

function isHiddenInsideCollapsedOutline(el: Element): boolean {
  let currentItem = el.closest('[data-outline-item="true"]');
  while (currentItem) {
    const parentItem = currentItem.parentElement?.closest('[data-outline-item="true"]') ?? null;
    if (parentItem?.getAttribute("data-collapsed") === "true") {
      return true;
    }
    currentItem = parentItem;
  }
  return false;
}

function collectOutlineMatchEntries(root: HTMLElement | null, query: string): OutlineMatchEntry[] {
  if (!root || !query || typeof document === "undefined") return [];
  const needle = query.toLowerCase();
  const showText = typeof NodeFilter !== "undefined" ? NodeFilter.SHOW_TEXT : 4;
  const targets = root.querySelectorAll<HTMLElement>("[data-outline-paragraph], [data-outline-note]");
  const matches: OutlineMatchEntry[] = [];

  for (const blockEl of targets) {
    if (isHiddenInsideCollapsedOutline(blockEl)) continue;
    const itemEl = blockEl.closest<HTMLElement>('[data-outline-item="true"]');
    const walker = document.createTreeWalker(blockEl, showText);
    let current = walker.nextNode();
    while (current) {
      const raw = current.nodeValue ?? "";
      if (raw.length >= needle.length) {
        const hay = raw.toLowerCase();
        let offset = 0;
        while (offset <= hay.length - needle.length) {
          const idx = hay.indexOf(needle, offset);
          if (idx === -1) break;
          const range = document.createRange();
          range.setStart(current, idx);
          range.setEnd(current, idx + needle.length);
          matches.push({ range, itemEl, scrollEl: blockEl });
          offset = idx + Math.max(1, needle.length);
        }
      }
      current = walker.nextNode();
    }
  }

  return matches;
}

function applyOutlineHighlights(
  root: HTMLElement | null,
  matches: readonly OutlineMatchEntry[],
  activeIndex: number,
): void {
  clearOutlineFindAttrs(root);
  if (matches.length === 0) return;

  const runtime = getCssHighlightRuntime();
  if (runtime) {
    try {
      const allRanges = matches.map((entry) => entry.range);
      runtime.registry.set(CSS_HIGHLIGHT_ALL, new runtime.HighlightCtor(...allRanges));
      const activeEntry = matches[activeIndex];
      if (activeEntry) {
        runtime.registry.set(CSS_HIGHLIGHT_ACTIVE, new runtime.HighlightCtor(activeEntry.range));
      }
    } catch {
      // Fall back to row attributes if Highlight constructor rejects range.
    }
  }

  for (let i = 0; i < matches.length; i += 1) {
    const entry = matches[i]!;
    entry.itemEl?.setAttribute(OUTLINE_FIND_MATCH_ATTR, "true");
    if (i === activeIndex) {
      entry.itemEl?.setAttribute(OUTLINE_FIND_ACTIVE_ATTR, "true");
    }
  }

  const activeEntry = matches[activeIndex];
  scrollElementSmoothCenter(activeEntry?.scrollEl ?? activeEntry?.itemEl ?? null);
}

function runTipTapSearchQuery(editor: TipTapEditorLike, query: string): MobileFindMatchReport {
  const tr = editor.state.tr
    .setMeta("addToHistory", false)
    .setMeta(searchReplacePluginKey, {
      type: query ? "setQuery" : "clear",
      ...(query ? { query, caseSensitive: false, activeIndex: 0 } : {}),
    });
  editor.view.dispatch(tr);
  const pluginState = searchReplacePluginKey.getState(
    editor.state as unknown as SearchPluginEditorState,
  );
  const total = pluginState?.matches.length ?? 0;
  const activeIndex = pluginState?.activeIndex ?? -1;
  if (total > 0) {
    scrollElementSmoothCenter(editor.view.dom.querySelector<HTMLElement>(".inkade-search-match-active"));
  }
  return toMatchReport(activeIndex, total);
}

function stepTipTapSearch(
  editor: TipTapEditorLike,
  direction: "next" | "prev",
): MobileFindMatchReport {
  const currentState = searchReplacePluginKey.getState(
    editor.state as unknown as SearchPluginEditorState,
  );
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
  scrollElementSmoothCenter(editor.view.dom.querySelector<HTMLElement>(".inkade-search-match-active"));
  return toMatchReport(nextIndex, total);
}

export interface MobileFindController {
  readonly setQuery: (query: string, target: MobileFindTarget) => MobileFindMatchReport;
  readonly step: (direction: "next" | "prev", target: MobileFindTarget) => MobileFindMatchReport;
  readonly close: (target: MobileFindTarget, options?: { readonly silent?: boolean }) => void;
  readonly getQuery: () => string;
}

export function createMobileFindController(
  emitMatches: (report: MobileFindMatchReport) => void = (report) => {
    postMobileCanvasMessage({
      kind: "find_matches",
      current: report.current,
      total: report.total,
    });
  },
): MobileFindController {
  let activeQuery = "";
  let domMarks: HTMLElement[] = [];
  let outlineMatches: OutlineMatchEntry[] = [];
  let activeIndex = -1;

  const activateDomMark = (nextIdx: number): MobileFindMatchReport => {
    if (domMarks.length === 0) {
      activeIndex = -1;
      return { current: 0, total: 0 };
    }
    const normalized = normalizeWrappedIndex(nextIdx, domMarks.length);
    for (let i = 0; i < domMarks.length; i += 1) {
      const mark = domMarks[i]!;
      if (i === normalized) {
        mark.classList.add("inkade-search-match-active");
        mark.setAttribute(MOBILE_FIND_ACTIVE_ATTR, "true");
        scrollElementSmoothCenter(mark);
      } else {
        mark.classList.remove("inkade-search-match-active");
        mark.removeAttribute(MOBILE_FIND_ACTIVE_ATTR);
      }
    }
    activeIndex = normalized;
    return toMatchReport(normalized, domMarks.length);
  };

  const clearAllVisuals = (canvasRoot: HTMLElement | null): void => {
    clearTipTapFind(findArticleTipTapEditor(canvasRoot));
    clearDomFindMarks(canvasRoot);
    clearOutlineFindAttrs(canvasRoot);
    domMarks = [];
    outlineMatches = [];
    activeIndex = -1;
  };

  return {
    getQuery: () => activeQuery,

    setQuery(rawQuery, target) {
      activeQuery = rawQuery;
      clearAllVisuals(target.canvasRoot);

      if (!rawQuery) {
        const empty: MobileFindMatchReport = { current: 0, total: 0 };
        emitMatches(empty);
        return empty;
      }

      if (target.documentKind === "outline") {
        outlineMatches = collectOutlineMatchEntries(target.canvasRoot, rawQuery);
        if (outlineMatches.length > 0) {
          activeIndex = 0;
          applyOutlineHighlights(target.canvasRoot, outlineMatches, 0);
          const report = toMatchReport(0, outlineMatches.length);
          emitMatches(report);
          return report;
        }
        const empty: MobileFindMatchReport = { current: 0, total: 0 };
        emitMatches(empty);
        return empty;
      }

      if (target.mode === "edit") {
        const editor = findArticleTipTapEditor(target.canvasRoot);
        if (editor) {
          const report = runTipTapSearchQuery(editor, rawQuery);
          emitMatches(report);
          return report;
        }
      }

      domMarks = applyArticleReadDomHighlights(target.canvasRoot, rawQuery);
      const report = activateDomMark(0);
      emitMatches(report);
      return report;
    },

    step(direction, target) {
      if (!activeQuery) {
        const empty: MobileFindMatchReport = { current: 0, total: 0 };
        emitMatches(empty);
        return empty;
      }

      if (target.documentKind === "outline") {
        if (outlineMatches.length === 0) {
          const empty: MobileFindMatchReport = { current: 0, total: 0 };
          emitMatches(empty);
          return empty;
        }
        const delta = direction === "next" ? 1 : -1;
        const nextIdx = normalizeWrappedIndex((activeIndex < 0 ? 0 : activeIndex) + delta, outlineMatches.length);
        activeIndex = nextIdx;
        applyOutlineHighlights(target.canvasRoot, outlineMatches, nextIdx);
        const report = toMatchReport(nextIdx, outlineMatches.length);
        emitMatches(report);
        return report;
      }

      if (target.mode === "edit") {
        const editor = findArticleTipTapEditor(target.canvasRoot);
        if (editor) {
          const report = stepTipTapSearch(editor, direction);
          emitMatches(report);
          return report;
        }
      }

      if (domMarks.length === 0) {
        const empty: MobileFindMatchReport = { current: 0, total: 0 };
        emitMatches(empty);
        return empty;
      }
      const delta = direction === "next" ? 1 : -1;
      const report = activateDomMark((activeIndex < 0 ? 0 : activeIndex) + delta);
      emitMatches(report);
      return report;
    },

    close(target, options) {
      activeQuery = "";
      clearAllVisuals(target.canvasRoot);
      if (!options?.silent) {
        emitMatches({ current: 0, total: 0 });
      }
    },
  };
}
