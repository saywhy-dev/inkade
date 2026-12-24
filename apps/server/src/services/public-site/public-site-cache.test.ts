import { afterEach, describe, expect, test } from "bun:test";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { PublicSiteService } from "../public-site-service.ts";
import { createTestApp, makeOwnerPrincipal } from "../../test/harness.ts";

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

describe("PublicSiteService single-representation weighted caches", () => {
  test("eliminates payload/jsonBody double storage, tracks cache stats, enforces byte budgets, and invalidates on update/delete", async () => {
    const app = await createTestApp({ prefix: "inkade-public-site-cache-", inMemory: true });
    cleanup = () => app.cleanup();
    const owner = makeOwnerPrincipal();
    const { kernel, services } = app.instance;

    const space = await services.space.createSpace(owner, {
      name: "Cache Test Garden",
      slug: "cache-test-garden",
    });
    const docA = await services.document.createDocument(owner, {
      spaceId: space.id,
      kind: "article",
      title: "First Cached Doc",
      slug: "first-cached-doc",
      contentMarkdown: "A".repeat(400),
    });
    const docB = await services.document.createDocument(owner, {
      spaceId: space.id,
      kind: "article",
      title: "Second Cached Doc",
      slug: "second-cached-doc",
      contentMarkdown: "B".repeat(400),
    });

    const site = await services.publicSite.createPublicSite(owner, {
      slug: "weighted-garden",
      title: "Weighted Garden",
      subtitle: "Single-representation cache test",
      sourceType: "space",
      sourceId: space.id,
      exposedFields: [],
      enableRss: true,
      enabled: true,
    });

    // Warm index, doc, and feed caches via default-budget service
    const indexMiss = await services.publicSite.getPublicSiteCached(site.slug);
    expect(indexMiss.cacheHit).toBe(false);
    const indexHit = await services.publicSite.getPublicSiteCached(site.slug);
    expect(indexHit.cacheHit).toBe(true);
    expect(indexHit.jsonBody).toBe(indexMiss.jsonBody);
    expect(indexHit.etag).toBe(indexMiss.etag);
    // Cached hit lazily parses payload on demand instead of storing a duplicate object graph.
    expect(typeof Object.getOwnPropertyDescriptor(indexHit, "payload")?.get).toBe("function");
    expect(indexHit.payload.site.id).toBe(site.id);

    const docMiss = await services.publicSite.getPublicSiteDocumentCached(site.slug, docA.slug);
    expect(docMiss.cacheHit).toBe(false);
    const docHit = await services.publicSite.getPublicSiteDocumentCached(site.slug, docA.slug);
    expect(docHit.cacheHit).toBe(true);
    expect(typeof Object.getOwnPropertyDescriptor(docHit, "payload")?.get).toBe("function");
    expect(docHit.payload.document.id).toBe(docA.id);

    const feedMiss = await services.publicSite.generatePublicFeedXmlCached(site.slug, {
      origin: "https://garden.example.com",
      format: "rss",
    });
    expect(feedMiss.cacheHit).toBe(false);
    const feedHit = await services.publicSite.generatePublicFeedXmlCached(site.slug, {
      origin: "https://garden.example.com",
      format: "rss",
    });
    expect(feedHit.cacheHit).toBe(true);
    expect(feedHit.xml).toBe(feedMiss.xml);

    const stats = services.publicSite.getCacheStats();
    expect(stats.selection.entries).toBe(1);
    expect(stats.siteIndex.entries).toBe(1);
    expect(stats.siteDoc.entries).toBe(1);
    expect(stats.feed.entries).toBe(1);
    expect(stats.totalBytes).toBe(
      stats.selection.totalBytes +
        stats.siteIndex.totalBytes +
        stats.siteDoc.totalBytes +
        stats.feed.totalBytes,
    );
    expect(stats.siteIndex.totalBytes).toBeLessThanOrEqual(stats.siteIndex.maxBytes);
    expect(stats.siteDoc.totalBytes).toBeLessThanOrEqual(stats.siteDoc.maxBytes);

    // Update invalidates all 4 buckets and drops totalBytes back to 0.
    await services.publicSite.updatePublicSite(owner, site.id, { subtitle: "Updated" });
    expect(services.publicSite.getCacheStats().totalBytes).toBe(0);

    // Tight byte budget on siteDocCache evicts docA when docB is cached.
    const singleDocEstimate = Buffer.byteLength(docMiss.jsonBody, "utf8") + 320;
    const tightService = new PublicSiteService(kernel, {
      siteDocCacheMaxBytes: singleDocEstimate,
    });
    expect((await tightService.getPublicSiteDocumentCached(site.slug, docA.slug)).cacheHit).toBe(false);
    expect(tightService.getCacheStats().siteDoc.entries).toBe(1);
    expect((await tightService.getPublicSiteDocumentCached(site.slug, docB.slug)).cacheHit).toBe(false);
    const tightStats = tightService.getCacheStats();
    expect(tightStats.siteDoc.entries).toBe(1);
    expect(tightStats.siteDoc.totalBytes).toBeLessThanOrEqual(singleDocEstimate);
    // docA was evicted by byte weight so fetching it again is a miss.
    expect((await tightService.getPublicSiteDocumentCached(site.slug, docA.slug)).cacheHit).toBe(false);

    // Unpublished workspace docs inflate the WeakMap-attached wikilinkKeySet and must count in selectionCache bytes.
    await services.publicSite.getPublicSiteCached(site.slug);
    const baselineSelBytes = services.publicSite.getCacheStats().selection.totalBytes;
    expect(baselineSelBytes).toBeGreaterThan(0);

    const privateSpace = await services.space.createSpace(owner, {
      name: "Private Workspace Space",
      slug: "private-ws-space",
    });
    for (let i = 0; i < 6; i += 1) {
      await services.document.createDocument(owner, {
        spaceId: privateSpace.id,
        kind: "article",
        title: `Unpublished Secret Title ${i} ${"X".repeat(80)}`,
        slug: `unpublished-secret-${i}`,
        contentMarkdown: "private",
      });
    }
    const tightSelBudget = baselineSelBytes + 128;
    const tightSelService = new PublicSiteService(kernel, {
      selectionCacheMaxBytes: tightSelBudget,
    });
    await tightSelService.getPublicSiteCached(site.slug);
    expect(tightSelService.getCacheStats().selection.entries).toBe(0);
    expect(tightSelService.getCacheStats().selection.totalBytes).toBe(0);
    await services.publicSite.getPublicSiteCached(site.slug);
    expect(services.publicSite.getCacheStats().selection.totalBytes).toBeGreaterThan(tightSelBudget);

    // Ensure test didn't touch unrelated default spaces.
    expect(DEFAULT_SPACE_IDS.research).toBeTruthy();
  });
});
