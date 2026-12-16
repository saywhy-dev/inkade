import {
  finalizeDefuddleOutcome,
  parseDefuddleAsync,
  parseDefuddleSync,
} from "./extractor-defuddle.ts";
import {
  attemptAdapterAsync,
  attemptAdapterSync,
  runExtractionPipeline,
} from "./extractor-pipeline.ts";
import type {
  ExtractedArticle,
  ExtractArticleOptions,
} from "./extractor-types.ts";

export {
  buildHighlightContextFromText,
  DEFAULT_HIGHLIGHT_CONTEXT_CHARS,
  MAX_HIGHLIGHT_CONTEXT_CHARS,
  MAX_HIGHLIGHT_QUOTE_CHARS,
} from "@inkade/core/clipper-lite";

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

export {
  extractRegionFromElement,
  extractSelectionHighlightAnchor,
  extractSelectionMarkdown,
} from "./dom-selection.ts";
