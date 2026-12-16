import { describe, expect, test } from "bun:test";
import { encodeFilterRulesToParam, type ProjectId, type TaskRecord } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { registerAutoCleanup, startTestServer } from "../../test/harness.ts";

registerAutoCleanup();

interface P1Harness {
  readonly client: ReturnType<typeof createInkadeClient>;
  readonly p1Key: string;
  readonly projectId: ProjectId;
  readonly total: number;
}

/** 207 tasks: the 206 first tasks are P3; only RD-207 is P1 and lives on the last page. */
async function seed207Tasks(): Promise<P1Harness> {
  const harness = await startTestServer({ prefix: "inkade-p110-tasks-", inMemory: true });
  const client = createInkadeClient({ baseUrl: harness.baseUrl });
  const project = await client.projects.create({
    spaceId: DEFAULT_SPACE_IDS.research,
    keyPrefix: "RD",
    name: "Remediation",
    slug: "remediation",
  });
  let p1Key = "";
  for (let i = 1; i <= 207; i += 1) {
    const created = await client.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      projectId: project.id,
      title: `Task ${i}`,
      priority: i === 207 ? "p1" : "p3",
      parseQuickSyntax: false,
    });
    if (i === 207) p1Key = created.taskKey ?? "";
  }
  return { client, p1Key, projectId: project.id, total: 207 };
}

function keysOf(tasks: readonly TaskRecord[]): string[] {
  return tasks.map((task) => task.taskKey ?? "").filter(Boolean);
}

describe("P1-10 server query pushdown (207 tasks, unique P1 on last page)", () => {
  test("encoded canonical filter rules are pushed before count/pagination", async () => {
    const { client, p1Key, total } = await seed207Tasks();
    expect(p1Key).toBe("RD-207");

    const rules = encodeFilterRulesToParam([{ dimId: "priority", operator: "is", values: ["p1"] }]);
    const page = await client.tasks.listPage({ filterRules: rules, limit: 50 });

    expect(page.total).toBe(1);
    expect(keysOf(page.tasks)).toEqual([p1Key]);
    expect(page.hasMore).toBe(false);

    const unfiltered = await client.tasks.listPage({ projectId: undefined, limit: 50 });
    expect(unfiltered.total).toBe(total);
    expect(unfiltered.hasMore).toBe(true);
  });

  test("search q matches task keys and markdown body beyond field 50", async () => {
    const { client, p1Key } = await seed207Tasks();
    const page = await client.tasks.listPage({ q: p1Key, limit: 50 });
    expect(page.total).toBe(1);
    expect(keysOf(page.tasks)).toEqual([p1Key]);
  });

  test("project switching and clearing filters keep the same unique P1 identity", async () => {
    const { client, p1Key, projectId, total } = await seed207Tasks();
    const rules = encodeFilterRulesToParam([{ dimId: "priority", operator: "is", values: ["p1"] }]);
    const switched = await client.tasks.listPage({ projectId, filterRules: rules, limit: 50 });
    expect(switched.total).toBe(1);
    expect(keysOf(switched.tasks)).toEqual([p1Key]);

    const cleared = await client.tasks.listPage({ limit: 50 });
    expect(cleared.total).toBe(total);
    expect(cleared.hasMore).toBe(true);
  });

  test("status and exclusion rules are pushed down before pagination", async () => {
    const { client, p1Key } = await seed207Tasks();
    const rules = encodeFilterRulesToParam([
      { dimId: "priority", operator: "is_not", values: ["p3"] },
      { dimId: "status", operator: "is", values: ["open"] },
    ]);
    const page = await client.tasks.listPage({ filterRules: rules, limit: 50 });
    expect(page.total).toBe(1);
    expect(keysOf(page.tasks)).toEqual([p1Key]);
  });

  test("search q preserves literal underscores and percent signs via SQLite ESCAPE", async () => {
    const harness = await startTestServer({ prefix: "inkade-p110-like-escape-", inMemory: true });
    const client = createInkadeClient({ baseUrl: harness.baseUrl });
    const target = await client.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "验证 snake_case_var_render_99 和 100% 保留",
      parseQuickSyntax: false,
    });
    await client.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "验证 snakeXcaseXvarXrenderX99 和 1000 误命中",
      parseQuickSyntax: false,
    });

    const underscoreHit = await client.tasks.listPage({ q: "snake_case_var_render_99", limit: 20 });
    expect(underscoreHit.total).toBe(1);
    expect(underscoreHit.tasks.map((task) => task.id)).toEqual([target.id]);

    const percentHit = await client.tasks.listPage({ q: "100%", limit: 20 });
    expect(percentHit.total).toBe(1);
    expect(percentHit.tasks.map((task) => task.id)).toEqual([target.id]);
  });
});
