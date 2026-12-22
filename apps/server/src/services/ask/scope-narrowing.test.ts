import { describe, expect, test } from "bun:test";
import { asSpaceId, type AgentStepSource } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";
import {
  narrowScopeByEntities,
  narrowScopeByProject,
  narrowScopeBySavedView,
  narrowScopeByTag,
} from "./scope-narrowing.ts";
import type { AskServiceDeps } from "./types.ts";

registerAutoCleanup();

describe("services/ask/scope-narrowing", () => {
  test("narrowScopeByProject validates presence and loads authorized project", async () => {
    const harness = await createTestApp({ prefix: "inkade-ask-narrow-proj-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const deps: AskServiceDeps = {
      kernel: harness.instance.kernel,
      viewQuery: harness.instance.services.viewQuery,
    } as AskServiceDeps;
    const sources: AgentStepSource[] = [];

    await expectInkadeError(narrowScopeByProject(deps, owner, undefined, sources), {
      status: 400,
      code: "VALIDATION_ERROR",
    });

    const project = await harness.instance.services.project.createProject(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "Search Project",
    });
    const narrowed = await narrowScopeByProject(deps, owner, project.id, sources);
    expect(narrowed.projectId).toBe(project.id);
    expect(sources).toEqual([{ label: "Search Project", kind: "space" }]);
  });

  test("narrowScopeByEntities handles document, task, project, comment, unknown types, and 6-source cap", async () => {
    const harness = await createTestApp({ prefix: "inkade-ask-narrow-ent-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const allSpaces = await harness.instance.kernel.getCachedWorkspaceSpaces(owner.workspaceId);
    const deps: AskServiceDeps = {
      kernel: harness.instance.kernel,
      viewQuery: harness.instance.services.viewQuery,
    } as AskServiceDeps;

    const docs = [];
    for (let i = 0; i < 7; i += 1) {
      docs.push(
        await harness.instance.services.document.createDocument(owner, {
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: `Narrow Doc ${i}`,
          contentMarkdown: "body",
        }),
      );
    }
    const task = await harness.instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Narrow Task",
    });
    const project = await harness.instance.services.project.createProject(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "Narrow Project",
    });
    const comment = await harness.instance.kernel.object.createComment(owner.workspaceId, {
      targetType: "document",
      targetId: docs[0]!.id,
      spaceId: DEFAULT_SPACE_IDS.research,
      anchorKind: "entity",
      bodyMarkdown: "Active comment",
      authorType: "human",
      authorName: "Owner",
    });

    const sources: AgentStepSource[] = [];
    const mixed = await narrowScopeByEntities(
      deps,
      owner,
      {
        mode: "entities",
        entities: [
          ...docs.map((d) => ({ entityType: "document" as const, entityId: d.id })),
          { entityType: "task", entityId: task.id },
          { entityType: "project", entityId: project.id },
          { entityType: "entity_comment", entityId: comment.id },
        ],
      },
      allSpaces,
      sources,
    );
    expect(mixed.explicitDocs).toHaveLength(7);
    expect(mixed.explicitTasks.map((t) => t.id)).toEqual([task.id]);
    expect(mixed.explicitProjects.map((p) => p.id)).toEqual([project.id]);
    expect(mixed.inferredEntityType).toBeUndefined();
    expect(sources).toHaveLength(6);

    const docOnly = await narrowScopeByEntities(
      deps,
      owner,
      { mode: "entities", documentIds: [docs[0]!.id] },
      allSpaces,
      [],
    );
    expect(docOnly.inferredEntityType).toBe("document");

    await harness.instance.kernel.object.deleteComment(owner.workspaceId, comment.id);
    await expectInkadeError(
      narrowScopeByEntities(
        deps,
        owner,
        { mode: "entities", entities: [{ entityType: "entity_comment", entityId: comment.id }] },
        allSpaces,
        [],
      ),
      { status: 404, code: "NOT_FOUND" },
    );

    await expectInkadeError(
      narrowScopeByEntities(
        deps,
        owner,
        { mode: "entities", entities: [{ entityType: "space", entityId: DEFAULT_SPACE_IDS.research }] },
        allSpaces,
        [],
      ),
      { status: 404, code: "NOT_FOUND" },
    );
  });

  test("narrowScopeBySavedView and narrowScopeByTag support documents, tasks, projects, and missing views", async () => {
    const harness = await createTestApp({ prefix: "inkade-ask-narrow-view-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const allSpaces = await harness.instance.kernel.getCachedWorkspaceSpaces(owner.workspaceId);
    const deps: AskServiceDeps = {
      kernel: harness.instance.kernel,
      viewQuery: harness.instance.services.viewQuery,
    } as AskServiceDeps;

    const doc = await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Tagged Doc",
      contentMarkdown: "body",
      tags: ["scope-tag"],
    });
    const task = await harness.instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Tagged Task",
      tags: ["scope-tag"],
    });
    const project = await harness.instance.services.project.createProject(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "Tagged Project",
    });

    await expectInkadeError(narrowScopeBySavedView(deps, owner, "svw_missing"), {
      status: 404,
      code: "NOT_FOUND",
    });

    const docView = await harness.instance.kernel.object.createSavedView(owner.workspaceId, {
      name: "Doc View",
      filter: { target: "documents", spaceId: DEFAULT_SPACE_IDS.research, tag: "scope-tag" },
    });
    const taskView = await harness.instance.kernel.object.createSavedView(owner.workspaceId, {
      name: "Task View",
      filter: { target: "tasks", spaceId: DEFAULT_SPACE_IDS.research, tag: "scope-tag" },
    });
    const projView = await harness.instance.kernel.object.createSavedView(owner.workspaceId, {
      name: "Project View",
      filter: { target: "projects", spaceId: DEFAULT_SPACE_IDS.research },
    });

    const docRes = await narrowScopeBySavedView(deps, owner, docView.id);
    expect(docRes.inferredEntityType).toBe("document");
    expect(docRes.narrowedEntityIds.has(doc.id)).toBe(true);

    const taskRes = await narrowScopeBySavedView(deps, owner, taskView.id);
    expect(taskRes.inferredEntityType).toBe("task");
    expect(taskRes.narrowedEntityIds.has(task.id)).toBe(true);

    const projRes = await narrowScopeBySavedView(deps, owner, projView.id);
    expect(projRes.inferredEntityType).toBe("project");
    expect(projRes.narrowedEntityIds.has(project.id)).toBe(true);

    const sources: AgentStepSource[] = [];
    expect(
      await narrowScopeByTag(deps, owner, { mode: "tag" }, allSpaces, "*", "document", sources),
    ).toBeUndefined();
    expect(
      await narrowScopeByTag(
        deps,
        owner,
        { mode: "tag", tag: "scope-tag" },
        allSpaces,
        new Set([DEFAULT_SPACE_IDS.research]),
        "task",
        sources,
      ),
    ).toBeUndefined();
    const docTagSet = await narrowScopeByTag(
      deps,
      owner,
      { mode: "tag", tag: "scope-tag" },
      allSpaces,
      new Set([asSpaceId(DEFAULT_SPACE_IDS.research)]),
      "document",
      sources,
    );
    expect(docTagSet?.has(doc.id)).toBe(true);
    expect(sources.some((s) => s.label === "#scope-tag")).toBe(true);
  });
});
