import { Feed } from "feed";
import {
  DOCUMENT_KINDS,
  InkadeError,
  isSystemInternalDocument,
  parseMarkdownWithFrontmatter,
  resolveDocumentDisplayTitle,
  type PublicSite,
  type PublicSiteDocumentPayload,
  type PublicSiteId,
  type PublicSitePayload,
} from "@inkade/core";
import { buildStaticGardenZip, renderGardenMarkdownToHtml } from "../../lib/garden-export/index.ts";
import { buildOutlineDocumentMarkdown } from "../../lib/outline-markdown.ts";
import type { Principal } from "../../types.ts";
import {
  degradeArtifactBlocksInMarkdown,
  sanitizePublicWikilinksInText,
} from "../public-view-renderer.ts";
import { assertAdminPrincipal, getAllWorkspaceSpaces } from "../scope-guard.ts";
import {
  resolveGardenContextOp,
  resolvePublicDocDetailOp,
  selectGardenDocsCachedOp,
} from "./selection.ts";
import {
  buildStrongEtag,
  resolvePublicBasePath,
  type CachedPublicFeedResponse,
  type CachedPublicJsonResponse,
  type PublicSiteCacheSet,
  type PublicSiteServiceKernel,
  type ResolvedGardenContext,
} from "./types.ts";

interface PublicSiteRenderOptions {
  readonly basePath?: string | null | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasPublicSiteEnvelope(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    isRecord(value.site) &&
    typeof value.site.id === "string" &&
    Array.isArray(value.spaces) &&
    Array.isArray(value.schemaFields) &&
    Array.isArray(value.documents)
  );
}

function isPublicSitePayload(value: unknown): value is PublicSitePayload {
  return hasPublicSiteEnvelope(value);
}

