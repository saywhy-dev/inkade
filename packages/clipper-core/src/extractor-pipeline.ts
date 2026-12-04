import type Defuddle from "defuddle/full";
import {
  BUILTIN_SITE_ADAPTERS,
  extractWithSiteAdapters,
  extractWithSiteAdaptersSync,
} from "./adapters/index.ts";
import type {
  SiteAdapterExecutionContext,
  SiteAdapterResult,
} from "./dom-utils.ts";
import { resolveAbsoluteHttpUrl } from "./dom-utils.ts";
import { buildDefuddleInstance } from "./extractor-defuddle.ts";
import {
  extractSchemaTypes,
  finalizeExtractedArticle,
  readDomMediaHints,
  readSchemaOrgFromDom,
  safeDomain,
} from "./extractor-meta.ts";
import type {
  ExtractedArticle,
  ExtractedPageMeta,
  ExtractArticleOptions,
  PendingExtraction,
} from "./extractor-types.ts";
import { htmlToInkadeMarkdown } from "./markdown.ts";
import { cloneDocumentWithFlattenedShadowDom } from "./shadow-dom.ts";

export type ExtractionOutcome =
  | { readonly kind: "adapted"; readonly article: ExtractedArticle }
  | {
      readonly kind: "pending";
      readonly pending: PendingExtraction;
      readonly defuddle: Defuddle;
    };

function isPromiseLike(value: unknown): value is Promise<unknown> {
  return Boolean(
    value &&
      (value instanceof Promise ||
        (typeof value === "object" && typeof (value as { then?: unknown }).then === "function")),
  );
}

function adapterContext(options: ExtractArticleOptions | undefined): SiteAdapterExecutionContext {
  return {
    pointerTargetElement: options?.pointerTargetElement,
    fetchFn: options?.fetchFn,
  };
}

/**
 * Site-adapter pass of the sync entrypoint: an explicit override wins, else the
 * matching built-in adapter runs synchronously. Adapter results that resolve to a
 * promise are ignored, and any throw falls through to defuddle/full.
 */
export function attemptAdapterSync(
  doc: Document,
  pageUrl: string,
  options: ExtractArticleOptions | undefined,
): SiteAdapterResult | null {
  if (options?.contentSelector || options?.siteAdapters === false) return null;
  const ctx = adapterContext(options);
  try {
    const candidate = options?.adapterOverride
      ? options.adapterOverride(doc, pageUrl, ctx)
      : extractWithSiteAdaptersSync(
          doc,
          pageUrl,
          ctx,
          options?.siteAdapters ?? BUILTIN_SITE_ADAPTERS,
        );
    return candidate && !isPromiseLike(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

/** Same as {@link attemptAdapterSync}, awaiting the async adapter executor. */
export async function attemptAdapterAsync(
  doc: Document,
  pageUrl: string,
  options: ExtractArticleOptions | undefined,
): Promise<SiteAdapterResult | null> {
  if (options?.contentSelector || options?.siteAdapters === false) return null;
  const ctx = adapterContext(options);
  try {
    if (options?.adapterOverride) {
      return await options.adapterOverride(doc, pageUrl, ctx);
    }
    return await extractWithSiteAdapters(
      doc,
      pageUrl,
      ctx,
      options?.siteAdapters ?? BUILTIN_SITE_ADAPTERS,
    );
  } catch {
    return null;
  }
}

function buildExtractedFromAdapterResult(params: {
  doc: Document;
  pageUrl: string;
  domSchemas: readonly unknown[];
  domMedia: { readonly favicon?: string | undefined; readonly image?: string | undefined };
  adapterResult: SiteAdapterResult | null;
}): ExtractedArticle | null {
  const { doc, pageUrl, domSchemas, domMedia, adapterResult } = params;
  if (!adapterResult || (!adapterResult.markdown?.trim() && !adapterResult.contentHtml?.trim())) {
    return null;
  }
  const cleanHtml = adapterResult.contentHtml?.trim() ?? "";
  const markdown =
    adapterResult.markdown?.trim() || (cleanHtml ? htmlToInkadeMarkdown(cleanHtml) : "");
  if (!markdown) {
    return null;
  }

  const domain = safeDomain(pageUrl);
  const ogTitle =
    doc.querySelector('meta[property="og:title"]')?.getAttribute("content")?.trim() ?? "";
  const docTitle = doc.querySelector("title")?.textContent?.trim() ?? "";
  const resolvedAdapterImage =
    resolveAbsoluteHttpUrl(adapterResult.image, pageUrl) ?? domMedia.image;

  const meta: ExtractedPageMeta = {
    domain,
    ...(adapterResult.description ? { description: adapterResult.description } : {}),
    ...(adapterResult.author ? { author: adapterResult.author } : {}),
    ...(adapterResult.published ? { published: adapterResult.published } : {}),
    ...(adapterResult.site ? { site: adapterResult.site } : {}),
    ...(domMedia.favicon ? { favicon: domMedia.favicon } : {}),
    ...(resolvedAdapterImage ? { image: resolvedAdapterImage } : {}),
    ...(domSchemas.length > 0
      ? { schemaOrgData: domSchemas, schemaTypes: extractSchemaTypes(domSchemas) }
      : {}),
  };

  return finalizeExtractedArticle({
    doc,
    pageUrl,
    title: adapterResult.title?.trim() || ogTitle || docTitle || domain || pageUrl,
    markdown,
    cleanHtml,
    extractor: `adapter:${adapterResult.id}`,
    meta,
    extraImages: adapterResult.imageUrls,
    variables: adapterResult.variables,
  });
}

/**
 * Shared body of both extraction entrypoints: reads DOM schema.org + media hints,
 * returns the adapter article when one won, and otherwise hands back a defuddle
 * instance built over the shadow-DOM-flattened clone, ready for `parse()` or
 * `parseAsync()`. `defuddleOptions` is the only per-mode knob (sync forces `useAsync: false`).
 */
export function runExtractionPipeline(
  doc: Document,
  pageUrl: string,
  adapterResult: SiteAdapterResult | null,
  defuddleOptions: ExtractArticleOptions | undefined,
): ExtractionOutcome {
  const domSchemas = readSchemaOrgFromDom(doc);
  const domMedia = readDomMediaHints(doc, pageUrl);

  if (adapterResult) {
    let adapted: ExtractedArticle | null = null;
    try {
      adapted = buildExtractedFromAdapterResult({
        doc,
        pageUrl,
        domSchemas,
        domMedia,
        adapterResult,
      });
    } catch {
      adapted = null;
    }
    if (adapted) return { kind: "adapted", article: adapted };
  }

  const clonedDoc = cloneDocumentWithFlattenedShadowDom(doc);
  return {
    kind: "pending",
    pending: { doc, clonedDoc, pageUrl, domSchemas, domMedia },
    defuddle: buildDefuddleInstance(clonedDoc, pageUrl, defuddleOptions),
  };
}
