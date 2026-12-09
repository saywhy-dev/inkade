import { Feed } from "feed";
import {
  InkadeError,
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
import { degradeArtifactBlocksInMarkdown } from "../public-view-renderer.ts";
import { assertAdminPrincipal, getAllWorkspaceSpaces } from "../scope-guard.ts";
import {
  resolveGardenContextOp,
  resolvePublicDocDetailOp,
  selectGardenDocsCachedOp,
} from "./selection.ts";
import {
  buildStrongEtag,
  type CachedPublicFeedResponse,
  type CachedPublicJsonResponse,
  type PublicSiteCacheSet,
  type PublicSiteServiceRepos,
  type ResolvedGardenContext,
} from "./types.ts";

async function requireEnabledSiteBySlugOp(
  repos: PublicSiteServiceRepos,
  slug: string,
): Promise<PublicSite> {
  const site = await repos.publicSiteRepo.getPublicSiteBySlug(slug);
  if (!site || !site.enabled) {
    throw new InkadeError("NOT_FOUND", `Public garden "${slug}" not found`);
  }
  return site;
}

export async function getPublicSiteCachedOp(
  repos: PublicSiteServiceRepos,
  caches: PublicSiteCacheSet,
  slug: string,
): Promise<CachedPublicJsonResponse<PublicSitePayload>> {
  const site = await requireEnabledSiteBySlugOp(repos, slug);
  const selection = await selectGardenDocsCachedOp(repos, caches, site);
  const firstDoc = selection.matchingDocs[0];
  const docVersionKey = `${selection.docsWatermark}:first=${firstDoc?.id ?? "none"}:${firstDoc?.version ?? 0}`;
  const cacheKey = `site:${site.id}:${site.slug}:${site.updatedAt}:${docVersionKey}`;

  const cached = caches.siteIndexCache.get(cacheKey)?.value;
  if (cached) {
    return {
      payload: cached.payload,
      jsonBody: cached.jsonBody,
      etag: cached.etag,
      cacheHit: true,
    };
  }

  const ctx = await resolveGardenContextOp(repos, site, selection);
  const resolvedFirst = firstDoc ? await resolvePublicDocDetailOp(repos, ctx, firstDoc) : undefined;
  const payload: PublicSitePayload = {
    site: ctx.meta,
    spaces: ctx.spaces,
    schemaFields: ctx.schemaFields,
    documents: ctx.visibleSummaries,
    ...(resolvedFirst ? { activeDocument: resolvedFirst.detail } : {}),
  };
  const jsonBody = JSON.stringify(payload);
  const etag = buildStrongEtag(jsonBody);
  caches.siteIndexCache.set(cacheKey, { siteId: site.id, value: { payload, jsonBody, etag } });

  return {
    payload,
    jsonBody,
    etag,
    cacheHit: false,
  };
}

export async function getPublicSiteDocumentCachedOp(
  repos: PublicSiteServiceRepos,
  caches: PublicSiteCacheSet,
  slug: string,
  docSlug: string,
): Promise<CachedPublicJsonResponse<PublicSiteDocumentPayload>> {
  const site = await requireEnabledSiteBySlugOp(repos, slug);
  const selection = await selectGardenDocsCachedOp(repos, caches, site);
  const doc = selection.matchingDocs.find((d) => d.slug === docSlug || d.id === docSlug);
  if (!doc) {
    throw new InkadeError("NOT_FOUND", `Document "${docSlug}" not found in garden "${slug}"`);
  }

  const cacheKey = `doc:${site.id}:${site.slug}:${site.updatedAt}:${doc.id}:${doc.version}:${selection.docsWatermark}`;
  const cached = caches.siteDocCache.get(cacheKey)?.value;
  if (cached) {
    return {
      payload: cached.payload,
      jsonBody: cached.jsonBody,
      etag: cached.etag,
      cacheHit: true,
    };
  }

  const ctx = await resolveGardenContextOp(repos, site, selection);
  const { detail } = await resolvePublicDocDetailOp(repos, ctx, doc);
  const payload: PublicSiteDocumentPayload = {
    site: ctx.meta,
    spaces: ctx.spaces,
    schemaFields: ctx.schemaFields,
    documents: ctx.visibleSummaries,
    document: detail,
  };
  const jsonBody = JSON.stringify(payload);
  const etag = buildStrongEtag(jsonBody);
  caches.siteDocCache.set(cacheKey, { siteId: site.id, value: { payload, jsonBody, etag } });

  return {
    payload,
    jsonBody,
    etag,
    cacheHit: false,
  };
}

async function buildFeedXmlFromContextOp(
  repos: PublicSiteServiceRepos,
  ctx: ResolvedGardenContext,
  origin: string,
  format: "rss" | "atom" = "rss",
): Promise<string> {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const siteUrl = `${cleanOrigin}/site/${ctx.meta.slug}`;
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
      rss: `${cleanOrigin}/site/${ctx.meta.slug}/feed.xml`,
      atom: `${cleanOrigin}/site/${ctx.meta.slug}/feed.xml?format=atom`,
    },
  });

  for (const docSummary of ctx.visibleDocs.slice(0, 40)) {
    const doc = await repos.documentRepo.getDocumentById(ctx.site.workspaceId, docSummary.id);
    if (!doc) continue;
    const docUrl = `${siteUrl}/${encodeURIComponent(doc.slug)}`;
    const { bodyMarkdown } = parseMarkdownWithFrontmatter(doc.contentMarkdown);
    const rawMdSource =
      doc.kind === "outline"
        ? buildOutlineDocumentMarkdown("", await repos.outlineRepo.listOutlineNodes(doc.id))
        : bodyMarkdown;
    const mdSource = await degradeArtifactBlocksInMarkdown(
      repos.attachmentRepo,
      ctx.site.workspaceId,
      doc.id,
      rawMdSource,
    );
    const htmlContent = await renderGardenMarkdownToHtml(mdSource, {
      allDocs: ctx.visibleSummaries,
    });

    feed.addItem({
      title: resolveDocumentDisplayTitle(doc),
      id: docUrl,
      link: docUrl,
      date: new Date(doc.updatedAt),
      published: new Date(doc.createdAt),
      description: doc.excerpt,
      content: htmlContent,
      category: doc.tags.map((tag) => ({ name: tag })),
    });
  }

  return format === "atom" ? feed.atom1() : feed.rss2();
}

