import {
  InkadeError,
  isDocumentSavedView,
  publicSiteSlugSchema,
  slugifyTitle,
  type CreatePublicSiteInput,
  type PublicSite,
  type PublicSiteDocumentPayload,
  type PublicSiteId,
  type PublicSitePayload,
  type Space,
  type UpdatePublicSiteInput,
  type WorkspaceId,
} from "@inkade/core";
import { BoundedLruCache } from "../lib/bounded-cache.ts";
import type { Principal } from "../types.ts";
import {
  assertAdminPrincipal,
  assertPrincipalGovernanceAllowed,
  getAllWorkspaceSpaces,
} from "./scope-guard.ts";
import {
  exportPublicSiteZipOp,
  generatePublicFeedXmlCachedOp,
  getPublicSiteCachedOp,
  getPublicSiteDocumentCachedOp,
} from "./public-site/feeds.ts";
import {
  PUBLIC_SITE_CACHE_MAX_ENTRIES,
  sanitizeExposedFieldKeys,
  type CachedPublicFeedResponse,
  type CachedPublicJsonResponse,
  type CachedSiteValue,
  type PublicSiteCacheSet,
  type PublicSiteServiceRepos,
} from "./public-site/types.ts";

export type {
  CachedPublicFeedResponse,
  CachedPublicJsonResponse,
  PublicSiteServiceRepos,
};

export class PublicSiteService {
  private readonly caches: PublicSiteCacheSet = {
    selectionCache: new BoundedLruCache({ maxEntries: PUBLIC_SITE_CACHE_MAX_ENTRIES }),
    siteIndexCache: new BoundedLruCache({ maxEntries: PUBLIC_SITE_CACHE_MAX_ENTRIES }),
    siteDocCache: new BoundedLruCache({ maxEntries: PUBLIC_SITE_CACHE_MAX_ENTRIES }),
    feedCache: new BoundedLruCache({ maxEntries: PUBLIC_SITE_CACHE_MAX_ENTRIES }),
  };

  constructor(private readonly repos: PublicSiteServiceRepos) {}

  private invalidateSiteCaches(siteId: string): void {
    const isTargetSite = (_k: string, entry: CachedSiteValue<unknown>) => entry.siteId === siteId;
    this.caches.selectionCache.deleteWhere(isTargetSite);
    this.caches.siteIndexCache.deleteWhere(isTargetSite);
    this.caches.siteDocCache.deleteWhere(isTargetSite);
    this.caches.feedCache.deleteWhere(isTargetSite);
  }

