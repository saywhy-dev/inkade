import { describe, expect, test } from "bun:test";
import { asProjectId, asTaskId, type ProjectTaskStats, type ProjectWithTaskStats } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { registerAutoCleanup, startTestServer } from "../../test/harness.ts";
import { seedP1_11Fixture } from "../../test/project-task-stats-fixture.ts";

registerAutoCleanup();

function statsOf(project: ProjectWithTaskStats | undefined): ProjectTaskStats | undefined {
  return project?.taskStats;
}

describe("P1-11 project stats over the real REST API", () => {
  test("GET /projects and /projects/:id return authorized DB counts, stay stable after task mutations, and paginate tasks to 207", async () => {
    const harness = await startTestServer({ prefix: "inkade-p1-11-api-", inMemory: true });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });
    const fixture = await seedP1_11Fixture(harness);
    const n207 = fixture.projectIds.get("n207")!;
    const n199 = fixture.projectIds.get("n199")!;
    const n207Tasks = fixture.taskIdsByProject.get("n207")!;

    const projects = await owner.projects.list();
    expect(statsOf(projects.find((project) => project.id === n207))).toEqual({
      totalTaskCount: 207,
      completedTaskCount: 7,
    });
    expect(statsOf(projects.find((project) => project.id === fixture.projectIds.get("zero")!))).toEqual({
      totalTaskCount: 0,
      completedTaskCount: 0,
    });
    expect(statsOf(await owner.projects.get(n207))).toEqual({
      totalTaskCount: 207,
      completedTaskCount: 7,
    });

    const firstPage = await owner.tasks.listPage({ projectId: n207, includeCompleted: true, limit: 100 });
    expect(firstPage.total).toBe(207);
    expect(firstPage.hasMore).toBe(true);
    expect(firstPage.nextCursor).toBeTruthy();
    const secondPage = await owner.tasks.listPage({
      projectId: n207,
      includeCompleted: true,
      limit: 100,
      cursor: firstPage.nextCursor!,
    });
    expect(secondPage.total).toBe(207);
    expect(secondPage.hasMore).toBe(true);
    expect(secondPage.nextCursor).toBeTruthy();
    const lastPage = await owner.tasks.listPage({
      projectId: n207,
      includeCompleted: true,
      limit: 100,
      cursor: secondPage.nextCursor!,
    });
    expect(lastPage.tasks.map((task) => task.id)).toContain(asTaskId(n207Tasks.at(-1)!));
    expect(lastPage.hasMore).toBe(false);
    expect(lastPage.nextCursor).toBeNull();

    await owner.tasks.complete(asTaskId(n207Tasks[0]!));
    expect(statsOf(await owner.projects.get(n207))).toEqual({
      totalTaskCount: 207,
      completedTaskCount: 8,
    });
    expect(statsOf((await owner.projects.list()).find((project) => project.id === n207))).toEqual({
      totalTaskCount: 207,
      completedTaskCount: 8,
    });

    await owner.tasks.update(asTaskId(n207Tasks.at(-1)!), { projectId: n199 });
    expect(statsOf(await owner.projects.get(n207))).toEqual({
      totalTaskCount: 206,
      completedTaskCount: 7,
    });
    expect(statsOf(await owner.projects.get(n199))).toEqual({
      totalTaskCount: 200,
      completedTaskCount: 5,
    });

    await owner.tasks.delete(asTaskId(n207Tasks[1]!));
    expect(statsOf(await owner.projects.get(n207))).toEqual({
      totalTaskCount: 205,
      completedTaskCount: 7,
    });

    await owner.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      projectId: n207,
      title: "P1-11 created task",
    });
    expect(statsOf(await owner.projects.get(n207))).toEqual({
      totalTaskCount: 206,
      completedTaskCount: 7,
    });

    const restrictedToken = await owner.tokens.create({
      name: "p1-11-restricted",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
        tagAllowlist: ["visible"],
        allowedTrustTiers: ["owner_authored"],
        allowedEntityTypes: ["task", "project"],
      },
    });
    const restricted = createInkadeClient({
      baseUrl: harness.baseUrl,
      token: restrictedToken.rawToken,
    });
    const restrictedProjects = await restricted.projects.list();
    expect(restrictedProjects.some((project) => project.id === asProjectId("prj_p1_11_inbox"))).toBe(false);
    expect(statsOf(restrictedProjects.find((project) => project.id === n207))).toEqual({
      totalTaskCount: 6,
      completedTaskCount: 6,
    });
    expect(statsOf(restrictedProjects.find((project) => project.id === fixture.projectIds.get("n200")!))).toEqual({
      totalTaskCount: 5,
      completedTaskCount: 5,
    });
    expect(statsOf(await restricted.projects.get(n207))).toEqual({
      totalTaskCount: 6,
      completedTaskCount: 6,
    });
  });
});
