import { afterEach, describe, expect, test } from "bun:test";
import type { ViewQueryResponse } from "@inkade/core";
import { createInkadeClient } from "@inkade/sdk";
import { cleanupAllTestServers, makeOwnerPrincipal, startTestServer } from "../../test/harness.ts";

afterEach(cleanupAllTestServers);

async function postViewQuery(
  baseUrl: string,
  payload: Record<string, unknown>,
): Promise<ViewQueryResponse> {
  const res = await fetch(`${baseUrl}/api/v1/views/query`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as ViewQueryResponse;
}

describe("POST /api/v1/views/query & ViewQueryService [W3D P1-6]", () => {
  test("paginates beyond 500 documents without silent truncation and computes full aggregates", async () => {
    const { baseUrl, instance } = await startTestServer();
    const adminSdk = createInkadeClient({ baseUrl });
    const owner = makeOwnerPrincipal();
    const viewSpace = await adminSdk.spaces.create({ name: "View Scale Space" });
    const spaceId = viewSpace.id;
    const totalDocs = 520;

    await adminSdk.propertySchemas.upsert({
      entityType: "document",
      scopeType: "space",
      scopeId: spaceId,
      spaceId,
      fields: [
        {
          key: "score",
          label: "Score",
          type: "number",
          options: [],
          showInTable: true,
          showInCard: true,
          requiredByAgent: false,
        },
      ],
    });

    await instance.kernel.withTx(async () => {
      for (let i = 1; i <= totalDocs; i += 1) {
        await instance.kernel.proseTree.createDocument(owner.workspaceId, {
          spaceId,
          kind: "article",
          title: `Scale Doc ${String(i).padStart(3, "0")}`,
          contentMarkdown: `Body ${i}`,
          properties: { score: i },
        });
      }
    });

    const tailPage = await postViewQuery(baseUrl, {
      spaceId,
      sort: { field: "score", dir: "asc" },
      limit: 50,
      offset: 500,
    });
    expect(tailPage.totalCount).toBe(totalDocs);
    expect(tailPage.documents).toHaveLength(20);
    expect(tailPage.hasMore).toBe(false);
    expect(tailPage.documents.map((d) => d.properties?.score)).toEqual(
      Array.from({ length: 20 }, (_, idx) => 501 + idx),
    );

    const scoreAgg = tailPage.numericAggregates.find((agg) => agg.field === "score");
    const expectedSum = (totalDocs * (totalDocs + 1)) / 2;
    expect(scoreAgg).toEqual({
      field: "score",
      count: totalDocs,
      sum: expectedSum,
      avg: expectedSum / totalDocs,
    });

    const firstPage = await instance.services.viewQuery.queryView(owner, {
      spaceId,
      sort: { field: "score", dir: "asc" },
      limit: 25,
      offset: 0,
    });
    expect(firstPage.totalCount).toBe(totalDocs);
    expect(firstPage.documents).toHaveLength(25);
    expect(firstPage.hasMore).toBe(true);
  });

  test("handles >110 child tags under a parent tag without triggering IN-list ZodError and normalizes # prefix", async () => {
    const { baseUrl, instance } = await startTestServer();
    const adminSdk = createInkadeClient({ baseUrl });
    const owner = makeOwnerPrincipal();
    const viewSpace = await adminSdk.spaces.create({ name: "View Tag Space" });
    const spaceId = viewSpace.id;
    const childTagCount = 115;

    await instance.kernel.withTx(async () => {
      await instance.kernel.proseTree.createDocument(owner.workspaceId, {
        spaceId,
        kind: "article",
        title: "Root Topic Doc",
        contentMarkdown: "Exact topic",
        tags: ["topic"],
      });
      for (let i = 0; i < childTagCount; i += 1) {
        await instance.kernel.proseTree.createDocument(owner.workspaceId, {
          spaceId,
          kind: "article",
          title: `Child Topic Doc ${i}`,
          contentMarkdown: `Child ${i}`,
          tags: [`topic/sub-${String(i).padStart(3, "0")}`],
        });
      }
      await instance.kernel.proseTree.createDocument(owner.workspaceId, {
        spaceId,
        kind: "article",
        title: "Non-Slash Sibling Topic2",
        contentMarkdown: "Should not match topic",
        tags: ["topic2"],
      });
      await instance.kernel.proseTree.createDocument(owner.workspaceId, {
        spaceId,
        kind: "article",
        title: "Other Hierarchy Doc",
        contentMarkdown: "Other tag",
        tags: ["other/sub"],
      });
    });

    const byPlain = await postViewQuery(baseUrl, {
      spaceId,
      tag: "topic",
      limit: 200,
      offset: 0,
    });
    expect(byPlain.totalCount).toBe(childTagCount + 1);
    expect(byPlain.documents).toHaveLength(childTagCount + 1);
    expect(
      byPlain.documents.some(
        (doc) => doc.title === "Non-Slash Sibling Topic2" || doc.title === "Other Hierarchy Doc",
      ),
    ).toBe(false);

    const byPrefixedUpper = await postViewQuery(baseUrl, {
      spaceId,
      tag: "  #Topic  ",
      limit: 200,
      offset: 0,
    });
    expect(byPrefixedUpper.totalCount).toBe(childTagCount + 1);
    expect(byPrefixedUpper.documents.map((d) => d.id)).toEqual(
      byPlain.documents.map((d) => d.id),
    );

    const bareHash = await instance.services.viewQuery.queryView(owner, {
      spaceId,
      tag: "#",
      limit: 200,
      offset: 0,
    });
    expect(bareHash.totalCount).toBe(childTagCount + 3);

    for (const invalidPayload of [{ limit: "25" }, { offset: "0" }, { limit: true }]) {
      const invalidRes = await fetch(`${baseUrl}/api/v1/views/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(invalidPayload),
      });
      expect(invalidRes.status).toBe(400);
    }
  });
});
