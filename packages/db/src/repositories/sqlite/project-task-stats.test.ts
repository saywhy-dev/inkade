import { describe, expect, test } from "bun:test";
import {
  asSpaceId,
  asUserId,
  asWorkspaceId,
  asWorkflowStateId,
  type ProjectId,
  type SpaceId,
} from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import { entityRoots, entityTags, spaces, tasks, workflowStates, workspaces } from "../../schema/sqlite.ts";
import { createSqliteRepositories } from "./index.ts";
import { SqliteTransactionRunner } from "./transaction.ts";

const WS = asWorkspaceId("ws_p1_11_stats");
const SPC_A = asSpaceId("spc_p1_11_a");
const SPC_B = asSpaceId("spc_p1_11_b");
const TS = "2026-12-20T00:00:00.000Z";
const OPEN_STATE = asWorkflowStateId("wfs_p1_11_open");
const DONE_STATE = asWorkflowStateId("wfs_p1_11_done");

type Bundle = ReturnType<typeof setupBundle>;

function setupBundle() {
  const { sqlite, db } = createSqliteDatabase(":memory:");
  const tx = new SqliteTransactionRunner(sqlite);
  const repos = createSqliteRepositories(sqlite, db);
  db.insert(workspaces).values({
    id: WS,
    slug: "p1-11",
    name: "P1-11",
    ownerUserId: asUserId("usr_p1_11"),
    createdAt: TS,
    updatedAt: TS,
  }).run();
  for (const [id, slug, name] of [
    [SPC_A, "a", "Space A"],
    [SPC_B, "b", "Space B"],
  ] as const) {
    db.insert(spaces).values({ id, workspaceId: WS, slug, name, createdAt: TS, updatedAt: TS }).run();
  }
  for (const [id, name, category, position] of [
    [OPEN_STATE, "Open", "unstarted", 0],
    [DONE_STATE, "Done", "completed", 1],
  ] as const) {
    db.insert(workflowStates).values({
      id,
      workspaceId: WS,
      scopeType: "workspace",
      scopeId: null,
      name,
      category,
      color: "slate",
      position,
      isDefault: false,
      createdAt: TS,
      updatedAt: TS,
    }).run();
  }
  return { sqlite, db, tx, repos };
}

async function createProject(bundle: Bundle, suffix: string, spaceId: SpaceId = SPC_A): Promise<ProjectId> {
  const project = await bundle.repos.project.createProject(WS, {
    spaceId,
    slug: `project-${suffix}`,
    keyPrefix: `P${suffix.toUpperCase()}`,
    name: `Project ${suffix}`,
    summary: "",
    color: "indigo",
    status: "in_progress",
    sortOrder: 0,
  });
  return project.id;
}

interface TaskSeed {
  readonly projectId: ProjectId;
  readonly count: number;
  readonly completedCount?: number;
  readonly spaceId?: SpaceId;
  readonly tag?: string;
  readonly trustTier?: "owner_authored" | "agent_authored";
  readonly trashedCount?: number;
  readonly idPrefix?: string;
}

function seedTasks(bundle: Bundle, seed: TaskSeed): string[] {
  const ids: string[] = [];
  const idPrefix = seed.idPrefix ?? String(seed.projectId);
  const spaceId = seed.spaceId ?? SPC_A;
  const insertTask = bundle.sqlite.transaction((index: number, completed: boolean, trashed: boolean) => {
    const id = `tsk_${idPrefix}_${String(index).padStart(3, "0")}`;
    bundle.db.insert(tasks).values({
      id,
      workspaceId: WS,
      spaceId,
      projectId: seed.projectId,
      milestoneId: null,
      parentTaskId: null,
      treeDepth: 0,
      sequenceNumber: null,
      taskKey: null,
      orderKey: `a${String(index).padStart(6, "0")}`,
      title: `Task ${index}`,
      descriptionMarkdown: "",
      descriptionText: "",
      statusId: completed ? DONE_STATE : OPEN_STATE,
      cancelRevertStatusId: null,
      priority: "none",
      assigneeId: null,
      delegatedBindingId: null,
      reporterId: null,
      estimate: null,
      scheduledDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
      dueDate: null,
      dueTimeMin: null,
      timezone: "UTC",
      recurrenceRule: null,
      recurrenceMode: "schedule",
      spawnedNextTaskId: null,
      sourceKind: "native",
      trustTier: seed.trustTier ?? "owner_authored",
      propertiesJson: null,
      version: 1,
      completedAt: completed ? TS : null,
      canceledAt: null,
      trashedAt: trashed ? TS : null,
      createdAt: TS,
      updatedAt: TS,
    }).run();
    if (seed.tag) {
      bundle.db.insert(entityRoots).values({
        entityType: "task",
        entityId: id,
        workspaceId: WS,
        spaceId,
        trashedAt: trashed ? TS : null,
      }).run();
      bundle.db.insert(entityTags).values({
        id: `etg_${id}`,
        workspaceId: WS,
        spaceId,
        entityType: "task",
        entityId: id,
        tagKey: seed.tag,
        createdAt: TS,
        deletedAt: null,
      }).run();
    }
    ids.push(id);
  });
  const completedCount = seed.completedCount ?? 0;
  const trashedCount = seed.trashedCount ?? 0;
  for (let index = 0; index < seed.count; index += 1) {
    const trashed = index >= seed.count - trashedCount;
    const completed = !trashed && index >= seed.count - trashedCount - completedCount;
    insertTask(index, completed, trashed);
  }
  return ids;
}

