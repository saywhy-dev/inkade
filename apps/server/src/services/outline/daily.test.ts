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
});
