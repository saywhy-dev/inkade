import {
  InkadeError,
  isDocumentSavedView,
  PUBLIC_SITE_SOURCE_TYPES,
  publicSiteSlugSchema,
  slugifyTitle,
  type AttachmentId,
  type CreatePublicSiteInput,
  type PublicSite,
  type PublicSiteDocumentPayload,
  type PublicSiteId,
  type PublicSitePayload,
  type PublicSiteScopePreview,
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
import type { ResolvedBlobHandle } from "./blob/object-store.ts";
import { assertActivePublicAttachmentBinding } from "./public-attachment-binding.ts";
import {
  countPublicSiteAttachmentsOp,
  selectGardenDocsCachedOp,
  selectGardenDocsOp,
} from "./public-site/selection.ts";
import {
  exportPublicSiteZipOp,
  generatePublicFeedXmlCachedOp,
  getPublicSiteCachedOp,
  getPublicSiteDocumentCachedOp,
} from "./public-site/feeds.ts";
import {
  estimateCachedFeedBytes,
  estimateCachedJsonBytes,
  estimateGardenSelectionBytes,
  PUBLIC_SITE_CACHE_MAX_ENTRIES,
  PUBLIC_SITE_DOC_CACHE_MAX_BYTES,
  PUBLIC_SITE_FEED_CACHE_MAX_BYTES,
  PUBLIC_SITE_INDEX_CACHE_MAX_BYTES,
  PUBLIC_SITE_SELECTION_CACHE_MAX_BYTES,
  sanitizeExposedFieldKeys,
  type CachedPublicFeedResponse,
  type CachedPublicJsonResponse,
  type CachedSiteValue,
  type PublicSiteCacheSet,
  type PublicSiteCacheStats,
  type PublicSiteServiceKernel,
  type PublicSiteServiceOptions,
} from "./public-site/types.ts";

export type {
  CachedPublicFeedResponse,
  CachedPublicJsonResponse,
  PublicSiteCacheStats,
  PublicSiteScopePreview,
  PublicSiteServiceKernel,
  PublicSiteServiceOptions,
};

export class PublicSiteService {
  private readonly cacheMaxEntries: number;
  private readonly selectionCacheMaxBytes: number;
  private readonly siteIndexCacheMaxBytes: number;
  private readonly siteDocCacheMaxBytes: number;
  private readonly feedCacheMaxBytes: number;
  private readonly caches: PublicSiteCacheSet;

  constructor(
    private readonly kernel: PublicSiteServiceKernel,
    options?: PublicSiteServiceOptions,
  ) {
    this.cacheMaxEntries = Math.max(1, options?.cacheMaxEntries ?? PUBLIC_SITE_CACHE_MAX_ENTRIES);
    this.selectionCacheMaxBytes =
      options?.selectionCacheMaxBytes ?? PUBLIC_SITE_SELECTION_CACHE_MAX_BYTES;
    this.siteIndexCacheMaxBytes =
      options?.siteIndexCacheMaxBytes ?? PUBLIC_SITE_INDEX_CACHE_MAX_BYTES;
    this.siteDocCacheMaxBytes =
      options?.siteDocCacheMaxBytes ?? PUBLIC_SITE_DOC_CACHE_MAX_BYTES;
    this.feedCacheMaxBytes = options?.feedCacheMaxBytes ?? PUBLIC_SITE_FEED_CACHE_MAX_BYTES;

    this.caches = {
      selectionCache: new BoundedLruCache({
        maxEntries: this.cacheMaxEntries,
        maxTotalWeight: this.selectionCacheMaxBytes,
        measureWeight: estimateGardenSelectionBytes,
      }),
      siteIndexCache: new BoundedLruCache({
        maxEntries: this.cacheMaxEntries,
        maxTotalWeight: this.siteIndexCacheMaxBytes,
        measureWeight: estimateCachedJsonBytes,
      }),
      siteDocCache: new BoundedLruCache({
        maxEntries: this.cacheMaxEntries,
        maxTotalWeight: this.siteDocCacheMaxBytes,
        measureWeight: estimateCachedJsonBytes,
      }),
      feedCache: new BoundedLruCache({
        maxEntries: this.cacheMaxEntries,
        maxTotalWeight: this.feedCacheMaxBytes,
        measureWeight: estimateCachedFeedBytes,
      }),
    };
  }

  getCacheStats(): PublicSiteCacheStats {
    const selection = {
      entries: this.caches.selectionCache.size,
      totalBytes: this.caches.selectionCache.totalWeight,
      maxEntries: this.cacheMaxEntries,
      maxBytes: this.selectionCacheMaxBytes,
    };
    const siteIndex = {
      entries: this.caches.siteIndexCache.size,
      totalBytes: this.caches.siteIndexCache.totalWeight,
      maxEntries: this.cacheMaxEntries,
      maxBytes: this.siteIndexCacheMaxBytes,
    };
    const siteDoc = {
      entries: this.caches.siteDocCache.size,
      totalBytes: this.caches.siteDocCache.totalWeight,
      maxEntries: this.cacheMaxEntries,
      maxBytes: this.siteDocCacheMaxBytes,
    };
    const feed = {
      entries: this.caches.feedCache.size,
      totalBytes: this.caches.feedCache.totalWeight,
      maxEntries: this.cacheMaxEntries,
      maxBytes: this.feedCacheMaxBytes,
    };
    return {
      selection,
      siteIndex,
      siteDoc,
      feed,
      totalBytes:
        selection.totalBytes + siteIndex.totalBytes + siteDoc.totalBytes + feed.totalBytes,
    };
  }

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
    if (sourceType === PUBLIC_SITE_SOURCE_TYPES.byKey.Space) {
      const target = allSpaces.find((s) => s.id === sourceId && s.archivedAt === null);
      if (!target) {
        throw new InkadeError("NOT_FOUND", `Space "${sourceId}" not found`);
      }
      return;
    }
    const view = await this.kernel.object.getSavedViewById(workspaceId, sourceId);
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
    const allSpaces = await getAllWorkspaceSpaces(this.kernel, principal.workspaceId);
    assertAdminPrincipal(principal, allSpaces);
    return this.kernel.proseTree.listPublicSites(principal.workspaceId);
  }

  /**
   * Read-only publish scope preview listing matching documents, active attachment count, and an
   * explicit dynamic-rule warning stating that future matching documents will also be published.
   */
  async previewPublicSiteScope(
    principal: Principal,
    input: { readonly sourceType: PublicSite["sourceType"]; readonly sourceId: string },
  ): Promise<PublicSiteScopePreview> {
    const allSpaces = await getAllWorkspaceSpaces(this.kernel, principal.workspaceId);
    assertAdminPrincipal(principal, allSpaces);
    await this.validateSourceTarget(principal.workspaceId, input.sourceType, input.sourceId, allSpaces);

    const syntheticSite: PublicSite = {
      id: "site_preview" as PublicSiteId,
      workspaceId: principal.workspaceId,
      slug: "preview",
      title: "Preview",
      subtitle: "",
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      exposedFields: [],
      enableRss: false,
      enabled: true,
      createdAt: "",
      updatedAt: "",
    };
    const selection = await selectGardenDocsOp(this.kernel, syntheticSite);
    const attachmentCount = await countPublicSiteAttachmentsOp(
      this.kernel,
      principal.workspaceId,
      selection.matchingDocs,
    );
    return {
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      isDynamicRule: true,
      documentCount: selection.matchingDocs.length,
      attachmentCount,
      documents: selection.matchingDocs.map((doc) => ({
        id: doc.id,
        slug: doc.slug,
        title: doc.title,
        kind: doc.kind,
        spaceId: doc.spaceId,
        tags: [...doc.tags],
        updatedAt: doc.updatedAt,
      })),
      warnings: ["dynamic_source_auto_publishes_future_matches"],
    };
  }

  async createPublicSite(
    principal: Principal,
    input: CreatePublicSiteInput,
  ): Promise<PublicSite> {
    assertPrincipalGovernanceAllowed(principal, "public_site.create");
    const allSpaces = await getAllWorkspaceSpaces(this.kernel, principal.workspaceId);
    assertAdminPrincipal(principal, allSpaces);
    await this.validateSourceTarget(principal.workspaceId, input.sourceType, input.sourceId, allSpaces);

    const slug = this.normalizeSlugOrGenerate(input.slug, input.title);
    const exposedFields = sanitizeExposedFieldKeys(input.exposedFields ?? []);
    return this.kernel.proseTree.createPublicSite(principal.workspaceId, {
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
    const allSpaces = await getAllWorkspaceSpaces(this.kernel, principal.workspaceId);
    assertAdminPrincipal(principal, allSpaces);

    const current = await this.kernel.proseTree.getPublicSiteById(principal.workspaceId, siteId);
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

    const updated = await this.kernel.proseTree.updatePublicSite(principal.workspaceId, siteId, {
      ...input,
      ...(nextSlug !== undefined ? { slug: nextSlug } : {}),
      ...(nextExposedFields !== undefined ? { exposedFields: nextExposedFields } : {}),
    });
    this.invalidateSiteCaches(siteId);
    return updated;
  }

  async deletePublicSite(principal: Principal, siteId: PublicSiteId): Promise<void> {
    assertPrincipalGovernanceAllowed(principal, "public_site.delete");
    const allSpaces = await getAllWorkspaceSpaces(this.kernel, principal.workspaceId);
    assertAdminPrincipal(principal, allSpaces);
    await this.kernel.proseTree.deletePublicSite(principal.workspaceId, siteId);
    this.invalidateSiteCaches(siteId);
  }

  getPublicSiteCached(
    slug: string,
    options?: { readonly basePath?: string | null | undefined },
  ): Promise<CachedPublicJsonResponse<PublicSitePayload>> {
    return getPublicSiteCachedOp(this.kernel, this.caches, slug, options);
  }

  async getPublicSite(
    slug: string,
    options?: { readonly basePath?: string | null | undefined },
  ): Promise<PublicSitePayload> {
    return (await this.getPublicSiteCached(slug, options)).payload;
  }

  getPublicSiteDocumentCached(
    slug: string,
    docSlug: string,
    options?: { readonly basePath?: string | null | undefined },
  ): Promise<CachedPublicJsonResponse<PublicSiteDocumentPayload>> {
    return getPublicSiteDocumentCachedOp(this.kernel, this.caches, slug, docSlug, options);
  }

  async getPublicSiteDocument(
    slug: string,
    docSlug: string,
    options?: { readonly basePath?: string | null | undefined },
  ): Promise<PublicSiteDocumentPayload> {
    return (await this.getPublicSiteDocumentCached(slug, docSlug, options)).payload;
  }

  async resolvePublicSiteAttachment(
    slug: string,
    docSlug: string,
    attachmentId: AttachmentId,
    resolveBlob: (
      workspaceId: WorkspaceId,
      id: AttachmentId,
    ) => Promise<ResolvedBlobHandle>,
  ): Promise<ResolvedBlobHandle> {
    const site = await this.kernel.proseTree.getPublicSiteBySlug(slug);
    if (!site || !site.enabled) {
      throw new InkadeError("NOT_FOUND", `Public garden "${slug}" not found`);
    }
    const selection = await selectGardenDocsCachedOp(this.kernel, this.caches, site);
    const matchedSummary = selection.matchingDocs.find((d) => d.slug === docSlug || d.id === docSlug);
    if (!matchedSummary) {
      throw new InkadeError("NOT_FOUND", `Document "${docSlug}" not found in garden "${slug}"`);
    }
    const doc = await this.kernel.proseTree.getDocumentById(site.workspaceId, matchedSummary.id);
    if (!doc || doc.trashedAt !== null) {
      throw new InkadeError("NOT_FOUND", `Document "${docSlug}" not found in garden "${slug}"`);
    }
    await assertActivePublicAttachmentBinding(
      this.kernel,
      site.workspaceId,
      doc.id,
      attachmentId,
    );
    return resolveBlob(site.workspaceId, attachmentId);
  }

  generatePublicFeedXmlCached(
    slug: string,
    options?: {
      readonly origin?: string | undefined;
      readonly format?: "rss" | "atom" | undefined;
      readonly basePath?: string | null | undefined;
    },
  ): Promise<CachedPublicFeedResponse> {
    return generatePublicFeedXmlCachedOp(this.kernel, this.caches, slug, options);
  }

  async generatePublicFeedXml(
    slug: string,
    options?: {
      readonly origin?: string | undefined;
      readonly format?: "rss" | "atom" | undefined;
      readonly basePath?: string | null | undefined;
    },
  ): Promise<string> {
    return (await this.generatePublicFeedXmlCached(slug, options)).xml;
  }

  exportPublicSiteZip(
    principal: Principal,
    siteId: PublicSiteId,
    options?: { readonly origin?: string | undefined; readonly basePath?: string | null | undefined },
  ): Promise<{ readonly filename: string; readonly bytes: Uint8Array }> {
    return exportPublicSiteZipOp(this.kernel, principal, siteId, options);
  }
}