describe("P1-11 project task statistics aggregate in SQL", () => {
  test("returns exact grouped totals for 0/99/100/101/199/200/207 with completed tasks on the last page", async () => {
    const bundle = setupBundle();
    const expected: Array<[string, number, number]> = [
      ["zero", 0, 0],
      ["n99", 99, 1],
      ["n100", 100, 2],
      ["n101", 101, 3],
      ["n199", 199, 4],
      ["n200", 200, 5],
      ["n207", 207, 7],
    ];
    const projects = new Map<string, ProjectId>();
    for (const [suffix] of expected) {
      projects.set(suffix, await createProject(bundle, suffix));
    }
    for (const [suffix, count, completedCount] of expected) {
      seedTasks(bundle, { projectId: projects.get(suffix)!, count, completedCount });
    }

    const rows = await bundle.repos.project.listProjectTaskStats(WS, {
      projectIds: [...projects.values()],
    });
    const byProject = new Map(rows.map((row) => [row.projectId, row]));

    for (const [suffix, count, completedCount] of expected) {
      const stats = byProject.get(projects.get(suffix)!);
      if (count === 0) {
        expect(stats).toBeUndefined();
        continue;
      }
      expect(stats).toEqual({
        projectId: projects.get(suffix)!,
        totalTaskCount: count,
        completedTaskCount: completedCount,
      });
    }
    expect(byProject.get(projects.get("n207")!)?.totalTaskCount).toBe(207);
  });

  test("applies the same fail-closed scope filters as task listing (spaces, tags, trust tiers, trashed)", async () => {
    const bundle = setupBundle();
    const projectId = await createProject(bundle, "scope");
    seedTasks(bundle, { projectId, count: 10, completedCount: 2, tag: "visible", idPrefix: "visible_a" });
    seedTasks(bundle, { projectId, count: 6, tag: "hidden", idPrefix: "hidden_a" });
    seedTasks(bundle, { projectId, count: 4, spaceId: SPC_B, tag: "visible", idPrefix: "visible_b" });
    seedTasks(bundle, { projectId, count: 3, trustTier: "agent_authored", tag: "visible", idPrefix: "agent_a" });
    seedTasks(bundle, { projectId, count: 2, tag: "visible", trashedCount: 2, idPrefix: "trashed_a" });

    const all = await bundle.repos.project.listProjectTaskStats(WS, { projectIds: [projectId] });
    expect(all).toEqual([
      { projectId, totalTaskCount: 23, completedTaskCount: 2 },
    ]);

    const restricted = await bundle.repos.project.listProjectTaskStats(WS, {
      projectIds: [projectId],
      scope: {
        spaceIds: [SPC_A],
        tagAllowlist: ["visible"],
        allowedTrustTiers: ["owner_authored"],
        allowedEntityTypes: ["task"],
      },
    });
    expect(restricted).toEqual([
      { projectId, totalTaskCount: 10, completedTaskCount: 2 },
    ]);

    const emptyScope = await bundle.repos.project.listProjectTaskStats(WS, {
      projectIds: [projectId],
      scope: { tagAllowlist: [], allowedEntityTypes: ["task"] },
    });
    expect(emptyScope).toEqual([]);
  });
});
