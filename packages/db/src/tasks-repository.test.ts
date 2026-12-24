import { describe, expect, it } from "bun:test";
import { and, eq, inArray } from "drizzle-orm";
import {
  asProjectMilestoneId,
  asSavedViewId,
  asSpaceId,
  asTaskId,
  asThreadBindingId,
  asUserId,
  asWorkspaceId,
  computeGuidanceContentHash,
  createId,
  encodeFilterRulesToParam,
  ID_PREFIXES,
  InkadeError,
  type TaskId,
} from "@inkade/core";
import { createSqliteDatabase } from "./client.ts";
import { createInkadeDbKernel } from "./repositories/sqlite/index.ts";
import {
  adeThreadBindings,
  objectBlobs,
  entityChunks,
  entityComments,
  entityLinks,
  entityPropertyIndex,
  objects,
  entityTags,
  focusSessions,
  searchIndex,
  syncChangelog,
  taskAssignments,
  taskReminders,
  taskSequenceCounters,
  tasks,
  threadWakeEvents,
  workspaces,
} from "./schema/sqlite.ts";

function setupWorkItemsEnv() {
  const { sqlite, db } = createSqliteDatabase(":memory:");
  const kernel = createInkadeDbKernel(sqlite, db);
  const ts = "2026-04-12T00:00:00.000Z";
  const wsId = asWorkspaceId("ws_tasks_test");
  const ownerId = asUserId("usr_owner");

  db.insert(workspaces)
    .values({
      id: wsId,
      slug: "tasks-test",
      name: "Tasks Test Workspace",
      ownerUserId: ownerId,
      createdAt: ts,
      updatedAt: ts,
    })
    .run();

  const spaceRepo = kernel.workspaceAuth;
  const workflowRepo = kernel.work;
  const projectRepo = kernel.work;
  const taskRepo = kernel.work;
  const reminderRepo = kernel.work;
  const focusRepo = kernel.work;
  const assignmentRepo = kernel.work;
  const savedViewRepo = kernel.object;
  const docRepo = kernel.proseTree;
  const bindingRepo = kernel.object;
  const tagRepo = kernel.object;
  const linkRepo = kernel.object;
  const attachmentRepo = kernel.blob;
  const entityAttachmentRepo = kernel.blob;
  const commentRepo = kernel.object;
  const propertyRepo = kernel.object;
  const ragRepo = kernel.searchRag;
  const wakeRepo = kernel.object;

  return {
    sqlite,
    db,
    wsId,
    ownerId,
    spaceRepo,
    workflowRepo,
    projectRepo,
    taskRepo,
    reminderRepo,
    focusRepo,
    assignmentRepo,
    savedViewRepo,
    docRepo,
    bindingRepo,
    tagRepo,
    linkRepo,
    attachmentRepo,
    entityAttachmentRepo,
    commentRepo,
    propertyRepo,
    ragRepo,
    wakeRepo,
  };
}

async function seedTwoSpaces(env: ReturnType<typeof setupWorkItemsEnv>) {
  const spaceA = await env.spaceRepo.createSpace(env.wsId, {
    slug: "eng",
    name: "Engineering",
  });
  const spaceB = await env.spaceRepo.createSpace(env.wsId, {
    slug: "ops",
    name: "Operations",
  });
  const states = await env.workflowRepo.ensureWorkspaceDefaultStates(env.wsId);
  return { spaceA, spaceB, states };
}

function getInkadeErrorCode(err: unknown): string | null {
  return err instanceof InkadeError ? err.code : null;
}

describe("WorkflowStateRepo", () => {
  it("seeds canonical defaults idempotently and manages unique defaults across scopes", async () => {
    const env = setupWorkItemsEnv();
    try {
      const { spaceA, states } = await seedTwoSpaces(env);
      expect(states.length).toBe(6);
      const todo = states.find((s) => s.category === "unstarted");
      expect(todo?.isDefault).toBe(true);

      const secondSeed = await env.workflowRepo.ensureWorkspaceDefaultStates(env.wsId);
      expect(secondSeed.map((s) => s.id)).toEqual(states.map((s) => s.id));

      const project = await env.projectRepo.createProject(env.wsId, {
        spaceId: spaceA.id,
        slug: "core",
        keyPrefix: "COR",
        name: "Core",
      });

      const spaceState1 = await env.workflowRepo.createWorkflowState(env.wsId, {
        scopeType: "space",
        scopeId: spaceA.id,
        name: "Review",
        category: "started",
        color: "amber",
        isDefault: true,
      });
      expect(spaceState1.isDefault).toBe(true);

      const spaceState2 = await env.workflowRepo.createWorkflowState(env.wsId, {
        scopeType: "space",
        scopeId: spaceA.id,
        name: "Queued",
        category: "unstarted",
        color: "indigo",
        isDefault: true,
      });
      const refreshed1 = await env.workflowRepo.getWorkflowStateById(env.wsId, spaceState1.id);
      expect(refreshed1?.isDefault).toBe(false);
      expect(spaceState2.position).toBe(spaceState1.position + 10);

      // Workspace default remains intact when space default swaps
      const wsDefault = await env.workflowRepo.getDefaultWorkflowState(env.wsId);
      expect(wsDefault?.id).toBe(todo?.id);

      // Project scope takes precedence over space and workspace
      const prjState = await env.workflowRepo.createWorkflowState(env.wsId, {
        scopeType: "project",
        scopeId: project.id,
        name: "Build",
        category: "started",
        color: "blue",
        position: 5,
        isDefault: true,
      });
      const resolvedDefault = await env.workflowRepo.getDefaultWorkflowState(env.wsId, {
        spaceId: spaceA.id,
        projectId: project.id,
      });
      expect(resolvedDefault?.id).toBe(prjState.id);

      // Duplicate exact name and duplicate position rejected
      let dupNameCode: string | null = null;
      try {
        await env.workflowRepo.createWorkflowState(env.wsId, {
          scopeType: "project",
          scopeId: project.id,
          name: "Build",
          category: "started",
          color: "blue",
          position: 15,
        });
      } catch (err) {
        dupNameCode = getInkadeErrorCode(err);
      }
      expect(dupNameCode).toBe("CONFLICT");

      let dupPosCode: string | null = null;
      try {
        await env.workflowRepo.createWorkflowState(env.wsId, {
          scopeType: "project",
          scopeId: project.id,
          name: "Deploy",
          category: "started",
          color: "blue",
          position: 5,
        });
      } catch (err) {
        dupPosCode = getInkadeErrorCode(err);
      }
      expect(dupPosCode).toBe("CONFLICT");

      // Update default flag atomically swaps sibling default
      await env.workflowRepo.updateWorkflowState(env.wsId, spaceState1.id, {
        name: "Ready Review",
        isDefault: true,
      });
      const afterSwap1 = await env.workflowRepo.getWorkflowStateById(env.wsId, spaceState1.id);
      const afterSwap2 = await env.workflowRepo.getWorkflowStateById(env.wsId, spaceState2.id);
      expect(afterSwap1?.isDefault).toBe(true);
      expect(afterSwap1?.name).toBe("Ready Review");
      expect(afterSwap2?.isDefault).toBe(false);
    } finally {
      env.sqlite.close();
    }
  });

  it("deleteWithFallback migrates active/trashed tasks, clears cancelRevertStatusId, and guards scope", async () => {
    const env = setupWorkItemsEnv();
    try {
      const { spaceA, spaceB, states } = await seedTwoSpaces(env);
      const todo = states.find((s) => s.category === "unstarted");
      const done = states.find((s) => s.category === "completed");
      if (!todo || !done) throw new Error("Expected seeded states");

      const spaceStateA = await env.workflowRepo.createWorkflowState(env.wsId, {
        scopeType: "space",
        scopeId: spaceA.id,
        name: "Triaging",
        category: "started",
        color: "amber",
      });
      const spaceStateB = await env.workflowRepo.createWorkflowState(env.wsId, {
        scopeType: "space",
        scopeId: spaceB.id,
        name: "OpsOnly",
        category: "started",
        color: "rose",
      });

      const activeTask = await env.taskRepo.createTask(env.wsId, {
        spaceId: spaceA.id,
        title: "Active triage task",
        statusId: spaceStateA.id,
      });
      const trashedTask = await env.taskRepo.createTask(env.wsId, {
        spaceId: spaceA.id,
        title: "Trashed triage task",
        statusId: spaceStateA.id,
      });
      await env.taskRepo.trashTaskTree(env.wsId, trashedTask.id);

      // Another task references spaceStateA as cancelRevertStatusId
      const binding = await env.bindingRepo.upsertThreadBinding(env.wsId, {
        target: { entityType: "task", entityId: activeTask.id },
        adeKind: "codex",
        externalThreadId: "thr_revert_test",
        title: "Revert test thread",
      });
      const delegated = await env.taskRepo.createTask(env.wsId, {
        spaceId: spaceA.id,
        title: "Delegated task",
        statusId: todo.id,
      });
      await env.taskRepo.setTaskDelegation(env.wsId, delegated.id, {
        bindingId: binding.id,
        nextStatusId: done.id,
        cancelRevertStatusId: spaceStateA.id,
      });

      // Validation guards on deleteWithFallback
      let selfErr: string | null = null;
      try {
        await env.workflowRepo.deleteWithFallback(env.wsId, spaceStateA.id, spaceStateA.id);
      } catch (err) {
        selfErr = getInkadeErrorCode(err);
      }
      expect(selfErr).toBe("VALIDATION_ERROR");

      let crossScopeErr: string | null = null;
      try {
        await env.workflowRepo.deleteWithFallback(env.wsId, spaceStateA.id, spaceStateB.id);
      } catch (err) {
        crossScopeErr = getInkadeErrorCode(err);
      }
      expect(crossScopeErr).toBe("VALIDATION_ERROR");

      // Valid fallback to workspace-level state
      const result = await env.workflowRepo.deleteWithFallback(env.wsId, spaceStateA.id, todo.id);
      expect(result.migratedTasks).toBe(2);
      expect(await env.workflowRepo.getWorkflowStateById(env.wsId, spaceStateA.id)).toBeNull();

      const migratedActive = await env.taskRepo.getTaskById(env.wsId, activeTask.id);
      expect(migratedActive?.statusId).toBe(todo.id);
      expect(migratedActive?.version).toBe(activeTask.version + 1);

      const migratedTrashed = await env.taskRepo.getTaskById(env.wsId, trashedTask.id);
      expect(migratedTrashed?.statusId).toBe(todo.id);

      const updatedDelegated = await env.taskRepo.getTaskById(env.wsId, delegated.id);
      expect(updatedDelegated?.cancelRevertStatusId).toBeNull();

      // Trashed tasks must NOT emit "put" changelog entries during migration
      const putLogs = env.db
        .select()
        .from(syncChangelog)
        .where(and(eq(syncChangelog.workspaceId, env.wsId), eq(syncChangelog.entityId, trashedTask.id)))
        .all();
      expect(putLogs.at(-1)?.op).toBe("del");
    } finally {
      env.sqlite.close();
    }
  });
});

