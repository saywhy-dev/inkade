import { describe, expect, test } from "bun:test";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createTestApp, registerAutoCleanup } from "../../test/harness.ts";

registerAutoCleanup();

describe("workflow-states list query scoping", () => {
  test("filters by workspace (default), space scope, and project scope", async () => {
    const { instance } = await createTestApp({ inMemory: true, seedMode: "structure_only" });
    const get = (path: string) =>
      instance.fetch(new Request(`http://inkade.test/api/v1${path}`, { method: "GET" }));
    const post = (path: string, body: object) =>
      instance.fetch(
        new Request(`http://inkade.test/api/v1${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
      );

    const projectRes = await post("/projects", {
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "WF Route Test",
      keyPrefix: "WFR",
    });
    expect(projectRes.status).toBe(201);
    const { project } = (await projectRes.json()) as { project: { id: string } };

    const spaceStateRes = await post("/workflow-states", {
      scopeType: "space",
      scopeId: DEFAULT_SPACE_IDS.research,
      name: "Space Queue",
      category: "unstarted",
    });
    expect(spaceStateRes.status).toBe(201);
    const { state: spaceState } = (await spaceStateRes.json()) as { state: { id: string } };

    const projectStateRes = await post("/workflow-states", {
      scopeType: "project",
      scopeId: project.id,
      name: "Project QA",
      category: "started",
    });
    expect(projectStateRes.status).toBe(201);
    const { state: projectState } = (await projectStateRes.json()) as { state: { id: string } };

    const allRes = await get("/workflow-states");
    expect(allRes.status).toBe(200);
    const allIds = ((await allRes.json()) as { states: Array<{ id: string }> }).states.map((s) => s.id);
    expect(allIds).toContain(spaceState.id);
    expect(allIds).toContain(projectState.id);

    const spaceRes = await get(
      `/workflow-states?scopeType=space&scopeId=${DEFAULT_SPACE_IDS.research}`,
    );
    expect(spaceRes.status).toBe(200);
    const spaceIds = ((await spaceRes.json()) as { states: Array<{ id: string }> }).states.map((s) => s.id);
    expect(spaceIds).toContain(spaceState.id);
    expect(spaceIds).not.toContain(projectState.id);

    const projectListRes = await get(`/workflow-states?scopeType=project&scopeId=${project.id}`);
    expect(projectListRes.status).toBe(200);
    const projectIds = (
      (await projectListRes.json()) as { states: Array<{ id: string }> }
    ).states.map((s) => s.id);
    expect(projectIds).toContain(projectState.id);
    expect(projectIds).not.toContain(spaceState.id);

    // scopeType without scopeId must still filter by scopeType.
    const projectOnlyRes = await get("/workflow-states?scopeType=project");
    expect(projectOnlyRes.status).toBe(200);
    const projectOnlyIds = (
      (await projectOnlyRes.json()) as { states: Array<{ id: string }> }
    ).states.map((s) => s.id);
    expect(projectOnlyIds).toEqual([projectState.id]);

    // Mismatched scopeId prefix fails closed with 400 VALIDATION_ERROR.
    expect((await get(`/workflow-states?scopeType=space&scopeId=${project.id}`)).status).toBe(400);
    expect(
      (await get(`/workflow-states?scopeType=project&scopeId=${DEFAULT_SPACE_IDS.research}`)).status,
    ).toBe(400);
  });
});
