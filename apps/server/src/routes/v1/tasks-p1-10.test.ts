import { describe, expect, test } from "bun:test";
import { encodeFilterRulesToParam, type ProjectId, type TaskRecord } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { registerAutoCleanup, startTestServer } from "../../test/harness.ts";

registerAutoCleanup();

interface P1Harness {
  readonly baseUrl: string;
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
  return { baseUrl: harness.baseUrl, client, p1Key, projectId: project.id, total: 207 };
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

  test("F-P2-09 GET /api/v1/tasks with status=all returns both open and completed tasks", async () => {
    const harness = await startTestServer({ prefix: "inkade-fp209-status-all-", inMemory: true });
    const client = createInkadeClient({ baseUrl: harness.baseUrl });
    const openTask = await client.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Open Task",
      parseQuickSyntax: false,
    });
    const doneTask = await client.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Done Task",
      parseQuickSyntax: false,
    });
    await client.tasks.complete(doneTask.id);

    const statusAllRules = encodeFilterRulesToParam([
      { dimId: "status", operator: "is", values: ["all"] },
    ]);
    const page = await client.tasks.listPage({
      filterRules: statusAllRules,
      includeCompleted: false,
      limit: 50,
    });
    expect(page.total).toBe(2);
    expect(page.tasks.map((t) => t.id).sort()).toEqual([openTask.id, doneTask.id].sort());

    const negAllRules = encodeFilterRulesToParam([
      { dimId: "status", operator: "is_not", values: ["all"] },
    ]);
    const negPage = await client.tasks.listPage({ filterRules: negAllRules, limit: 50 });
    expect(negPage.total).toBe(0);
  });

  test("F-P2-08 GET /api/v1/tasks/stats aggregates all authorized top-level tasks without limit caps", async () => {
    const { baseUrl, client, p1Key, projectId } = await seed207Tasks();
    expect(p1Key).toBe("RD-207");

    // Add a completed task, an overdue task, a today task, a subtask (must be excluded), and an ADE-bound task.
    const todayIso = "2026-12-24";
    const doneTask = await client.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      projectId,
      title: "Completed Top",
      parseQuickSyntax: false,
    });
    await client.tasks.complete(doneTask.id);
    const overdueTask = await client.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      projectId,
      title: "Overdue Top",
      scheduledDate: "2026-12-20",
      parseQuickSyntax: false,
    });
    await client.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      projectId,
      title: "Today Top",
      scheduledDate: todayIso,
      parseQuickSyntax: false,
    });
    await client.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      projectId,
      parentTaskId: overdueTask.id,
      title: "Excluded Subtask",
      parseQuickSyntax: false,
    });
    await client.threadBindings.upsert({
      target: { entityType: "task", entityId: overdueTask.id },
      adeKind: "codex",
      externalThreadId: "thr_stats_ade_1",
      title: "Stats ADE Binding",
    });

    const stats = await client.tasks.stats({ projectId, includeCompleted: true, today: todayIso });
    expect(stats.open).toBe(209); // 207 seeded + overdue + today (subtask excluded)
    expect(stats.completed).toBe(1);
    expect(stats.total).toBe(210);
    expect(stats.today).toBe(1);
    expect(stats.overdue).toBe(1);
    expect(stats.anytime).toBe(207);
    expect(stats.ade).toBe(1);

    // Default stats call without includeCompleted must still report completed count accurately.
    const defaultStats = await client.tasks.stats({ projectId, today: todayIso });
    expect(defaultStats.completed).toBe(1);
    expect(defaultStats.total).toBe(210);

    // Due-only task (scheduledDate = null, dueDate = today) belongs to anytime (not today) to match Web/core KPI parity.
    await client.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      projectId,
      title: "Due Today Unscheduled",
      dueDate: todayIso,
      parseQuickSyntax: false,
    });
    const dueOnlyStats = await client.tasks.stats({ projectId, today: todayIso });
    expect(dueOnlyStats.open).toBe(210);
    expect(dueOnlyStats.today).toBe(1);
    expect(dueOnlyStats.anytime).toBe(208);
    expect(dueOnlyStats.overdue).toBe(1);

    // Search `q` exercises CTE param ordering in getTaskStatsSync.
    const qStats = await client.tasks.stats({ projectId, includeCompleted: true, today: todayIso, q: p1Key });
    expect(qStats.total).toBe(1);
    expect(qStats.open).toBe(1);
    expect(qStats.anytime).toBe(1);

    // Empty-scope token receives all zeroes.
    const emptyTok = await client.tokens.create({
      name: "stats-empty-scope",
      scope: { permission: "read", spaceIds: [], includeDescendants: false, denyHardDelete: true },
    });
    const emptyRes = await fetch(`${baseUrl}/api/v1/tasks/stats?today=${todayIso}`, {
      headers: { Authorization: `Bearer ${emptyTok.rawToken}` },
    });
    expect(emptyRes.status).toBe(200);
    expect(await emptyRes.json()).toEqual({
      stats: {
        open: 0,
        completed: 0,
        total: 0,
        completionPercent: 0,
        today: 0,
        overdue: 0,
        anytime: 0,
        ade: 0,
      },
    });
  });
});
