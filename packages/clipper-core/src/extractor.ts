import {
  buildHighlightContextFromText,
  DEFAULT_HIGHLIGHT_CONTEXT_CHARS,
  MAX_HIGHLIGHT_CONTEXT_CHARS,
  MAX_HIGHLIGHT_QUOTE_CHARS,
} from "@inkade/core";
import {
  CLIPPER_ROOT_ELEMENT_ID,
  collectImageUrlsFromDocument,
  DEFAULT_MAX_EXTRACTED_IMAGES,
  safeDomain,
} from "./dom-utils.ts";
import {
  finalizeDefuddleOutcome,
  parseDefuddleAsync,
  parseDefuddleSync,
} from "./extractor-defuddle.ts";
import {
  absolutizeRelativeMarkdownUrls,
  buildExcerpt,
  collectImageUrlsFromMarkdown,
  countArticleWords,
} from "./extractor-meta.ts";
import {
  attemptAdapterAsync,
  attemptAdapterSync,
  runExtractionPipeline,
} from "./extractor-pipeline.ts";
import type {
  ExtractedArticle,
  ExtractedHighlightAnchor,
  ExtractArticleOptions,
} from "./extractor-types.ts";
import {
  createInkadeTurndownService,
  htmlToInkadeMarkdown,
} from "./markdown.ts";

export {
  buildHighlightContextFromText,
  DEFAULT_HIGHLIGHT_CONTEXT_CHARS,
  MAX_HIGHLIGHT_CONTEXT_CHARS,
  MAX_HIGHLIGHT_QUOTE_CHARS,
} from "@inkade/core";

export {
  CLIPPER_ROOT_ELEMENT_ID,
  CLIPPER_UI_CHROME_ATTR,
  collectImageUrlsFromDocument,
  DEFAULT_MAX_EXTRACTED_IMAGES,
  formatMarkdownBlockquote,
  inferClipImageFilename,
  pickBestSrcsetCandidate,
  resolveAbsoluteHttpUrl,
  safeDomain,
  safeParseUrl,
} from "./dom-utils.ts";

export {
  absolutizeRelativeMarkdownUrls,
  collectImageUrlsFromMarkdown,
  countArticleWords,
  extractSchemaTypes,
} from "./extractor-meta.ts";

export type {
  ExtractedArticle,
  ExtractedHighlightAnchor,
  ExtractedPageMeta,
  ExtractArticleOptions,
  PageExtractionBundle,
} from "./extractor-types.ts";

export type {
  ClipperFetchLike,
  SiteAdapterExecutionContext,
  SiteAdapterExecutor,
  SiteAdapterResult,
} from "./dom-utils.ts";

/**
 * Synchronous article extraction using built-in sync SiteAdapters + Shadow DOM flattening + defuddle/full + GFM Turndown.
 */
export function extractArticleFromDocument(
  doc: Document,
  pageUrl: string,
  options?: ExtractArticleOptions,
): ExtractedArticle {
  const outcome = runExtractionPipeline(
    doc,
    pageUrl,
    attemptAdapterSync(doc, pageUrl, options),
    { ...options, useAsync: false },
  );
  if (outcome.kind === "adapted") return outcome.article;
  return finalizeDefuddleOutcome({
    ...outcome.pending,
    parsed: parseDefuddleSync(outcome.defuddle),
  });
}

/**
 * Full async article extraction pipeline:
 * 1) Dedicated SiteAdapter (built-in 8 adapters or explicit override, unless `siteAdapters: false`)
 * 2) Shadow DOM flattened `defuddle/full` `parseAsync()` (26 built-in site extractors)
 * 3) Clean body fallback.
 */
export async function extractArticleFromDocumentAsync(
  doc: Document,
  pageUrl: string,
  options?: ExtractArticleOptions,
): Promise<ExtractedArticle> {
  const outcome = runExtractionPipeline(
    doc,
    pageUrl,
    await attemptAdapterAsync(doc, pageUrl, options),
    options,
  );
  if (outcome.kind === "adapted") return outcome.article;
  return finalizeDefuddleOutcome({
    ...outcome.pending,
    parsed: await parseDefuddleAsync(outcome.defuddle),
  });
}

/**
 * Extracts clean Markdown & metadata from a single chosen DOM region (used by RegionPicker).
 */
