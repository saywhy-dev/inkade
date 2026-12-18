import { describe, expect, test } from "bun:test";
import type { TokenScope } from "@inkade/core";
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
    expect(sdkOwnerHits.map((hit) => hit.entityId)).toEqual([ownerDoc.id]);

    const sdkEmptyHits = await client.search.query({
      q: "trustbeacon",
      allowedTrustTiers: [],
    });
    expect(sdkEmptyHits).toEqual([]);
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
      await restrictedClient.search.query({
        q: "scopedtrustbeacon",
        allowedTrustTiers: ["external_clip"],
      }),
    ).toEqual([]);
    const sdkMixedHits = await restrictedClient.search.query({
      q: "scopedtrustbeacon",
      allowedTrustTiers: ["owner_authored", "external_clip"],
    });
    expect(sdkMixedHits.map((hit) => hit.entityId)).toEqual([ownerDoc.id]);
  });
});
