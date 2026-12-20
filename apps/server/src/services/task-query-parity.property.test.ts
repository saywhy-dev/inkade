import type { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  asEntityTagId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asThreadBindingId,
  asUserId,
  asWorkflowStateId,
  asWorkspaceId,
  buildTaskQuerySpec,
  encodeFilterRulesToParam,
  matchesTaskQuerySpec,
  type CanonicalFilterRule,
  type TaskQueryMatchContext,
  type TaskRecord,
  type WorkflowStateCategory,
} from "@inkade/core";
import {
  adeThreadBindings,
  createInkadeDbKernel,
  createSqliteDatabase,
  objects,
  objectTypes,
  entityTags,
  projects,
  spaces,
  tasks,
  workflowStates,
  workspaces,
  type WorkStore,
} from "@inkade/db";

/** Task list filters, derived from the work store so no legacy port type leaks out. */
type ListTasksOptions = NonNullable<Parameters<WorkStore["listTasks"]>[1]>;

const TS = "2026-12-01T00:00:00.000Z";
const TODAY = "2026-12-10";
const WS = asWorkspaceId("ws_parity");
const SPA = asSpaceId("spc_parity_a");
const SPB = asSpaceId("spc_parity_b");
const PRA = asProjectId("prj_parity_a");
const PRB = asProjectId("prj_parity_b");
const WST_OPEN = asWorkflowStateId("wst_parity_open");
const WST_STARTED = asWorkflowStateId("wst_parity_started");
const WST_DONE = asWorkflowStateId("wst_parity_done");
const WST_CANCELED = asWorkflowStateId("wst_parity_canceled");
const U1 = asUserId("usr_parity_1");
const U2 = asUserId("usr_parity_2");
const BND_1 = asThreadBindingId("bnd_parity_1");
const BND_2 = asThreadBindingId("bnd_parity_2");

interface SeedTask {
  readonly id: string;
  readonly orderKey: string;
  readonly spaceId: string;
  readonly projectId: string | null;
  readonly assigneeId: string | null;
  readonly statusId: string;
  readonly priority: "p1" | "p2" | "p3" | "p4" | "none";
  readonly tags: readonly string[];
  readonly scheduledDate: string | null;
  readonly dueDate: string | null;
  readonly delegatedBindingId?: string | null;
  readonly completedAt?: string | null;
  readonly canceledAt?: string | null;
  readonly trashedAt?: string | null;
}

/** Deliberately makes orderKey disagree with dates, priority, and insertion order. */
const SEED_TASKS: readonly SeedTask[] = [
  {
    id: "tsk_01", orderKey: "a010", spaceId: SPA, projectId: PRA, assigneeId: U1,
    statusId: WST_OPEN, priority: "p1", tags: ["eng", "eng/search"],
    scheduledDate: "2026-12-09", dueDate: null,
  },
  {
    id: "tsk_02", orderKey: "a002", spaceId: SPA, projectId: null, assigneeId: null,
    statusId: WST_OPEN, priority: "p2", tags: [],
    scheduledDate: null, dueDate: TODAY, delegatedBindingId: BND_1,
  },
  {
    id: "tsk_03", orderKey: "a007", spaceId: SPB, projectId: PRB, assigneeId: U2,
    statusId: WST_STARTED, priority: "p3", tags: ["ops"],
    scheduledDate: "2026-12-11", dueDate: "2026-12-15",
  },
  {
    id: "tsk_04", orderKey: "a001", spaceId: SPA, projectId: PRA, assigneeId: null,
    statusId: WST_DONE, priority: "p4", tags: ["eng"],
    scheduledDate: "2026-12-09", dueDate: null,
  },
  {
    id: "tsk_05", orderKey: "a005", spaceId: SPA, projectId: null, assigneeId: U1,
    statusId: WST_OPEN, priority: "p1", tags: [],
    scheduledDate: "2026-12-01", dueDate: null, completedAt: TS,
  },
  {
    id: "tsk_06", orderKey: "a003", spaceId: SPB, projectId: null, assigneeId: null,
    statusId: WST_OPEN, priority: "none", tags: [],
    scheduledDate: null, dueDate: null, canceledAt: TS,
  },
  {
    id: "tsk_07", orderKey: "a000", spaceId: SPA, projectId: PRA, assigneeId: U1,
    statusId: WST_OPEN, priority: "p4", tags: ["eng"],
    scheduledDate: null, dueDate: null,
  },
  {
    id: "tsk_08", orderKey: "a009", spaceId: SPB, projectId: PRB, assigneeId: null,
    statusId: WST_OPEN, priority: "p2", tags: [],
    scheduledDate: "2026-12-14", dueDate: null,
  },
  {
    id: "tsk_09", orderKey: "a012", spaceId: SPA, projectId: PRA, assigneeId: U2,
    statusId: WST_STARTED, priority: "p3", tags: ["eng/sub"],
    scheduledDate: "2026-12-18", dueDate: null,
  },
  {
    id: "tsk_10", orderKey: "a004", spaceId: SPA, projectId: null, assigneeId: null,
    statusId: WST_OPEN, priority: "p1", tags: [],
    scheduledDate: "2026-12-09", dueDate: null, trashedAt: TS,
  },
  {
    id: "tsk_11", orderKey: "b001", spaceId: SPB, projectId: null, assigneeId: U1,
    statusId: WST_OPEN, priority: "p1", tags: ["ops"],
    scheduledDate: "2026-12-09", dueDate: null,
  },
  {
    id: "tsk_12", orderKey: "a011", spaceId: SPA, projectId: PRA, assigneeId: null,
    statusId: WST_OPEN, priority: "none", tags: [],
    scheduledDate: "2026-12-17", dueDate: null,
  },
];

