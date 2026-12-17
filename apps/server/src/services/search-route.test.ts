import { describe, expect, test } from "bun:test";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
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
