import { describe, expect, test } from "bun:test";
import {
  computeBoundCursorScopeHash,
  computeSearchFtsFingerprint,
  encodeBoundCursor,
  type TokenScope,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../test/harness.ts";

registerAutoCleanup();

describe("Search routes entityType & projectId forwarding (M-P1-12)", () => {
  test("GET /api/v1/search?entityType=task returns only tasks (never documents) and honors projectId", async () => {
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-search-route-filters-",
    });
    const owner = makeOwnerPrincipal();

    const projA = await instance.services.project.createProject(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "Project Alpha",
    });
    const projB = await instance.services.project.createProject(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "Project Beta",
    });

    await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Nebula Search Canary Doc",
      contentMarkdown: "nebula specification document",
    });
    const taskA = await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      projectId: projA.id,
      title: "Nebula Task Alpha",
    });
    await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      projectId: projB.id,
      title: "Nebula Task Beta",
    });

    const taskOnlyRes = await instance.app.request(
      "/api/v1/search?q=nebula&entityType=task",
    );
    expect(taskOnlyRes.status).toBe(200);
    const taskOnlyBody = (await taskOnlyRes.json()) as {
      hits: Array<{ entityType: string; entityId: string; title: string }>;
    };
    expect(taskOnlyBody.hits.length).toBeGreaterThanOrEqual(2);
    expect(taskOnlyBody.hits.every((h) => h.entityType === "task")).toBe(true);

    const scopedProjRes = await instance.app.request(
      `/api/v1/search?q=nebula&entityType=task&projectId=${encodeURIComponent(projA.id)}`,
    );
    expect(scopedProjRes.status).toBe(200);
    const scopedProjBody = (await scopedProjRes.json()) as {
      hits: Array<{ entityType: string; entityId: string }>;
    };
    expect(scopedProjBody.hits.map((h) => h.entityId)).toEqual([taskA.id]);

    await instance.services.semanticSearch.reindexWorkspace(owner);

    const semanticRes = await instance.app.request("/api/v1/search/semantic", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        q: "nebula",
        entityType: "task",
        projectId: projA.id,
        mode: "keyword",
      }),
    });
    expect(semanticRes.status).toBe(200);
    const semanticBody = (await semanticRes.json()) as {
      hits: Array<{ entityType: string; entityId: string }>;
    };
    expect(semanticBody.hits.length).toBeGreaterThanOrEqual(1);
    expect(semanticBody.hits.every((h) => h.entityType === "task")).toBe(true);
    expect(semanticBody.hits.some((h) => h.entityId === taskA.id)).toBe(true);
  });
});