export function extractRegionFromElement(element: Element, pageUrl: string): ExtractedArticle {
  const doc = element.ownerDocument;
  const clone = element.cloneNode(true) as Element;
  for (const el of clone.querySelectorAll(`script, style, noscript, #${CLIPPER_ROOT_ELEMENT_ID}`)) {
    el.remove();
  }
  const td = createInkadeTurndownService();
  const cleanHtml = clone.outerHTML ?? clone.innerHTML ?? "";
  const markdown = absolutizeRelativeMarkdownUrls(td.turndown(cleanHtml).trim(), pageUrl);
  const heading =
    clone.querySelector("h1, h2, h3")?.textContent?.trim() ??
    doc.querySelector("title")?.textContent?.trim() ??
    safeDomain(pageUrl);

  const imageUrls = [
    ...new Set([
      ...collectImageUrlsFromMarkdown(markdown, pageUrl),
      ...collectImageUrlsFromDocument(clone, pageUrl),
    ]),
  ].slice(0, DEFAULT_MAX_EXTRACTED_IMAGES);

  return {
    url: pageUrl,
    title: heading || pageUrl,
    markdown,
    excerpt: buildExcerpt(markdown),
    htmlSnapshot: cleanHtml,
    cleanHtml,
    imageUrls,
    meta: {
      domain: safeDomain(pageUrl),
      wordCount: countArticleWords(markdown),
    },
    variables: {},
    extractor: "region-picker",
  };
}

/**
 * Extracts Markdown from the current DOM selection if non-empty.
 */
export function extractSelectionMarkdown(
  doc: Document,
  pageUrl: string,
  selectionOverride?: Selection | null,
): string {
  const selection = selectionOverride ?? doc.defaultView?.getSelection?.() ?? null;
  if (!selection || selection.rangeCount === 0) {
    return selection?.toString().trim() ?? "";
  }
  try {
    const container = doc.createElement("div");
    for (let i = 0; i < selection.rangeCount; i++) {
      container.appendChild(selection.getRangeAt(i).cloneContents());
    }
    const md = htmlToInkadeMarkdown(container.innerHTML);
    return absolutizeRelativeMarkdownUrls(md || selection.toString().trim(), pageUrl);
  } catch {
    return selection.toString().trim();
  }
}

/**
 * Extracts a W3C TextQuoteSelector-compatible highlight anchor from the current DOM Selection.
 */
export function extractSelectionHighlightAnchor(
  doc: Document,
  options?: {
    readonly pageUrl?: string | undefined;
    readonly title?: string | undefined;
    readonly selection?: Selection | null | undefined;
    readonly rootNode?: Node | null | undefined;
    readonly contextLength?: number | undefined;
  },
): ExtractedHighlightAnchor | null {
  const selection = options?.selection ?? doc.defaultView?.getSelection?.() ?? null;
  if (!selection) return null;

  const rawQuote = selection.toString();
  const quote = rawQuote.trim().slice(0, MAX_HIGHLIGHT_QUOTE_CHARS);
  if (!quote) return null;

  const contextLen = Math.max(
    0,
    Math.min(options?.contextLength ?? DEFAULT_HIGHLIGHT_CONTEXT_CHARS, MAX_HIGHLIGHT_CONTEXT_CHARS),
  );

  let prefixContext = "";
  let suffixContext = "";
  const scopeRoot = options?.rootNode ?? doc.body ?? null;

  if (selection.rangeCount > 0 && scopeRoot) {
    try {
      const range = selection.getRangeAt(0);
      const beforeRange = doc.createRange();
      beforeRange.selectNodeContents(scopeRoot);
      beforeRange.setEnd(range.startContainer, range.startOffset);
      const beforeText = beforeRange.toString();
      prefixContext = beforeText.slice(Math.max(0, beforeText.length - contextLen));

      const afterRange = doc.createRange();
      afterRange.selectNodeContents(scopeRoot);
      afterRange.setStart(range.endContainer, range.endOffset);
      const afterText = afterRange.toString();
      suffixContext = afterText.slice(0, contextLen);
    } catch {
      const fallback = buildHighlightContextFromText(
        scopeRoot.textContent ?? "",
        quote,
        undefined,
        contextLen,
      );
      if (fallback) {
        prefixContext = fallback.prefixContext;
        suffixContext = fallback.suffixContext;
      }
    }
  } else {
    const fallback = buildHighlightContextFromText(
      scopeRoot?.textContent ?? doc.body?.textContent ?? "",
      quote,
      undefined,
      contextLen,
    );
    if (fallback) {
      prefixContext = fallback.prefixContext;
      suffixContext = fallback.suffixContext;
    }
  }

  const url = options?.pageUrl ?? doc.location?.href ?? "";
  const title =
    options?.title ??
    doc.querySelector("title")?.textContent?.trim() ??
    safeDomain(url) ??
    "";

  return {
    url,
    title,
    quote,
    prefixContext,
    suffixContext,
  };
}