describe("ProjectRepo, ProjectMilestones & SavedViewRepo", () => {
  it("enforces unique slug/keyPrefix, owner-attested guidanceDocId, and full Milestone + Project lifecycle", async () => {
    const env = setupWorkItemsEnv();
    try {
      const { spaceA, spaceB } = await seedTwoSpaces(env);

      // Unattested doc cannot serve as guidanceDocId
      const draftDoc = await env.docRepo.createDocument(env.wsId, {
        spaceId: spaceA.id,
        kind: "article",
        title: "Agent Playbook",
        contentMarkdown: "Rule 1",
      });
      const editedDraft = await env.docRepo.updateDocument(
        env.wsId,
        draftDoc.id,
        { contentMarkdown: "Edited by agent" },
        { trustTier: "agent_authored" },
      );

      let unattestedErr: string | null = null;
      try {
        await env.projectRepo.createProject(env.wsId, {
          spaceId: spaceA.id,
          slug: "alpha",
          keyPrefix: "ALP",
          name: "Alpha",
          guidanceDocId: draftDoc.id,
        });
      } catch (err) {
        unattestedErr = getInkadeErrorCode(err);
      }
      expect(unattestedErr).toBe("VALIDATION_ERROR");

      const attested = await env.docRepo.attestDocumentOwner(env.wsId, draftDoc.id, {
        attestedBy: env.ownerId,
        attestedHash: computeGuidanceContentHash(editedDraft.title, editedDraft.contentMarkdown),
      });
      expect(attested.trustTier).toBe("owner_authored");

      const project = await env.projectRepo.createProject(env.wsId, {
        spaceId: spaceA.id,
        slug: "alpha",
        keyPrefix: "ALP",
        name: "Alpha Platform",
        summary: "Core infra",
        guidanceDocId: attested.id,
        descriptionDocId: attested.id,
      });

      expect((await env.projectRepo.getProjectBySlug(env.wsId, "ALPHA"))?.id).toBe(project.id);
      expect((await env.projectRepo.getProjectByKeyPrefix(env.wsId, "alp"))?.id).toBe(project.id);

      // Verify objects & FTS registration
      const rootRow = env.db
        .select()
        .from(objects)
        .where(and(eq(objects.typeId, "project"), eq(objects.id, project.id)))
        .get();
      expect(rootRow?.spaceId).toBe(spaceA.id);

      // Duplicate keyPrefix or slug conflicts
      let dupPrefixErr: string | null = null;
      try {
        await env.projectRepo.createProject(env.wsId, {
          spaceId: spaceA.id,
          slug: "alpha-2",
          keyPrefix: "ALP",
          name: "Alpha Two",
        });
      } catch (err) {
        dupPrefixErr = getInkadeErrorCode(err);
      }
      expect(dupPrefixErr).toBe("CONFLICT");

      // Version conflict & space update
      let verErr: string | null = null;
      try {
        await env.projectRepo.updateProject(env.wsId, project.id, {
          name: "Nope",
          expectedVersion: 99,
        });
      } catch (err) {
        verErr = getInkadeErrorCode(err);
      }
      expect(verErr).toBe("VERSION_CONFLICT");

      const moved = await env.projectRepo.updateProject(env.wsId, project.id, {
        spaceId: spaceB.id,
        name: "Alpha Renamed",
        properties: { tier: 1 },
        expectedVersion: 1,
      });
      expect(moved.spaceId).toBe(spaceB.id);
      expect(moved.properties).toEqual({ tier: 1 });

      const archived = await env.projectRepo.archiveProject(env.wsId, project.id);
      expect(archived.archivedAt).not.toBeNull();
      expect((await env.projectRepo.listProjects(env.wsId)).length).toBe(0);
      expect((await env.projectRepo.listProjects(env.wsId, { includeArchived: true })).length).toBe(1);

      // Milestones CRUD
      const m1 = await env.projectRepo.createMilestone(env.wsId, project.id, {
        name: "M1 Kernel",
        description: "First milestone",
        targetDate: "2026-06-01",
        sortOrder: 0,
      });
      const m2 = await env.projectRepo.createMilestone(env.wsId, project.id, {
        name: "M2 Polish",
        sortOrder: 1,
      });
      expect((await env.projectRepo.listMilestones(env.wsId, project.id)).map((m) => m.id)).toEqual([
        m1.id,
        m2.id,
      ]);

      const m1Done = await env.projectRepo.updateMilestone(env.wsId, m1.id, {
        completed: true,
        expectedVersion: 1,
      });
      expect(m1Done.completedAt).not.toBeNull();
      const m1Reopen = await env.projectRepo.updateMilestone(env.wsId, m1.id, {
        completed: false,
      });
      expect(m1Reopen.completedAt).toBeNull();
      await env.projectRepo.deleteMilestone(env.wsId, m2.id);
      expect(await env.projectRepo.getMilestoneById(env.wsId, m2.id)).toBeNull();

      // Project deletion blocked if task exists
      const blockerTask = await env.taskRepo.createTask(env.wsId, {
        spaceId: spaceB.id,
        projectId: project.id,
        milestoneId: m1.id,
        title: "Blocks delete",
      });
      let deleteBlockedErr: string | null = null;
      try {
        await env.projectRepo.deleteProject(env.wsId, project.id);
      } catch (err) {
        deleteBlockedErr = getInkadeErrorCode(err);
      }
      expect(deleteBlockedErr).toBe("CONFLICT");

      await env.taskRepo.hardDeleteTaskTree(env.wsId, blockerTask.id);
      await env.projectRepo.deleteProject(env.wsId, project.id);
      expect(await env.projectRepo.getProjectById(env.wsId, project.id)).toBeNull();
    } finally {
      env.sqlite.close();
    }
  });

  it("[P0-1] updateMilestone and deleteMilestone enforce optional projectId ownership guard in SQL WHERE", async () => {
    const env = setupWorkItemsEnv();
    try {
      const spacePub = await env.spaceRepo.createSpace(env.wsId, { name: "Pub" });
      const spaceSec = await env.spaceRepo.createSpace(env.wsId, { name: "Sec" });
      const prjPub = await env.projectRepo.createProject(env.wsId, {
        spaceId: spacePub.id,
        name: "PubPrj",
        slug: "pub-prj",
        keyPrefix: "PUB",
      });
      const prjSec = await env.projectRepo.createProject(env.wsId, {
        spaceId: spaceSec.id,
        name: "SecPrj",
        slug: "sec-prj",
        keyPrefix: "SEC",
      });
      const msSec = await env.projectRepo.createMilestone(env.wsId, prjSec.id, { name: "Secret Milestone" });

      let updateErr: string | null = null;
      try {
        await env.projectRepo.updateMilestone(env.wsId, msSec.id, { name: "Hijacked" }, { projectId: prjPub.id });
      } catch (err) {
        updateErr = getInkadeErrorCode(err);
      }
      expect(updateErr).toBe("NOT_FOUND");

      let deleteErr: string | null = null;
      try {
        await env.projectRepo.deleteMilestone(env.wsId, msSec.id, { projectId: prjPub.id });
      } catch (err) {
        deleteErr = getInkadeErrorCode(err);
      }
      expect(deleteErr).toBe("NOT_FOUND");

      const stillIntact = await env.projectRepo.getMilestoneById(env.wsId, msSec.id);
      expect(stillIntact?.name).toBe("Secret Milestone");

      const updated = await env.projectRepo.updateMilestone(
        env.wsId,
        msSec.id,
        { name: "Renamed Legit" },
        { projectId: prjSec.id },
      );
      expect(updated.name).toBe("Renamed Legit");
      await env.projectRepo.deleteMilestone(env.wsId, msSec.id, { projectId: prjSec.id });
      expect(await env.projectRepo.getMilestoneById(env.wsId, msSec.id)).toBeNull();
    } finally {
      env.sqlite.close();
    }
  });

  it("SavedViewRepo handles targetEntityType filtering, displayMode derivation, and nullable JSON patches", async () => {
    const env = setupWorkItemsEnv();
    try {
      const taskBoard = await env.savedViewRepo.createSavedView(env.wsId, {
        targetEntityType: "task",
        name: "Sprint Board",
        filter: { target: "tasks", viewMode: "board" },
        visibleColumns: ["taskKey", "title", "statusId"],
        columnWidths: { title: 280 },
        sortRules: [{ field: "priority", dir: "asc" }],
      });
      const projView = await env.savedViewRepo.createSavedView(env.wsId, {
        name: "Projects Table",
        filter: { target: "projects", viewMode: "table" },
      });
      const docView = await env.savedViewRepo.createSavedView(env.wsId, {
        name: "All Docs",
        filter: {},
      });

      expect(taskBoard.displayMode).toBe("board");
      expect(projView.targetEntityType).toBe("project");
      expect(projView.displayMode).toBe("table");
      expect(docView.targetEntityType).toBe("document");
      expect(docView.displayMode).toBe("grid");

      const taskOnly = await env.savedViewRepo.listSavedViews(env.wsId, {
        targetEntityType: "task",
      });
      expect(taskOnly.map((v) => v.id)).toEqual([taskBoard.id]);

      const patched = await env.savedViewRepo.updateSavedView(env.wsId, taskBoard.id, {
        name: "Sprint Grid",
        displayMode: "grid",
        visibleColumns: null,
        columnWidths: null,
        sortRules: null,
        groupByField: "statusId",
      });
      expect(patched.visibleColumns).toBeNull();
      expect(patched.columnWidths).toBeNull();
      expect(patched.sortRules).toBeNull();
      expect(patched.groupByField).toBe("statusId");

      await env.savedViewRepo.deleteSavedView(env.wsId, projView.id);
      expect(await env.savedViewRepo.getSavedViewById(env.wsId, projView.id)).toBeNull();

      let notFoundErr: string | null = null;
      try {
        await env.savedViewRepo.deleteSavedView(env.wsId, asSavedViewId(createId(ID_PREFIXES.savedView)));
      } catch (err) {
        notFoundErr = getInkadeErrorCode(err);
      }
      expect(notFoundErr).toBe("NOT_FOUND");
    } finally {
      env.sqlite.close();
    }
  });
});