describe("Search routes allowedTrustTiers query forwarding & scope intersection", () => {
  const OWNER_SCOPE: TokenScope = {
    permission: "read",
    spaceIds: "*",
    includeDescendants: true,
    denyHardDelete: true,
  };

  test("GET /api/v1/search filters by allowedTrustTiers (single, CSV, repeated), validates invalid values, and mirrors SDK", async () => {
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-search-trust-tier-",
    });
    const client = createInkadeClient({
      baseUrl: "http://inkade.test",
      fetch: (input: string | URL | Request, init?: RequestInit) =>
        instance.fetch(input instanceof Request ? input : new Request(input, init)),
    });

    const ownerDoc = await client.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "TrustBeacon Owner Article",
      contentMarkdown: "trustbeacon owner authored document",
    });
    const clipDoc = await client.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "clip",
      title: "TrustBeacon External Clip",
      sourceUrl: "https://external.example.com/trustbeacon",
      sourceMeta: { domain: "external.example.com" },
      contentMarkdown: "trustbeacon external clipped content",
    });
    expect(ownerDoc.trustTier).toBe("owner_authored");
    expect(clipDoc.trustTier).toBe("external_clip");

    const ownerOnlyRes = await instance.app.request(
      "/api/v1/search?q=trustbeacon&allowedTrustTiers=owner_authored",
    );
    expect(ownerOnlyRes.status).toBe(200);
    const ownerOnlyBody = (await ownerOnlyRes.json()) as { hits: Array<{ entityId: string }> };
    expect(ownerOnlyBody.hits.map((hit) => hit.entityId)).toEqual([ownerDoc.id]);

    const clipOnlyRes = await instance.app.request(
      "/api/v1/search?q=trustbeacon&allowedTrustTiers=external_clip",
    );
    expect(clipOnlyRes.status).toBe(200);
    const clipOnlyBody = (await clipOnlyRes.json()) as { hits: Array<{ entityId: string }> };
    expect(clipOnlyBody.hits.map((hit) => hit.entityId)).toEqual([clipDoc.id]);

    const csvRes = await instance.app.request(
      "/api/v1/search?q=trustbeacon&allowedTrustTiers=owner_authored,external_clip",
    );
    expect(csvRes.status).toBe(200);
    const csvIds = ((await csvRes.json()) as { hits: Array<{ entityId: string }> }).hits.map(
      (hit) => hit.entityId,
    );
    expect(csvIds).toContain(ownerDoc.id);
    expect(csvIds).toContain(clipDoc.id);

    const repeatedRes = await instance.app.request(
      "/api/v1/search?q=trustbeacon&allowedTrustTiers=owner_authored&allowedTrustTiers=external_clip",
    );
    expect(repeatedRes.status).toBe(200);
    const repeatedIds = (
      (await repeatedRes.json()) as { hits: Array<{ entityId: string }> }
    ).hits.map((hit) => hit.entityId);
    expect(repeatedIds).toContain(ownerDoc.id);
    expect(repeatedIds).toContain(clipDoc.id);

    for (const badPath of [
      "/api/v1/search?q=trustbeacon&allowedTrustTiers=bogus_tier",
      "/api/v1/search?q=trustbeacon&allowedTrustTiers=",
      "/api/v1/search?q=trustbeacon&allowedTrustTiers=%20",
    ]) {
      const badRes = await instance.app.request(badPath);
      expect(badRes.status).toBe(400);
      const badBody = (await badRes.json()) as { error?: { code?: string } };
      expect(badBody.error?.code).toBe("VALIDATION_ERROR");
    }

    const sdkOwnerHits = await client.search.query({
      q: "trustbeacon",
      allowedTrustTiers: ["owner_authored"],
    });
    expect(sdkOwnerHits.hits.map((hit) => hit.entityId)).toEqual([ownerDoc.id]);

    const sdkEmptyHits = await client.search.query({
      q: "trustbeacon",
      allowedTrustTiers: [],
    });
    expect(sdkEmptyHits).toEqual({
      hits: [],
      nextCursor: null,
      hasMore: false,
      trustTier: "owner_authored",
    });
  });

  test("GET /api/v1/search intersects allowedTrustTiers with token principal scope without privilege escalation", async () => {
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-search-trust-scope-",
    });
    const makeClient = (token?: string) =>
      createInkadeClient({
        baseUrl: "http://inkade.test",
        ...(token ? { token } : {}),
        fetch: (input: string | URL | Request, init?: RequestInit) =>
          instance.fetch(input instanceof Request ? input : new Request(input, init)),
      });
    const ownerClient = makeClient();

    const ownerDoc = await ownerClient.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "ScopedTrustBeacon Owner Doc",
      contentMarkdown: "scopedtrustbeacon owner content",
    });
    const clipDoc = await ownerClient.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "clip",
      title: "ScopedTrustBeacon Clip Doc",
      sourceUrl: "https://external.example.com/scopedtrustbeacon",
      sourceMeta: { domain: "external.example.com" },
      contentMarkdown: "scopedtrustbeacon clip content",
    });

    const created = await ownerClient.tokens.create({
      name: "search-owner-tier-only",
      scope: { ...OWNER_SCOPE, allowedTrustTiers: ["owner_authored"] },
    });

    const escalateRes = await instance.app.request(
      "/api/v1/search?q=scopedtrustbeacon&allowedTrustTiers=external_clip",
      { headers: { authorization: `Bearer ${created.rawToken}` } },
    );
    expect(escalateRes.status).toBe(200);
    const escalateBody = (await escalateRes.json()) as { hits: Array<{ entityId: string }> };
    expect(escalateBody.hits).toEqual([]);

    const mixedRes = await instance.app.request(
      "/api/v1/search?q=scopedtrustbeacon&allowedTrustTiers=owner_authored,external_clip",
      { headers: { authorization: `Bearer ${created.rawToken}` } },
    );
    expect(mixedRes.status).toBe(200);
    const mixedIds = ((await mixedRes.json()) as { hits: Array<{ entityId: string }> }).hits.map(
      (hit) => hit.entityId,
    );
    expect(mixedIds).toEqual([ownerDoc.id]);
    expect(mixedIds).not.toContain(clipDoc.id);

    const restrictedClient = makeClient(created.rawToken);
    expect(
      (
        await restrictedClient.search.query({
          q: "scopedtrustbeacon",
          allowedTrustTiers: ["external_clip"],
        })
      ).hits,
    ).toEqual([]);
    const sdkMixedHits = await restrictedClient.search.query({
      q: "scopedtrustbeacon",
      allowedTrustTiers: ["owner_authored", "external_clip"],
    });
    expect(sdkMixedHits.hits.map((hit) => hit.entityId)).toEqual([ownerDoc.id]);
  });

  test("rejects malformed search cursor key with 400 and rejects tampered cursors on empty-intersection search & documents", async () => {
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-search-cursor-empty-",
    });
    const owner = makeOwnerPrincipal();
    await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "CursorGuard Doc",
      contentMarkdown: "cursorguardneedle body",
    });

    const scopeHash = computeBoundCursorScopeHash({ workspaceId: owner.workspaceId });
    const fp = computeSearchFtsFingerprint({ query: "cursorguardneedle", scopeHash });
    const badKeyCursor = encodeBoundCursor({
      domain: "search_fts",
      fingerprint: fp,
      sort: [{ field: "rank", dir: "asc" }, { field: "entity_key", dir: "asc" }],
      key: ["bad", "doc:1"],
    });
    const badKeyRes = await instance.app.request(
      `/api/v1/search?q=cursorguardneedle&cursor=${encodeURIComponent(badKeyCursor)}`,
    );
    expect(badKeyRes.status).toBe(400);
    expect(((await badKeyRes.json()) as { error?: { code?: string } }).error?.code).toBe(
      "VALIDATION_ERROR",
    );

    const emptyTrustToken = await instance.services.token.createToken(owner, {
      name: "empty-trust-cursor-check",
      scope: { ...OWNER_SCOPE, allowedTrustTiers: [] },
    });
    const emptySearchRes = await instance.app.request(
      "/api/v1/search?q=cursorguardneedle&cursor=tampered_cursor",
      { headers: { authorization: `Bearer ${emptyTrustToken.rawToken}` } },
    );
    expect(emptySearchRes.status).toBe(400);
    expect(((await emptySearchRes.json()) as { error?: { code?: string } }).error?.code).toBe(
      "VALIDATION_ERROR",
    );

    const emptyDocsRes = await instance.app.request(
      "/api/v1/documents?cursor=tampered_cursor",
      { headers: { authorization: `Bearer ${emptyTrustToken.rawToken}` } },
    );
    expect(emptyDocsRes.status).toBe(400);
    expect(((await emptyDocsRes.json()) as { error?: { code?: string } }).error?.code).toBe(
      "VALIDATION_ERROR",
    );
  });

  test("GET /api/v1/outline-nodes/search and GET /api/v1/documents/:id/revisions paginate with bound cursors", async () => {
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-rest-cursor-wire-",
    });
    const owner = makeOwnerPrincipal();
    const outline = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Rest Outline Search Doc",
      contentMarkdown: "",
    });
    for (let i = 0; i < 3; i += 1) {
      await instance.kernel.proseTree.createOutlineNode(owner.workspaceId, {
        documentId: outline.id,
        contentMarkdown: `restoutlineneedle item ${i}`,
      });
    }
    const outlinePage1Res = await instance.app.request(
      "/api/v1/outline-nodes/search?q=restoutlineneedle&limit=2",
    );
    expect(outlinePage1Res.status).toBe(200);
    const outlinePage1 = (await outlinePage1Res.json()) as {
      matches: Array<{ node: { id: string } }>;
      hasMore?: boolean;
      nextCursor?: string | null;
    };
    expect(outlinePage1.matches).toHaveLength(2);
    expect(outlinePage1.hasMore).toBe(true);
    expect(typeof outlinePage1.nextCursor).toBe("string");

    const outlinePage2Res = await instance.app.request(
      `/api/v1/outline-nodes/search?q=restoutlineneedle&limit=2&cursor=${encodeURIComponent(outlinePage1.nextCursor ?? "")}`,
    );
    expect(outlinePage2Res.status).toBe(200);
    const outlinePage2 = (await outlinePage2Res.json()) as {
      matches: Array<{ node: { id: string } }>;
      hasMore?: boolean;
      nextCursor?: string | null;
    };
    expect(outlinePage2.matches).toHaveLength(1);
    expect(outlinePage2.hasMore).toBe(false);
    expect(outlinePage2.nextCursor).toBeNull();

    const outlineBadCursorRes = await instance.app.request(
      `/api/v1/outline-nodes/search?q=otherquery&limit=2&cursor=${encodeURIComponent(outlinePage1.nextCursor ?? "")}`,
    );
    expect(outlineBadCursorRes.status).toBe(400);

    const revDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Rest Revision Cursor Doc",
      contentMarkdown: "v1",
    });
    for (let v = 2; v <= 4; v += 1) {
      await instance.kernel.proseTree.createRevision({
        documentId: revDoc.id,
        version: v,
        contentMarkdown: `body v${v}`,
        actorType: "human",
      });
    }
    const restRevPage1Res = await instance.app.request(
      `/api/v1/documents/${revDoc.id}/revisions?limit=2`,
    );
    expect(restRevPage1Res.status).toBe(200);
    const restRevPage1 = (await restRevPage1Res.json()) as {
      revisions: Array<{ version: number }>;
      total?: number;
      hasMore?: boolean;
      nextCursor?: string | null;
    };
    expect(restRevPage1.revisions.map((r) => r.version)).toEqual([4, 3]);
    expect(restRevPage1.total).toBe(4);
    expect(restRevPage1.hasMore).toBe(true);
    expect(typeof restRevPage1.nextCursor).toBe("string");

    const restRevPage2Res = await instance.app.request(
      `/api/v1/documents/${revDoc.id}/revisions?limit=2&cursor=${encodeURIComponent(restRevPage1.nextCursor ?? "")}`,
    );
    expect(restRevPage2Res.status).toBe(200);
    const restRevPage2 = (await restRevPage2Res.json()) as {
      revisions: Array<{ version: number }>;
      total?: number;
      hasMore?: boolean;
      nextCursor?: string | null;
    };
    expect(restRevPage2.revisions.map((r) => r.version)).toEqual([2, 1]);
    expect(restRevPage2.total).toBe(4);
    expect(restRevPage2.hasMore).toBe(false);
    expect(restRevPage2.nextCursor).toBeNull();

    const restRevMixedRes = await instance.app.request(
      `/api/v1/documents/${revDoc.id}/revisions?limit=2&offset=1&cursor=${encodeURIComponent(restRevPage1.nextCursor ?? "")}`,
    );
    expect(restRevMixedRes.status).toBe(400);
  });

  test("GET /api/v1/search ranks exact title match strictly before prefix, substring, and body FTS hits", async () => {
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-search-exact-title-",
    });
    const owner = makeOwnerPrincipal();

    const bodyDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Weekly Log",
      contentMarkdown: "quartzrank quartzrank quartzrank quartzrank quartzrank",
    });
    const subDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Project QuartzRank Guide",
      contentMarkdown: "quartzrank quartzrank",
    });
    const prefixDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "QuartzRank Overview",
      contentMarkdown: "quartzrank overview",
    });
    const exactDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "QuartzRank",
      contentMarkdown: "minimal body",
    });

    const res = await instance.app.request("/api/v1/search?q=%20quartzrank%20");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { hits: Array<{ entityId: string; title: string }> };
    expect(body.hits.map((h) => h.entityId)).toEqual([
      exactDoc.id,
      prefixDoc.id,
      subDoc.id,
      bodyDoc.id,
    ]);
  });

  test("GET /api/v1/search keeps exact title match on page 1 even when >25 substring-title docs have high BM25", async () => {
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-search-exact-page1-",
    });
    const owner = makeOwnerPrincipal();

    for (let i = 0; i < 26; i += 1) {
      await instance.services.document.createDocument(owner, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: `Archive Note ${String(i).padStart(2, "0")} QuartzRank Guide`,
        contentMarkdown: "quartzrank ".repeat(30),
      });
    }
    const exactDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "QuartzRank",
      contentMarkdown: "brief note",
    });

    const page1Res = await instance.app.request("/api/v1/search?q=quartzrank&limit=25");
    expect(page1Res.status).toBe(200);
    const page1 = (await page1Res.json()) as {
      hits: Array<{ entityId: string; title: string }>;
      hasMore: boolean;
      nextCursor: string | null;
    };
    expect(page1.hits).toHaveLength(25);
    expect(page1.hits[0]?.entityId).toBe(exactDoc.id);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeTruthy();

    const page2Res = await instance.app.request(
      `/api/v1/search?q=quartzrank&limit=25&cursor=${encodeURIComponent(page1.nextCursor ?? "")}`,
    );
    expect(page2Res.status).toBe(200);
    const page2 = (await page2Res.json()) as { hits: Array<{ entityId: string }> };
    expect(page2.hits).toHaveLength(2);
    expect(page2.hits.some((h) => h.entityId === exactDoc.id)).toBe(false);
  });

  test("F-P2-16 searches emoji queries and POST /api/v1/search/reindex rebuilds stale FTS tokens", async () => {
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-search-emoji-reindex-",
    });
    const owner = makeOwnerPrincipal();
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Release 🚀 Checklist",
      contentMarkdown: "Smoke test 🔥 complete",
    });
    const proj = await instance.services.project.createProject(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "Rocket Project 🚀",
      keyPrefix: "RKT",
    });
    const task = await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      projectId: proj.id,
      title: "Deploy 🚀 build",
    });

    const emojiRes = await instance.app.request(`/api/v1/search?q=${encodeURIComponent("🚀")}`);
    expect(emojiRes.status).toBe(200);
    const emojiIds = ((await emojiRes.json()) as { hits: Array<{ entityId: string }> }).hits.map(
      (h) => h.entityId,
    );
    expect(emojiIds).toContain(doc.id);
    expect(emojiIds).toContain(proj.id);
    expect(emojiIds).toContain(task.id);

    const mixedRes = await instance.app.request(`/api/v1/search?q=${encodeURIComponent("Smoke 🔥")}`);
    expect(mixedRes.status).toBe(200);
    expect(
      ((await mixedRes.json()) as { hits: Array<{ entityId: string }> }).hits.map((h) => h.entityId),
    ).toContain(doc.id);

    // Corrupt stored FTS tokens to simulate legacy pre-v2 index rows, then rebuild via /api/v1/search/reindex.
    instance.sqlite.query("UPDATE search_fts SET tokens = 'legacy stale tokens'").run();
    const staleRes = await instance.app.request(`/api/v1/search?q=${encodeURIComponent("🚀")}`);
    expect(((await staleRes.json()) as { hits: unknown[] }).hits).toEqual([]);

    const reindexRes = await instance.app.request("/api/v1/search/reindex", { method: "POST" });
    expect(reindexRes.status).toBe(200);

    const rebuiltRes = await instance.app.request(`/api/v1/search?q=${encodeURIComponent("🚀")}`);
    expect(rebuiltRes.status).toBe(200);
    const rebuiltIds = ((await rebuiltRes.json()) as { hits: Array<{ entityId: string }> }).hits.map(
      (h) => h.entityId,
    );
    expect(rebuiltIds).toContain(doc.id);
    expect(rebuiltIds).toContain(proj.id);
    expect(rebuiltIds).toContain(task.id);
  });
});