  private normalizeSlugOrGenerate(rawSlug: string | undefined, fallbackTitle: string): string {
    const candidate = rawSlug?.trim() || slugifyTitle(fallbackTitle);
    const parsed = publicSiteSlugSchema.safeParse(candidate);
    if (!parsed.success) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        parsed.error.issues[0]?.message ?? `Invalid public site slug "${candidate}"`,
      );
    }
    return parsed.data;
  }

  private async validateSourceTarget(
    workspaceId: WorkspaceId,
    sourceType: PublicSite["sourceType"],
    sourceId: string,
    allSpaces: readonly Space[],
  ): Promise<void> {
    if (sourceType === "space") {
      const target = allSpaces.find((s) => s.id === sourceId && s.archivedAt === null);
      if (!target) {
        throw new InkadeError("NOT_FOUND", `Space "${sourceId}" not found`);
      }
      return;
    }
    const view = await this.repos.workspaceRepo.getSavedViewById(workspaceId, sourceId);
    if (!view) {
      throw new InkadeError("NOT_FOUND", `Saved view "${sourceId}" not found`);
    }
    if (!isDocumentSavedView(view)) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Saved view "${sourceId}" targets tasks and cannot be published as a document site`,
      );
    }
  }

  async listPublicSites(principal: Principal): Promise<readonly PublicSite[]> {
    const allSpaces = await getAllWorkspaceSpaces(this.repos.spaceRepo, principal.workspaceId);
    assertAdminPrincipal(principal, allSpaces);
    return this.repos.publicSiteRepo.listPublicSites(principal.workspaceId);
  }

  async createPublicSite(
    principal: Principal,
    input: CreatePublicSiteInput,
  ): Promise<PublicSite> {
    assertPrincipalGovernanceAllowed(principal, "public_site.create");
    const allSpaces = await getAllWorkspaceSpaces(this.repos.spaceRepo, principal.workspaceId);
    assertAdminPrincipal(principal, allSpaces);
    await this.validateSourceTarget(principal.workspaceId, input.sourceType, input.sourceId, allSpaces);

    const slug = this.normalizeSlugOrGenerate(input.slug, input.title);
    const exposedFields = sanitizeExposedFieldKeys(input.exposedFields ?? []);
    return this.repos.publicSiteRepo.createPublicSite(principal.workspaceId, {
      ...input,
      slug,
      exposedFields,
    });
  }

  async updatePublicSite(
    principal: Principal,
    siteId: PublicSiteId,
    input: UpdatePublicSiteInput,
  ): Promise<PublicSite> {
    assertPrincipalGovernanceAllowed(principal, "public_site.update");
    const allSpaces = await getAllWorkspaceSpaces(this.repos.spaceRepo, principal.workspaceId);
    assertAdminPrincipal(principal, allSpaces);

    const current = await this.repos.publicSiteRepo.getPublicSiteById(principal.workspaceId, siteId);
    if (!current) {
      throw new InkadeError("NOT_FOUND", `Public site "${siteId}" not found`);
    }

    const nextSourceType = input.sourceType ?? current.sourceType;
    const nextSourceId = input.sourceId ?? current.sourceId;
    if (input.sourceType !== undefined || input.sourceId !== undefined) {
      await this.validateSourceTarget(principal.workspaceId, nextSourceType, nextSourceId, allSpaces);
    }

    const nextSlug =
      input.slug !== undefined
        ? this.normalizeSlugOrGenerate(input.slug, input.title ?? current.title)
        : undefined;
    const nextExposedFields =
      input.exposedFields !== undefined ? sanitizeExposedFieldKeys(input.exposedFields) : undefined;

    const updated = await this.repos.publicSiteRepo.updatePublicSite(principal.workspaceId, siteId, {
      ...input,
      ...(nextSlug !== undefined ? { slug: nextSlug } : {}),
      ...(nextExposedFields !== undefined ? { exposedFields: nextExposedFields } : {}),
    });
    this.invalidateSiteCaches(siteId);
    return updated;
  }

  async deletePublicSite(principal: Principal, siteId: PublicSiteId): Promise<void> {
    assertPrincipalGovernanceAllowed(principal, "public_site.delete");
    const allSpaces = await getAllWorkspaceSpaces(this.repos.spaceRepo, principal.workspaceId);
    assertAdminPrincipal(principal, allSpaces);
    await this.repos.publicSiteRepo.deletePublicSite(principal.workspaceId, siteId);
    this.invalidateSiteCaches(siteId);
  }

  getPublicSiteCached(slug: string): Promise<CachedPublicJsonResponse<PublicSitePayload>> {
    return getPublicSiteCachedOp(this.repos, this.caches, slug);
  }

  async getPublicSite(slug: string): Promise<PublicSitePayload> {
    return (await this.getPublicSiteCached(slug)).payload;
  }

  getPublicSiteDocumentCached(
    slug: string,
    docSlug: string,
  ): Promise<CachedPublicJsonResponse<PublicSiteDocumentPayload>> {
    return getPublicSiteDocumentCachedOp(this.repos, this.caches, slug, docSlug);
  }

  async getPublicSiteDocument(slug: string, docSlug: string): Promise<PublicSiteDocumentPayload> {
    return (await this.getPublicSiteDocumentCached(slug, docSlug)).payload;
  }

  generatePublicFeedXmlCached(
    slug: string,
    options?: { readonly origin?: string | undefined; readonly format?: "rss" | "atom" | undefined },
  ): Promise<CachedPublicFeedResponse> {
    return generatePublicFeedXmlCachedOp(this.repos, this.caches, slug, options);
  }

  async generatePublicFeedXml(
    slug: string,
    options?: { readonly origin?: string | undefined; readonly format?: "rss" | "atom" | undefined },
  ): Promise<string> {
    return (await this.generatePublicFeedXmlCached(slug, options)).xml;
  }

  exportPublicSiteZip(
    principal: Principal,
    siteId: PublicSiteId,
    options?: { readonly origin?: string | undefined },
  ): Promise<{ readonly filename: string; readonly bytes: Uint8Array }> {
    return exportPublicSiteZipOp(this.repos, principal, siteId, options);
  }
}