export async function generatePublicFeedXmlCachedOp(
  repos: PublicSiteServiceRepos,
  caches: PublicSiteCacheSet,
  slug: string,
  options?: { readonly origin?: string | undefined; readonly format?: "rss" | "atom" | undefined },
): Promise<CachedPublicFeedResponse> {
  const site = await requireEnabledSiteBySlugOp(repos, slug);
  if (!site.enableRss) {
    throw new InkadeError("NOT_FOUND", `RSS feed is disabled for "${slug}"`);
  }
  const origin = options?.origin ?? "https://garden.invalid";
  const format = options?.format ?? "rss";
  const selection = await selectGardenDocsCachedOp(repos, caches, site);
  const cacheKey = `feed:${site.id}:${site.slug}:${site.updatedAt}:${origin}:${format}:${selection.docsWatermark}`;
  const cached = caches.feedCache.get(cacheKey)?.value;
  if (cached) {
    return {
      xml: cached.xml,
      etag: cached.etag,
      cacheHit: true,
    };
  }

  const ctx = await resolveGardenContextOp(repos, site, selection);
  const xml = await buildFeedXmlFromContextOp(repos, ctx, origin, format);
  const etag = buildStrongEtag(xml);
  caches.feedCache.set(cacheKey, { siteId: site.id, value: { xml, etag } });
  return {
    xml,
    etag,
    cacheHit: false,
  };
}

export async function exportPublicSiteZipOp(
  repos: PublicSiteServiceRepos,
  principal: Principal,
  siteId: PublicSiteId,
  options?: { readonly origin?: string | undefined },
): Promise<{ readonly filename: string; readonly bytes: Uint8Array }> {
  const allSpaces = await getAllWorkspaceSpaces(repos.spaceRepo, principal.workspaceId);
  assertAdminPrincipal(principal, allSpaces);

  const site = await repos.publicSiteRepo.getPublicSiteById(principal.workspaceId, siteId);
  if (!site) {
    throw new InkadeError("NOT_FOUND", `Public site "${siteId}" not found`);
  }

  const ctx = await resolveGardenContextOp(repos, site);
  const docsWithDetails = await Promise.all(
    ctx.visibleDocs.map((doc) => resolvePublicDocDetailOp(repos, ctx, doc)),
  );
  const feedXml = site.enableRss
    ? await buildFeedXmlFromContextOp(
        repos,
        ctx,
        options?.origin ?? "https://garden.invalid",
        "rss",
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