describe("TaskRepo: sequence allocation fuzz, quick syntax, hierarchy cycles & frozen keys", () => {
  it("runs 1000 concurrent sequence allocations/tasks without duplicates and keeps taskKey immutable across project moves", async () => {
    const env = setupWorkItemsEnv();
    try {
      const { spaceA } = await seedTwoSpaces(env);
      const projA = await env.projectRepo.createProject(env.wsId, {
        spaceId: spaceA.id,
        slug: "alpha-seq",
        keyPrefix: "ALP",
        name: "Alpha Seq",
      });
      const projB = await env.projectRepo.createProject(env.wsId, {
        spaceId: spaceA.id,
        slug: "beta-seq",
        keyPrefix: "BET",
        name: "Beta Seq",
      });

      const seenSeq = new Set<number>();
      const seenKeys = new Set<string>();
      const totalRounds = 1000;
      const batchSize = 50;

      for (let start = 0; start < totalRounds; start += batchSize) {
        const allocations = await Promise.all(
          Array.from({ length: batchSize }, (_, offset) => {
            const idx = start + offset;
            const pid = idx % 3 === 0 ? projA.id : idx % 3 === 1 ? projB.id : null;
            return env.taskRepo.allocateTaskSequence(env.wsId, pid);
          }),
        );
        for (let offset = 0; offset < allocations.length; offset += 1) {
          const idx = start + offset;
          const alloc = allocations[offset]!;
          expect(seenSeq.has(alloc.sequenceNumber)).toBe(false);
          expect(seenKeys.has(alloc.taskKey)).toBe(false);
          seenSeq.add(alloc.sequenceNumber);
          seenKeys.add(alloc.taskKey);
          const expectedPrefix = idx % 3 === 0 ? "ALP" : idx % 3 === 1 ? "BET" : "TSK";
          expect(alloc.taskKey).toBe(`${expectedPrefix}-${alloc.sequenceNumber}`);
        }
      }

      expect(seenSeq.size).toBe(1000);
      const counterRow = env.db
        .select()
        .from(taskSequenceCounters)
        .where(eq(taskSequenceCounters.workspaceId, env.wsId))
        .get();
      expect(counterRow?.nextSeq).toBe(1000);

      // Frozen key immutability across project changes
      const frozenTask = await env.taskRepo.createTask(env.wsId, {
        spaceId: spaceA.id,
        projectId: projA.id,
        title: "Immutable key task",
      });
      expect(frozenTask.sequenceNumber).toBe(1001);
      expect(frozenTask.taskKey).toBe("ALP-1001");

      const movedToB = await env.taskRepo.updateTask(env.wsId, frozenTask.id, {
        projectId: projB.id,
      });
      expect(movedToB.taskKey).toBe("ALP-1001");
      expect(movedToB.sequenceNumber).toBe(1001);

      const detached = await env.taskRepo.updateTask(env.wsId, frozenTask.id, {
        projectId: null,
      });
      expect(detached.taskKey).toBe("ALP-1001");
      expect((await env.taskRepo.getTaskByKey(env.wsId, "ALP-1001"))?.id).toBe(frozenTask.id);
    } finally {
      env.sqlite.close();
    }
  });

  it("handles parseQuickTaskSyntax overrides, explicit repo options, and validation boundaries", async () => {
    const env = setupWorkItemsEnv();
    try {
      const { spaceA, spaceB, states } = await seedTwoSpaces(env);
      const done = states.find((s) => s.category === "completed")!;
      const canceled = states.find((s) => s.category === "canceled")!;
      const projectA = await env.projectRepo.createProject(env.wsId, {
        spaceId: spaceA.id,
        slug: "p-a",
        keyPrefix: "PRA",
        name: "Project A",
      });
      const spaceBState = await env.workflowRepo.createWorkflowState(env.wsId, {
        scopeType: "space",
        scopeId: spaceB.id,
        name: "Ops Review",
        category: "started",
        color: "amber",
      });

      // Quick syntax extraction with explicit field override
      const parsedTask = await env.taskRepo.createTask(
        env.wsId,
        {
          spaceId: spaceA.id,
          projectId: projectA.id,
          title: "Ship release !p1 #ops #urgent today",
          priority: "p4",
          tags: ["manual"],
          parseQuickSyntax: true,
          referenceDate: "2026-04-12",
          properties: { storyPoints: 5 },
        },
        {
          id: asTaskId("tsk_explicit_1"),
          sequenceNumber: 25,
          reporterId: env.ownerId,
          trustTier: "owner_authored",
          statusId: done.id,
        },
      );
      expect(parsedTask.id).toBe(asTaskId("tsk_explicit_1"));
      expect(parsedTask.sequenceNumber).toBe(25);
      expect(parsedTask.taskKey).toBe("PRA-25");
      expect(parsedTask.priority).toBe("p4");
      expect(parsedTask.scheduledDate).toBe("2026-04-12");
      expect(parsedTask.completedAt).not.toBeNull();
      expect(parsedTask.canceledAt).toBeNull();
      expect(parsedTask.properties).toEqual({ storyPoints: 5 });
      expect(parsedTask.tags).toEqual(["manual", "ops", "urgent"]);

      // Quick syntax without override uses extracted priority/due/recurrence + explicit schedule fields variant
      const quickExtracted = await env.taskRepo.createTask(env.wsId, {
        spaceId: spaceA.id,
        title: "Inbox triage !p2 weekly 9:00-9:30 due:2026-04-20",
        parseQuickSyntax: true,
        referenceDate: "2026-04-12",
      });
      expect(quickExtracted.priority).toBe("p2");
      expect(quickExtracted.recurrenceRule).toBe("weekly");
      expect(quickExtracted.dueDate).toBe("2026-04-20");

      const explicitAllSchedule = await env.taskRepo.createTask(env.wsId, {
        spaceId: spaceA.id,
        title: "Explicit slots",
        scheduledDate: "2026-04-13",
        scheduledSlot: "afternoon",
        scheduledStartMin: 840,
        durationMin: 60,
        dueDate: "2026-04-14",
        dueTimeMin: 1020,
        recurrenceRule: "daily",
      });
      expect(explicitAllSchedule.scheduledSlot).toBe("afternoon");
      expect(explicitAllSchedule.scheduledStartMin).toBe(840);
      expect(explicitAllSchedule.durationMin).toBe(60);
      expect(explicitAllSchedule.dueTimeMin).toBe(1020);
      expect(explicitAllSchedule.recurrenceRule).toBe("daily");

      // parseQuickSyntax: false preserves raw text and default none priority
      const literalTask = await env.taskRepo.createTask(
        env.wsId,
        {
          spaceId: spaceA.id,
          title: "Keep !p1 #raw literal",
          parseQuickSyntax: false,
        },
        { statusId: canceled.id },
      );
      expect(literalTask.title).toBe("Keep !p1 #raw literal");
      expect(literalTask.priority).toBe("none");
      expect(literalTask.canceledAt).not.toBeNull();
      expect(literalTask.sequenceNumber).toBe(28);

      // Negative scope validations: space != project.spaceId & out-of-scope statusId & wrong milestone
      let spaceMismatchErr: string | null = null;
      try {
        await env.taskRepo.createTask(env.wsId, {
          spaceId: spaceB.id,
          projectId: projectA.id,
          title: "Cross-space invalid",
        });
      } catch (err) {
        spaceMismatchErr = getInkadeErrorCode(err);
      }
      expect(spaceMismatchErr).toBe("VALIDATION_ERROR");

      let statusScopeErr: string | null = null;
      try {
        await env.taskRepo.createTask(env.wsId, {
          spaceId: spaceA.id,
          title: "Cross-space status",
          statusId: spaceBState.id,
        });
      } catch (err) {
        statusScopeErr = getInkadeErrorCode(err);
      }
      expect(statusScopeErr).toBe("VALIDATION_ERROR");

      let milestoneErr: string | null = null;
      try {
        await env.taskRepo.createTask(env.wsId, {
          spaceId: spaceA.id,
          milestoneId: asProjectMilestoneId("mls_missing"),
          title: "Orphan milestone",
        });
      } catch (err) {
        milestoneErr = getInkadeErrorCode(err);
      }
      expect(milestoneErr).toBe("VALIDATION_ERROR");
    } finally {
      env.sqlite.close();
    }
  });

  it("persists scheduledEndDate spans, clears them with scheduledDate, and rejects inverted ranges", async () => {
    const env = setupWorkItemsEnv();
    try {
      const { spaceA } = await seedTwoSpaces(env);

      const spanned = await env.taskRepo.createTask(env.wsId, {
        spaceId: spaceA.id,
        title: "Design sprint",
        scheduledDate: "2026-05-04",
        scheduledEndDate: "2026-05-08",
      });
      expect(spanned.scheduledEndDate).toBe("2026-05-08");

      // The value round-trips through the single Drizzle baseline column, not just the mapper.
      const rawRow = env.db
        .select({ scheduledEndDate: tasks.scheduledEndDate })
        .from(tasks)
        .where(eq(tasks.id, spanned.id))
        .get();
      expect(rawRow?.scheduledEndDate).toBe("2026-05-08");

      const reloaded = await env.taskRepo.getTaskById(env.wsId, spanned.id);
      expect(reloaded?.scheduledEndDate).toBe("2026-05-08");
      const listed = await env.taskRepo.listTasks(env.wsId, { scheduledDate: "2026-05-04" });
      expect(listed.tasks.find((t) => t.id === spanned.id)?.scheduledEndDate).toBe("2026-05-08");

      const rescheduled = await env.taskRepo.rescheduleTask(env.wsId, {
        taskId: spanned.id,
        scheduledDate: "2026-05-06",
        scheduledEndDate: "2026-05-09",
      });
      expect(rescheduled.scheduledDate).toBe("2026-05-06");
      expect(rescheduled.scheduledEndDate).toBe("2026-05-09");

      // Explicitly clearing only the end date keeps the span's start date.
      const endCleared = await env.taskRepo.updateTask(env.wsId, spanned.id, {
        scheduledEndDate: null,
      });
      expect(endCleared.scheduledDate).toBe("2026-05-06");
      expect(endCleared.scheduledEndDate).toBeNull();

      // A reschedule without an end date keeps the existing span end when it stays valid.
      await env.taskRepo.updateTask(env.wsId, spanned.id, { scheduledEndDate: "2026-05-09" });
      const shiftedSpan = await env.taskRepo.rescheduleTask(env.wsId, {
        taskId: spanned.id,
        scheduledDate: "2026-05-07",
      });
      expect(shiftedSpan.scheduledDate).toBe("2026-05-07");
      expect(shiftedSpan.scheduledEndDate).toBe("2026-05-09");

      let updateInverted: string | null = null;
      try {
        await env.taskRepo.updateTask(env.wsId, spanned.id, {
          scheduledEndDate: "2026-05-01",
        });
      } catch (err) {
        updateInverted = getInkadeErrorCode(err);
      }
      expect(updateInverted).toBe("VALIDATION_ERROR");

      // Clearing the start date also clears the stored end date, even when one is sent.
      const cleared = await env.taskRepo.updateTask(env.wsId, spanned.id, {
        scheduledDate: null,
        scheduledEndDate: "2026-05-10",
      });
      expect(cleared.scheduledDate).toBeNull();
      expect(cleared.scheduledEndDate).toBeNull();

      let createInvertedThrew = false;
      try {
        await env.taskRepo.createTask(env.wsId, {
          spaceId: spaceA.id,
          title: "Inverted span",
          scheduledDate: "2026-05-08",
          scheduledEndDate: "2026-05-04",
        });
      } catch {
        createInvertedThrew = true;
      }
      // The create schema rejects the inverted span before any row is written.
      expect(createInvertedThrew).toBe(true);
      expect(
        (
          await env.taskRepo.listTasks(env.wsId, { scheduledDate: "2026-05-08" })
        ).tasks.some((t) => t.title === "Inverted span"),
      ).toBe(false);
    } finally {
      env.sqlite.close();
    }
  });

  it("enforces assertTaskParentCycleSync, depth <= 64, descendant depth updates, and trashed parent guards", async () => {
    const env = setupWorkItemsEnv();
    try {
      const { spaceA } = await seedTwoSpaces(env);

      const nodeA = await env.taskRepo.createTask(env.wsId, { spaceId: spaceA.id, title: "A" });
      const nodeB = await env.taskRepo.createTask(env.wsId, {
        spaceId: spaceA.id,
        parentTaskId: nodeA.id,
        title: "B",
      });
      const nodeC = await env.taskRepo.createTask(env.wsId, {
        spaceId: spaceA.id,
        parentTaskId: nodeB.id,
        title: "C",
      });
      expect(nodeC.treeDepth).toBe(2);

      // Direct self-cycle & 3-hop cycle
      let selfErr: string | null = null;
      try {
        await env.taskRepo.updateTask(env.wsId, nodeA.id, { parentTaskId: nodeA.id });
      } catch (err) {
        selfErr = getInkadeErrorCode(err);
      }
      expect(selfErr).toBe("VALIDATION_ERROR");

      let cycleErr: string | null = null;
      try {
        await env.taskRepo.updateTask(env.wsId, nodeA.id, { parentTaskId: nodeC.id });
      } catch (err) {
        cycleErr = getInkadeErrorCode(err);
      }
      expect(cycleErr).toBe("VALIDATION_ERROR");

      // Re-parent nodeB to top-level => nodeB depth 0, nodeC depth 1
      const detachedB = await env.taskRepo.updateTask(env.wsId, nodeB.id, { parentTaskId: null });
      expect(detachedB.treeDepth).toBe(0);
      expect((await env.taskRepo.getTaskById(env.wsId, nodeC.id))?.treeDepth).toBe(1);

      // Build 64-deep chain (root at depth 0, tail at depth 64)
      let tailId: TaskId = nodeA.id;
      for (let d = 1; d <= 64; d += 1) {
        const next = await env.taskRepo.createTask(env.wsId, {
          spaceId: spaceA.id,
          parentTaskId: tailId,
          title: `Chain ${d}`,
        });
        tailId = next.id;
      }
      const deepTail = await env.taskRepo.getTaskById(env.wsId, tailId);
      expect(deepTail?.treeDepth).toBe(64);

      // Depth 65 fails
      let depthCreateErr: string | null = null;
      try {
        await env.taskRepo.createTask(env.wsId, {
          spaceId: spaceA.id,
          parentTaskId: tailId,
          title: "Too deep",
        });
      } catch (err) {
        depthCreateErr = getInkadeErrorCode(err);
      }
      expect(depthCreateErr).toBe("VALIDATION_ERROR");

      // Attaching nodeB (which carries nodeC at offset +1) under depth-64 tail fails
      let subtreeDepthErr: string | null = null;
      try {
        await env.taskRepo.updateTask(env.wsId, nodeB.id, { parentTaskId: tailId });
      } catch (err) {
        subtreeDepthErr = getInkadeErrorCode(err);
      }
      expect(subtreeDepthErr).toBe("VALIDATION_ERROR");

      // Attaching under a trashed parent fails
      await env.taskRepo.trashTaskTree(env.wsId, nodeB.id);
      let trashedParentErr: string | null = null;
      try {
        await env.taskRepo.createTask(env.wsId, {
          spaceId: spaceA.id,
          parentTaskId: nodeB.id,
          title: "Under trashed",
        });
      } catch (err) {
        trashedParentErr = getInkadeErrorCode(err);
      }
      expect(trashedParentErr).toBe("VALIDATION_ERROR");
    } finally {
      env.sqlite.close();
    }
  });
});

