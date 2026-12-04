import {
  collectImageUrlsFromDocument,
  DEFAULT_MAX_EXTRACTED_IMAGES,
  resolveAbsoluteHttpUrl,
} from "./dom-utils.ts";
import type {
  DomMediaHints,
  ExtractedArticle,
  ExtractedPageMeta,
} from "./extractor-types.ts";
import { createInkadeTurndownService } from "./markdown.ts";

export function safeDomain(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return "";
  }
}

/**
 * Extracts deduplicated http/https image URLs embedded in Markdown image syntax.
 */
export function collectImageUrlsFromMarkdown(
  markdown: string,
  baseUrl: string,
  limit = DEFAULT_MAX_EXTRACTED_IMAGES,
): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  const regex = /!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  for (const match of markdown.matchAll(regex)) {
    if (urls.length >= limit) break;
    const resolved = resolveAbsoluteHttpUrl(match[1], baseUrl);
    if (resolved && !seen.has(resolved)) {
      seen.add(resolved);
      urls.push(resolved);
    }
  }
  return urls;
}

export function extractSchemaTypes(schemaOrgData: unknown): string[] {
  const types = new Set<string>();
  const visit = (node: unknown) => {
    if (!node) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (typeof node === "object") {
      const record = node as Record<string, unknown>;
      const rawType = record["@type"];
      if (typeof rawType === "string" && rawType.trim()) {
        types.add(rawType.trim());
      } else if (Array.isArray(rawType)) {
        for (const t of rawType) {
          if (typeof t === "string" && t.trim()) types.add(t.trim());
        }
      }
      for (const val of Object.values(record)) {
        if (val && typeof val === "object") visit(val);
      }
    }
  };
  visit(schemaOrgData);
  return [...types];
}

export function readSchemaOrgFromDom(doc: Document): unknown[] {
  const blocks: unknown[] = [];
  for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
    const raw = script.textContent?.trim();
    if (!raw) continue;
    try {
      blocks.push(JSON.parse(raw));
    } catch {
      // ignore invalid ld+json blocks
    }
  }
  return blocks;
}

export function readDomMediaHints(doc: Document, pageUrl: string): DomMediaHints {
  const rawFavicon =
    doc.querySelector('link[rel~="icon"]')?.getAttribute("href") ??
    doc.querySelector('link[rel="shortcut icon"]')?.getAttribute("href") ??
    doc.querySelector('link[rel="apple-touch-icon"]')?.getAttribute("href") ??
    undefined;
  const rawCoverImage =
    doc.querySelector('meta[property="og:image"]')?.getAttribute("content") ??
    doc.querySelector('meta[name="twitter:image"]')?.getAttribute("content") ??
    doc.querySelector('meta[property="twitter:image"]')?.getAttribute("content") ??
    undefined;

  const favicon = resolveAbsoluteHttpUrl(rawFavicon, pageUrl) ?? undefined;
  const image = resolveAbsoluteHttpUrl(rawCoverImage, pageUrl) ?? undefined;
  return { favicon, image };
}

export function buildExcerpt(markdown: string, description?: string): string {
  const plain = markdown
    .replace(/^#+\s+/gm, "")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[`*_>#~-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const source = plain || description?.trim() || "";
  return source.length > 220 ? `${source.slice(0, 217)}…` : source;
}

export function countArticleWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const cjkChars = (trimmed.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const latinWords = trimmed
    .replace(/[\u4e00-\u9fff]/g, " ")
    .split(/\s+/)
    .filter(Boolean).length;
  return cjkChars + latinWords;
}

export function absolutizeRelativeMarkdownUrls(markdown: string, baseUrl: string): string {
  return markdown.replace(
    /!\[([^\]]*)\]\(([^)\s]+)(\s+"[^"]*")?\)/g,
    (full, alt: string, rawHref: string, titleSuffix: string | undefined) => {
      const resolved = resolveAbsoluteHttpUrl(rawHref, baseUrl);
      if (!resolved) return full;
      return `![${alt}](${resolved}${titleSuffix ?? ""})`;
    },
  );
}

export function finalizeExtractedArticle(params: {
  doc: Document;
  pageUrl: string;
  title: string;
  markdown: string;
  cleanHtml: string;
  extractor: string;
  meta: ExtractedPageMeta;
  extraImages?: readonly string[] | undefined;
  variables?: Readonly<Record<string, string>> | undefined;
}): ExtractedArticle {
  const { doc, pageUrl } = params;
  const domain = safeDomain(pageUrl);
  const absolutizedMd = absolutizeRelativeMarkdownUrls(params.markdown, pageUrl).trim();

  const mdImages = collectImageUrlsFromMarkdown(absolutizedMd, pageUrl);
  const domImages = collectImageUrlsFromDocument(doc, pageUrl);
  const extraResolved = (params.extraImages ?? [])
    .map((u) => resolveAbsoluteHttpUrl(u, pageUrl))
    .filter((u): u is string => Boolean(u));
  const mergedImages = [...new Set([...extraResolved, ...mdImages, ...domImages])].slice(
    0,
    DEFAULT_MAX_EXTRACTED_IMAGES,
  );

  const wordCount = params.meta.wordCount ?? countArticleWords(absolutizedMd);
  const finalMeta: ExtractedPageMeta = {
    ...params.meta,
    domain: params.meta.domain || domain,
    wordCount,
  };

  return {
    url: pageUrl,
    title: params.title || domain || pageUrl,
    markdown: absolutizedMd,
    excerpt: buildExcerpt(absolutizedMd, finalMeta.description),
    htmlSnapshot: doc.documentElement?.outerHTML ?? "",
    cleanHtml: params.cleanHtml,
    imageUrls: mergedImages,
    meta: finalMeta,
    variables: params.variables ?? {},
    extractor: params.extractor,
  };
}

export function extractFallbackFromBody(
  doc: Document,
  baseMeta: ExtractedPageMeta,
): { readonly markdown: string; readonly cleanHtml: string; readonly description?: string } {
  const td = createInkadeTurndownService();
  const metaDesc =
    doc.querySelector('meta[name="description"]')?.getAttribute("content")?.trim() ??
    doc.querySelector('meta[property="og:description"]')?.getAttribute("content")?.trim() ??
    "";

  const bodyClone = doc.body?.cloneNode(true) as Element | undefined;
  if (!bodyClone) {
    return {
      markdown: metaDesc,
      cleanHtml: metaDesc ? `<p>${metaDesc}</p>` : "",
      ...(metaDesc ? { description: metaDesc } : {}),
    };
  }

  for (const el of bodyClone.querySelectorAll(
    "script, style, noscript, nav, footer, aside, #inkade-clipper-root",
  )) {
    el.remove();
  }
  const cleanHtml = bodyClone.innerHTML ?? "";
  const bodyMd = td.turndown(cleanHtml).trim();
  return {
    markdown: bodyMd || metaDesc || "",
    cleanHtml,
    ...(metaDesc && !baseMeta.description ? { description: metaDesc } : {}),
  };
}