function isPublicSiteDocumentPayload(value: unknown): value is PublicSiteDocumentPayload {
  return (
    hasPublicSiteEnvelope(value) &&
    isRecord(value.document) &&
    typeof value.document.id === "string"
  );
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let nextIndex = 0;
  const worker = async (): Promise<void> => {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(items[index] as T, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

function parseCachedPublicSitePayload(jsonBody: string): PublicSitePayload {
  const parsed: unknown = JSON.parse(jsonBody);
  if (!isPublicSitePayload(parsed)) {
    throw new InkadeError("INTERNAL_ERROR", "Corrupt cached public site payload");
  }
  return parsed;
}

function parseCachedPublicSiteDocumentPayload(jsonBody: string): PublicSiteDocumentPayload {
  const parsed: unknown = JSON.parse(jsonBody);
  if (!isPublicSiteDocumentPayload(parsed)) {
    throw new InkadeError("INTERNAL_ERROR", "Corrupt cached public site document payload");
  }
  return parsed;
}

/**
 * Wraps a cached serialized JSON body with a lazy `payload` getter so HTTP cache hits stream
 * `jsonBody` directly without holding a duplicate object graph or running `JSON.parse`.
 */
function createCachedJsonResponse<T>(
  jsonBody: string,
  etag: string,
  cacheHit: boolean,
  decodePayload: (rawJson: string) => T,
  precomputedPayload?: T,
): CachedPublicJsonResponse<T> {
  let parsed = precomputedPayload;
  return {
    jsonBody,
    etag,
    cacheHit,
    get payload(): T {
      if (parsed === undefined) {
        parsed = decodePayload(jsonBody);
      }
      return parsed;
    },
  };
}

async function requireEnabledSiteBySlugOp(
  kernel: PublicSiteServiceKernel,
  slug: string,
): Promise<PublicSite> {
  const site = await kernel.proseTree.getPublicSiteBySlug(slug);
  if (!site || !site.enabled) {
    throw new InkadeError("NOT_FOUND", `Public garden "${slug}" not found`);
  }
  return site;
}

export async function getPublicSiteCachedOp(
  kernel: PublicSiteServiceKernel,
  caches: PublicSiteCacheSet,
  slug: string,
  options?: PublicSiteRenderOptions,
): Promise<CachedPublicJsonResponse<PublicSitePayload>> {
  const site = await requireEnabledSiteBySlugOp(kernel, slug);
  const basePath = resolvePublicBasePath(options?.basePath);
  const selection = await selectGardenDocsCachedOp(kernel, caches, site);
  const firstDoc = selection.matchingDocs[0];
  const docVersionKey = `${selection.docsWatermark}:first=${firstDoc?.id ?? "none"}:${firstDoc?.version ?? 0}`;
  const cacheKey = `site:${site.id}:${site.slug}:${site.updatedAt}:${basePath}:${docVersionKey}`;

  const cached = caches.siteIndexCache.get(cacheKey)?.value;
  if (cached) {
    return createCachedJsonResponse(
      cached.jsonBody,
      cached.etag,
      true,
      parseCachedPublicSitePayload,
    );
  }

  const ctx = await resolveGardenContextOp(kernel, site, selection);
  const resolvedFirst = firstDoc
    ? await resolvePublicDocDetailOp(kernel, ctx, firstDoc, { basePath })
    : undefined;
  const payload: PublicSitePayload = {
    site: ctx.meta,
    spaces: ctx.spaces,
    schemaFields: ctx.schemaFields,
    documents: ctx.visibleSummaries,
    ...(resolvedFirst ? { activeDocument: resolvedFirst.detail } : {}),
  };
  const jsonBody = JSON.stringify(payload);
  const etag = buildStrongEtag(jsonBody);
  caches.siteIndexCache.set(cacheKey, { siteId: site.id, value: { jsonBody, etag } });

  return createCachedJsonResponse(jsonBody, etag, false, parseCachedPublicSitePayload, payload);
}

export async function getPublicSiteDocumentCachedOp(
  kernel: PublicSiteServiceKernel,
  caches: PublicSiteCacheSet,
  slug: string,
  docSlug: string,
  options?: PublicSiteRenderOptions,
): Promise<CachedPublicJsonResponse<PublicSiteDocumentPayload>> {
  const site = await requireEnabledSiteBySlugOp(kernel, slug);
  const basePath = resolvePublicBasePath(options?.basePath);
  const selection = await selectGardenDocsCachedOp(kernel, caches, site);
  const doc = selection.matchingDocs.find((d) => d.slug === docSlug || d.id === docSlug);
  if (!doc) {
    throw new InkadeError("NOT_FOUND", `Document "${docSlug}" not found in garden "${slug}"`);
  }

  const cacheKey = `doc:${site.id}:${site.slug}:${site.updatedAt}:${doc.id}:${doc.version}:${basePath}:${selection.docsWatermark}`;
  const cached = caches.siteDocCache.get(cacheKey)?.value;
  if (cached) {
    return createCachedJsonResponse(
      cached.jsonBody,
      cached.etag,
      true,
      parseCachedPublicSiteDocumentPayload,
    );
  }

  const ctx = await resolveGardenContextOp(kernel, site, selection);
  const { detail } = await resolvePublicDocDetailOp(kernel, ctx, doc, { basePath });
  const payload: PublicSiteDocumentPayload = {
    site: ctx.meta,
    spaces: ctx.spaces,
    schemaFields: ctx.schemaFields,
    documents: ctx.visibleSummaries,
    document: detail,
  };
  const jsonBody = JSON.stringify(payload);
  const etag = buildStrongEtag(jsonBody);
  caches.siteDocCache.set(cacheKey, { siteId: site.id, value: { jsonBody, etag } });

  return createCachedJsonResponse(
    jsonBody,
    etag,
    false,
    parseCachedPublicSiteDocumentPayload,
    payload,
  );
}

async function buildFeedXmlFromContextOp(
  kernel: PublicSiteServiceKernel,
  ctx: ResolvedGardenContext,
  origin: string,
  format: "rss" | "atom" = "rss",
  basePath = "",
): Promise<string> {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const cleanBasePath = resolvePublicBasePath(basePath);
  const siteUrl = `${cleanOrigin}${cleanBasePath}/site/${ctx.meta.slug}`;
  const latestUpdated = ctx.visibleDocs[0]?.updatedAt ?? ctx.meta.updatedAt;

  const feed = new Feed({
    id: siteUrl,
    title: ctx.meta.title,
    description: ctx.meta.subtitle || ctx.meta.title,
    link: siteUrl,
    updated: new Date(latestUpdated),
    generator: "Inkade Digital Garden",
    copyright: "",
    feedLinks: {
      rss: `${cleanOrigin}${cleanBasePath}/site/${ctx.meta.slug}/feed.xml`,
      atom: `${cleanOrigin}${cleanBasePath}/site/${ctx.meta.slug}/feed.xml?format=atom`,
    },
  });

  const summaryById = new Map(ctx.visibleSummaries.map((item) => [item.id, item]));
  for (const docSummary of ctx.visibleDocs.slice(0, 40)) {
    const doc = await kernel.proseTree.getDocumentById(ctx.site.workspaceId, docSummary.id);
    if (!doc || doc.trashedAt !== null || isSystemInternalDocument(doc)) continue;
    const safeSummary = summaryById.get(doc.id);
    const docUrl = `${siteUrl}/${encodeURIComponent(doc.slug)}`;
    const { bodyMarkdown } = parseMarkdownWithFrontmatter(doc.contentMarkdown);
    const rawMdSource =
      doc.kind === DOCUMENT_KINDS.byKey.Outline
        ? buildOutlineDocumentMarkdown(
            "",
            (await kernel.proseTree.listOutlineNodes(doc.id)).filter((node) => node.deletedAt === null),
          )
        : bodyMarkdown;
    const degradedSource = await degradeArtifactBlocksInMarkdown(
      kernel.blob,
      ctx.site.workspaceId,
      doc.id,
      rawMdSource,
    );
    const mdSource = sanitizePublicWikilinksInText(degradedSource, ctx.wikilinkKeySet, {
      preservePublicWikilink: true,
    });
    const htmlContent = await renderGardenMarkdownToHtml(mdSource, {
      allDocs: ctx.visibleSummaries,
    });

    feed.addItem({
      title: safeSummary ? safeSummary.title : resolveDocumentDisplayTitle(doc),
      id: docUrl,
      link: docUrl,
      date: new Date(doc.updatedAt),
      published: new Date(doc.createdAt),
      description: safeSummary ? safeSummary.excerpt : "",
      content: htmlContent,
      category: doc.tags.map((tag) => ({ name: tag })),
    });
  }

  return format === "atom" ? feed.atom1() : feed.rss2();
}

export async function generatePublicFeedXmlCachedOp(
  kernel: PublicSiteServiceKernel,
  caches: PublicSiteCacheSet,
  slug: string,
  options?: {
    readonly origin?: string | undefined;
    readonly format?: "rss" | "atom" | undefined;
    readonly basePath?: string | null | undefined;
  },
): Promise<CachedPublicFeedResponse> {
  const site = await requireEnabledSiteBySlugOp(kernel, slug);
  if (!site.enableRss) {
    throw new InkadeError("NOT_FOUND", `RSS feed is disabled for "${slug}"`);
  }
  const origin = options?.origin ?? "https://garden.invalid";
  const format = options?.format ?? "rss";
  const basePath = resolvePublicBasePath(options?.basePath);
  const selection = await selectGardenDocsCachedOp(kernel, caches, site);
  const cacheKey = `feed:${site.id}:${site.slug}:${site.updatedAt}:${origin}:${basePath}:${format}:${selection.docsWatermark}`;
  const cached = caches.feedCache.get(cacheKey)?.value;
  if (cached) {
    return {
      xml: cached.xml,
      etag: cached.etag,
      cacheHit: true,
    };
  }

  const ctx = await resolveGardenContextOp(kernel, site, selection);
  const xml = await buildFeedXmlFromContextOp(kernel, ctx, origin, format, basePath);
  const etag = buildStrongEtag(xml);
  caches.feedCache.set(cacheKey, { siteId: site.id, value: { xml, etag } });
  return {
    xml,
    etag,
    cacheHit: false,
  };
}

export async function exportPublicSiteZipOp(
  kernel: PublicSiteServiceKernel,
  principal: Principal,
  siteId: PublicSiteId,
  options?: { readonly origin?: string | undefined; readonly basePath?: string | null | undefined },
): Promise<{ readonly filename: string; readonly bytes: Uint8Array }> {
  const allSpaces = await getAllWorkspaceSpaces(kernel, principal.workspaceId);
  assertAdminPrincipal(principal, allSpaces);
  const basePath = resolvePublicBasePath(options?.basePath);

  const site = await kernel.proseTree.getPublicSiteById(principal.workspaceId, siteId);
  if (!site) {
    throw new InkadeError("NOT_FOUND", `Public site "${siteId}" not found`);
  }

  const ctx = await resolveGardenContextOp(kernel, site);
  const docsWithDetails = await mapWithConcurrency(ctx.visibleDocs, 2, (doc) =>
    resolvePublicDocDetailOp(kernel, ctx, doc, { basePath }),
  );
  const feedXml = site.enableRss
    ? await buildFeedXmlFromContextOp(
        kernel,
        ctx,
        options?.origin ?? "https://garden.invalid",
        "rss",
        basePath,
      )
    : undefined;

  return buildStaticGardenZip({
    site: ctx.meta,
    spaces: ctx.spaces,
    schemaFields: ctx.schemaFields,
    docs: docsWithDetails,
    feedXml,
  });
}
