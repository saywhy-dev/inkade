import type { DocumentRecord, SelectionAnchor } from "@inkade/core";
import { isScrollAreaViewport } from "@inkade/ui";

export type ReaderWorkspaceDoc = Pick<
  DocumentRecord,
  "id" | "title" | "slug" | "kind" | "spaceId" | "excerpt" | "tags"
> &
  Partial<Pick<DocumentRecord, "updatedAt" | "icon" | "docStatus">>;

export type FloatingSelectionState = {
  readonly anchor: SelectionAnchor;
  readonly prefixContext: string;
  readonly suffixContext: string;
  readonly top: number;
  readonly left: number;
};

const READER_CURSOR_BLOCK_SELECTOR =
  ".inkade-prose > p, .inkade-prose > h1, .inkade-prose > h2, .inkade-prose > h3, .inkade-prose > h4, .inkade-prose > blockquote, .inkade-prose > ul > li, .inkade-prose > ol > li, .inkade-prose > .inkade-callout";

export function getReaderCursorBlocks(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(READER_CURSOR_BLOCK_SELECTOR)];
}

export interface TextSegmentEntry {
  readonly node: Text;
  readonly start: number;
  readonly end: number;
}

export function findScrollParent(el: HTMLElement | null): HTMLElement | null {
  if (typeof window === "undefined") return null;
  let parent = el?.parentElement ?? null;
  while (parent) {
    if (isScrollAreaViewport(parent)) {
      return parent;
    }
    const style = window.getComputedStyle(parent);
    if (style.overflowY === "auto" || style.overflowY === "scroll") {
      return parent;
    }
    parent = parent.parentElement;
  }
  return null;
}

export function scrollElementWithinScrollParent(
  el: HTMLElement | null | undefined,
  block: "start" | "center",
  offsetPx = 20,
): void {
  if (!el || typeof window === "undefined") return;
  const scrollParent = findScrollParent(el);
  if (!scrollParent) {
    el.scrollIntoView({ behavior: "smooth", block });
    return;
  }
  const parentRect = scrollParent.getBoundingClientRect();
  const elRect = el.getBoundingClientRect();
  const nextTop =
    block === "center"
      ? scrollParent.scrollTop + (elRect.top - parentRect.top) - (parentRect.height - elRect.height) / 2
      : scrollParent.scrollTop + (elRect.top - parentRect.top) - offsetPx;
  scrollParent.scrollTo({ top: Math.max(0, nextTop), behavior: "smooth" });
}

export function computeReadingStats(
  markdown: string,
): { readonly wordCount: number; readonly minutes: number } {
  const plain = markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/[#>*_\-[\]()!|]/g, " ")
    .trim();
  if (!plain) return { wordCount: 0, minutes: 1 };
  const cjkChars = (plain.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) ?? []).length;
  const nonCjk = plain.replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, " ").trim();
  const latinWords = nonCjk ? nonCjk.split(/\s+/).filter(Boolean).length : 0;
  const total = cjkChars + latinWords;
  return {
    wordCount: total,
    minutes: Math.max(1, Math.ceil(total / 260)),
  };
}

export function findNearestHeadingSlug(
  node: Node | null,
  container: HTMLElement,
): string | undefined {
  let current: Node | null = node;
  while (current && current !== container) {
    if (current instanceof HTMLElement) {
      if (/^H[1-6]$/.test(current.tagName) && current.id) {
        return current.id;
      }
      let prev = current.previousElementSibling;
      while (prev) {
        if (/^H[1-6]$/.test(prev.tagName) && prev.id) {
          return prev.id;
        }
        prev = prev.previousElementSibling;
      }
    }
    current = current.parentNode;
  }
  return undefined;
}

const dynamicSplitTextNodes = new WeakSet<Text>();

function mergeDynamicSplitTextNode(node: Node): void {
  if (node.nodeType !== Node.TEXT_NODE) return;
  const textNode = node as Text;
  if (!dynamicSplitTextNodes.has(textNode)) return;
  const prev = textNode.previousSibling;
  if (prev && prev.nodeType === Node.TEXT_NODE) {
    (prev as Text).appendData(textNode.data);
    textNode.parentNode?.removeChild(textNode);
    dynamicSplitTextNodes.delete(textNode);
  }
}

export function unwrapInkadeMarks(container: HTMLElement): void {
  const marks = container.querySelectorAll("mark[data-inkade-dynamic-mark]");
  for (const mark of marks) {
    const parent = mark.parentNode;
    if (!parent) continue;
    const afterMark = mark.nextSibling;
    const movedNodes: Node[] = [];
    while (mark.firstChild) {
      const child = mark.firstChild;
      parent.insertBefore(child, mark);
      movedNodes.push(child);
    }
    parent.removeChild(mark);
    for (const moved of movedNodes) {
      mergeDynamicSplitTextNode(moved);
    }
    if (afterMark) {
      mergeDynamicSplitTextNode(afterMark);
    }
  }
}