interface Fixture {
  readonly sqlite: Database;
  readonly work: WorkStore;
  readonly allTasks: readonly TaskRecord[];
  readonly contextById: ReadonlyMap<string, TaskQueryMatchContext>;
}

async function createFixture(): Promise<Fixture> {
  const { sqlite, db } = createSqliteDatabase(":memory:");
  const work = createInkadeDbKernel(sqlite, db).work;

  db.insert(workspaces)
    .values({ id: WS, slug: "parity", name: "Parity", ownerUserId: U1, createdAt: TS, updatedAt: TS })
    .run();
  db.insert(spaces)
    .values([
      { id: SPA, workspaceId: WS, slug: "pa", name: "Space A", createdAt: TS, updatedAt: TS },
      { id: SPB, workspaceId: WS, slug: "pb", name: "Space B", createdAt: TS, updatedAt: TS },
    ])
    .run();
  db.insert(objectTypes)
    .values([
      { workspaceId: WS, typeId: "project", name: "Project", pluralName: "Projects", builtIn: true, createdAt: TS, updatedAt: TS },
      { workspaceId: WS, typeId: "task", name: "Task", pluralName: "Tasks", builtIn: true, createdAt: TS, updatedAt: TS },
    ])
    .run();
  db.insert(objects)
    .values([
      { typeId: "project", id: PRA, workspaceId: WS, spaceId: SPA, title: "Alpha", createdAt: TS, updatedAt: TS },
      { typeId: "project", id: PRB, workspaceId: WS, spaceId: SPB, title: "Beta", createdAt: TS, updatedAt: TS },
    ])
    .run();
  db.insert(projects)
    .values([
      { id: PRA, workspaceId: WS, spaceId: SPA, slug: "alpha", keyPrefix: "ALP", name: "Alpha", createdAt: TS, updatedAt: TS },
      { id: PRB, workspaceId: WS, spaceId: SPB, slug: "beta", keyPrefix: "BET", name: "Beta", createdAt: TS, updatedAt: TS },
    ])
    .run();
  db.insert(workflowStates)
    .values([
      { id: WST_OPEN, workspaceId: WS, scopeType: "workspace", scopeId: null, name: "Todo", category: "unstarted", position: 0, isDefault: true, createdAt: TS, updatedAt: TS },
      { id: WST_STARTED, workspaceId: WS, scopeType: "workspace", scopeId: null, name: "Doing", category: "started", position: 1, isDefault: false, createdAt: TS, updatedAt: TS },
      { id: WST_DONE, workspaceId: WS, scopeType: "workspace", scopeId: null, name: "Done", category: "completed", position: 2, isDefault: false, createdAt: TS, updatedAt: TS },
      { id: WST_CANCELED, workspaceId: WS, scopeType: "workspace", scopeId: null, name: "Canceled", category: "canceled", position: 3, isDefault: false, createdAt: TS, updatedAt: TS },
    ])
    .run();

  SEED_TASKS.forEach((seed, index) => {
    // The composite `objects(type_id, id)` FK on the 9 polymorphic tables needs an explicit root row for
    // fixture-seeded tasks that never pass through `work.createTask`.
    db.insert(objects)
      .values({
        typeId: "task",
        id: seed.id,
        workspaceId: WS,
        spaceId: asSpaceId(seed.spaceId),
        trashedAt: seed.trashedAt ?? null,
        createdAt: new Date(0).toISOString(),
        updatedAt: new Date(0).toISOString(),
      })
      .run();
    db.insert(tasks)
      .values({
        id: asTaskId(seed.id),
        workspaceId: WS,
        spaceId: asSpaceId(seed.spaceId),
        projectId: seed.projectId ? asProjectId(seed.projectId) : null,
        sequenceNumber: index + 1,
        taskKey: `PBT-${index + 1}`,
        orderKey: seed.orderKey,
        title: `Seed task ${index + 1}`,
        statusId: asWorkflowStateId(seed.statusId),
        priority: seed.priority,
        assigneeId: seed.assigneeId ? asUserId(seed.assigneeId) : null,
        delegatedBindingId: null,
        scheduledDate: seed.scheduledDate,
        dueDate: seed.dueDate,
        completedAt: seed.completedAt ?? null,
        canceledAt: seed.canceledAt ?? null,
        trashedAt: seed.trashedAt ?? null,
        version: 1,
        createdAt: TS,
        updatedAt: TS,
      })
      .run();
    seed.tags.forEach((tag, tagIndex) => {
      db.insert(entityTags)
        .values({
          id: asEntityTagId(`etg_parity_${index}_${tagIndex}`),
          workspaceId: WS,
          spaceId: asSpaceId(seed.spaceId),
          entityType: "task",
          entityId: seed.id,
          tagKey: tag,
          createdAt: TS,
          deletedAt: null,
        })
        .run();
    });
  });

  db.insert(adeThreadBindings)
    .values([
      { id: BND_1, workspaceId: WS, spaceId: SPA, targetType: "task", targetId: "tsk_02", adeKind: "cursor", externalThreadId: "ext_parity_1", title: "Binding 1", lastSyncedAt: TS, createdAt: TS },
      { id: BND_2, workspaceId: WS, spaceId: SPB, targetType: "task", targetId: "tsk_03", adeKind: "cursor", externalThreadId: "ext_parity_2", title: "Binding 2", lastSyncedAt: TS, createdAt: TS },
    ])
    .run();
  sqlite.prepare("UPDATE tasks SET delegated_binding_id = ? WHERE id = ?").run(BND_1, "tsk_02");

  const allTasks = await Promise.all(
    SEED_TASKS.map((seed) => work.getTaskById(WS, asTaskId(seed.id))),
  );
  const stateCategoryById = new Map(
    db.select().from(workflowStates).all().map((row) => [row.id, row.category]),
  );
  const projectNameById = new Map(db.select().from(projects).all().map((row) => [row.id, row.name]));
  const tagsByTaskId = new Map<string, string[]>();
  for (const row of db.select().from(entityTags).all()) {
    if (row.deletedAt || row.entityType !== "task") continue;
    const list = tagsByTaskId.get(row.entityId) ?? [];
    list.push(row.tagKey);
    tagsByTaskId.set(row.entityId, list);
  }
  const boundTaskIds = new Set(
    db.select().from(adeThreadBindings).all()
      .filter((row) => row.targetType === "task")
      .map((row) => row.targetId),
  );
  const contextById = new Map<string, TaskQueryMatchContext>();
  for (const task of allTasks) {
    if (!task) continue;
    contextById.set(task.id, {
      tags: tagsByTaskId.get(task.id) ?? [],
      statusCategory: stateCategoryById.get(task.statusId) ?? null,
      projectName: task.projectId ? (projectNameById.get(task.projectId) ?? null) : null,
      hasAdeBinding: boundTaskIds.has(task.id),
    });
  }
  return { sqlite, work, allTasks: allTasks.filter((task): task is TaskRecord => Boolean(task)), contextById };
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function jsExpected(fixture: Fixture, options: ListTasksOptions) {
  const spec = buildTaskQuerySpec(options);
  const matched = fixture.allTasks.filter((task) =>
    matchesTaskQuerySpec(task, spec, {
      ...fixture.contextById.get(task.id),
      today: options.today ?? null,
    }),
  );
  const sorted = [...matched].sort(
    (a, b) => compareText(a.orderKey, b.orderKey) || compareText(a.id, b.id),
  );
  const limit = Math.max(1, Math.min(200, options.limit ?? 50));
  const page = sorted.slice(0, limit);
  return {
    total: sorted.length,
    hasMore: page.length < sorted.length,
    ids: page.map((task) => task.id),
  };
}

const RULE_POOL: readonly CanonicalFilterRule[] = [
  { dimId: "space", operator: "is", values: [SPA] },
  { dimId: "space", operator: "is_not", values: [SPB] },
  { dimId: "project", operator: "is", values: [PRA] },
  { dimId: "project", operator: "is_not", values: [PRA] },
  { dimId: "statusId", operator: "is", values: [WST_OPEN, WST_STARTED] },
  { dimId: "statusId", operator: "is_not", values: [WST_DONE] },
  { dimId: "status", operator: "is", values: ["completed"] },
  { dimId: "status", operator: "is", values: ["open", "completed"] },
  { dimId: "status", operator: "is_not", values: ["open", "completed"] },
  { dimId: "status", operator: "is_not", values: ["open"] },
  { dimId: "priority", operator: "is", values: ["p1"] },
  { dimId: "priority", operator: "is_not", values: ["p1", "p2"] },
  { dimId: "assignee", operator: "is", values: [U1] },
  { dimId: "assignee", operator: "is_not", values: [U1] },
  { dimId: "tag", operator: "is", values: ["eng"] },
  { dimId: "tag", operator: "is", values: ["eng/search"] },
  { dimId: "tag", operator: "is_not", values: ["foo"] },
  { dimId: "date", operator: "is", values: ["overdue"] },
  { dimId: "date", operator: "is_not", values: ["overdue"] },
  { dimId: "date", operator: "is", values: [TODAY] },
  { dimId: "date", operator: "is_not", values: ["2026-12-10"] },
  { dimId: "date", operator: "is", values: ["anytime"] },
  { dimId: "date", operator: "is", values: ["today", "overdue"] },
  { dimId: "date", operator: "is", values: ["completed"] },
  { dimId: "ade", operator: "is", values: ["true"] },
  { dimId: "ade", operator: "is", values: ["false"] },
  { dimId: "ade", operator: "is_not", values: ["false"] },
  { dimId: "ade", operator: "is_not", values: ["true", "false"] },
];

const QUERY_ARBITRARY = fc.record({
  includeCompleted: fc.boolean(),
  includeTrashed: fc.boolean(),
  statusCategory: fc.constantFrom<WorkflowStateCategory | undefined>(
    undefined, "unstarted", "started", "completed", "canceled",
  ),
  today: fc.constantFrom<string | undefined>(undefined, TODAY),
  q: fc.constantFrom<string | undefined>(undefined, "alpha", "seed", "pbt-"),
  limit: fc.integer({ min: 1, max: 5 }),
  rules: fc.array(fc.constantFrom(...RULE_POOL), { minLength: 1, maxLength: 4 }),
});

describe("P1-10 SQL vs replica task query parity (property-based)", () => {
  test("explicit regressions: is_not nulls, status with includeCompleted, date completion bucket, ade:false", async () => {
    const fixture = await createFixture();
    try {
      const all = { includeCompleted: true, includeTrashed: true, limit: 200 };
      const allIdsSorted = [
        "tsk_07", "tsk_04", "tsk_02", "tsk_06", "tsk_10", "tsk_05",
        "tsk_03", "tsk_08", "tsk_01", "tsk_12", "tsk_09", "tsk_11",
      ];
      const rules = (rules: readonly CanonicalFilterRule[]): string =>
        encodeFilterRulesToParam(rules);
      const run = async (options: ListTasksOptions): Promise<string[]> => {
        const result = await fixture.work.listTasks(WS, options);
        return result.tasks.map((task) => String(task.id));
      };

      expect(await run({ ...all, filterRules: rules([{ dimId: "tag", operator: "is_not", values: ["foo"] }]) })).toEqual(allIdsSorted);
      expect(await run({ ...all, filterRules: rules([{ dimId: "project", operator: "is_not", values: [PRA] }]) })).toEqual(["tsk_02", "tsk_06", "tsk_10", "tsk_05", "tsk_03", "tsk_08", "tsk_11"]);
      expect(await run({ ...all, filterRules: rules([{ dimId: "assignee", operator: "is_not", values: [U1] }]) })).toEqual(["tsk_04", "tsk_02", "tsk_06", "tsk_10", "tsk_03", "tsk_08", "tsk_12", "tsk_09"]);
      expect(await run({ includeCompleted: false, limit: 200, filterRules: rules([{ dimId: "status", operator: "is", values: ["completed"] }]) })).toEqual(["tsk_04", "tsk_06", "tsk_05"]);
      expect(await run({ includeCompleted: true, today: TODAY, limit: 200, filterRules: rules([{ dimId: "date", operator: "is", values: ["overdue"] }]) })).toEqual(["tsk_01", "tsk_11"]);
      expect(await run({ ...all, today: TODAY, filterRules: rules([{ dimId: "date", operator: "is_not", values: ["overdue"] }]) })).toEqual(["tsk_07", "tsk_04", "tsk_02", "tsk_06", "tsk_05", "tsk_03", "tsk_08", "tsk_12", "tsk_09"]);
      expect(await run({ ...all, filterRules: rules([{ dimId: "ade", operator: "is", values: ["false"] }]) })).toEqual(["tsk_07", "tsk_04", "tsk_06", "tsk_10", "tsk_05", "tsk_08", "tsk_01", "tsk_12", "tsk_09", "tsk_11"]);
      expect(await run({ ...all, filterRules: rules([{ dimId: "ade", operator: "is_not", values: ["false"] }]) })).toEqual(["tsk_02", "tsk_03"]);

      const page1 = await fixture.work.listTasks(WS, { limit: 2 });
      expect(page1.total).toBe(8);
      expect(page1.hasMore).toBe(true);
      expect(page1.nextCursor).toBeTruthy();
      const paginated = await fixture.work.listTasks(WS, { cursor: page1.nextCursor!, limit: 3 });
      expect(paginated.total).toBe(8);
      expect(paginated.hasMore).toBe(true);
      expect(paginated.tasks.map((task) => task.id)).toEqual(
        ["tsk_03", "tsk_08", "tsk_01"].map(asTaskId),
      );
    } finally {
      fixture.sqlite.close();
    }
  });

  test("600 randomized queries: SQL total/hasMore/ordered ids match JS matcher + pagination exactly", async () => {
    const fixture = await createFixture();
    try {
      let assertions = 0;
      await fc.assert(
        fc.asyncProperty(QUERY_ARBITRARY, async (query) => {
          const options: ListTasksOptions = {
            includeCompleted: query.includeCompleted,
            includeTrashed: query.includeTrashed,
            filterRules: encodeFilterRulesToParam(query.rules),
            limit: query.limit,
            ...(query.statusCategory ? { statusCategory: query.statusCategory } : {}),
            ...(query.today ? { today: query.today } : {}),
            ...(query.q ? { q: query.q } : {}),
          };
          const result = await fixture.work.listTasks(WS, options);
          const actual = {
            query,
            total: result.total,
            hasMore: result.hasMore,
            ids: result.tasks.map((task) => task.id),
          };
          const expected = { query, ...jsExpected(fixture, options) };
          expect(actual).toEqual(expected);
          assertions += 1;
        }),
        { seed: 20261210, numRuns: 600 },
      );
      expect(assertions).toBe(600);
    } finally {
      fixture.sqlite.close();
    }
  });
});
