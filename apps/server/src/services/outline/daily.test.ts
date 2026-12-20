import { describe, expect, test } from "bun:test";
import { Temporal } from "temporal-polyfill";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";

registerAutoCleanup();

describe("Daily outline direct lookup beyond 50 documents (MA4-21)", () => {
  test("getDailyOutline finds the oldest Daily document even when >55 daily outlines exist", async () => {
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-daily-50-limit-",
    });
    const owner = makeOwnerPrincipal();
    const baseDate = Temporal.PlainDate.from("2026-01-01");
    const oldestDate = baseDate.toString();

    const firstDaily = await instance.services.outline.getOrCreateDailyOutline(owner, oldestDate);

    // Create 55 newer daily outlines so the oldest one falls past a top-50 listDocumentSummaries page
    for (let offset = 1; offset <= 55; offset += 1) {
      const dateStr = baseDate.add({ days: offset }).toString();
      await instance.services.outline.getOrCreateDailyOutline(owner, dateStr);
    }

    const res = await instance.app.request(`/api/v1/documents/daily/${oldestDate}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      document: { id: string; dailyDate: string | null };
      created: boolean;
    };
    expect(body.created).toBe(false);
    expect(body.document.id).toBe(firstDaily.document.id);
    expect(body.document.dailyDate).toBe(oldestDate);
  });

  test("B1 daily projection hides tag-filtered documents as 404 and prevents read-only POST 200/403 date oracle", async () => {
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-daily-b1-oracle-",
    });
    const owner = makeOwnerPrincipal();
    const existingDate = "2026-06-10";
    const missingDate = "2026-06-11";
    const taggedDate = "2026-06-12";

    const existingDaily = await instance.services.outline.getOrCreateDailyOutline(owner, existingDate);
    const taggedDaily = await instance.services.outline.getOrCreateDailyOutline(owner, taggedDate);
    await instance.kernel.object.replaceTagsForEntity(
      owner.workspaceId,
      taggedDaily.document.spaceId,
      { entityType: "document", entityId: taggedDaily.document.id },
      ["private"],
    );

    const readToken = await instance.services.token.createToken(owner, {
      name: "daily-read-only-b1",
      scope: {
        permission: "read",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const publicWriteToken = await instance.services.token.createToken(owner, {
      name: "daily-public-write-b1",
      scope: {
        permission: "write",
        spaceIds: "*",
        includeDescendants: true,
        tagAllowlist: ["public"],
        denyHardDelete: true,
      },
    });

    const readGet = await instance.fetch(
      new Request(`http://inkade.test/api/v1/documents/daily/${existingDate}`, {
        headers: { Authorization: `Bearer ${readToken.rawToken}` },
      }),
    );
    expect(readGet.status).toBe(200);
    expect(((await readGet.json()) as { document: { id: string } }).document.id).toBe(
      existingDaily.document.id,
    );

    const readPostExisting = await instance.fetch(
      new Request(`http://inkade.test/api/v1/documents/daily/${existingDate}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${readToken.rawToken}` },
      }),
    );
    const readPostMissing = await instance.fetch(
      new Request(`http://inkade.test/api/v1/documents/daily/${missingDate}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${readToken.rawToken}` },
      }),
    );
    expect(readPostExisting.status).toBe(403);
    expect(readPostMissing.status).toBe(403);

    const tagGet = await instance.fetch(
      new Request(`http://inkade.test/api/v1/documents/daily/${taggedDate}`, {
        headers: { Authorization: `Bearer ${publicWriteToken.rawToken}` },
      }),
    );
    const tagPost = await instance.fetch(
      new Request(`http://inkade.test/api/v1/documents/daily/${taggedDate}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${publicWriteToken.rawToken}` },
      }),
    );
    expect(tagGet.status).toBe(404);
    expect(tagPost.status).toBe(404);
  });
});