describe("TaskRepo: SQL pagination, scope pushdown, updates, batch, trash & 9-table recursive cascade", () => {
  it("supports SQL filters, cursor/offset pagination, scope pushdown, and full update/batch/move flows", async () => {
    const env = setupWorkItemsEnv();
    try {
      const { spaceA, spaceB, states } = await seedTwoSpaces(env);
      const started = states.find((s) => s.category === "started")!;
      const projectA = await env.projectRepo.createProject(env.wsId, {
        spaceId: spaceA.id,
        slug: "p-list",
        keyPrefix: "LST",
        name: "List Project",
      });
      const milestone = await env.projectRepo.createMilestone(env.wsId, projectA.id, {
        name: "Sprint 1",
      });

      const t1 = await env.taskRepo.createTask(env.wsId, {
        spaceId: spaceA.id,
        projectId: projectA.id,
        milestoneId: milestone.id,
        title: "First kernel task",
        descriptionMarkdown: "Searchable description body",
        priority: "p1",
        assigneeId: "usr_alice",
        scheduledDate: "2026-05-01",
        dueDate: "2026-05-05",
        tags: ["kernel", "p0"],
        orderKey: "a0",
      });
      const t2 = await env.taskRepo.createTask(env.wsId, {
        spaceId: spaceA.id,
        projectId: projectA.id,
        title: "Second review task",
        statusId: started.id,
        priority: "p3",
        assigneeId: "usr_bob",
        tags: ["ui"],
        orderKey: "a1",
      });
      const t3 = await env.taskRepo.createTask(env.wsId, {
        spaceId: spaceB.id,
        title: "Ops task",
        priority: "p4",
        tags: ["kernel"],
        orderKey: "a2",
      });

      // Keyset cursor pagination page 1 & page 2
      const page1 = await env.taskRepo.listTasks(env.wsId, { limit: 2 });
      expect(page1.total).toBe(3);
      expect(page1.hasMore).toBe(true);
      expect(page1.tasks.map((t) => t.id)).toEqual([t1.id, t2.id]);
      expect(page1.nextCursor).toBeTruthy();

      const page2 = await env.taskRepo.listTasks(env.wsId, { limit: 2, cursor: page1.nextCursor! });
      expect(page2.hasMore).toBe(false);
      expect(page2.tasks.map((t) => t.id)).toEqual([t3.id]);

      // Invalid cursor throws VALIDATION_ERROR
      let cursorErr: string | null = null;
      try {
        await env.taskRepo.listTasks(env.wsId, { cursor: "not-valid-json" });
      } catch (err) {
        cursorErr = getInkadeErrorCode(err);
      }
      expect(cursorErr).toBe("VALIDATION_ERROR");

      // Multi-filter query & scope pushdown
      const filtered = await env.taskRepo.listTasks(env.wsId, {
        spaceId: spaceA.id,
        projectId: projectA.id,
        milestoneId: milestone.id,
        priority: "p1",
        assigneeId: "usr_alice",
        scheduledDate: "2026-05-01",
        dueDate: "2026-05-05",
        tag: "kernel",
        q: "Searchable",
      });
      expect(filtered.tasks.map((t) => t.id)).toEqual([t1.id]);

      const scopedDenied = await env.taskRepo.listTasks(env.wsId, {
        scope: { spaceIds: [] },
      });
      expect(scopedDenied.total).toBe(0);

      const scopedSpace = await env.taskRepo.listTasks(env.wsId, {
        scope: { spaceIds: [spaceA.id], tagAllowlist: ["kernel"] },
      });
      expect(scopedSpace.tasks.map((t) => t.id)).toEqual([t1.id]);

      // Version conflict & NOT_FOUND on updateTask + trashed flag idempotency + canceledAt-only options
      let missingUpdateErr: string | null = null;
      try {
        await env.taskRepo.updateTask(env.wsId, asTaskId("tsk_missing"), { title: "None" });
      } catch (err) {
        missingUpdateErr = getInkadeErrorCode(err);
      }
      expect(missingUpdateErr).toBe("NOT_FOUND");

      let verErr: string | null = null;
      try {
        await env.taskRepo.updateTask(env.wsId, t1.id, { title: "Conflict", expectedVersion: 99 });
      } catch (err) {
        verErr = getInkadeErrorCode(err);
      }
      expect(verErr).toBe("CONFLICT");

      const trashedViaUpdate = await env.taskRepo.updateTask(env.wsId, t3.id, { trashed: true });
      const keepTrashed = await env.taskRepo.updateTask(env.wsId, t3.id, { trashed: true, title: "Still trashed" });
      expect(keepTrashed.trashedAt).toBe(trashedViaUpdate.trashedAt);
      const untrashedViaUpdate = await env.taskRepo.updateTask(env.wsId, t3.id, { trashed: false });
      expect(untrashedViaUpdate.trashedAt).toBeNull();

      // Update status transitions (complete -> reopen), tags replace vs preserve, properties null
      const completed = await env.taskRepo.updateTask(
        env.wsId,
        t1.id,
        {
          title: "First kernel task v2",
          descriptionMarkdown: "Updated markdown",
          completed: true,
          tags: ["kernel", "shipped"],
          properties: { check: true },
        },
      );
      expect(completed.completedAt).not.toBeNull();
      expect(completed.canceledAt).toBeNull();
      expect(completed.tags).toEqual(["kernel", "shipped"]);

      // Hidden from default list unless includeCompleted
      expect((await env.taskRepo.listTasks(env.wsId)).total).toBe(2);
      expect((await env.taskRepo.listTasks(env.wsId, { includeCompleted: true })).total).toBe(3);

      const reopened = await env.taskRepo.updateTask(env.wsId, t1.id, {
        completed: false,
        canceled: false,
        properties: null,
      });
      expect(reopened.completedAt).toBeNull();
      expect(reopened.properties).toBeNull();
      expect(reopened.tags).toEqual(["kernel", "shipped"]);

      // Cancel via status timing + explicit completedAt option branch
      const canceledViaFlag = await env.taskRepo.updateTask(env.wsId, t1.id, { canceled: true });
      expect(canceledViaFlag.canceledAt).not.toBeNull();
      const restoredTiming = await env.taskRepo.updateTask(
        env.wsId,
        t1.id,
        { title: "Manual timing" },
        { completedAt: "2026-05-02T00:00:00.000Z", canceledAt: null },
      );
      expect(restoredTiming.completedAt).toBe("2026-05-02T00:00:00.000Z");
      const canceledOptionOnly = await env.taskRepo.updateTask(
        env.wsId,
        t1.id,
        { milestoneId: null },
        { canceledAt: "2026-05-03T00:00:00.000Z" },
      );
      expect(canceledOptionOnly.canceledAt).toBe("2026-05-03T00:00:00.000Z");
      expect(canceledOptionOnly.milestoneId).toBeNull();

      // Reschedule & delegation error + success paths
      const rescheduled = await env.taskRepo.rescheduleTask(env.wsId, {
        taskId: t2.id,
        scheduledDate: "2026-05-10",
        scheduledSlot: "morning",
        scheduledStartMin: 540,
        durationMin: 45,
      });
      expect(rescheduled.scheduledDate).toBe("2026-05-10");
      expect(rescheduled.scheduledSlot).toBe("morning");

      let missingBindingErr: string | null = null;
      try {
        await env.taskRepo.setTaskDelegation(env.wsId, t2.id, {
          bindingId: asThreadBindingId("bnd_missing"),
        });
      } catch (err) {
        missingBindingErr = getInkadeErrorCode(err);
      }
      expect(missingBindingErr).toBe("NOT_FOUND");

      let delegationVerErr: string | null = null;
      try {
        await env.taskRepo.setTaskDelegation(env.wsId, t2.id, {
          bindingId: null,
          expectedVersion: 999,
        });
      } catch (err) {
        delegationVerErr = getInkadeErrorCode(err);
      }
      expect(delegationVerErr).toBe("CONFLICT");

      const clearedDelegation = await env.taskRepo.setTaskDelegation(env.wsId, t2.id, {
        bindingId: null,
      });
      expect(clearedDelegation.delegatedBindingId).toBeNull();

      // Batch update fail-closed scope & empty/not-found paths
      expect(await env.taskRepo.batchUpdateTasks(env.wsId, { taskIds: [] as never })).toEqual([]);

      let batchDenyErr: string | null = null;
      try {
        await env.taskRepo.batchUpdateTasks(
          env.wsId,
          { taskIds: [t2.id], priority: "p2" },
          { allowedEntityTypes: ["document"] },
        );
      } catch (err) {
        batchDenyErr = getInkadeErrorCode(err);
      }
      expect(batchDenyErr).toBe("FORBIDDEN");

      let batchScopeErr: string | null = null;
      try {
        await env.taskRepo.batchUpdateTasks(
          env.wsId,
          { taskIds: [t2.id, t3.id], priority: "p2" },
          { spaceIds: [spaceA.id] },
        );
      } catch (err) {
        batchScopeErr = getInkadeErrorCode(err);
      }
      expect(batchScopeErr).toBe("FORBIDDEN");

      let batchNotFoundErr: string | null = null;
      try {
        await env.taskRepo.batchUpdateTasks(env.wsId, {
          taskIds: [t2.id, asTaskId("tsk_missing")],
          priority: "p2",
        });
      } catch (err) {
        batchNotFoundErr = getInkadeErrorCode(err);
      }
      expect(batchNotFoundErr).toBe("NOT_FOUND");

      const batchOk = await env.taskRepo.batchUpdateTasks(
        env.wsId,
        { taskIds: [t2.id], priority: "p1" },
        { spaceIds: [spaceA.id] },
      );
      expect(batchOk[0]?.priority).toBe("p1");

      // Move space for project tasks updates task spaceId and objects
      const movedCount = await env.taskRepo.moveSpaceForProjectTasks(env.wsId, projectA.id, spaceB.id);
      expect(movedCount).toBe(2);
      const t2AfterMove = await env.taskRepo.getTaskById(env.wsId, t2.id);
      expect(t2AfterMove?.spaceId).toBe(spaceB.id);
      const rootAfterMove = env.db
        .select()
        .from(objects)
        .where(and(eq(objects.typeId, "task"), eq(objects.id, t2.id)))
        .get();
      expect(rootAfterMove?.spaceId).toBe(spaceB.id);

      const emptyProj = await env.projectRepo.createProject(env.wsId, {
        spaceId: spaceA.id,
        slug: "p-empty",
        keyPrefix: "EMP",
        name: "Empty Project",
      });
      expect(await env.taskRepo.moveSpaceForProjectTasks(env.wsId, emptyProj.id, spaceB.id)).toBe(0);

      let missingMoveSpaceErr: string | null = null;
      try {
        await env.taskRepo.moveSpaceForProjectTasks(env.wsId, emptyProj.id, asSpaceId("spc_missing"));
      } catch (err) {
        missingMoveSpaceErr = getInkadeErrorCode(err);
      }
      expect(missingMoveSpaceErr).toBe("NOT_FOUND");
    } finally {
      env.sqlite.close();
    }
  });

  it("WITH RECURSIVE trash/restore & hardDeleteTaskTree emits leaf-to-root tombstones and leaves 0 orphan rows across 9 polymorphic + child tables", async () => {
    const env = setupWorkItemsEnv();
    try {
      const { spaceA } = await seedTwoSpaces(env);
      const root = await env.taskRepo.createTask(env.wsId, { spaceId: spaceA.id, title: "Root" });
      const child = await env.taskRepo.createTask(env.wsId, {
        spaceId: spaceA.id,
        parentTaskId: root.id,
        title: "Child",
      });
      const grandchild = await env.taskRepo.createTask(env.wsId, {
        spaceId: spaceA.id,
        parentTaskId: child.id,
        title: "Grandchild",
      });

      expect((await env.taskRepo.listSubtasks(env.wsId, root.id)).map((t) => t.id)).toEqual([child.id]);
      expect((await env.taskRepo.getTaskSubtree(env.wsId, root.id)).map((t) => t.id)).toEqual([
        root.id,
        child.id,
        grandchild.id,
      ]);

      // Trash whole subtree & test restore guard on child while root is trashed
      const trashedTree = await env.taskRepo.trashTaskTree(env.wsId, root.id);
      expect(trashedTree.length).toBe(3);

      let restoreChildErr: string | null = null;
      try {
        await env.taskRepo.restoreTask(env.wsId, child.id);
      } catch (err) {
        restoreChildErr = getInkadeErrorCode(err);
      }
      expect(restoreChildErr).toBe("VALIDATION_ERROR");

      const restoredRoot = await env.taskRepo.restoreTask(env.wsId, root.id);
      expect(restoredRoot.trashedAt).toBeNull();
      const restoredChild = await env.taskRepo.restoreTask(env.wsId, child.id);
      expect(restoredChild.trashedAt).toBeNull();
      await env.taskRepo.restoreTask(env.wsId, grandchild.id);

      // Attach records in all 9 polymorphic tables + 3 task child tables
      const refTarget = await env.docRepo.createDocument(env.wsId, {
        spaceId: spaceA.id,
        kind: "article",
        title: "Target",
      });
      const attachment = await env.attachmentRepo.createAttachment(env.wsId, {
        mimeType: "text/plain",
        byteSize: 4,
        sha256: "abc",
        storageKey: "tasks/a.txt",
        filename: "a.txt",
      });
      const binding = await env.bindingRepo.upsertThreadBinding(env.wsId, {
        target: { entityType: "task", entityId: root.id },
        adeKind: "codex",
        externalThreadId: "thr_cascade",
        title: "Cascade thread",
      });
      await env.taskRepo.setTaskDelegation(env.wsId, root.id, { bindingId: binding.id });

      for (const nodeId of [root.id, grandchild.id]) {
        await env.tagRepo.attachTag(env.wsId, spaceA.id, { entityType: "task", entityId: nodeId }, "cascade");
        await env.linkRepo.createLink(env.wsId, {
          srcType: "task",
          srcId: nodeId,
          srcSpaceId: spaceA.id,
          dstType: "document",
          dstId: refTarget.id,
          dstSpaceId: spaceA.id,
          relationKind: "relates_to",
        });
        await env.entityAttachmentRepo.bindEntityAttachment(env.wsId, {
          spaceId: spaceA.id,
          entityType: "task",
          entityId: nodeId,
          attachmentId: attachment.id,
          role: "inline",
        });
        await env.commentRepo.createComment(env.wsId, {
          spaceId: spaceA.id,
          targetType: "task",
          targetId: nodeId,
          bodyMarkdown: "Cascade comment",
          authorType: "human",
          authorName: "Owner",
        });
        await env.propertyRepo.replaceEntityProperties(
          env.wsId,
          spaceA.id,
          { entityType: "task", entityId: nodeId },
          [
            {
              workspaceId: env.wsId,
              spaceId: spaceA.id,
              entityType: "task",
              entityId: nodeId,
              fieldKey: "pts",
              valueIndex: 0,
              valueText: "3",
              valueNum: 3,
              valueNumInt: 3,
              valueDate: null,
              valueBool: null,
              schemaVersion: 1,
              updatedAt: "2026-04-12T00:00:00.000Z",
            },
          ],
        );
        await env.ragRepo.replaceEntityChunks(
          env.wsId,
          spaceA.id,
          { entityType: "task", entityId: nodeId },
          [
            {
              entityType: "task",
              entityId: nodeId,
              scopeRootType: "task",
              scopeRootId: nodeId,
              trustTier: "owner_authored",
              chunkIndex: 0,
              headingPath: null,
              nodeId: null,
              tokenCount: 2,
              snippet: "chunk",
              contentText: "chunk text",
              contentHash: "h1",
            },
          ],
        );
        await env.wakeRepo.enqueueOrCoalesceWakeEvent(env.wsId, {
          bindingId: nodeId === root.id ? binding.id : null,
          targetType: "task",
          targetId: nodeId,
          targetTitle: "Task Wake",
          targetAdeKind: "codex",
          targetExternalThreadId: "thr_cascade",
          targetWorkspacePath: null,
          senderKind: "owner",
          senderName: "Owner",
          reason: "comment_sent",
          summary: "Check",
          formattedPromptText: "Check prompt",
          sourcePayload: {
            kind: "inkade.wake.v2",
            wakeId: createId(ID_PREFIXES.wakeEvent),
            reason: "comment_sent",
            senderKind: "owner",
            senderName: "Owner",
            senderPrincipalId: null,
            target: { entityType: "task", entityId: nodeId },
            targetTitle: "Task Wake",
            nodeId: null,
            commentId: null,
            bindingId: null,
            rootWakeId: null,
            hop: 0,
            summary: "Check",
            createdAt: "2026-04-12T00:00:00.000Z",
          },
          dedupeKey: null,
        });
        await env.reminderRepo.createReminder(env.wsId, nodeId, { fireAt: "2026-06-01T00:00:00.000Z" });
        await env.focusRepo.startFocusSession(env.wsId, env.ownerId, { taskId: nodeId });
      }
      await env.assignmentRepo.recordAssignment(env.wsId, { taskId: root.id, bindingId: binding.id });

      const deletedIds = await env.taskRepo.hardDeleteTaskTree(env.wsId, root.id);
      expect(deletedIds).toEqual([grandchild.id, child.id, root.id]);

      const ids = [root.id, child.id, grandchild.id];
      const entityKeys = ids.map((id) => `tsk:${id}`);

      expect(env.db.select().from(tasks).where(inArray(tasks.id, ids)).all().length).toBe(0);
      expect(env.db.select().from(objects).where(inArray(objects.id, ids)).all().length).toBe(0);
      expect(env.db.select().from(entityTags).where(inArray(entityTags.entityId, ids)).all().length).toBe(0);
      expect(env.db.select().from(entityLinks).where(inArray(entityLinks.srcId, ids)).all().length).toBe(0);
      expect(env.db.select().from(objectBlobs).where(inArray(objectBlobs.objectId, ids)).all().length).toBe(0);
      expect(env.db.select().from(entityComments).where(inArray(entityComments.targetId, ids)).all().length).toBe(0);
      expect(env.db.select().from(entityPropertyIndex).where(inArray(entityPropertyIndex.entityId, ids)).all().length).toBe(0);
      expect(env.db.select().from(entityChunks).where(inArray(entityChunks.entityId, ids)).all().length).toBe(0);
      expect(env.db.select().from(searchIndex).where(inArray(searchIndex.entityKey, entityKeys)).all().length).toBe(0);
      expect(env.db.select().from(adeThreadBindings).where(inArray(adeThreadBindings.targetId, ids)).all().length).toBe(0);
      expect(env.db.select().from(threadWakeEvents).where(inArray(threadWakeEvents.targetId, ids)).all().length).toBe(0);
      expect(env.db.select().from(taskReminders).where(inArray(taskReminders.taskId, ids)).all().length).toBe(0);
      expect(env.db.select().from(focusSessions).where(inArray(focusSessions.taskId, ids)).all().length).toBe(0);
      expect(env.db.select().from(taskAssignments).where(inArray(taskAssignments.taskId, ids)).all().length).toBe(0);

      // Tombstones emitted in leaf-to-root order
      const delLogs = env.db
        .select()
        .from(syncChangelog)
        .where(and(eq(syncChangelog.workspaceId, env.wsId), inArray(syncChangelog.entityId, ids), eq(syncChangelog.op, "del")))
        .all();
      const tailIds = delLogs.slice(-3).map((r) => r.entityId);
      expect(tailIds).toEqual([grandchild.id, child.id, root.id]);
    } finally {
      env.sqlite.close();
    }
  });
});

