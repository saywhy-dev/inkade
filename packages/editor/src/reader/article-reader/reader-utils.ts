import {
  COMMENT_ANCHOR_KINDS,
  CORE_ENTITY_TYPES,
  createNormalizedTextIndex,
  matchHighlightAnchorContextualWithIndex,
  safeDecodeUriComponent,
} from "@inkade/core/pure";
import type {
  AdeThreadBinding,
  CommentColor,
  DocumentKind,
  EntityCommentRecord,
  SelectionAnchor,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { readBindingQuote } from "../../core/ade-status.ts";
import type { MarginaliaAnchorPosition } from "../../core/MarginaliaOverlay.tsx";
import { computeSelectionAnchorRect } from "../../core/SelectionActionBar.tsx";
import {
  collectTextSegments,
  findNearestHeadingSlug,
  type FloatingSelectionState,
  resolveRangeTextOffsets,
  unwrapInkadeMarks,
  wrapTextRangeWithMark,
} from "./reader-dom-helpers.ts";

export const ARTICLE_READER_OVERLAY_OWNER_ID = "inkade-article-reader";

export type SelectionOverlayState =
  | null
  | (FloatingSelectionState & { readonly mode: "toolbar" })
  | (FloatingSelectionState & {
      readonly mode: "composer";
      readonly noteInput: string;
      readonly noteColor: CommentColor;
    });

export function parseInternalDocHref(href: string | undefined): string | null {
  if (!href) return null;
  const match = /^\/docs\/([^/?#]+)|^inkade:\/\/doc\/([^/?#]+)/i.exec(href);
  if (!match) return null;
  const docId = safeDecodeUriComponent(match[1] ?? match[2] ?? "");
  return docId && docId !== "new" ? docId : null;
}

export function closestHtmlElement(
  target: EventTarget | null,
  selector: string,
): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const matched = target.closest(selector);
  return matched instanceof HTMLElement ? matched : null;
}

export function buildDocsByKeyIndex<
  T extends { readonly id: string; readonly slug: string; readonly title: string },
>(docs: readonly T[]): Map<string, T> {
  const map = new Map<string, T>();
  for (const doc of docs) {
    const titleKey = doc.title.trim().toLowerCase();
    const slugKey = doc.slug.trim().toLowerCase();
    const idKey = doc.id.trim().toLowerCase();
    if (titleKey) map.set(titleKey, doc);
    if (slugKey) map.set(slugKey, doc);
    if (idKey) map.set(idKey, doc);
  }
  return map;
}

export function lookupDocByKey<T>(
  docsByKey: ReadonlyMap<string, T> | undefined,
  rawKey: string | null | undefined,
): T | undefined {
  if (!docsByKey || !rawKey) return undefined;
  const normalized = rawKey.trim().toLowerCase();
  return normalized ? docsByKey.get(normalized) : undefined;
}

export function getDocumentKindLabels(
  t: ReturnType<typeof useInkadeTranslation>["t"],
): Readonly<Record<DocumentKind, string>> {
  return {
    outline: t("common.kindOutline"),
    article: t("common.kindArticle"),
    clip: t("common.kindClip"),
  };
}

export function formatWikilinkRef(docTitle: string, headingSlug?: string): string {
  return headingSlug ? `[[${docTitle}#${headingSlug}]]` : `[[${docTitle}]]`;
}

export function formatReaderBlockquoteExcerpt(
  docTitle: string,
  anchor: SelectionAnchor,
  style: "inline" | "footer",
): string {
  const ref = formatWikilinkRef(docTitle, anchor.headingSlug);
  return style === "inline" ? `> ${anchor.quote} (${ref})` : `> ${anchor.quote}\n\n— ${ref}`;
}

export function extractSelectionOverlayAnchor(
  container: HTMLElement,
  contentMarkdown: string,
  range: Range,
  rawQuote: string,
): FloatingSelectionState {
  const proseRoot = container.querySelector<HTMLElement>(".inkade-prose") ?? container;
  const rect = range.getBoundingClientRect();
  const containerRect = container.getBoundingClientRect();
  const headingSlug = findNearestHeadingSlug(range.startContainer, proseRoot);
  const { fullText, segments } = collectTextSegments(proseRoot);
  const resolvedOffsets = resolveRangeTextOffsets(segments, range);

  let resolvedStart = resolvedOffsets?.start ?? -1;
  let resolvedEnd = resolvedOffsets?.end ?? -1;
  let quote = rawQuote;

  if (resolvedStart >= 0 && resolvedEnd > resolvedStart) {
    const rawSlice = fullText.slice(resolvedStart, resolvedEnd);
    const leadingWs = rawSlice.length - rawSlice.trimStart().length;
    const trailingWs = rawSlice.length - rawSlice.trimEnd().length;
    resolvedStart += leadingWs;
    resolvedEnd -= trailingWs;
    const trimmedSlice = fullText.slice(resolvedStart, resolvedEnd);
    if (trimmedSlice) {
      quote = trimmedSlice;
    }
  } else {
    resolvedStart = fullText.indexOf(rawQuote);
    resolvedEnd = resolvedStart >= 0 ? resolvedStart + rawQuote.length : -1;
  }

  const prefixContext =
    resolvedStart > 0 ? fullText.slice(Math.max(0, resolvedStart - 64), resolvedStart) : "";
  const suffixContext =
    resolvedStart >= 0 && resolvedEnd >= resolvedStart
      ? fullText.slice(resolvedEnd, resolvedEnd + 64)
      : "";
  const startOffset =
    prefixContext.length > 0
      ? contentMarkdown.indexOf(quote, Math.max(0, resolvedStart - 120))
      : contentMarkdown.indexOf(quote);

  const anchor: SelectionAnchor = {
    quote,
    ...(headingSlug ? { headingSlug } : {}),
    ...(startOffset >= 0 ? { startOffset, endOffset: startOffset + quote.length } : {}),
  };

  const anchored = computeSelectionAnchorRect(rect, rect, containerRect, {
    placement: "above",
    offsetPx: 10,
    barHeight: 44,
    topChromeClearancePx: 56,
    viewportHeight: window.innerHeight,
  });

  return {
    anchor,
    prefixContext,
    suffixContext,
    top: anchored.y,
    left: Math.max(
      0,
      Math.min(rect.left - containerRect.left, Math.max(40, containerRect.width - 340)),
    ),
  };
}

export function syncReaderDomHighlights(
  container: HTMLElement,
  comments: readonly EntityCommentRecord[],
  bindings: readonly AdeThreadBinding[],
): MarginaliaAnchorPosition[] {
  unwrapInkadeMarks(container);
  const anchorCandidates = comments.filter(
    (c) =>
      c.deletedAt === null &&
      c.parentId === null &&
      c.targetType === CORE_ENTITY_TYPES.byKey.Document &&
      c.anchorKind === COMMENT_ANCHOR_KINDS.byKey.TextQuote &&
      Boolean(c.anchor?.quote?.trim()),
  );
  const hasQuotedBinding = bindings.some((b) => Boolean(readBindingQuote(b)));
  if (anchorCandidates.length === 0 && !hasQuotedBinding) return [];

  const { fullText, segments } = collectTextSegments(container);
  const textIndex = createNormalizedTextIndex(fullText);
  const containerRect = container.getBoundingClientRect();

  const wraps: Array<{
    readonly start: number;
    readonly end: number;
    readonly attrs: Readonly<Record<string, string>>;
  }> = [];

  for (const comment of anchorCandidates) {
    const quote = comment.anchor?.quote?.trim();
    if (!quote) continue;
    const match = matchHighlightAnchorContextualWithIndex(textIndex, {
      quote,
      prefixContext: comment.anchor?.prefixContext,
      suffixContext: comment.anchor?.suffixContext,
    });
    if (match) {
      wraps.push({
        start: match.start,
        end: match.end,
        attrs: {
          "data-comment-id": comment.id,
          "data-highlight-id": comment.id,
          "data-color": comment.color,
        },
      });
    }
  }

  for (const binding of bindings) {
    const quote = readBindingQuote(binding);
    if (!quote) continue;
    const match = matchHighlightAnchorContextualWithIndex(textIndex, { quote });
    if (match) {
      wraps.push({
        start: match.start,
        end: match.end,
        attrs: { "data-binding-id": binding.id, "data-color": "blue" },
      });
    }
  }

  // Wrap backward so earlier offsets in shared Text nodes stay valid
  wraps.sort((a, b) => b.start - a.start || b.end - a.end);
  for (const w of wraps) {
    wrapTextRangeWithMark(segments, w.start, w.end, w.attrs);
  }

  const nextPositions: MarginaliaAnchorPosition[] = [];
  const seenKeys = new Set<string>();
  for (const mark of container.querySelectorAll<HTMLElement>(
    "mark[data-comment-id], mark[data-highlight-id], mark[data-binding-id]",
  )) {
    const commentId =
      mark.getAttribute("data-comment-id") ?? mark.getAttribute("data-highlight-id");
    const bindId = mark.getAttribute("data-binding-id");
    const kind: "comment" | "binding" | null = commentId ? "comment" : bindId ? "binding" : null;
    const id = commentId ?? bindId;
    if (!kind || !id) continue;
    const key = `${kind}:${id}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    nextPositions.push({
      kind,
      id,
      top: Math.max(0, mark.getBoundingClientRect().top - containerRect.top),
    });
  }
  return nextPositions;
}

export function buildCursorBlockAnchor(
  container: HTMLElement,
  target: HTMLElement,
  contentMarkdown: string,
): FloatingSelectionState | null {
  const quote = (target.textContent ?? "").trim();
  if (!quote) return null;
  const headingSlug = findNearestHeadingSlug(target, container);
  const containerRect = container.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const startOffset = contentMarkdown.indexOf(quote);
  return {
    anchor: {
      quote,
      ...(headingSlug ? { headingSlug } : {}),
      ...(startOffset >= 0 ? { startOffset, endOffset: startOffset + quote.length } : {}),
    },
    prefixContext:
      startOffset > 0 ? contentMarkdown.slice(Math.max(0, startOffset - 64), startOffset) : "",
    suffixContext:
      startOffset >= 0
        ? contentMarkdown.slice(startOffset + quote.length, startOffset + quote.length + 64)
        : "",
    top: Math.max(0, targetRect.top - containerRect.top),
    left: 12,
  };
}

const GFM_TASK_ITEM_LINE_RE = /^(\s*(?:[-*+]|\d+\.)\s+\[)([ xX])(\](?:\s|$).*)$/;
const FENCE_OPEN_RE = /^\s{0,3}(`{3,}|~{3,})/;

export function findChecklistItemLineNumbers(markdown: string): number[] {
  const lines = markdown.split("\n");
  const result: number[] = [];
  let activeFence: { char: string; length: number } | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = (lines[i] ?? "").replace(/\r$/, "");
    if (activeFence) {
      const closeRe = new RegExp(`^\\s{0,3}${activeFence.char}{${activeFence.length},}\\s*$`);
      if (closeRe.test(line)) {
        activeFence = null;
      }
      continue;
    }
    const fenceToken = FENCE_OPEN_RE.exec(line)?.[1];
    const fenceChar = fenceToken?.[0];
    if (fenceToken && fenceChar) {
      activeFence = { char: fenceChar, length: fenceToken.length };
      continue;
    }
    if (GFM_TASK_ITEM_LINE_RE.test(line)) {
      result.push(i + 1);
    }
  }
  return result;
}

export function toggleMarkdownChecklistAtIndex(
  markdown: string,
  targetIndex: number,
  nextChecked: boolean,
): string | null {
  if (targetIndex < 0) return null;
  const lineNumbers = findChecklistItemLineNumbers(markdown);
  const lineNumber = lineNumbers[targetIndex];
  if (lineNumber === undefined) return null;
  const lines = markdown.split("\n");
  const lineIndex = lineNumber - 1;
  const rawLine = lines[lineIndex];
  if (rawLine === undefined) return null;
  const trailingCr = rawLine.endsWith("\r") ? "\r" : "";
  const match = GFM_TASK_ITEM_LINE_RE.exec(rawLine.slice(0, rawLine.length - trailingCr.length));
  if (!match) return null;
  lines[lineIndex] = `${match[1]}${nextChecked ? "x" : " "}${match[3]}${trailingCr}`;
  return lines.join("\n");
}
