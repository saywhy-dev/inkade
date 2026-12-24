import type { DocumentKind } from "@inkade/core";
import type { MobileCanvasMode } from "@inkade/core/pure";
import type { ArticleEditorHandle } from "@inkade/editor/article";
import {
  applyArticleReadDomHighlights,
  applyOutlineHighlights,
  clearDomFindMarks,
  clearOutlineFindAttrs,
  collectOutlineMatchEntries,
  MOBILE_FIND_ACTIVE_ATTR,
  scrollElementSmoothCenter,
  type OutlineMatchEntry,
} from "./mobile-editor-find-dom.ts";
import { postMobileCanvasMessage } from "./bridge-contract.ts";
import { DOCUMENT_KINDS, MOBILE_CANVAS_MODES } from "@inkade/core/pure";

export interface MobileFindMatchReport {
  readonly current: number;
  readonly total: number;
}

export interface MobileFindTarget {
  readonly canvasRoot: HTMLElement | null;
  readonly documentKind: DocumentKind;
  readonly mode: MobileCanvasMode;
  readonly articleHandle?: ArticleEditorHandle | null | undefined;
}

export interface MobileFindController {
  readonly setQuery: (query: string, target: MobileFindTarget) => MobileFindMatchReport;
  readonly step: (direction: "next" | "prev", target: MobileFindTarget) => MobileFindMatchReport;
  readonly close: (target: MobileFindTarget, options?: { readonly silent?: boolean }) => void;
  readonly getQuery: () => string;
}

const EMPTY_REPORT: MobileFindMatchReport = { current: 0, total: 0 };

function normalizeWrappedIndex(requested: number, total: number): number {
  if (total <= 0) return -1;
  return ((requested % total) + total) % total;
}

function toMatchReport(activeIndex: number, total: number): MobileFindMatchReport {
  if (total <= 0 || activeIndex < 0) return EMPTY_REPORT;
  return { current: activeIndex + 1, total };
}

function updateDomMarkSelection(
  domMarks: readonly HTMLElement[],
  requestedIndex: number,
): { readonly activeIndex: number; readonly report: MobileFindMatchReport } {
  if (domMarks.length === 0) {
    return { activeIndex: -1, report: EMPTY_REPORT };
  }
  const normalized = normalizeWrappedIndex(requestedIndex, domMarks.length);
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
  return { activeIndex: normalized, report: toMatchReport(normalized, domMarks.length) };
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

  const emitReport = (report: MobileFindMatchReport): MobileFindMatchReport => {
    emitMatches(report);
    return report;
  };

  const clearAllVisuals = (target: MobileFindTarget): void => {
    target.articleHandle?.clearFind();
    clearDomFindMarks(target.canvasRoot);
    clearOutlineFindAttrs(target.canvasRoot);
    domMarks = [];
    outlineMatches = [];
    activeIndex = -1;
  };

  return {
    getQuery: () => activeQuery,

    setQuery(rawQuery, target) {
      activeQuery = rawQuery;
      clearAllVisuals(target);
      if (!rawQuery) return emitReport(EMPTY_REPORT);

      if (target.documentKind === DOCUMENT_KINDS.byKey.Outline) {
        outlineMatches = collectOutlineMatchEntries(target.canvasRoot, rawQuery);
        if (outlineMatches.length === 0) return emitReport(EMPTY_REPORT);
        activeIndex = 0;
        applyOutlineHighlights(target.canvasRoot, outlineMatches, 0);
        return emitReport(toMatchReport(0, outlineMatches.length));
      }

      if (target.mode === MOBILE_CANVAS_MODES.byKey.Edit && target.articleHandle) {
        return emitReport(target.articleHandle.setFindQuery(rawQuery));
      }

      domMarks = applyArticleReadDomHighlights(target.canvasRoot, rawQuery);
      const next = updateDomMarkSelection(domMarks, 0);
      activeIndex = next.activeIndex;
      return emitReport(next.report);
    },

    step(direction, target) {
      if (!activeQuery) return emitReport(EMPTY_REPORT);
      const delta = direction === "next" ? 1 : -1;

      if (target.documentKind === DOCUMENT_KINDS.byKey.Outline) {
        if (outlineMatches.length === 0) return emitReport(EMPTY_REPORT);
        const nextIdx = normalizeWrappedIndex((activeIndex < 0 ? 0 : activeIndex) + delta, outlineMatches.length);
        activeIndex = nextIdx;
        applyOutlineHighlights(target.canvasRoot, outlineMatches, nextIdx);
        return emitReport(toMatchReport(nextIdx, outlineMatches.length));
      }

      if (target.mode === MOBILE_CANVAS_MODES.byKey.Edit && target.articleHandle) {
        return emitReport(target.articleHandle.stepFindMatch(direction));
      }

      const next = updateDomMarkSelection(domMarks, (activeIndex < 0 ? 0 : activeIndex) + delta);
      activeIndex = next.activeIndex;
      return emitReport(next.report);
    },

    close(target, options) {
      activeQuery = "";
      clearAllVisuals(target);
      if (!options?.silent) {
        emitMatches(EMPTY_REPORT);
      }
    },
  };
}
