export {
  CLIPPER_ROOT_ELEMENT_ID,
  CLIPPER_UI_CHROME_ATTR,
  collectImageUrlsFromDocument,
  DEFAULT_MAX_EXTRACTED_IMAGES,
  formatMarkdownBlockquote,
  inferClipImageFilename,
  isPromiseLike,
  pickBestSrcsetCandidate,
  resolveAbsoluteHttpUrl,
  safeDomain,
  safeParseUrl,
} from "./dom-utils.ts";

export type {
  ClipperFetchLike,
  SiteAdapterExecutionContext,
  SiteAdapterExecutor,
  SiteAdapterResult,
} from "./dom-utils.ts";

export type {
  ExtractedArticle,
  ExtractedHighlightAnchor,
  ExtractedPageMeta,
  ExtractArticleOptions,
  PageExtractionBundle,
} from "./extractor-types.ts";

/**
 * Parses an article's HTML snapshot into a detached Document when `DOMParser` is available
 * (browser / extension UI contexts) so `{{selector:...}}`, `{{selectorHtml:...}}`, and
 * `{{meta:...}}` work identically in Popup, SidePanel, Options, and background renders.
 */
export function parseArticleSnapshotDocument(htmlSnapshot?: string): Document | null {
  if (!htmlSnapshot?.trim() || typeof DOMParser === "undefined") return null;
  try {
    return new DOMParser().parseFromString(htmlSnapshot, "text/html");
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
    return null;
  }
}
