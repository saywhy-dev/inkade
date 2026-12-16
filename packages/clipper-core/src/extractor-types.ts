import type { SiteAdapter } from "./adapters/types.ts";
import type { ClipperFetchLike, SiteAdapterExecutor } from "./dom-utils.ts";

export interface ExtractedPageMeta {
  readonly domain: string;
  readonly description?: string | undefined;
  readonly author?: string | undefined;
  readonly published?: string | undefined;
  readonly site?: string | undefined;
  readonly favicon?: string | undefined;
  readonly image?: string | undefined;
  readonly language?: string | undefined;
  readonly wordCount?: number | undefined;
  readonly schemaOrgData?: unknown;
  readonly schemaTypes?: readonly string[] | undefined;
}

export interface ExtractedArticle {
  readonly url: string;
  readonly title: string;
  readonly markdown: string;
  readonly excerpt: string;
  readonly htmlSnapshot: string;
  readonly cleanHtml: string;
  readonly imageUrls: readonly string[];
  readonly meta: ExtractedPageMeta;
  readonly variables: Readonly<Record<string, string>>;
  readonly extractor: string;
}

export interface ExtractedHighlightAnchor {
  readonly url: string;
  readonly title: string;
  readonly quote: string;
  readonly prefixContext: string;
  readonly suffixContext: string;
}

export interface PageExtractionBundle {
  readonly article: ExtractedArticle;
  readonly selection: ExtractedHighlightAnchor | null;
  readonly selectionMarkdown?: string | undefined;
}

export interface ExtractArticleOptions {
  readonly fetchFn?: ClipperFetchLike | undefined;
  readonly language?: string | undefined;
  readonly contentSelector?: string | undefined;
  readonly useAsync?: boolean | undefined;
  readonly pointerTargetElement?: Element | null | undefined;
  readonly adapterOverride?: SiteAdapterExecutor | undefined;
  readonly siteAdapters?: readonly SiteAdapter[] | false | undefined;
}

/** Media hints scraped from the source document's `<link>` and `<meta>` tags. */
export interface DomMediaHints {
  readonly favicon?: string | undefined;
  readonly image?: string | undefined;
}

/** Context every stage after the site-adapter pass needs to finish the extraction. */
export interface PendingExtraction {
  readonly doc: Document;
  readonly clonedDoc: Document;
  readonly pageUrl: string;
  readonly domSchemas: readonly unknown[];
  readonly domMedia: DomMediaHints;
}
