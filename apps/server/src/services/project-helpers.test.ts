import { afterEach, describe, expect, test } from "bun:test";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { makeOwnerPrincipal, registerAutoCleanup, type TestAppHarness, createTestApp } from "../test/harness.ts";

registerAutoCleanup();

describe("project creation with CJK-only names", () => {
  let app: TestAppHarness | null = null;

  afterEach(async () => {
    await app?.cleanup();
    app = null;
  });

  test("creates three projects in one workspace with unique auto-derived key prefixes", async () => {
    app = await createTestApp({ prefix: "inkade-cjk-project-", inMemory: true });
    const principal = makeOwnerPrincipal();
    const projects = [];

    for (const name of ["中文项目一", "中文项目二", "中文项目三"]) {
      projects.push(
        await app.instance.services.project.createProject(principal, {
          spaceId: DEFAULT_SPACE_IDS.projects,
          name,
        }),
      );
    }

    expect(projects).toHaveLength(3);
    expect(new Set(projects.map((project) => project.keyPrefix)).size).toBe(3);
    expect(projects.map((project) => project.keyPrefix)).toEqual(["PRJ", "PRJ1", "PRJ2"]);
  });
});
