import { INKADE_ERROR_CODES, isInkadeError, safeDecodeUriComponent } from "@inkade/core";
import type { ServerLogger } from "../logger.ts";
import type { InkadeServices } from "../services/index.ts";

export interface PublicPageSeoMeta {
  readonly title: string;
  readonly description: string;
  readonly ogType: "article" | "website";
}

export type PublicSeoServices = Pick<InkadeServices, "share" | "publicSite">;

const SHARE_ROUTE_RE = /^\/share\/([^/]+)$/;
const SITE_ROOT_ROUTE_RE = /^\/site\/([^/]+)$/;
const SITE_DOC_ROUTE_RE = /^\/site\/([^/]+)\/([^/]+)$/;

function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildPlainDescription(rawText: string, fallback: string): string {
  const cleaned = rawText
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~>-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const base = cleaned || fallback.trim() || "Inkade Knowledge Hub";
  return base.length > 200 ? `${base.slice(0, 197).trimEnd()}...` : base;
}

/**
 * Resolves SSR title and Open Graph metadata for public share links and published Digital Garden
 * routes while never leaking private, revoked, expired, or disabled resources.
 */
export async function resolvePublicPageSeoMeta(
  reqPath: string,
  services: PublicSeoServices | undefined,
  logger: ServerLogger,
): Promise<PublicPageSeoMeta | null> {
  if (!services) return null;
  const normalizedPath = reqPath.length > 1 ? reqPath.replace(/\/+$/, "") : reqPath;

  const shareMatch = SHARE_ROUTE_RE.exec(normalizedPath);
  if (shareMatch?.[1]) {
    const token = safeDecodeUriComponent(shareMatch[1]).trim();
    if (!token) return null;
    try {
      const shared = await services.share.getPublicShare(token);
      const docTitle = shared.document.title.trim() || "Shared Document";
      return {
        title: `${docTitle} — Inkade`,
        description: buildPlainDescription(
          shared.document.excerpt || shared.document.contentMarkdown,
          docTitle,
        ),
        ogType: "article",
      };
    } catch (err) {
      if (
        !isInkadeError(err) ||
        (err.code !== INKADE_ERROR_CODES.byKey.NotFound &&
          err.code !== INKADE_ERROR_CODES.byKey.ValidationError)
      ) {
        logger.warn({ err, reqPath }, "Failed to resolve public share SSR metadata");
      }
      return null;
    }
  }

  const siteDocMatch = SITE_DOC_ROUTE_RE.exec(normalizedPath);
  if (siteDocMatch?.[1] && siteDocMatch[2] && siteDocMatch[2] !== "feed.xml") {
    const slug = safeDecodeUriComponent(siteDocMatch[1]).trim();
    const docSlug = safeDecodeUriComponent(siteDocMatch[2]).trim();
    if (!slug || !docSlug) return null;
    try {
      const { payload } = await services.publicSite.getPublicSiteDocumentCached(slug, docSlug);
      const docTitle = payload.document.title.trim() || "Document";
      const siteTitle = payload.site.title.trim() || "Inkade";
      return {
        title: `${docTitle} · ${siteTitle} — Inkade`,
        description: buildPlainDescription(
          payload.document.excerpt || payload.document.contentMarkdown,
          docTitle,
        ),
        ogType: "article",
      };
    } catch (err) {
      if (
        !isInkadeError(err) ||
        (err.code !== INKADE_ERROR_CODES.byKey.NotFound &&
          err.code !== INKADE_ERROR_CODES.byKey.ValidationError)
      ) {
        logger.warn({ err, reqPath }, "Failed to resolve public site document SSR metadata");
      }
      return null;
    }
  }

  const siteRootMatch = SITE_ROOT_ROUTE_RE.exec(normalizedPath);
  if (siteRootMatch?.[1]) {
    const slug = safeDecodeUriComponent(siteRootMatch[1]).trim();
    if (!slug) return null;
    try {
      const { payload } = await services.publicSite.getPublicSiteCached(slug);
      const siteTitle = payload.site.title.trim() || "Inkade";
      return {
        title: `${siteTitle} — Inkade`,
        description: buildPlainDescription(payload.site.subtitle || "", siteTitle),
        ogType: "website",
      };
    } catch (err) {
      if (
        !isInkadeError(err) ||
        (err.code !== INKADE_ERROR_CODES.byKey.NotFound &&
          err.code !== INKADE_ERROR_CODES.byKey.ValidationError)
      ) {
        logger.warn({ err, reqPath }, "Failed to resolve public site SSR metadata");
      }
      return null;
    }
  }

  return null;
}

/**
 * Injects `<base href>`, `<meta name="inkade-base-path">`, and optional escaped SSR SEO/OG tags
 * into SPA HTML without emitting any inline `<script>` tags (strict `script-src 'self'` CSP safe).
 */
export function injectSpaHeadHtml(
  html: string,
  prefix: string,
  seoMeta: PublicPageSeoMeta | null = null,
): string {
  const baseHref = prefix ? `${prefix}/` : "/";
  let cleaned = html
    .replace(/<base\b[^>]*>\s*/gi, "")
    .replace(/<meta\b[^>]*name=["']inkade-base-path["'][^>]*>\s*/gi, "");

  let seoTags = "";
  if (seoMeta) {
    cleaned = cleaned
      .replace(/<title\b[^>]*>[\s\S]*?<\/title>\s*/gi, "")
      .replace(/<meta\b[^>]*name=["']description["'][^>]*>\s*/gi, "")
      .replace(/<meta\b[^>]*property=["']og:(?:title|description|type)["'][^>]*>\s*/gi, "")
      .replace(/<meta\b[^>]*name=["']twitter:(?:card|title|description)["'][^>]*>\s*/gi, "");

    const title = escapeHtmlText(seoMeta.title);
    const description = escapeHtmlText(seoMeta.description);
    const ogType = escapeHtmlText(seoMeta.ogType);
    seoTags = [
      `<title>${title}</title>`,
      `<meta name="description" content="${description}" />`,
      `<meta property="og:title" content="${title}" />`,
      `<meta property="og:description" content="${description}" />`,
      `<meta property="og:type" content="${ogType}" />`,
      `<meta name="twitter:card" content="summary" />`,
      `<meta name="twitter:title" content="${title}" />`,
      `<meta name="twitter:description" content="${description}" />`,
    ].join("");
  }

  const injection = `<base href="${escapeHtmlText(baseHref)}" /><meta name="inkade-base-path" content="${escapeHtmlText(prefix)}" />${seoTags}`;
  const headMatch = /<head[^>]*>/i.exec(cleaned);
  if (!headMatch) {
    return `${injection}${cleaned}`;
  }
  const insertAt = headMatch.index + headMatch[0].length;
  return `${cleaned.slice(0, insertAt)}${injection}${cleaned.slice(insertAt)}`;
}