describe("TaskReminderRepo, FocusSessionRepo & TaskAssignmentRepo", () => {
  it("claims due reminders atomically and silently expires reminders past the catch-up window", async () => {
    const env = setupWorkItemsEnv();
    try {
      const { spaceA } = await seedTwoSpaces(env);
      const task = await env.taskRepo.createTask(env.wsId, { spaceId: spaceA.id, title: "Claimed" });
      const stale = await env.reminderRepo.createReminder(env.wsId, task.id, {
        fireAt: "2026-04-01T10:00:00.000Z",
      });
      const due = await env.reminderRepo.createReminder(env.wsId, task.id, {
        fireAt: "2026-04-15T10:00:00.000Z",
      });

      const [first, second] = await Promise.all([
        env.reminderRepo.claimDuePendingReminders(env.wsId, "2026-04-15T12:00:00.000Z"),
        env.reminderRepo.claimDuePendingReminders(env.wsId, "2026-04-15T12:00:00.000Z"),
      ]);

      expect(first.claimed.map((reminder) => reminder.id)).toEqual([due.id]);
      expect(first.expiredCount).toBe(1);
      expect(second.claimed).toEqual([]);
      expect(second.expiredCount).toBe(0);

      const all = await env.reminderRepo.listRemindersByTask(env.wsId, task.id);
      expect(all.find((reminder) => reminder.id === stale.id)?.firedAt).toBe(
        "2026-04-14T12:00:00.000Z",
      );
      expect(all.find((reminder) => reminder.id === due.id)?.firedAt).not.toBeNull();
    } finally {
      env.sqlite.close();
    }
  });

  it("manages reminders, focus sessions, and assignments with proper release and NOT_FOUND checks", async () => {
    const env = setupWorkItemsEnv();
    try {
      const { spaceA } = await seedTwoSpaces(env);
      const task = await env.taskRepo.createTask(env.wsId, { spaceId: spaceA.id, title: "Tracked" });

      // Reminders
      const rem1 = await env.reminderRepo.createReminder(env.wsId, task.id, {
        fireAt: "2026-04-01T10:00:00.000Z",
        channel: "in_app",
      });
      const rem2 = await env.reminderRepo.createReminder(env.wsId, task.id, {
        fireAt: "2026-04-20T10:00:00.000Z",
        channel: "push",
      });
      expect((await env.reminderRepo.listRemindersByTask(env.wsId, task.id)).map((r) => r.id)).toEqual([
        rem1.id,
        rem2.id,
      ]);
      const due = await env.reminderRepo.listDuePendingReminders(env.wsId, "2026-04-10T00:00:00.000Z");
      expect(due.map((r) => r.id)).toEqual([rem1.id]);

      const fired = await env.reminderRepo.markReminderFired(env.wsId, rem1.id, "2026-04-01T10:00:05.000Z");
      expect(fired?.firedAt).toBe("2026-04-01T10:00:05.000Z");
      await env.reminderRepo.deleteReminder(env.wsId, rem2.id);
      expect((await env.reminderRepo.listRemindersByTask(env.wsId, task.id)).length).toBe(1);

      // Focus Sessions
      const focus = await env.focusRepo.startFocusSession(env.wsId, env.ownerId, {
        taskId: task.id,
        mode: "deep_work",
        plannedMinutes: 45,
        note: "Initial",
      });
      expect((await env.focusRepo.getFocusSessionById(env.wsId, focus.id))?.mode).toBe("deep_work");
      const finished = await env.focusRepo.completeFocusSession(env.wsId, focus.id, {
        actualSeconds: 2600,
        completed: true,
        note: "Done",
      });
      expect(finished.completed).toBe(true);
      expect(finished.actualSeconds).toBe(2600);
      expect((await env.focusRepo.listFocusSessionsByTask(env.wsId, task.id)).length).toBe(1);
      expect((await env.focusRepo.listFocusSessionsByUser(env.wsId, env.ownerId)).length).toBe(1);

      // Assignments
      const b1 = await env.bindingRepo.upsertThreadBinding(env.wsId, {
        target: { entityType: "task", entityId: task.id },
        adeKind: "codex",
        externalThreadId: "thr_assign_1",
        title: "Assign thread 1",
      });
      const b2 = await env.bindingRepo.upsertThreadBinding(env.wsId, {
        target: { entityType: "task", entityId: task.id },
        adeKind: "claude",
        externalThreadId: "thr_assign_2",
        title: "Assign thread 2",
      });
      const a1 = await env.assignmentRepo.recordAssignment(env.wsId, {
        taskId: task.id,
        bindingId: b1.id,
        assignedAt: "2026-04-12T01:00:00.000Z",
      });
      const a2 = await env.assignmentRepo.recordAssignment(env.wsId, {
        taskId: task.id,
        bindingId: b2.id,
        assignedAt: "2026-04-12T02:00:00.000Z",
      });
      expect((await env.assignmentRepo.getActiveAssignmentByTask(env.wsId, task.id))?.id).toBe(a2.id);

      const allAssignments = await env.assignmentRepo.listAssignmentsByTask(env.wsId, task.id);
      const releasedFirst = allAssignments.find((a) => a.id === a1.id);
      expect(releasedFirst?.releaseReason).toBe("reassigned");

      const releasedSecond = await env.assignmentRepo.releaseActiveAssignment(
        env.wsId,
        task.id,
        "completed",
      );
      expect(releasedSecond?.releaseReason).toBe("completed");
      expect(await env.assignmentRepo.getActiveAssignmentByTask(env.wsId, task.id)).toBeNull();
      expect(await env.assignmentRepo.releaseActiveAssignment(env.wsId, task.id, "canceled")).toBeNull();
    } finally {
      env.sqlite.close();
    }
  });

  it("preserves omitted fields on partial updates, toggles trashed/completed/canceled/delegation revert cleanly", async () => {
    const env = setupWorkItemsEnv();
    try {
      const spaceA = await env.spaceRepo.createSpace(env.wsId, { name: "Space A", slug: "space-a" });
      const spaceB = await env.spaceRepo.createSpace(env.wsId, { name: "Space B", slug: "space-b" });
      const states = await env.workflowRepo.ensureWorkspaceDefaultStates(env.wsId);
      const todoState = states.find((s) => s.category === "unstarted")!;
      const inProgressState = states.find((s) => s.category === "started")!;
      const doneState = states.find((s) => s.category === "completed")!;
      const canceledState = states.find((s) => s.category === "canceled")!;

      // Create without tags -> 0 entity_tags rows; create with rich optional fields
      const rich = await env.taskRepo.createTask(env.wsId, {
        spaceId: spaceA.id,
        title: "Rich Task",
        descriptionMarkdown: "**Initial** details",
        statusId: todoState.id,
        assigneeId: asUserId("usr_owner_1"),
        estimate: 3.5,
        scheduledDate: "2026-05-01",
        scheduledSlot: "morning",
        scheduledStartMin: 540,
        durationMin: 60,
        dueDate: "2026-05-02",
        dueTimeMin: 1020,
        recurrenceRule: "FREQ=WEEKLY;INTERVAL=1",
        tags: [],
      });
      const initialTagsCount = env.sqlite
        .query<{ c: number }, [string]>("SELECT COUNT(*) AS c FROM entity_tags WHERE entity_id = ?")
        .get(rich.id)?.c;
      expect(initialTagsCount).toBe(0);

      // Partial title-only update MUST preserve every omitted field verbatim
      const partial = await env.taskRepo.updateTask(env.wsId, rich.id, { title: "Rich Task Renamed" });
      expect(partial.title).toBe("Rich Task Renamed");
      expect(partial.descriptionMarkdown).toBe("**Initial** details");
      expect(partial.descriptionText).toBe("Initial details");
      expect(partial.assigneeId).toBe(asUserId("usr_owner_1"));
      expect(partial.estimate).toBe(3.5);
      expect(partial.scheduledDate).toBe("2026-05-01");
      expect(partial.scheduledSlot).toBe("morning");
      expect(partial.scheduledStartMin).toBe(540);
      expect(partial.durationMin).toBe(60);
      expect(partial.dueDate).toBe("2026-05-02");
      expect(partial.dueTimeMin).toBe(1020);
      expect(partial.recurrenceRule).toBe("FREQ=WEEKLY;INTERVAL=1");
      expect(partial.trashedAt).toBeNull();

      // Explicit markdown + nullable field clears
      const cleared = await env.taskRepo.updateTask(env.wsId, rich.id, {
        descriptionMarkdown: "Plain updated body",
        assigneeId: null,
        estimate: null,
        scheduledStartMin: null,
        durationMin: null,
        dueDate: null,
        dueTimeMin: null,
        recurrenceRule: null,
      });
      expect(cleared.descriptionText).toBe("Plain updated body");
      expect(cleared.assigneeId).toBeNull();
      expect(cleared.estimate).toBeNull();
      expect(cleared.scheduledStartMin).toBeNull();
      expect(cleared.durationMin).toBeNull();
      expect(cleared.dueDate).toBeNull();
      expect(cleared.dueTimeMin).toBeNull();
      expect(cleared.recurrenceRule).toBeNull();

      // Trash and untrash via updateTask syncs objects.trashed_at and preserves existing trashedAt on repeat
      const trashed = await env.taskRepo.updateTask(env.wsId, rich.id, { trashed: true });
      expect(trashed.trashedAt).not.toBeNull();
      const rootTrashed = env.sqlite
        .query<{ trashed_at: string | null }, [string]>("SELECT trashed_at FROM objects WHERE type_id = 'task' AND id = ?")
        .get(rich.id);
      expect(rootTrashed?.trashed_at).toBe(trashed.trashedAt);

      const trashedAgain = await env.taskRepo.updateTask(env.wsId, rich.id, { title: "Still Trashed" });
      expect(trashedAgain.trashedAt).toBe(trashed.trashedAt);

      const untrashed = await env.taskRepo.updateTask(env.wsId, rich.id, { trashed: false });
      expect(untrashed.trashedAt).toBeNull();
      const rootUntrashed = env.sqlite
        .query<{ trashed_at: string | null }, [string]>("SELECT trashed_at FROM objects WHERE type_id = 'task' AND id = ?")
        .get(rich.id);
      expect(rootUntrashed?.trashed_at).toBeNull();

      // Status transitions via explicit statusId (without boolean flags) + space move updating objects.space_id
      const movedCompleted = await env.taskRepo.updateTask(env.wsId, rich.id, {
        spaceId: spaceB.id,
        statusId: doneState.id,
      });
      expect(movedCompleted.completedAt).not.toBeNull();
      expect(movedCompleted.canceledAt).toBeNull();
      const rootMoved = env.sqlite
        .query<{ space_id: string | null }, [string]>("SELECT space_id FROM objects WHERE type_id = 'task' AND id = ?")
        .get(rich.id);
      expect(rootMoved?.space_id).toBe(spaceB.id);

      const canceledViaStatus = await env.taskRepo.updateTask(env.wsId, rich.id, { statusId: canceledState.id });
      expect(canceledViaStatus.canceledAt).not.toBeNull();
      expect(canceledViaStatus.completedAt).toBeNull();

      // setTaskDelegation preserves cancelRevertStatusId when omitted and updates when provided
      const binding = await env.bindingRepo.upsertThreadBinding(env.wsId, {
        target: { entityType: "task", entityId: rich.id },
        adeKind: "codex",
        externalThreadId: "thr_delegate_revert",
        title: "Delegate Revert Thread",
      });
      const delegated = await env.taskRepo.setTaskDelegation(env.wsId, rich.id, {
        bindingId: binding.id,
        nextStatusId: inProgressState.id,
        cancelRevertStatusId: todoState.id,
      });
      expect(delegated.cancelRevertStatusId).toBe(todoState.id);

      const delegatedKeepRevert = await env.taskRepo.setTaskDelegation(env.wsId, rich.id, {
        bindingId: binding.id,
      });
      expect(delegatedKeepRevert.cancelRevertStatusId).toBe(todoState.id);

      const undelegated = await env.taskRepo.setTaskDelegation(env.wsId, rich.id, {
        bindingId: null,
        cancelRevertStatusId: null,
      });
      expect(undelegated.delegatedBindingId).toBeNull();
      expect(undelegated.cancelRevertStatusId).toBeNull();
    } finally {
      env.sqlite.close();
    }
  });

  it("[P0-3 & P1-3] TaskRepo.updateTask/batchUpdateTasks reuse trashTaskTreeSync/restoreTaskSync and Project/Task space moves migrate all child tables & metadata", async () => {
    const env = setupWorkItemsEnv();
    try {
      const { spaceA, spaceB, states } = await seedTwoSpaces(env);
      const todoState = states.find((s) => s.category === "unstarted")!;
      const proj = await env.projectRepo.createProject(env.wsId, {
        spaceId: spaceA.id, slug: "move-proj", keyPrefix: "MPJ", name: "Movable Project",
      });
      const projWs = await env.workflowRepo.createWorkflowState(env.wsId, {
        scopeType: "project", scopeId: proj.id, name: "Proj Review", category: "started",
      });
      const projSchema = await env.propertyRepo.upsertPropertySchema(env.wsId, {
        entityType: "task",
        scopeType: "project",
        scopeId: proj.id,
        fields: [{ key: "stage", label: "Stage", type: "text", options: [], showInTable: true, showInCard: true, requiredByAgent: false }],
      });
      const milestone = await env.projectRepo.createMilestone(env.wsId, proj.id, { name: "M1" });

      const parentTask = await env.taskRepo.createTask(env.wsId, {
        spaceId: spaceA.id, projectId: proj.id, statusId: todoState.id, title: "Parent Task", tags: ["sprint"],
      });
      const childTask = await env.taskRepo.createTask(env.wsId, {
        spaceId: spaceA.id, projectId: proj.id, parentTaskId: parentTask.id, statusId: todoState.id, title: "Child Task",
      });
      const taskRem = await env.reminderRepo.createReminder(env.wsId, childTask.id, {
        fireAt: "2026-12-20T00:00:00.000Z", channel: "in_app",
      });
      const att = await env.attachmentRepo.createAttachment(env.wsId, {
        mimeType: "text/plain", byteSize: 4, sha256: "st_m", storageKey: "kt_m", filename: "t.txt",
      });
      const taskAtt = await env.entityAttachmentRepo.bindEntityAttachment(env.wsId, {
        spaceId: spaceA.id, entityType: "task", entityId: parentTask.id, attachmentId: att.id, role: "inline",
      });
      const taskCmt = await env.commentRepo.createComment(env.wsId, {
        spaceId: spaceA.id, targetType: "task", targetId: parentTask.id, bodyMarkdown: "Task note", authorType: "human", authorName: "Owner",
      });

      // [P0-3] Project cross-space move migrates project, project tasks & all polymorphic/sync/metadata rows
      await env.projectRepo.updateProject(env.wsId, proj.id, { spaceId: spaceB.id });
      expect((await env.taskRepo.getTaskById(env.wsId, parentTask.id))?.spaceId).toBe(spaceB.id);
      expect(env.sqlite.query<{ space_id: string }, [string]>("SELECT space_id FROM object_blobs WHERE id = ?").get(taskAtt.id)?.space_id).toBe(spaceB.id);
      expect(env.sqlite.query<{ space_id: string }, [string]>("SELECT space_id FROM entity_comments WHERE id = ?").get(taskCmt.id)?.space_id).toBe(spaceB.id);
      expect(env.sqlite.query<{ space_id: string }, [string]>("SELECT space_id FROM entity_property_schemas WHERE id = ?").get(projSchema.id)?.space_id).toBe(spaceB.id);
      expect(env.sqlite.query<{ space_id: string }, [string]>("SELECT space_id FROM sync_entity_checksums WHERE entity_type = 'workflow_state' AND entity_id = ?").get(projWs.id)?.space_id).toBe(spaceB.id);
      expect(env.sqlite.query<{ space_id: string }, [string]>("SELECT space_id FROM sync_entity_checksums WHERE entity_type = 'project_milestone' AND entity_id = ?").get(milestone.id)?.space_id).toBe(spaceB.id);

      // [P1-3] updateTask({ trashed: true }) cascades subtree trash + deletes search_index + clears child checksums
      await env.taskRepo.updateTask(env.wsId, parentTask.id, { trashed: true });
      expect((await env.taskRepo.getTaskById(env.wsId, childTask.id))?.trashedAt).not.toBeNull();
      expect(env.sqlite.query<{ trashed_at: string | null }, [string]>("SELECT trashed_at FROM objects WHERE type_id = 'task' AND id = ?").get(childTask.id)?.trashed_at).not.toBeNull();
      expect(env.sqlite.query<{ cnt: number }, [string]>("SELECT count(*) AS cnt FROM sync_entity_checksums WHERE scope_root_id = ?").get(childTask.id)?.cnt).toBe(0);

      // [P1-3] Restoring child via updateTask while parent is trashed rejects with VALIDATION_ERROR
      let parentGuardCode: string | null = null;
      try {
        await env.taskRepo.updateTask(env.wsId, childTask.id, { trashed: false });
      } catch (err) {
        parentGuardCode = getInkadeErrorCode(err);
      }
      expect(parentGuardCode).toBe("VALIDATION_ERROR");

      // Restoring parent then child via updateTask({ trashed: false }) succeeds and restores child entity checksums
      await env.taskRepo.updateTask(env.wsId, parentTask.id, { trashed: false });
      await env.taskRepo.updateTask(env.wsId, childTask.id, { trashed: false });
      expect((await env.taskRepo.getTaskById(env.wsId, childTask.id))?.trashedAt).toBeNull();
      expect(
        env.sqlite.query<{ cnt: number }, [string]>("SELECT count(*) AS cnt FROM sync_entity_checksums WHERE entity_type = 'task_reminder' AND entity_id = ?").get(taskRem.id)?.cnt,
      ).toBe(1);

      // batchUpdateTasks updates multiple active tasks consistently through applySingleTaskUpdateSync
      const batched = await env.taskRepo.batchUpdateTasks(env.wsId, { taskIds: [parentTask.id, childTask.id], completed: true });
      expect(batched).toHaveLength(2);
      expect(batched.every((t) => t.completedAt !== null)).toBe(true);

      // [K05] Unrelated update on a duration-only task preserves slot/start/duration; explicit scheduledDate:null cascades without touching dueDate
      const durationOnly = await env.taskRepo.createTask(env.wsId, {
        spaceId: spaceA.id,
        title: "45m unscheduled",
        scheduledSlot: "morning",
        scheduledStartMin: 540,
        durationMin: 45,
        dueDate: "2026-12-31",
        dueTimeMin: 1080,
      });
      const renamed = await env.taskRepo.updateTask(env.wsId, durationOnly.id, {
        title: "45m unscheduled renamed",
      });
      expect(renamed.scheduledDate).toBeNull();
      expect(renamed.scheduledSlot).toBe("morning");
      expect(renamed.scheduledStartMin).toBe(540);
      expect(renamed.durationMin).toBe(45);
      expect(renamed.dueDate).toBe("2026-12-31");
      expect(renamed.dueTimeMin).toBe(1080);

      const scheduled = await env.taskRepo.updateTask(env.wsId, durationOnly.id, {
        scheduledDate: "2026-12-20",
        scheduledEndDate: "2026-12-22",
      });
      expect(scheduled.scheduledDate).toBe("2026-12-20");
      expect(scheduled.scheduledEndDate).toBe("2026-12-22");

      const cleared = await env.taskRepo.updateTask(env.wsId, durationOnly.id, {
        scheduledDate: null,
      });
      expect(cleared.scheduledDate).toBeNull();
      expect(cleared.scheduledEndDate).toBeNull();
      expect(cleared.scheduledSlot).toBeNull();
      expect(cleared.scheduledStartMin).toBeNull();
      expect(cleared.durationMin).toBeNull();
      expect(cleared.dueDate).toBe("2026-12-31");
      expect(cleared.dueTimeMin).toBe(1080);
    } finally {
      env.sqlite.close();
    }
  });

  it("F-P1-07 removes 500-row truncations for tag filterRules and keyword OR search (title/description/project/tag)", async () => {
    const env = setupWorkItemsEnv();
    try {
      const { spaceA } = await seedTwoSpaces(env);
      const projApollo = await env.projectRepo.createProject(env.wsId, {
        spaceId: spaceA.id,
        slug: "apollo-proj",
        keyPrefix: "APL",
        name: "ApolloHorizonProject",
      });
      await env.workflowRepo.ensureWorkspaceDefaultStates(env.wsId);

      // Seed 510 matching tasks across tag, description, and project (>500 old cap).
      for (let i = 0; i < 510; i += 1) {
        await env.taskRepo.createTask(env.wsId, {
          spaceId: spaceA.id,
          projectId: projApollo.id,
          title: `Bulk item ${String(i).padStart(3, "0")}`,
          descriptionMarkdown: "Contains shared_desc_needle_510 in markdown body",
          tags: ["mass-tag"],
          parseQuickSyntax: false,
        });
      }
      const titleOnly = await env.taskRepo.createTask(env.wsId, {
        spaceId: spaceA.id,
        title: "Pure ApolloHorizonProject title only",
        parseQuickSyntax: false,
      });

      const byTagRule = await env.taskRepo.listTasks(env.wsId, {
        filterRules: encodeFilterRulesToParam([{ dimId: "tag", operator: "is", values: ["mass-tag"] }]),
        limit: 50,
      });
      expect(byTagRule.total).toBe(510);

      const byDesc = await env.taskRepo.listTasks(env.wsId, {
        q: "shared_desc_needle_510",
        limit: 50,
      });
      expect(byDesc.total).toBe(510);

      // OR semantics: matches both 510 project-linked tasks AND the untagged title-only task.
      const byProjectOrTitle = await env.taskRepo.listTasks(env.wsId, {
        q: "ApolloHorizonProject",
        limit: 50,
      });
      expect(byProjectOrTitle.total).toBe(511);

      const byTagOrTitle = await env.taskRepo.listTasks(env.wsId, {
        q: "mass-tag",
        limit: 50,
      });
      expect(byTagOrTitle.total).toBe(510);

      const titleMatch = await env.taskRepo.listTasks(env.wsId, {
        q: "Pure ApolloHorizonProject title only",
        limit: 20,
      });
      expect(titleMatch.tasks.map((t) => t.id)).toEqual([titleOnly.id]);
    } finally {
      env.sqlite.close();
    }
  });
});