const BLOCK_BOUNDARY_TAGS = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "DD",
  "DETAILS",
  "DIALOG",
  "DIV",
  "DL",
  "DT",
  "FIELDSET",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "FORM",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HGROUP",
  "HR",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "SUMMARY",
  "TABLE",
  "TBODY",
  "TD",
  "TFOOT",
  "TH",
  "THEAD",
  "TR",
  "UL",
]);

function closestBlockElement(node: Node, root: HTMLElement): HTMLElement {
  let current = node.parentElement;
  while (current && current !== root) {
    if (BLOCK_BOUNDARY_TAGS.has(current.tagName)) {
      return current;
    }
    current = current.parentElement;
  }
  return root;
}

export function collectTextSegments(container: HTMLElement): {
  readonly fullText: string;
  readonly segments: readonly TextSegmentEntry[];
} {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (parent.closest("[data-inkade-ui-overlay]")) return NodeFilter.FILTER_REJECT;
      if (parent.closest(".katex")) return NodeFilter.FILTER_REJECT;
      return node.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    },
  });

  const segments: TextSegmentEntry[] = [];
  let fullText = "";
  let prevBlock: HTMLElement | null = null;
  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    const value = textNode.nodeValue ?? "";
    const block = closestBlockElement(textNode, container);
    if (
      prevBlock !== null &&
      block !== prevBlock &&
      fullText.length > 0 &&
      !/\s$/.test(fullText) &&
      !/^\s/.test(value)
    ) {
      fullText += " ";
    }
    prevBlock = block;
    segments.push({ node: textNode, start: fullText.length, end: fullText.length + value.length });
    fullText += value;
    current = walker.nextNode();
  }
  return { fullText, segments };
}

export function resolveRangeTextOffsets(
  segments: readonly TextSegmentEntry[],
  range: Range,
): { readonly start: number; readonly end: number } | null {
  if (segments.length === 0) return null;
  let start = -1;
  let end = -1;

  for (const seg of segments) {
    const segLen = seg.end - seg.start;
    if (seg.node === range.startContainer && seg.node === range.endContainer) {
      const localStart = Math.min(Math.max(0, range.startOffset), segLen);
      const localEnd = Math.min(Math.max(localStart, range.endOffset), segLen);
      return { start: seg.start + localStart, end: seg.start + localEnd };
    }

    const segRange = document.createRange();
    segRange.selectNodeContents(seg.node);
    if (range.compareBoundaryPoints(Range.END_TO_START, segRange) >= 0 && seg.node !== range.startContainer) {
      continue;
    }
    if (range.compareBoundaryPoints(Range.START_TO_END, segRange) <= 0 && seg.node !== range.endContainer) {
      continue;
    }

    const localStart =
      seg.node === range.startContainer
        ? Math.min(Math.max(0, range.startOffset), segLen)
        : range.compareBoundaryPoints(Range.START_TO_START, segRange) <= 0
          ? 0
          : segLen;
    const localEnd =
      seg.node === range.endContainer
        ? Math.min(Math.max(0, range.endOffset), segLen)
        : range.compareBoundaryPoints(Range.END_TO_END, segRange) >= 0
          ? segLen
          : 0;

    if (localEnd > localStart) {
      if (start < 0) start = seg.start + localStart;
      end = seg.start + localEnd;
    }
  }

  if (start < 0 || end < start) return null;
  return { start, end };
}

export function wrapTextRangeWithMark(
  segments: readonly TextSegmentEntry[],
  matchStart: number,
  matchEnd: number,
  attrs: Readonly<Record<string, string>>,
): HTMLElement | null {
  let firstMark: HTMLElement | null = null;
  for (const seg of segments) {
    if (seg.end <= matchStart || seg.start >= matchEnd) continue;
    let localStart = Math.max(0, matchStart - seg.start);
    let localEnd = Math.min(seg.end - seg.start, matchEnd - seg.start);
    const nodeText = seg.node.data ?? "";
    while (localStart < localEnd && /\s/.test(nodeText[localStart] ?? "")) {
      localStart += 1;
    }
    while (localEnd > localStart && /\s/.test(nodeText[localEnd - 1] ?? "")) {
      localEnd -= 1;
    }
    if (localEnd <= localStart) continue;

    try {
      const prevLen = seg.node.length;
      const range = document.createRange();
      range.setStart(seg.node, localStart);
      range.setEnd(seg.node, localEnd);
      const mark = document.createElement("mark");
      mark.setAttribute("data-inkade-mark", "true");
      mark.setAttribute("data-inkade-dynamic-mark", "true");
      for (const [k, v] of Object.entries(attrs)) {
        mark.setAttribute(k, v);
      }
      range.surroundContents(mark);
      if (localStart > 0 && mark.firstChild && mark.firstChild.nodeType === Node.TEXT_NODE) {
        dynamicSplitTextNodes.add(mark.firstChild as Text);
      }
      if (localEnd < prevLen && mark.nextSibling && mark.nextSibling.nodeType === Node.TEXT_NODE) {
        dynamicSplitTextNodes.add(mark.nextSibling as Text);
      }
      if (!firstMark) firstMark = mark;
    } catch {
      // Skip ranges crossing incompatible inline boundaries
    }
  }
  return firstMark;
}
