import Defuddle, { type DefuddleResponse } from "defuddle/full";
import { resolveAbsoluteHttpUrl, safeDomain } from "./dom-utils.ts";
import {
  extractFallbackFromBody,
  extractSchemaTypes,
  finalizeExtractedArticle,
} from "./extractor-meta.ts";
import type {
  DomMediaHints,
  ExtractedArticle,
  ExtractedPageMeta,
  ExtractArticleOptions,
} from "./extractor-types.ts";
import { htmlToInkadeMarkdown } from "./markdown.ts";

function resolveDefuddleConstructor(): typeof Defuddle {
  const mod = Defuddle as unknown as { default?: typeof Defuddle };
  return typeof mod?.default === "function" ? mod.default : Defuddle;
}

export function buildDefuddleInstance(
  clonedDoc: Document,
  pageUrl: string,
  options?: ExtractArticleOptions,
): Defuddle {
  const DefuddleCtor = resolveDefuddleConstructor();
  return new DefuddleCtor(clonedDoc, {
    url: pageUrl,
    markdown: false,
    separateMarkdown: false,
    useAsync: options?.useAsync ?? Boolean(options?.fetchFn),
    includeReplies: "extractors",
    ...(options?.fetchFn ? { fetch: options.fetchFn as typeof globalThis.fetch } : {}),
    ...(options?.language ? { language: options.language } : {}),
    ...(options?.contentSelector ? { contentSelector: options.contentSelector } : {}),
  });
}

export function finalizeDefuddleOutcome(params: {
  doc: Document;
  clonedDoc: Document;
  pageUrl: string;
  domSchemas: readonly unknown[];
  domMedia: DomMediaHints;
  parsed: DefuddleResponse | null;
}): ExtractedArticle {
  const { doc, clonedDoc, pageUrl, domSchemas, domMedia, parsed } = params;
  const domain = safeDomain(pageUrl);
  const ogTitle =
    doc.querySelector('meta[property="og:title"]')?.getAttribute("content")?.trim() ?? "";
  const docTitle = doc.querySelector("title")?.textContent?.trim() ?? "";

  let defuddleTitle = "";
  let defuddleHtml = "";
  let defuddleMd = "";
  let extractor = parsed ? "defuddle-full" : "fallback";
  let variables: Record<string, string> = {};
  let meta: ExtractedPageMeta = {
    domain,
    ...(domMedia.favicon ? { favicon: domMedia.favicon } : {}),
    ...(domMedia.image ? { image: domMedia.image } : {}),
    ...(domSchemas.length > 0
      ? { schemaOrgData: domSchemas, schemaTypes: extractSchemaTypes(domSchemas) }
      : {}),
  };

  if (parsed) {
    defuddleTitle = parsed.title?.trim() ?? "";
    defuddleHtml = parsed.content?.trim() ?? "";
    defuddleMd = parsed.contentMarkdown?.trim() ?? "";
    if (parsed.extractorType) {
      extractor = `defuddle:${parsed.extractorType}`;
    }
    if (parsed.variables) {
      variables = parsed.variables;
    }
    const rawSchemaOrg = (parsed as { schemaOrgData?: unknown }).schemaOrgData;
    const schemaData = rawSchemaOrg ?? (domSchemas.length > 0 ? domSchemas : undefined);
    const resolvedFavicon = resolveAbsoluteHttpUrl(parsed.favicon, pageUrl) ?? domMedia.favicon;
    const resolvedImage = resolveAbsoluteHttpUrl(parsed.image, pageUrl) ?? domMedia.image;

    meta = {
      domain: parsed.domain || domain,
      ...(parsed.description ? { description: parsed.description } : {}),
      ...(parsed.author ? { author: parsed.author } : {}),
      ...(parsed.published ? { published: parsed.published } : {}),
      ...(parsed.site ? { site: parsed.site } : {}),
      ...(resolvedFavicon ? { favicon: resolvedFavicon } : {}),
      ...(resolvedImage ? { image: resolvedImage } : {}),
      ...(parsed.language ? { language: parsed.language } : {}),
      ...(parsed.wordCount ? { wordCount: parsed.wordCount } : {}),
      ...(schemaData ? { schemaOrgData: schemaData, schemaTypes: extractSchemaTypes(schemaData) } : {}),
    };
  }

  let markdown = defuddleHtml ? htmlToInkadeMarkdown(defuddleHtml) : defuddleMd;
  let cleanHtml = defuddleHtml;

  if (!markdown) {
    extractor = "fallback";
    const fallback = extractFallbackFromBody(clonedDoc, meta);
    markdown = fallback.markdown;
    cleanHtml = fallback.cleanHtml;
    if (fallback.description) {
      meta = { ...meta, description: fallback.description };
    }
  }

  return finalizeExtractedArticle({
    doc,
    pageUrl,
    title: defuddleTitle || ogTitle || docTitle || domain || pageUrl,
    markdown,
    cleanHtml,
    extractor,
    meta,
    variables,
  });
}

/** Sync defuddle parse; a parse failure falls through to the clean-body fallback. */
export function parseDefuddleSync(defuddle: Defuddle): DefuddleResponse | null {
  try {
    return defuddle.parse();
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
    return null;
  }
}

/** Async defuddle parse; a parse failure falls through to the clean-body fallback. */
export async function parseDefuddleAsync(defuddle: Defuddle): Promise<DefuddleResponse | null> {
  try {
    return await defuddle.parseAsync();
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
    return null;
  }
}
