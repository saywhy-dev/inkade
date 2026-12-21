import { afterEach, describe, expect, test } from "bun:test";
import { asApprovalId, asWorkflowStateId, PENDING_THREAD_PREFIX, SYNC_WIRE_PROTOCOL_VERSION, type SyncMutationOp } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { promoteDelegatedTaskToStartedInTx } from "./services/task/delegation.ts";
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

    // Queued delegation must not prematurely move the task into a started workflow state.
    const queuedTask = await sdk.tasks.get(anytimeTask.id);
    expect(queuedTask.statusId).toBe(anytimeTask.statusId);
    expect(queuedTask.cancelRevertStatusId).toBeNull();

    const runningBinding = await instance.services.threadBinding.updateBinding(
      ownerPrincipal,
      delegated.binding.id,
      { status: "running" },
    );
    expect(typeof runningBinding.runningSince).toBe("string");
    const startedTask = await sdk.tasks.get(anytimeTask.id);
    expect(startedTask.statusId).not.toBe(anytimeTask.statusId);
    const startedState = (await sdk.workflows.listStates()).find(
      (state) => state.id === startedTask.statusId,
    );
    expect(startedState?.category).toBe("started");
    expect(startedTask.cancelRevertStatusId).toBe(anytimeTask.statusId);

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

  test("queued delegation uses PENDING_THREAD_PREFIX, claims atomically, promotes on claim, and cancel reverts the prior status", async () => {
    const { baseUrl, instance } = await startTestServer();
    const sdk = createInkadeClient({ baseUrl });
    const ownerPrincipal = makeOwnerPrincipal();

    const task = await sdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Claimable delegated task",
      parseQuickSyntax: false,
    });
    const priorStatusId = task.statusId;

    const delegated = await sdk.tasks.delegate(task.id, {
      adeKind: "codex",
      title: "Awaiting external claim",
    });
    expect(delegated.binding.externalThreadId.startsWith(PENDING_THREAD_PREFIX)).toBe(true);
    expect((await sdk.tasks.get(task.id)).statusId).toBe(priorStatusId);

    const claimed = await instance.services.threadBinding.claimBinding(
      ownerPrincipal,
      delegated.binding.id,
      { externalThreadId: "thr_claimed_delegated_task_1" },
    );
    expect(claimed.status).toBe("running");
    expect(claimed.runningSince).not.toBeNull();

    const claimedTask = await sdk.tasks.get(task.id);
    const startedState = (await sdk.workflows.listStates()).find(
      (state) => state.id === claimedTask.statusId,
    );
    expect(startedState?.category).toBe("started");
    expect(claimedTask.cancelRevertStatusId).toBe(priorStatusId);

    const canceled = await instance.services.task.cancelDelegate(ownerPrincipal, task.id, {
      force: true,
    });
    expect(canceled.cancelState).toBe("canceled");
    expect(canceled.task.statusId).toBe(priorStatusId);
    expect(canceled.task.cancelRevertStatusId).toBeNull();
    expect(canceled.task.delegatedBindingId).toBeNull();
  });

  test("delegating onto an already-running binding promotes immediately, and Sync V3 queued -> running does the same", async () => {
    const { baseUrl, instance } = await startTestServer();
    const sdk = createInkadeClient({ baseUrl });
    const ownerPrincipal = makeOwnerPrincipal();

    const attachedTask = await sdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Attach running binding",
      parseQuickSyntax: false,
    });
    const runningBinding = await sdk.threadBindings.upsert({
      target: { entityType: "task", entityId: attachedTask.id },
      adeKind: "codex",
      externalThreadId: "thr_already_running_binding",
      title: "Already running",
      status: "running",
    });
    const attached = await sdk.tasks.delegate(attachedTask.id, {
      bindingId: runningBinding.id,
    });
    const attachedStarted = (await sdk.workflows.listStates()).find(
      (state) => state.id === attached.task.statusId,
    );
    expect(attachedStarted?.category).toBe("started");
    expect(attached.task.cancelRevertStatusId).toBe(attachedTask.statusId);

    const syncTask = await sdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Sync promoted task",
      parseQuickSyntax: false,
    });
    const priorStatusId = syncTask.statusId;
    const syncDelegated = await sdk.tasks.delegate(syncTask.id, {
      adeKind: "codex",
      externalThreadId: "thr_sync_delegated_task_1",
      title: "Sync delegated",
    });
    expect((await sdk.tasks.get(syncTask.id)).statusId).toBe(priorStatusId);

    const nowIso = new Date().toISOString();
    const clientId = "cli_sync_thread_binding_promote";
    const pushRes = await instance.services.syncPush.push(ownerPrincipal, {
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      clientId,
      mutations: [
        {
          mutationId: "mut_sync_thread_binding_running",
          clientId,
          clientSeq: 1,
          partitionKey: `task:${syncTask.id}`,
          createdAt: nowIso,
          op: {
            op: "relation.mutate",
            relation: "thread_binding",
            action: "upsert",
            entityId: syncDelegated.binding.id,
            targetType: "task",
            targetId: syncTask.id,
            input: { status: "running" },
          },
        },
      ],
    });
    expect(pushRes.results[0]?.status).toBe("applied");
    const syncPromoted = await sdk.tasks.get(syncTask.id);
    const syncStarted = (await sdk.workflows.listStates()).find(
      (state) => state.id === syncPromoted.statusId,
    );
    expect(syncStarted?.category).toBe("started");
    expect(syncPromoted.cancelRevertStatusId).toBe(priorStatusId);

    const forgedRes = await instance.services.syncPush.push(ownerPrincipal, {
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      clientId: "cli_sync_thread_binding_forge",
      mutations: [
        {
          mutationId: "mut_sync_thread_binding_forge",
          clientId: "cli_sync_thread_binding_forge",
          clientSeq: 1,
          partitionKey: `task:${syncTask.id}`,
          createdAt: nowIso,
          op: {
            op: "relation.mutate",
            relation: "thread_binding",
            action: "upsert",
            entityId: syncDelegated.binding.id,
            targetType: "task",
            targetId: syncTask.id,
            input: { title: "Forged provenance", createdByTokenId: "tok_forged" },
          } as unknown as SyncMutationOp,
        },
      ],
    });
    expect(forgedRes.results[0]?.status).toBe("rejected");
    expect(forgedRes.results[0]?.errorCode).toBe("VALIDATION_ERROR");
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

  test("upsertBinding and renewLease promote queued delegated tasks to started atomically and revert cleanly on cancel", async () => {
    const { baseUrl, instance } = await startTestServer();
    const sdk = createInkadeClient({ baseUrl });
    const ownerPrincipal = makeOwnerPrincipal();
    const states = await sdk.workflows.listStates();

    // 1. Activation via upsertBinding(status: "running")
    const upsertTask = await sdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Promote via upsertBinding",
      parseQuickSyntax: false,
    });
    const upsertPriorStatusId = upsertTask.statusId;
    const upsertDelegated = await sdk.tasks.delegate(upsertTask.id, {
      adeKind: "codex",
      externalThreadId: "thr_upsert_promote_1",
      title: "Queued Upsert Binding",
    });
    expect((await sdk.tasks.get(upsertTask.id)).statusId).toBe(upsertPriorStatusId);

    const activatedByUpsert = await instance.services.threadBinding.upsertBinding(ownerPrincipal, {
      target: { entityType: "task", entityId: upsertTask.id },
      adeKind: "codex",
      externalThreadId: "thr_upsert_promote_1",
      title: "Running Upsert Binding",
      status: "running",
    });
    expect(activatedByUpsert.id).toBe(upsertDelegated.binding.id);
    expect(activatedByUpsert.status).toBe("running");

    const upsertPromotedTask = await sdk.tasks.get(upsertTask.id);
    expect(states.find((s) => s.id === upsertPromotedTask.statusId)?.category).toBe("started");
    expect(upsertPromotedTask.cancelRevertStatusId).toBe(upsertPriorStatusId);

    const upsertCanceled = await instance.services.task.cancelDelegate(ownerPrincipal, upsertTask.id, {
      force: true,
    });
    expect(upsertCanceled.task.statusId).toBe(upsertPriorStatusId);
    expect(upsertCanceled.task.cancelRevertStatusId).toBeNull();

    // 2. Activation via renewLease(status: "running")
    const leaseTask = await sdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Promote via renewLease",
      parseQuickSyntax: false,
    });
    const leasePriorStatusId = leaseTask.statusId;
    const leaseDelegated = await sdk.tasks.delegate(leaseTask.id, {
      adeKind: "codex",
      externalThreadId: "thr_renew_lease_promote_1",
      title: "Queued Lease Binding",
    });
    expect((await sdk.tasks.get(leaseTask.id)).statusId).toBe(leasePriorStatusId);

    const activatedByLease = await instance.services.threadBinding.renewLease(
      ownerPrincipal,
      leaseDelegated.binding.id,
      { status: "running" },
    );
    expect(activatedByLease.status).toBe("running");

    const leasePromotedTask = await sdk.tasks.get(leaseTask.id);
    expect(states.find((s) => s.id === leasePromotedTask.statusId)?.category).toBe("started");
    expect(leasePromotedTask.cancelRevertStatusId).toBe(leasePriorStatusId);

    const leaseCanceled = await instance.services.task.cancelDelegate(ownerPrincipal, leaseTask.id, {
      force: true,
    });
    expect(leaseCanceled.task.statusId).toBe(leasePriorStatusId);
    expect(leaseCanceled.task.cancelRevertStatusId).toBeNull();
  });

  test("approveBindingOp promotes waiting_input delegated tasks atomically for approved/adjusted and leaves denied unstarted", async () => {
    const { baseUrl, instance } = await startTestServer();
    const sdk = createInkadeClient({ baseUrl });
    const owner = makeOwnerPrincipal();
    const states = await sdk.workflows.listStates();

    const seedGatedDelegation = async (suffix: string) => {
      const task = await sdk.tasks.create({
        spaceId: DEFAULT_SPACE_IDS.research,
        title: `Approval promotion ${suffix}`,
        parseQuickSyntax: false,
      });
      const priorStatusId = task.statusId;
      const delegated = await sdk.tasks.delegate(task.id, {
        adeKind: "codex",
        externalThreadId: `thr_approve_${suffix}`,
        title: `Approval binding ${suffix}`,
      });
      const approvalId = asApprovalId(`apr_approve_${suffix}`);
      await instance.services.threadBinding.updateBinding(owner, delegated.binding.id, {
        status: "waiting_input",
        pendingApproval: {
          id: approvalId,
          action: "Run delegated task",
          risk: "medium",
          question: "Approve delegated task run?",
        },
      });
      return { task, binding: delegated.binding, priorStatusId, approvalId };
    };

    for (const decision of ["approved", "adjusted"] as const) {
      const fixture = await seedGatedDelegation(decision);
      const decided = await instance.services.threadBinding.approveBinding(
        owner,
        fixture.binding.id,
        {
          approvalId: fixture.approvalId,
          decision,
          ...(decision === "adjusted" ? { note: "Adjusted scope approved" } : {}),
        },
      );
      expect(decided.status).toBe("running");
      expect(decided.pendingApproval?.decision).toBe(decision);
      const promoted = await sdk.tasks.get(fixture.task.id);
      expect(states.find((s) => s.id === promoted.statusId)?.category).toBe("started");
      expect(promoted.cancelRevertStatusId).toBe(fixture.priorStatusId);
      expect(promoted.delegatedBindingId).toBe(fixture.binding.id);
    }

    const deniedFixture = await seedGatedDelegation("denied");
    const denied = await instance.services.threadBinding.approveBinding(
      owner,
      deniedFixture.binding.id,
      {
        approvalId: deniedFixture.approvalId,
        decision: "denied",
        note: "Do not run",
      },
    );
    expect(denied.status).toBe("failed");
    expect(denied.pendingApproval?.decision).toBe("denied");
    const afterDenied = await sdk.tasks.get(deniedFixture.task.id);
    expect(afterDenied.statusId).toBe(deniedFixture.priorStatusId);
    expect(afterDenied.cancelRevertStatusId).toBeNull();
    expect(states.find((s) => s.id === afterDenied.statusId)?.category).not.toBe("started");
  });

  test("waiting_input/failed recovery to running via updateBinding, renewLease, or upsertBinding promotes unstarted delegated tasks and preserves cancelRevertStatusId", async () => {
    const { baseUrl, instance } = await startTestServer();
    const sdk = createInkadeClient({ baseUrl });
    const owner = makeOwnerPrincipal();
    const states = await sdk.workflows.listStates();

    const createDelegated = async (label: string) => {
      const task = await sdk.tasks.create({
        spaceId: DEFAULT_SPACE_IDS.research,
        title: `Recovery promotion ${label}`,
        parseQuickSyntax: false,
      });
      const delegated = await sdk.tasks.delegate(task.id, {
        adeKind: "codex",
        externalThreadId: `thr_recovery_${label}`,
        title: `Recovery binding ${label}`,
      });
      return { task, binding: delegated.binding, priorStatusId: task.statusId };
    };

    const scenarios = [
      { label: "update_waiting", from: "waiting_input", via: "update" },
      { label: "update_failed", from: "failed", via: "update" },
      { label: "lease_waiting", from: "waiting_input", via: "lease" },
      { label: "lease_failed", from: "failed", via: "lease" },
      { label: "upsert_waiting", from: "waiting_input", via: "upsert" },
    ] as const;

    for (const scenario of scenarios) {
      const { task, binding, priorStatusId } = await createDelegated(scenario.label);
      await instance.services.threadBinding.updateBinding(owner, binding.id, {
        status: scenario.from,
      });
      if (scenario.via === "update") {
        const row = await instance.services.threadBinding.updateBinding(owner, binding.id, {
          status: "running",
        });
        expect(row.status).toBe("running");
      } else if (scenario.via === "lease") {
        const row = await instance.services.threadBinding.renewLease(owner, binding.id, {
          status: "running",
        });
        expect(row.status).toBe("running");
      } else {
        const row = await instance.services.threadBinding.upsertBinding(owner, {
          target: { entityType: "task", entityId: task.id },
          adeKind: "codex",
          externalThreadId: `thr_recovery_${scenario.label}`,
          title: `Recovery binding ${scenario.label}`,
          status: "running",
        });
        expect(row.id).toBe(binding.id);
        expect(row.status).toBe("running");
      }
      const promoted = await sdk.tasks.get(task.id);
      expect(states.find((s) => s.id === promoted.statusId)?.category).toBe("started");
      expect(promoted.cancelRevertStatusId).toBe(priorStatusId);
    }

    // Boundary re-promotion preserves an already recorded cancelRevertStatusId.
    const boundary = await createDelegated("boundary_preserve");
    const secondaryUnstarted = await sdk.workflows.createState({
      scopeType: "space",
      scopeId: DEFAULT_SPACE_IDS.research,
      name: "Boundary Unstarted",
      category: "unstarted",
    });
    await instance.kernel.work.setTaskDelegation(DEFAULT_WORKSPACE_ID, boundary.task.id, {
      bindingId: boundary.binding.id,
      nextStatusId: secondaryUnstarted.id,
      cancelRevertStatusId: boundary.priorStatusId,
    });
    await instance.services.threadBinding.updateBinding(owner, boundary.binding.id, {
      status: "waiting_input",
    });
    await instance.services.threadBinding.updateBinding(owner, boundary.binding.id, {
      status: "running",
    });
    const boundaryPromoted = await sdk.tasks.get(boundary.task.id);
    expect(states.find((s) => s.id === boundaryPromoted.statusId)?.category).toBe("started");
    expect(boundaryPromoted.cancelRevertStatusId).toBe(boundary.priorStatusId);
  });

  test("binding transition promotion never rewrites completed, canceled, trashed, or foreign-delegated tasks", async () => {
    const { baseUrl, instance } = await startTestServer();
    const sdk = createInkadeClient({ baseUrl });
    const owner = makeOwnerPrincipal();
    const states = await sdk.workflows.listStates();
    const completedState = states.find((s) => s.category === "completed")!;
    const canceledState = states.find((s) => s.category === "canceled")!;

    const createDelegated = async (label: string) => {
      const task = await sdk.tasks.create({
        spaceId: DEFAULT_SPACE_IDS.research,
        title: `Terminal guard ${label}`,
        parseQuickSyntax: false,
      });
      const delegated = await sdk.tasks.delegate(task.id, {
        adeKind: "codex",
        externalThreadId: `thr_guard_${label}`,
        title: `Guard binding ${label}`,
      });
      return { task, binding: delegated.binding, priorStatusId: task.statusId };
    };

    // Completed task (completed category + completedAt) is never promoted.
    const completedCase = await createDelegated("completed");
    const completedTask = await sdk.tasks.complete(completedCase.task.id, true);
    expect(completedTask.completedAt).not.toBeNull();
    expect(completedTask.statusId).toBe(completedState.id);
    await instance.services.threadBinding.updateBinding(owner, completedCase.binding.id, {
      status: "waiting_input",
    });
    await instance.services.threadBinding.updateBinding(owner, completedCase.binding.id, {
      status: "running",
    });
    const afterCompleted = await sdk.tasks.get(completedCase.task.id);
    expect(afterCompleted.statusId).toBe(completedTask.statusId);
    expect(afterCompleted.cancelRevertStatusId).toBeNull();

    // Canceled workflow state is never promoted.
    const canceledCase = await createDelegated("canceled");
    const canceledTask = await sdk.tasks.update(canceledCase.task.id, {
      statusId: canceledState.id,
    });
    await instance.services.threadBinding.updateBinding(owner, canceledCase.binding.id, {
      status: "failed",
    });
    await instance.services.threadBinding.renewLease(owner, canceledCase.binding.id, {
      status: "running",
    });
    const afterCanceled = await sdk.tasks.get(canceledCase.task.id);
    expect(afterCanceled.statusId).toBe(canceledTask.statusId);
    expect(afterCanceled.cancelRevertStatusId).toBeNull();

    // Trashed task is never promoted (binding mutation stays fail-closed on trashed targets).
    const trashedCase = await createDelegated("trashed");
    await sdk.tasks.delete(trashedCase.task.id);
    await expectInkadeError(
      instance.services.threadBinding.updateBinding(owner, trashedCase.binding.id, {
        status: "running",
      }),
      { status: 404, code: "NOT_FOUND" },
    );
    const promotedTrashed = await instance.kernel.tx.runInTx(() =>
      promoteDelegatedTaskToStartedInTx(instance.kernel, DEFAULT_WORKSPACE_ID, {
        id: trashedCase.binding.id,
        target: { entityType: "task", entityId: trashedCase.task.id },
        status: "running",
      }),
    );
    expect(promotedTrashed).toBeNull();
    const trashedTask = await instance.kernel.work.getTaskById(
      DEFAULT_WORKSPACE_ID,
      trashedCase.task.id,
    );
    expect(trashedTask?.trashedAt).not.toBeNull();
    expect(trashedTask?.statusId).toBe(trashedCase.priorStatusId);

    // Task delegated to another binding is never promoted by a foreign running binding.
    const foreignCase = await createDelegated("foreign");
    const foreignBinding = await sdk.threadBindings.upsert({
      target: { entityType: "task", entityId: foreignCase.task.id },
      adeKind: "claude-code",
      externalThreadId: "thr_guard_foreign_other",
      title: "Foreign Binding",
      status: "queued",
    });
    expect(foreignBinding.id).not.toBe(foreignCase.binding.id);
    await instance.services.threadBinding.updateBinding(owner, foreignBinding.id, {
      status: "waiting_input",
    });
    await instance.services.threadBinding.updateBinding(owner, foreignBinding.id, {
      status: "running",
    });
    const afterForeign = await sdk.tasks.get(foreignCase.task.id);
    expect(afterForeign.statusId).toBe(foreignCase.priorStatusId);
    expect(afterForeign.delegatedBindingId).toBe(foreignCase.binding.id);
    expect(afterForeign.cancelRevertStatusId).toBeNull();

    // Undelegated task with a stray running binding is never promoted.
    const undelegatedTask = await sdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Undelegated guard",
      parseQuickSyntax: false,
    });
    const strayBinding = await sdk.threadBindings.upsert({
      target: { entityType: "task", entityId: undelegatedTask.id },
      adeKind: "codex",
      externalThreadId: "thr_guard_stray_binding",
      title: "Stray Binding",
      status: "queued",
    });
    await instance.services.threadBinding.updateBinding(owner, strayBinding.id, {
      status: "waiting_input",
    });
    await instance.services.threadBinding.updateBinding(owner, strayBinding.id, {
      status: "running",
    });
    const afterStray = await sdk.tasks.get(undelegatedTask.id);
    expect(afterStray.statusId).toBe(undelegatedTask.statusId);
    expect(afterStray.cancelRevertStatusId).toBeNull();
  });

  test("promoteDelegatedTaskToStartedInTx preserves an existing cancelRevertStatusId on boundary re-promotion", async () => {
    const { baseUrl, instance } = await startTestServer();
    const sdk = createInkadeClient({ baseUrl });

    const initialTask = await sdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Preserve revert status on re-promotion",
      parseQuickSyntax: false,
    });
    const originalStatusId = initialTask.statusId;
    const secondaryUnstarted = await sdk.workflows.createState({
      scopeType: "space",
      scopeId: DEFAULT_SPACE_IDS.research,
      name: "Ready For Re-Promotion",
      category: "unstarted",
    });

    const delegated = await sdk.tasks.delegate(initialTask.id, {
      adeKind: "codex",
      externalThreadId: "thr_preserve_revert_1",
      title: "Queued Revert Preserve",
    });
    const runningBinding = await instance.kernel.object.updateThreadBinding(
      DEFAULT_WORKSPACE_ID,
      delegated.binding.id,
      { status: "running" },
    );
    await instance.kernel.work.setTaskDelegation(DEFAULT_WORKSPACE_ID, initialTask.id, {
      bindingId: runningBinding.id,
      nextStatusId: secondaryUnstarted.id,
      cancelRevertStatusId: originalStatusId,
    });

    const promoted = await instance.kernel.tx.runInTx(() =>
      promoteDelegatedTaskToStartedInTx(instance.kernel, DEFAULT_WORKSPACE_ID, runningBinding),
    );
    expect(promoted).not.toBeNull();
    const states = await sdk.workflows.listStates();
    expect(states.find((s) => s.id === promoted?.statusId)?.category).toBe("started");
    expect(promoted?.cancelRevertStatusId).toBe(originalStatusId);
  });

  test("POST /api/v1/tasks/:id/restore restores soft-deleted task with original id, taskKey, and comments/links", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-task-restore-", inMemory: true });
    const sdk = createInkadeClient({ baseUrl });
    const project = await sdk.projects.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "Restore Project",
      keyPrefix: "RS",
    });
    const created = await sdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      projectId: project.id,
      title: "Preserve original identity on undo",
      parseQuickSyntax: false,
    });
    const sub = await sdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      projectId: project.id,
      parentTaskId: created.id,
      title: "Child subtask",
      parseQuickSyntax: false,
    });
    const comment = await sdk.comments.create({
      targetType: "task",
      targetId: created.id,
      anchorKind: "entity",
      color: "amber",
      bodyMarkdown: "Keep this comment on restore",
    });

    const delRes = await sdk.tasks.delete(created.id);
    expect(delRes.deleted).toBe(true);
    expect(delRes.id).toBe(created.id);

    const openAfterDelete = await sdk.tasks.list({ projectId: project.id });
    expect(openAfterDelete.some((t) => t.id === created.id)).toBe(false);

    const restored = await sdk.tasks.restore(created.id);
    expect(restored.id).toBe(created.id);
    expect(restored.taskKey).toBe(created.taskKey);
    expect(restored.trashedAt).toBeNull();

    const fetched = await sdk.tasks.get(created.id);
    expect(fetched.id).toBe(created.id);
    expect(fetched.taskKey).toBe(created.taskKey);

    const commentsAfterRestore = await sdk.comments.list({
      targetType: "task",
      targetId: created.id,
    });
    expect(commentsAfterRestore.map((c) => c.id)).toContain(comment.id);
    expect(sub.parentTaskId).toBe(created.id);

    // Restricted token outside spc_research cannot restore or probe existence
    const otherSpace = await sdk.spaces.create({ name: "Other Space", slug: "other-restore" });
    const scopedToken = await sdk.tokens.create({
      name: "other-space-writer",
      scope: {
        permission: "write",
        spaceIds: [otherSpace.id],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const scopedSdk = createInkadeClient({ baseUrl, token: scopedToken.rawToken });
    await expectInkadeError(scopedSdk.tasks.restore(created.id), {
      status: 404,
      code: "NOT_FOUND",
    });
  });
});
