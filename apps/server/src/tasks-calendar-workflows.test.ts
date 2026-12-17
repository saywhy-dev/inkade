import { afterEach, describe, expect, test } from "bun:test";
import { asWorkflowStateId } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  callMcpToolJson,
  cleanupAllTestServers,
  connectMcpClient,
  expectInkadeError,
  makeOwnerPrincipal,
  startTestServer,
} from "./test/harness.ts";

afterEach(cleanupAllTestServers);

describe("V2 First-Class Tasks, Projects, Workflow States, Non-Destructive Scheduling & Scope", () => {
  test("creates first-class tasks with quick syntax, projects/workflow states, subtasks/reordering, calendar projection, and non-destructive rescheduling preserving delegation", async () => {
    const { baseUrl, instance } = await startTestServer();
    const sdk = createInkadeClient({ baseUrl });
    const ownerPrincipal = makeOwnerPrincipal();

    const project = await sdk.projects.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "Enterprise Kernel",
      keyPrefix: "EK",
    });
    expect(project.id).toMatch(/^prj_/);
    expect(project.keyPrefix).toBe("EK");

    const baseStates = await sdk.workflows.listStates();
    expect(baseStates.length).toBeGreaterThan(0);

    // 1. Create Anytime task with quick syntax on first-class TaskRecord
    const anytimeTask = await sdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      projectId: project.id,
      title: "Architecture backlog review !2 anytime 45m",
      parseQuickSyntax: true,
    });
    expect(anytimeTask.id).toMatch(/^tsk_/);
    expect(anytimeTask.taskKey).toMatch(/^EK-\d+$/);
    expect(anytimeTask.statusId).toMatch(/^wst_/);
    expect(anytimeTask.title).toBe("Architecture backlog review");
    expect(anytimeTask.priority).toBe("p2");
    expect(anytimeTask.durationMin).toBe(45);
    expect(anytimeTask.scheduledDate).toBeNull();

    // Add subtask child under the Anytime task & verify listSubtasks + reorder
    const subB = await sdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      projectId: project.id,
      parentTaskId: anytimeTask.id,
      title: "Draft RFC appendix",
      parseQuickSyntax: false,
    });
    const subA = await sdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      projectId: project.id,
      parentTaskId: anytimeTask.id,
      title: "Benchmark invariants",
      parseQuickSyntax: false,
    });
    expect(subB.treeDepth).toBe(1);
    const reorderedSubA = await sdk.tasks.reorder(subA.id, {
      orderKey: "a0",
      parentTaskId: anytimeTask.id,
    });
    expect(reorderedSubA.orderKey).toBe("a0");

    const subtasks = await sdk.tasks.listSubtasks(anytimeTask.id);
    expect(subtasks.map((s) => s.id)).toContain(subA.id);
    expect(subtasks.map((s) => s.id)).toContain(subB.id);

    // 2. Delegate task to an ADE binding (queued -> running -> completed) and verify lifecycle
    const delegated = await sdk.tasks.delegate(anytimeTask.id, {
      adeKind: "codex",
      externalThreadId: "thr_p31_1",
      title: "Assist RFC",
    });
    expect(delegated.task.delegatedBindingId).toBe(delegated.binding.id);
    expect(delegated.binding.target).toEqual({ entityType: "task", entityId: anytimeTask.id });
    expect(delegated.binding.runningSince).toBeNull();

    const runningBinding = await instance.services.threadBinding.updateBinding(
      ownerPrincipal,
      delegated.binding.id,
      { status: "running" },
    );
    expect(typeof runningBinding.runningSince).toBe("string");

    // 3. Create quick-syntax task for 明天 上午 1h, reschedule non-destructively, then clear back to Anytime
    const dailyTask = await sdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Ship telemetry pipeline !1 明天 上午 1h",
      referenceDate: "2026-11-25",
    });
    expect(dailyTask.scheduledDate).toBe("2026-11-26");
    expect(dailyTask.scheduledSlot).toBe("morning");
    expect(dailyTask.durationMin).toBe(60);

    const movedToFuture = await sdk.tasks.reschedule({
      taskId: dailyTask.id,
      scheduledDate: "2026-11-28",
      scheduledSlot: "afternoon",
    });
    expect(movedToFuture.id).toBe(dailyTask.id);
    expect(movedToFuture.scheduledDate).toBe("2026-11-28");
    expect(movedToFuture.scheduledSlot).toBe("afternoon");

    const listedDay28 = await sdk.tasks.list({ scheduledDate: "2026-11-28" });
    expect(listedDay28.some((t) => t.id === dailyTask.id)).toBe(true);

    // Verify Calendar Task Projection includes movedToFuture on 2026-11-28
    const calendarProjected = await instance.services.calendar.listScheduledTasks(ownerPrincipal, {
      start: "2026-11-28",
      end: "2026-11-28",
    });
    expect(calendarProjected.some((item) => item.taskId === dailyTask.id)).toBe(true);
    const overview = await instance.services.calendar.getScheduleOverview(ownerPrincipal, {
      start: "2026-11-28",
      end: "2026-11-28",
    });
    expect(overview.tasks.some((item) => item.taskId === dailyTask.id)).toBe(true);

    // Move anytimeTask to 2026-11-29 then back into Anytime pool without dropping delegated binding
    const scheduled = await sdk.tasks.reschedule({
      taskId: anytimeTask.id,
      scheduledDate: "2026-11-29",
    });
    expect(scheduled.id).toBe(anytimeTask.id);
    const verifiedBinding = await sdk.threadBindings.get(delegated.binding.id);
    expect(verifiedBinding.target).toEqual({ entityType: "task", entityId: anytimeTask.id });
    expect(verifiedBinding.status).toBe("running");

    const backToAnytime = await sdk.tasks.reschedule({
      taskId: anytimeTask.id,
      scheduledDate: null,
    });
    expect(backToAnytime.scheduledDate).toBeNull();

    const refreshedTask = await sdk.tasks.get(anytimeTask.id);
    expect(refreshedTask.delegatedBindingId).toBe(delegated.binding.id);

    const finishedBinding = await sdk.threadBindings.complete(delegated.binding.id);
    expect(finishedBinding.runningSince).toBeNull();
  });

  test("auto-spawns next recurring task on completion and cleans it up cleanly on undo", async () => {
    const { baseUrl } = await startTestServer();
    const sdk = createInkadeClient({ baseUrl });

    const created = await sdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Weekly engineering sync",
      scheduledDate: "2026-11-25",
      priority: "p2",
      recurrenceRule: "weekly",
      parseQuickSyntax: false,
    });

    const completedTask = await sdk.tasks.complete(created.id, true);
    expect(typeof completedTask.completedAt).toBe("string");
    expect(Number.isFinite(Date.parse(completedTask.completedAt!))).toBe(true);
    expect(completedTask.spawnedNextTaskId).toMatch(/^tsk_/);
    expect(completedTask.spawnedNextTaskId).not.toBe(created.id);

    const spawned = await sdk.tasks.get(completedTask.spawnedNextTaskId!);
    expect(spawned.completedAt).toBeNull();
    expect(spawned.title).toBe("Weekly engineering sync");
    expect(spawned.scheduledDate).toBe("2026-12-02");
    expect(spawned.recurrenceRule).toBe("weekly");
    expect(spawned.priority).toBe("p2");

    // Uncompleting parent task while spawned instance is untouched trashes spawned child & clears link
    const undoneTask = await sdk.tasks.complete(created.id, false);
    expect(undoneTask.completedAt).toBeNull();
    expect(undoneTask.spawnedNextTaskId).toBeNull();

    const remainingNext = await sdk.tasks.list({ scheduledDate: "2026-12-02" });
    expect(remainingNext.some((t) => t.id === spawned.id)).toBe(false);
  });

  test("enforces Server Scope on REST batch update and MCP manage_task/delegate_task/cancel_task", async () => {
    const { baseUrl } = await startTestServer();
    const adminSdk = createInkadeClient({ baseUrl });

    const researchTask = await adminSdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Read paper",
      scheduledDate: "2026-11-26",
      parseQuickSyntax: false,
    });
    const inboxTask = await adminSdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      title: "Private errand",
      scheduledDate: "2026-11-26",
      parseQuickSyntax: false,
    });

    const issued = await adminSdk.tokens.create({
      name: "Research-Only Agent",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const scopedSdk = createInkadeClient({ baseUrl, token: issued.rawToken });

    // Batch update touching an unauthorized inbox task must fail atomically before mutating researchTask
    await expectInkadeError(
      scopedSdk.tasks.batchUpdate({
        taskIds: [researchTask.id, inboxTask.id],
        priority: "p1",
      }),
      { status: 404, code: "NOT_FOUND" },
    );

    const afterRejectedBatch = await adminSdk.tasks.get(researchTask.id);
    expect(afterRejectedBatch.priority).toBe("none");

    // Authorized batch update on researchTask succeeds
    const batchOk = await scopedSdk.tasks.batchUpdate({
      taskIds: [researchTask.id],
      priority: "p1",
      scheduledSlot: "evening",
    });
    expect(batchOk.updated).toHaveLength(1);
    expect(batchOk.updated[0]?.priority).toBe("p1");
    expect(batchOk.updated[0]?.scheduledSlot).toBe("evening");

    // Verify MCP manage_task, delegate_task, and cancel_task enforce Space scope
    const mcpConn = await connectMcpClient(baseUrl, {
      name: "phase31-test",
      token: issued.rawToken,
    });

    try {
      const okMcp = await callMcpToolJson<{
        action: string;
        task: { id: string; scheduledDate: string | null };
      }>(mcpConn.client, "manage_task", {
        action: "update",
        taskId: researchTask.id,
        scheduledDate: "2026-11-30",
      });
      expect(okMcp.isError).toBe(false);
      expect(okMcp.json.action).toBe("update");
      expect(okMcp.json.task.scheduledDate).toBe("2026-11-30");

      const deniedMcp = await callMcpToolJson(mcpConn.client, "manage_task", {
        action: "update",
        taskId: inboxTask.id,
        scheduledDate: "2026-11-30",
      });
      expect(deniedMcp.isError).toBe(true);

      const delegatedMcp = await callMcpToolJson<{
        task: { delegatedBindingId: string | null };
        binding: { id: string };
      }>(mcpConn.client, "delegate_task", {
        taskId: researchTask.id,
        adeKind: "codex",
        externalThreadId: "thr_mcp_delegate_1",
      });
      expect(delegatedMcp.isError).toBe(false);
      expect(delegatedMcp.json.task.delegatedBindingId).toBe(delegatedMcp.json.binding.id);

      const canceledMcp = await callMcpToolJson<{
        cancelState: string;
        task: { delegatedBindingId: string | null };
      }>(mcpConn.client, "cancel_task", {
        taskId: researchTask.id,
        force: true,
        reason: "No longer needed",
      });
      expect(canceledMcp.isError).toBe(false);
      expect(canceledMcp.json.cancelState).toBe("canceled");
      expect(canceledMcp.json.task.delegatedBindingId).toBeUndefined();
      const reloadedTask = await adminSdk.tasks.get(researchTask.id);
      expect(reloadedTask.delegatedBindingId).toBeNull();
    } finally {
      await mcpConn.close();
    }
  });

  test("manages project milestones, custom workflow states with fallback reassignment, and recurring task completion via MCP", async () => {
    const { baseUrl } = await startTestServer();
    const sdk = createInkadeClient({ baseUrl });

    const project = await sdk.projects.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "Workflow State Governance",
      keyPrefix: "WSG",
    });
    const milestone = await sdk.projects.createMilestone(project.id, {
      name: "Beta Cutoff",
      targetDate: "2026-12-15",
    });
    expect(milestone.id).toMatch(/^mls_/);

    const triageState = await sdk.workflows.createState({
      scopeType: "project",
      scopeId: project.id,
      name: "Needs Review",
      category: "started",
      color: "amber",
    });
    const updatedState = await sdk.workflows.updateState(triageState.id, { name: "Peer Review" });
    expect(updatedState.name).toBe("Peer Review");

    const fallbackState = (await sdk.workflows.listStates()).find((s) => s.category === "unstarted")!;
    const recurring = await sdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      projectId: project.id,
      milestoneId: milestone.id,
      statusId: triageState.id,
      title: "Weekly status check",
      scheduledDate: "2026-11-25",
      recurrenceRule: "weekly",
      parseQuickSyntax: false,
    });

    // Deleting custom state reassigns task to fallbackStateId cleanly
    const delStateRes = await sdk.workflows.deleteState(triageState.id, {
      fallbackStateId: fallbackState.id,
    });
    expect(delStateRes.deleted).toBe(true);
    const reassigned = await sdk.tasks.get(recurring.id);
    expect(reassigned.statusId).toBe(fallbackState.id);

    // Completing recurring task spawns 2026-12-02 child and undoing trashes untouched child
    const completed = await sdk.tasks.complete(recurring.id, true);
    expect(completed.spawnedNextTaskId).toMatch(/^tsk_/);
    const spawned = await sdk.tasks.get(completed.spawnedNextTaskId!);
    expect(spawned.scheduledDate).toBe("2026-12-02");
    expect(spawned.recurrenceRule).toBe("weekly");

    const undone = await sdk.tasks.complete(recurring.id, false);
    expect(undone.completedAt).toBeNull();
    expect(undone.spawnedNextTaskId).toBeNull();
    const afterUndo = await sdk.tasks.list({
      spaceId: DEFAULT_SPACE_IDS.research,
      scheduledDate: "2026-12-02",
    });
    expect(afterUndo.some((t) => t.id === spawned.id)).toBe(false);
  });

  async function seedWorkflowOracleFixture(adminSdk: ReturnType<typeof createInkadeClient>) {
    const secretSpace = await adminSdk.spaces.create({ name: "Hidden Workflow Space", defaultKind: "article" });
    const secondPublicSpace = await adminSdk.spaces.create({ name: "Second Visible Space", defaultKind: "article" });
    const secretProject = await adminSdk.projects.create({
      spaceId: secretSpace.id,
      name: "Secret Proj",
      keyPrefix: "SPT",
    });
    const hiddenSpaceState = await adminSdk.workflows.createState({
      scopeType: "space",
      scopeId: secretSpace.id,
      name: "Hidden Space Stage",
      category: "started",
    });
    const hiddenProjectState = await adminSdk.workflows.createState({
      scopeType: "project",
      scopeId: secretProject.id,
      name: "Hidden Proj Stage",
      category: "started",
    });
    const visibleOtherState = await adminSdk.workflows.createState({
      scopeType: "space",
      scopeId: secondPublicSpace.id,
      name: "Other Visible Stage",
      category: "started",
    });
    return { secondPublicSpace, hiddenSpaceState, hiddenProjectState, visibleOtherState };
  }

  test("P1-10: createTask and updateTask return indistinguishable 404 NOT_FOUND for hidden-space/project statusId vs missing wst_*", async () => {
    const { baseUrl } = await startTestServer();
    const adminSdk = createInkadeClient({ baseUrl });
    const { secondPublicSpace, hiddenSpaceState, hiddenProjectState, visibleOtherState } =
      await seedWorkflowOracleFixture(adminSdk);

    const { rawToken } = await adminSdk.tokens.create({
      name: "p1-10-task-oracle-guard",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research, secondPublicSpace.id],
        includeDescendants: true,
      },
    });
    const postTask = (statusId: string) =>
      fetch(`${baseUrl}/api/v1/tasks`, {
        method: "POST",
        headers: { authorization: `Bearer ${rawToken}`, "content-type": "application/json" },
        body: JSON.stringify({ spaceId: DEFAULT_SPACE_IDS.research, title: "Workflow oracle probe", statusId }),
      });

    const [missingRes, hiddenSpaceRes, hiddenProjRes, visibleOtherRes] = await Promise.all([
      postTask("wst_nonexistent_oracle"),
      postTask(hiddenSpaceState.id),
      postTask(hiddenProjectState.id),
      postTask(visibleOtherState.id),
    ]);
    expect([missingRes.status, hiddenSpaceRes.status, hiddenProjRes.status, visibleOtherRes.status]).toEqual([
      404, 404, 404, 400,
    ]);
    const missingErr = (await missingRes.json()) as { error?: { code?: string; message?: string } };
    const hiddenSpaceErr = (await hiddenSpaceRes.json()) as { error?: { code?: string; message?: string } };
    const hiddenProjErr = (await hiddenProjRes.json()) as { error?: { code?: string; message?: string } };
    expect(missingErr.error?.message).toBe('Workflow state "wst_nonexistent_oracle" not found');
    expect(hiddenSpaceErr.error?.message).toBe(`Workflow state "${hiddenSpaceState.id}" not found`);
    expect(hiddenProjErr.error?.message).toBe(`Workflow state "${hiddenProjectState.id}" not found`);

    const scopedSdk = createInkadeClient({ baseUrl, token: rawToken });
    const task = await scopedSdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Update status oracle probe",
    });
    await expectInkadeError(scopedSdk.tasks.update(task.id, { statusId: hiddenSpaceState.id }), {
      status: 404,
      code: "NOT_FOUND",
    });
    await expectInkadeError(
      scopedSdk.tasks.update(task.id, { statusId: asWorkflowStateId("wst_nonexistent_oracle") }),
      { status: 404, code: "NOT_FOUND" },
    );
    await expectInkadeError(scopedSdk.tasks.update(task.id, { statusId: visibleOtherState.id }), {
      status: 400,
      code: "VALIDATION_ERROR",
    });
  });
});
