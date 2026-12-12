import { afterEach, describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asProjectId,
  asTaskId,
  asWorkspaceId,
  type ProjectId,
  type ProjectTaskStats,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import type { Principal } from "../types.ts";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
  type TestAppHarness,
} from "../test/harness.ts";
import { seedP1_11Fixture, type P1_11Fixture } from "../test/project-task-stats-fixture.ts";

registerAutoCleanup();

interface StatsProject {
  readonly id: ProjectId;
  readonly taskStats?: ProjectTaskStats | undefined;
}

function statsByProject(projects: readonly StatsProject[]): Map<ProjectId, ProjectTaskStats> {
  const map = new Map<ProjectId, ProjectTaskStats>();
  for (const project of projects) {
    map.set(project.id, project.taskStats ?? { totalTaskCount: -1, completedTaskCount: -1 });
  }
  return map;
}

function expectStats(
  projects: readonly StatsProject[],
  fixture: P1_11Fixture,
  expected: Readonly<Record<string, readonly [number, number]>>,
): void {
  const stats = statsByProject(projects);
  for (const [suffix, [totalTaskCount, completedTaskCount]] of Object.entries(expected)) {
    const projectId = fixture.projectIds.get(suffix);
    expect(projectId).toBeDefined();
    expect(stats.get(projectId!)).toEqual({ totalTaskCount, completedTaskCount });
  }
}

function restrictedPrincipal(workspaceId: typeof DEFAULT_WORKSPACE_ID): Principal {
  const tokenId = asApiTokenId("tok_p1_11_restricted");
  return {
    kind: "token",
    tokenId,
    tokenName: "p1-11-restricted",
    workspaceId,
    scope: {
      permission: "read",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      denyHardDelete: true,
      tagAllowlist: ["visible"],
      allowedTrustTiers: ["owner_authored"],
      allowedEntityTypes: ["task", "project"],
    },
    actorType: "agent",
    actorId: tokenId,
  };
}

async function newFixture(): Promise<{ app: TestAppHarness; fixture: P1_11Fixture }> {
  const app = await createTestApp({ prefix: "inkade-p1-11-", inMemory: true });
  const fixture = await seedP1_11Fixture(app);
  return { app, fixture };
}

describe("P1-11 project task statistics service", () => {
  let app: TestAppHarness | null = null;

  afterEach(async () => {
    await app?.cleanup();
    app = null;
  });

  test("project list and detail return exact DB grouped counts for 0/99/100/101/199/200/207", async () => {
    const bundle = await newFixture();
    app = bundle.app;
    const owner = makeOwnerPrincipal();

    const projects = await app.instance.services.project.listProjects(owner);
    expectStats(projects, bundle.fixture, {
      zero: [0, 0],
      n99: [99, 1],
      n100: [100, 2],
      n101: [101, 3],
      n199: [199, 4],
      n200: [200, 5],
      n207: [207, 7],
    });
    const n207 = projects.find((project) => project.id === bundle.fixture.projectIds.get("n207"));
    expect(n207?.taskStats).toEqual({ totalTaskCount: 207, completedTaskCount: 7 });

    const detail = await app.instance.services.project.getProject(
      owner,
      bundle.fixture.projectIds.get("n207")!,
    );
    expect(detail.taskStats).toEqual({
      totalTaskCount: 207,
      completedTaskCount: 7,
    });
  });

  test("restricted token counts only visible spaces, tags, and trust tiers, and cannot see inbox projects", async () => {
    const bundle = await newFixture();
    app = bundle.app;
    const restricted = restrictedPrincipal(DEFAULT_WORKSPACE_ID);

    const projects = await app.instance.services.project.listProjects(restricted);
    expect(projects.some((project) => project.id === asProjectId("prj_p1_11_inbox"))).toBe(false);
    expectStats(projects, bundle.fixture, {
      zero: [0, 0],
      n99: [0, 0],
      n100: [0, 0],
      n101: [0, 0],
      n199: [0, 0],
      n200: [5, 5],
      n207: [7, 7],
    });

    const detail = await app.instance.services.project.getProject(
      restricted,
      bundle.fixture.projectIds.get("n207")!,
    );
    expect(detail.taskStats).toEqual({
      totalTaskCount: 7,
      completedTaskCount: 7,
    });
  });

  test("complete, move, and delete keep project card and detail stats identical", async () => {
    const bundle = await newFixture();
    app = bundle.app;
    const owner = makeOwnerPrincipal();
    const workspaceId = asWorkspaceId(DEFAULT_WORKSPACE_ID);
    const n207 = bundle.fixture.projectIds.get("n207")!;
    const n199 = bundle.fixture.projectIds.get("n199")!;
    const taskIds = bundle.fixture.taskIdsByProject.get("n207")!;
    const openTaskId = taskIds[0]!;
    const completedTaskId = taskIds[taskIds.length - 1]!;
    const trashedTaskId = taskIds[1]!;

    await app.instance.repos.task.updateTask(workspaceId, asTaskId(openTaskId), { completed: true });
    let listed = await app.instance.services.project.listProjects(owner);
    let detail = await app.instance.services.project.getProject(owner, n207);
    expect(detail.taskStats).toEqual({ totalTaskCount: 207, completedTaskCount: 8 });
    expect(listed.find((project) => project.id === n207)?.taskStats).toEqual(detail.taskStats);

    await app.instance.repos.task.updateTask(workspaceId, asTaskId(completedTaskId), { projectId: n199 });
    listed = await app.instance.services.project.listProjects(owner);
    detail = await app.instance.services.project.getProject(owner, n207);
    expect(detail.taskStats).toEqual({ totalTaskCount: 206, completedTaskCount: 7 });
    expect(listed.find((project) => project.id === n207)?.taskStats).toEqual(detail.taskStats);
    expect(
      (await app.instance.services.project.getProject(owner, n199)).taskStats,
    ).toEqual({ totalTaskCount: 200, completedTaskCount: 5 });

    await app.instance.repos.task.updateTask(workspaceId, asTaskId(trashedTaskId), { trashed: true });
    listed = await app.instance.services.project.listProjects(owner);
    detail = await app.instance.services.project.getProject(owner, n207);
    expect(detail.taskStats).toEqual({ totalTaskCount: 205, completedTaskCount: 7 });
    expect(listed.find((project) => project.id === n207)?.taskStats).toEqual(detail.taskStats);
  });
});
