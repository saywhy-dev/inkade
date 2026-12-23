import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  asApiTokenId,
  asUserId,
  asWorkspaceId,
  DEFAULT_LOCAL_OWNER_ID,
  resolveCancelAckTimeoutMs,
  resolveScopeForWorkspaceRole,
  type InkadeEvent,
} from "@inkade/core";
import {
  createInkadeDbKernel,
  createSqliteDatabase,
  DEFAULT_SPACE_IDS,
  DEFAULT_WORKSPACE_ID,
  seedDefaultWorkspace,
  type SqliteDatabaseBundle,
} from "@inkade/db";
import {
  createExecutionContext,
  type ExecutionContext,
} from "../../application/execution-context.ts";
import { createPostCommitQueue } from "../../application/post-commit.ts";
import { SlidingWindowRateLimiter } from "../../lib/rate-limiter.ts";
import { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import { EntityCommentService } from "../entity-comment-service.ts";
import { TaskService } from "../task-service.ts";
import { ThreadBindingService } from "../thread-binding-service.ts";
import { WakeService } from "../wake-service.ts";
import { createCommentMentionWakeBridge, createTaskWakeEventBridge } from "./bridges.ts";
import { enqueueWakeOp } from "./enqueue.ts";
import { runWakeMaintenanceSweepOp } from "./sweep.ts";
import {
  buildWakeSenderRateLimitKey,
  buildWakeTargetRateLimitKey,
  type WakeServiceKernel,
} from "./types.ts";

const bundles: SqliteDatabaseBundle[] = [];
const wakeServices: WakeService[] = [];

afterEach(() => {
  while (wakeServices.length > 0) {
    wakeServices.pop()?.stopBackgroundSweep();
  }
  while (bundles.length > 0) {
    bundles.pop()?.sqlite.close();
  }
});

async function setupFixture() {
  const bundle = createSqliteDatabase(":memory:");
  bundles.push(bundle);
  const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
  await seedDefaultWorkspace(kernel);
  const sseHub = new SseHub({ spaces: kernel });

  const owner: Principal = {
    kind: "user",
    userId: asUserId(DEFAULT_LOCAL_OWNER_ID),
    workspaceId: DEFAULT_WORKSPACE_ID,
    workspaceRole: "owner",
    scope: resolveScopeForWorkspaceRole("owner"),
    actorType: "human",
    actorId: asUserId(DEFAULT_LOCAL_OWNER_ID),
  };

  const agentTokenId = asApiTokenId("tok_wake_agent_1");
  await kernel.workspaceAuth.createApiToken(DEFAULT_WORKSPACE_ID, {
    id: agentTokenId,
    name: "Agent Worker",
    scope: resolveScopeForWorkspaceRole("editor"),
    tokenHash: "hash_wake_agent_1",
    tokenPrefix: "tok_w",
  });
  const agentPrincipal: Principal = {
    kind: "token",
    tokenId: agentTokenId,
    tokenName: "Agent Worker",
    workspaceId: DEFAULT_WORKSPACE_ID,
    scope: resolveScopeForWorkspaceRole("editor"),
    actorType: "agent",
    actorId: agentTokenId,
  };

  const wakeService = new WakeService(
    kernel,
    sseHub,
    { cancelAckProfiles: { "claude-code": { level: "L1" } } },
  );
  wakeServices.push(wakeService);

  const threadBindingService = new ThreadBindingService(
    kernel,
    sseHub,
    undefined,
    wakeService,
  );

  return { kernel, sseHub, owner, agentPrincipal, wakeService, threadBindingService };
}

describe("ThreadBindingService + WakeService inkade.wake.v2", () => {
  test("binds polymorphic task target, appends activity, renews lease, and cancels via wake.v2", async () => {
    const { kernel, owner, agentPrincipal, wakeService, threadBindingService } = await setupFixture();
    const task = await kernel.work.createTask(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      title: "Verify wake v2 task binding",
    });

    const binding = await threadBindingService.upsertBinding(agentPrincipal, {
      target: { entityType: "task", entityId: task.id },
      adeKind: "claude-code",
      externalThreadId: "thr_task_1",
      title: "Task Worker Session",
    });
    expect(binding.target).toEqual({ entityType: "task", entityId: task.id });
    expect(binding.targetTitle).toBe("Verify wake v2 task binding");

    const withActivity = await threadBindingService.appendActivity(agentPrincipal, binding.id, {
      kind: "action",
      summary: "Scanned repository tests",
    });
    expect(withActivity.activities.length).toBeGreaterThanOrEqual(1);

    const renewed = await threadBindingService.renewLease(agentPrincipal, binding.id, {
      leaseDurationSec: 600,
    });
    expect(renewed.leaseExpiresAt).toBeTruthy();

    const canceling = await threadBindingService.requestCancel(owner, binding.id, {
      reason: "Stop task worker cleanly",
    });
    expect(canceling.cancelRequestedAt).toBeTruthy();

    const events = await wakeService.pollWakeEvents(agentPrincipal, { bindingId: binding.id });
    expect(events).toHaveLength(1);
    const wake = events[0]!;
    expect(wake.sourcePayload.kind).toBe("inkade.wake.v2");
    expect(wake.sourcePayload.target).toEqual({ entityType: "task", entityId: task.id });
    expect(wake.sourcePayload.targetTitle).toBe("Verify wake v2 task binding");
    expect(wake.sourcePayload.reason).toBe("cancel_requested");
    expect(wake.sourcePayload.rootWakeId).toBeNull();
    expect(wake.sourcePayload.hop).toBe(0);
    expect(wake.sourcePayload.senderPrincipalId).toBe(`user:${DEFAULT_LOCAL_OWNER_ID}`);

    const chainedWake = await wakeService.enqueueWake(owner, {
      target: { entityType: "task", entityId: task.id },
      bindingId: binding.id,
      reason: "comment_mention",
      rootWakeId: wake.id,
      hop: 1,
      senderPrincipalId: `user:${owner.userId}`,
      summary: "Chained hop 1 wake",
      messageText: "Follow-up on root wake",
    });
    expect(chainedWake?.sourcePayload.rootWakeId).toBe(wake.id);
    expect(chainedWake?.sourcePayload.hop).toBe(1);

    const acked = await threadBindingService.ackCancel(agentPrincipal, binding.id, { status: "canceled" });
    expect(acked.releasedAt).toBeTruthy();
    expect(acked.status).toBe("canceled");
  });

  test("enforces self-trigger prevention, loop hop bound, sender rate limit, live scope re-check, and sweep timeouts", async () => {
    const { kernel, owner, agentPrincipal, wakeService, threadBindingService } = await setupFixture();
    const task = await kernel.work.createTask(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      title: "Delegated task for sweep",
    });
    await wakeService.heartbeatBridgeSession(agentPrincipal, {
      harnessName: "claude-code",
      adeKind: "claude-code",
      externalThreadId: "thr_task_sweep",
      workspacePath: "/tmp/ws-sweep",
    });
    const binding = await threadBindingService.upsertBinding(agentPrincipal, {
      target: { entityType: "task", entityId: task.id },
      adeKind: "claude-code",
      externalThreadId: "thr_task_sweep",
      title: "Sweep Session",
    });
    await kernel.work.setTaskDelegation(DEFAULT_WORKSPACE_ID, task.id, {
      bindingId: binding.id,
    });

    // Self-trigger: agent sending wake to its own binding is skipped during poll (returns null on self-skip)
    const selfWake = await wakeService.enqueueWake(agentPrincipal, {
      target: { entityType: "task", entityId: task.id },
      bindingId: binding.id,
      reason: "comment_mention",
      senderPrincipalId: `token:${agentPrincipal.tokenId}`,
      summary: "Self wake",
      messageText: "Self ping",
    });
    expect(selfWake).toBeNull();

    // Hop > MAX_WAKE_HOP skips wakeup loop cleanly
    const overHop = await wakeService.enqueueWake(owner, {
      target: { entityType: "task", entityId: task.id },
      bindingId: binding.id,
      reason: "comment_mention",
      senderPrincipalId: `user:${owner.userId}`,
      hop: 3,
      summary: "Hop loop",
      messageText: "Exceeded hop count",
    });
    expect(overHop).toBeNull();

    // Enqueue a live wake on the task first so SQL/live scope filtering can be proven directly
    await wakeService.enqueueWake(owner, {
      target: { entityType: "task", entityId: task.id },
      reason: "task_delegated",
      senderPrincipalId: `user:${owner.userId}`,
      summary: "Scope visibility probe",
      messageText: "Should stay hidden from restricted principal",
    });

    // Live scope re-check: narrower principal without inbox space loses visibility
    const readOnlyRestrictedToken = asApiTokenId("tok_wake_restricted");
    const restrictedPrincipal: Principal = {
      kind: "token",
      tokenId: readOnlyRestrictedToken,
      tokenName: "Restricted Reader",
      workspaceId: DEFAULT_WORKSPACE_ID,
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.daily],
        includeDescendants: true,
        tagAllowlist: [],
        allowedEntityTypes: ["*"],
        denyHardDelete: true,
        allowGovernanceMutation: false,
      },
      actorType: "agent",
      actorId: readOnlyRestrictedToken,
    };
    let pollErr: unknown;
    try {
      await wakeService.pollWakeEvents(restrictedPrincipal, { targetType: "task", targetId: task.id });
    } catch (err) {
      pollErr = err;
    }
    expect(pollErr).toMatchObject({ code: "NOT_FOUND" });
    const crossSpacePoll = await wakeService.pollWakeEvents(restrictedPrincipal);
    expect(crossSpacePoll).toHaveLength(0);

    // Rate limiting per senderPrincipalId across distinct targets (1 earlier + 19 across task/task2 => 20 allowed, 21st fails)
    const task2 = await kernel.work.createTask(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      title: "Second task for sender rate limit",
    });
    for (let i = 0; i < 9; i += 1) {
      await wakeService.enqueueWake(owner, {
        target: { entityType: "task", entityId: task.id },
        reason: "comment_mention",
        senderPrincipalId: `user:${owner.userId}`,
        summary: `Wake A${i}`,
        messageText: `Message A${i}`,
      });
      await wakeService.enqueueWake(owner, {
        target: { entityType: "task", entityId: task2.id },
        reason: "comment_mention",
        senderPrincipalId: `user:${owner.userId}`,
        summary: `Wake B${i}`,
        messageText: `Message B${i}`,
      });
    }
    await wakeService.enqueueWake(owner, {
      target: { entityType: "task", entityId: task2.id },
      reason: "comment_mention",
      senderPrincipalId: `user:${owner.userId}`,
      summary: "Wake B9 (20th)",
      messageText: "Message B9 (20th)",
    });
    let rateLimitErr: unknown;
    try {
      await wakeService.enqueueWake(owner, {
        target: { entityType: "task", entityId: task2.id },
        reason: "comment_mention",
        senderPrincipalId: `user:${owner.userId}`,
        summary: "21st wake exceeds per-sender limit",
        messageText: "Should throw RATE_LIMITED",
      });
    } catch (err) {
      rateLimitErr = err;
    }
    expect(rateLimitErr).toMatchObject({ code: "RATE_LIMITED" });

    // Mark cancelRequestedAt older than L1 timeout (30s) and verify sweep force-releases binding + reverts task
    const l1TimeoutMs = resolveCancelAckTimeoutMs("claude-code");
    expect(l1TimeoutMs).toBe(30_000);
    await kernel.object.updateThreadBinding(DEFAULT_WORKSPACE_ID, binding.id, {
      cancelRequestedAt: new Date(Date.now() - l1TimeoutMs - 5_000).toISOString(),
    });
    const sweepResult = await wakeService.runMaintenanceSweep([asWorkspaceId(DEFAULT_WORKSPACE_ID)]);
    expect(sweepResult.forceReleasedBindings).toBe(1);
    expect(sweepResult.revertedTasks).toBe(1);

    const updatedBinding = await kernel.object.getThreadBindingById(DEFAULT_WORKSPACE_ID, binding.id);
    expect(updatedBinding?.releasedAt).toBeTruthy();
    expect(updatedBinding?.status).toBe("canceled");
    const revertedTask = await kernel.work.getTaskById(DEFAULT_WORKSPACE_ID, task.id);
    expect(revertedTask?.delegatedBindingId).toBeNull();
  });
});

/**
 * Captures every frame the hub actually publishes so a test can prove a deferred effect either
 * fired exactly once after commit or never fired at all after a rollback.
 */
function captureSse(sseHub: SseHub): InkadeEvent[] {
  const published: InkadeEvent[] = [];
  sseHub.onPublish((envelope) => {
    published.push(envelope);
  });
  return published;
}

function countFrames(published: readonly InkadeEvent[], predicate: (event: InkadeEvent) => boolean) {
  return published.filter(predicate).length;
}

describe("PostCommit deferral for task / comment / wake / thread-binding / sweep", () => {
  test("enqueueWakeOp keeps the wake row in the transaction but defers rate-limit bookkeeping, long-poll notification and SSE", async () => {
    const { kernel, sseHub, owner } = await setupFixture();
    const published = captureSse(sseHub);
    const notified: string[] = [];
    const limiter = new SlidingWindowRateLimiter({ maxRequests: 20, windowMs: 60_000 });
    const task = await kernel.work.createTask(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      title: "Deferred wake target",
    });
    const target = { entityType: "task" as const, entityId: task.id };
    const targetKey = buildWakeTargetRateLimitKey(DEFAULT_WORKSPACE_ID, null, target);
    const senderKey = buildWakeSenderRateLimitKey(DEFAULT_WORKSPACE_ID, `user:${owner.userId}`);
    const nowMs = Date.now();

    const enqueue = (ctx?: ExecutionContext) =>
      enqueueWakeOp({
        kernel,
        sseHub,
        rateLimiter: limiter,
        notifyWaiters: (workspaceId) => {
          notified.push(workspaceId);
        },
        principal: owner,
        input: {
          target,
          reason: "comment_mention",
          senderPrincipalId: `user:${owner.userId}`,
          summary: "Deferred wake",
          messageText: "Deferred wake body",
        },
        ...(ctx !== undefined ? { ctx } : {}),
      });

    // 1) Rolled back command: the DB write happened, every outside effect stayed queued.
    const rollbackQueue = createPostCommitQueue();
    const rollbackCtx = createExecutionContext({ transport: "rest", postCommit: rollbackQueue });
    const rolledBackWake = await enqueue(rollbackCtx);
    expect(rolledBackWake).not.toBeNull();
    expect(published).toHaveLength(0);
    expect(notified).toHaveLength(0);
    expect(limiter.count(targetKey, nowMs)).toBe(0);
    expect(limiter.count(senderKey, nowMs)).toBe(0);
    const queued = rollbackQueue.pendingCounts();
    expect(queued.sseEvents).toBe(1);
    // One dispatch records the rate-limit hits, one notifies long-polling agents.
    expect(queued.wakeDispatches).toBe(2);
    expect(queued.syncPokes).toBe(0);
    expect(queued.documentIndexes).toBe(0);
    rollbackQueue.discard();
    expect(rollbackQueue.isEmpty()).toBe(true);
    expect(published).toHaveLength(0);
    expect(notified).toHaveLength(0);
    expect(limiter.count(targetKey, nowMs)).toBe(0);
    expect(limiter.count(senderKey, nowMs)).toBe(0);

    // 2) Committed command: exactly one notification, one frame and one rate-limit record.
    const commitQueue = createPostCommitQueue();
    const commitCtx = createExecutionContext({ transport: "rest", postCommit: commitQueue });
    await enqueue(commitCtx);
    expect(published).toHaveLength(0);
    expect(notified).toHaveLength(0);
    await commitQueue.flush({ syncAudit: kernel.syncAudit, publish: () => {} });
    expect(notified).toEqual([DEFAULT_WORKSPACE_ID]);
    expect(countFrames(published, (event) => event.type === "wake.enqueued")).toBe(1);
    expect(limiter.count(targetKey, nowMs)).toBe(1);
    expect(limiter.count(senderKey, nowMs)).toBe(1);

    // 3) Legacy synchronous fallback outside the pipeline is unchanged.
    const syncWake = await enqueue();
    expect(syncWake).not.toBeNull();
    expect(notified).toHaveLength(2);
    expect(countFrames(published, (event) => event.type === "wake.enqueued")).toBe(2);
    expect(limiter.count(targetKey, nowMs)).toBe(2);
  });

  test("a rolled-back task + comment write emits 0 SSE, writes 0 wakes and pollutes no rate limiter", async () => {
    const { kernel, sseHub, owner, agentPrincipal, wakeService, threadBindingService } =
      await setupFixture();
    const published = captureSse(sseHub);
    const taskService = new TaskService({
      kernel,
      sseHub,
      onWakeEvent: createTaskWakeEventBridge(wakeService),
    });
    const commentService = new EntityCommentService({
      kernel,
      sseHub,
      onCommentMentionWake: createCommentMentionWakeBridge(wakeService),
    });

    const task = await kernel.work.createTask(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      title: "Rollback task",
    });
    const binding = await threadBindingService.upsertBinding(agentPrincipal, {
      target: { entityType: "task", entityId: task.id },
      adeKind: "claude-code",
      externalThreadId: "thr_rollback_task",
      title: "Rollback Session",
    });
    published.length = 0;
    const beforeIso = new Date(Date.now() - 1_000).toISOString();

    const rollbackQueue = createPostCommitQueue();
    const rollbackCtx = createExecutionContext({ transport: "rest", postCommit: rollbackQueue });
    let rollbackError: unknown;
    try {
      await kernel.tx.runInTx(async () => {
        await taskService.updateTask(owner, task.id, { title: "Rollback task v2" }, rollbackCtx);
        await commentService.createComment(
          owner,
          {
            targetType: "task",
            targetId: task.id,
            anchorKind: "entity",
            bodyMarkdown: "@agent please inspect the rollback path",
            mentionBindingId: binding.id,
          },
          rollbackCtx,
        );
        await wakeService.enqueueWake(
          owner,
          {
            target: { entityType: "task", entityId: task.id },
            reason: "task_delegated",
            summary: "Rollback wake",
            messageText: "Rollback wake body",
          },
          rollbackCtx,
        );
        // Nothing may escape while the transaction is still open.
        expect(published).toHaveLength(0);
        expect(rollbackQueue.isEmpty()).toBe(false);
        throw new Error("rollback-now");
      });
    } catch (err) {
      rollbackError = err;
    }
    expect(rollbackError).toBeInstanceOf(Error);
    rollbackQueue.discard();

    expect(published).toHaveLength(0);
    const unchangedTask = await kernel.work.getTaskById(DEFAULT_WORKSPACE_ID, task.id);
    expect(unchangedTask?.title).toBe("Rollback task");
    const commentsAfterRollback = await kernel.object.listComments(DEFAULT_WORKSPACE_ID, {
      targetType: "task",
      targetId: task.id,
    });
    expect(commentsAfterRollback.total).toBe(0);
    expect(
      await kernel.object.countRecentWakeEvents(DEFAULT_WORKSPACE_ID, { sinceIso: beforeIso }),
    ).toBe(0);
    expect(await wakeService.pollWakeEvents(agentPrincipal, { bindingId: binding.id })).toHaveLength(0);

    // Committed command: exactly one frame per entity plus one frame per wake, and real rows.
    const commitQueue = createPostCommitQueue();
    const commitCtx = createExecutionContext({ transport: "rest", postCommit: commitQueue });
    await kernel.tx.runInTx(async () => {
      await taskService.updateTask(owner, task.id, { title: "Commit task v2" }, commitCtx);
      await commentService.createComment(
        owner,
        {
          targetType: "task",
          targetId: task.id,
          anchorKind: "entity",
          bodyMarkdown: "@agent please inspect the commit path",
          mentionBindingId: binding.id,
        },
        commitCtx,
      );
      await wakeService.enqueueWake(
        owner,
        {
          target: { entityType: "task", entityId: task.id },
          reason: "task_delegated",
          summary: "Commit wake",
          messageText: "Commit wake body",
        },
        commitCtx,
      );
      expect(published).toHaveLength(0);
    });
    expect(published).toHaveLength(0);
    await commitQueue.flush({ syncAudit: kernel.syncAudit, publish: () => {} });

    expect(
      countFrames(
        published,
        (event) => event.type === "entity.changed" && event.entityType === "task",
      ),
    ).toBe(1);
    expect(
      countFrames(
        published,
        (event) => event.type === "entity.changed" && event.entityType === "entity_comment",
      ),
    ).toBe(1);
    expect(countFrames(published, (event) => event.type === "wake.enqueued")).toBe(2);
    const committedTask = await kernel.work.getTaskById(DEFAULT_WORKSPACE_ID, task.id);
    expect(committedTask?.title).toBe("Commit task v2");
    const commentsAfterCommit = await kernel.object.listComments(DEFAULT_WORKSPACE_ID, {
      targetType: "task",
      targetId: task.id,
    });
    expect(commentsAfterCommit.total).toBe(1);
  });

  test("thread-binding cancel request defers its SSE and wake, and publishes them only after commit", async () => {
    const { kernel, sseHub, owner, agentPrincipal, wakeService, threadBindingService } =
      await setupFixture();
    const published = captureSse(sseHub);
    const task = await kernel.work.createTask(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      title: "Binding deferral task",
    });
    const binding = await threadBindingService.upsertBinding(agentPrincipal, {
      target: { entityType: "task", entityId: task.id },
      adeKind: "claude-code",
      externalThreadId: "thr_binding_deferral",
      title: "Binding Deferral Session",
    });
    published.length = 0;
    const beforeIso = new Date(Date.now() - 1_000).toISOString();

    const rollbackQueue = createPostCommitQueue();
    const rollbackCtx = createExecutionContext({ transport: "rest", postCommit: rollbackQueue });
    let rollbackError: unknown;
    try {
      await kernel.tx.runInTx(async () => {
        await threadBindingService.requestCancel(
          owner,
          binding.id,
          { reason: "Rolled back cancel" },
          rollbackCtx,
        );
        expect(published).toHaveLength(0);
        throw new Error("rollback-cancel");
      });
    } catch (err) {
      rollbackError = err;
    }
    expect(rollbackError).toBeInstanceOf(Error);
    rollbackQueue.discard();
    expect(published).toHaveLength(0);
    expect((await kernel.object.getThreadBindingById(DEFAULT_WORKSPACE_ID, binding.id))?.cancelRequestedAt).toBeNull();
    expect(
      await kernel.object.countRecentWakeEvents(DEFAULT_WORKSPACE_ID, { sinceIso: beforeIso }),
    ).toBe(0);

    const commitQueue = createPostCommitQueue();
    const commitCtx = createExecutionContext({ transport: "rest", postCommit: commitQueue });
    await kernel.tx.runInTx(async () => {
      await threadBindingService.requestCancel(
        owner,
        binding.id,
        { reason: "Committed cancel" },
        commitCtx,
      );
      expect(published).toHaveLength(0);
    });
    await commitQueue.flush({ syncAudit: kernel.syncAudit, publish: () => {} });
    expect(
      countFrames(
        published,
        (event) => event.type === "entity.changed" && event.payload.entity === "thread_binding",
      ),
    ).toBe(1);
    expect(countFrames(published, (event) => event.type === "wake.enqueued")).toBe(1);
    expect((await kernel.object.getThreadBindingById(DEFAULT_WORKSPACE_ID, binding.id))?.cancelRequestedAt).toBeTruthy();
    expect(await wakeService.pollWakeEvents(agentPrincipal, { bindingId: binding.id })).toHaveLength(1);
  });

  test("force-cancel sweep builds its frames inside the transaction and publishes them only after commit", async () => {
    const { kernel, sseHub, agentPrincipal, wakeService, threadBindingService } =
      await setupFixture();
    const published = captureSse(sseHub);
    const task = await kernel.work.createTask(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      title: "Sweep deferral task",
    });
    await wakeService.heartbeatBridgeSession(agentPrincipal, {
      harnessName: "claude-code",
      adeKind: "claude-code",
      externalThreadId: "thr_sweep_deferral",
      workspacePath: "/tmp/ws-sweep-deferral",
    });
    const binding = await threadBindingService.upsertBinding(agentPrincipal, {
      target: { entityType: "task", entityId: task.id },
      adeKind: "claude-code",
      externalThreadId: "thr_sweep_deferral",
      title: "Sweep Deferral Session",
    });
    await kernel.work.setTaskDelegation(DEFAULT_WORKSPACE_ID, task.id, { bindingId: binding.id });
    const l1TimeoutMs = resolveCancelAckTimeoutMs("claude-code");
    await kernel.object.updateThreadBinding(DEFAULT_WORKSPACE_ID, binding.id, {
      cancelRequestedAt: new Date(Date.now() - l1TimeoutMs - 5_000).toISOString(),
    });
    published.length = 0;

    // A failure after the binding release rolls the transaction back: zero frames may escape.
    const failingKernel: WakeServiceKernel = kernel;
    const failingRelease = spyOn(kernel.work, "releaseActiveAssignment").mockImplementation(
      () => Promise.reject(new Error("sweep-rollback")),
    );

    let sweepError: unknown;
    try {
      await runWakeMaintenanceSweepOp({
        kernel: failingKernel,
        sseHub,
        workspaceIds: [asWorkspaceId(DEFAULT_WORKSPACE_ID)],
        cancelAckProfiles: { "claude-code": { level: "L1" } },
      });
    } catch (err) {
      sweepError = err;
    } finally {
      failingRelease.mockRestore();
    }
    expect(sweepError).toBeInstanceOf(Error);
    expect(published).toHaveLength(0);
    expect((await kernel.object.getThreadBindingById(DEFAULT_WORKSPACE_ID, binding.id))?.releasedAt).toBeNull();
    expect((await kernel.work.getTaskById(DEFAULT_WORKSPACE_ID, task.id))?.delegatedBindingId).toBe(binding.id);

    // A committed sweep publishes exactly one task revocation plus one binding update.
    const sweepResult = await wakeService.runMaintenanceSweep([asWorkspaceId(DEFAULT_WORKSPACE_ID)]);
    expect(sweepResult.forceReleasedBindings).toBe(1);
    expect(sweepResult.revertedTasks).toBe(1);
    expect(
      countFrames(
        published,
        (event) =>
          event.type === "entity.changed" &&
          event.payload.entity === "task" &&
          event.payload.action === "revoked",
      ),
    ).toBe(1);
    expect(
      countFrames(
        published,
        (event) =>
          event.type === "entity.changed" &&
          event.payload.entity === "thread_binding" &&
          event.payload.action === "updated",
      ),
    ).toBe(1);
    const released = await kernel.object.getThreadBindingById(DEFAULT_WORKSPACE_ID, binding.id);
    expect(released?.releasedAt).toBeTruthy();
    expect(released?.status).toBe("canceled");
    expect((await kernel.work.getTaskById(DEFAULT_WORKSPACE_ID, task.id))?.delegatedBindingId).toBeNull();
  });

  test("waitForWakeCandidates performs zero DB writes across stale rows, waits, and aborts while waitWakeEvents stays intact", async () => {
    const { kernel, owner, wakeService } = await setupFixture();
    const task = await kernel.work.createTask(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      title: "Wait candidate read-only test",
    });
    const staleWake = await wakeService.enqueueWake(owner, {
      target: { entityType: "task", entityId: task.id },
      reason: "task_delegated",
      summary: "stale",
      messageText: "stale",
    });
    expect(staleWake).not.toBeNull();
    const bundle = bundles[bundles.length - 1]!;
    bundle.sqlite
      .query("UPDATE thread_wake_events SET created_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 8 * 24 * 60 * 60 * 1_000).toISOString(), staleWake!.id);

    const expireSpy = spyOn(kernel.object, "expireStalePendingWakeEvents");
    const claimSpy = spyOn(kernel.object, "claimPendingWakeEvents");
    try {
      // Timeout with only stale row present -> false, zero DB writes
      expect(await wakeService.waitForWakeCandidates(owner, { timeoutMs: 40 })).toBe(false);
      expect(expireSpy).toHaveBeenCalledTimes(0);
      expect(claimSpy).toHaveBeenCalledTimes(0);

      // Abort exits promptly with false and zero DB writes
      const ac = new AbortController();
      const abortWait = wakeService.waitForWakeCandidates(owner, { timeoutMs: 5_000 }, ac.signal);
      setTimeout(() => ac.abort(), 20);
      expect(await abortWait).toBe(false);
      expect(expireSpy).toHaveBeenCalledTimes(0);
      expect(claimSpy).toHaveBeenCalledTimes(0);

      // Enqueue while waiting -> resolves true with zero DB writes (wake remains pending)
      const waitPromise = wakeService.waitForWakeCandidates(owner, { timeoutMs: 500 });
      setTimeout(() => {
        void wakeService.enqueueWake(owner, {
          target: { entityType: "task", entityId: task.id },
          reason: "task_delegated",
          summary: "fresh wake",
          messageText: "fresh",
        });
      }, 20);
      expect(await waitPromise).toBe(true);
      expect(expireSpy).toHaveBeenCalledTimes(0);
      expect(claimSpy).toHaveBeenCalledTimes(0);

      // REST waitWakeEvents signature & claim behavior stay completely intact
      const claimed = await wakeService.waitWakeEvents(owner, { timeoutMs: 200, markDelivered: true });
      expect(claimed).toHaveLength(1);
      expect(claimed[0]?.summary).toBe("fresh wake");
      expect(expireSpy).toHaveBeenCalledTimes(1);
      expect(claimSpy).toHaveBeenCalledTimes(1);
    } finally {
      expireSpy.mockRestore();
      claimSpy.mockRestore();
    }
  });

  test("touchBridgeSession throttles chatty refreshes within 30s and never revives explicitly offline sessions", async () => {
    const { kernel, agentPrincipal, wakeService } = await setupFixture();
    await wakeService.heartbeatBridgeSession(agentPrincipal, {
      harnessName: "codex",
      adeKind: "codex",
      externalThreadId: "thr_touch_guard",
      workspacePath: "/tmp/ws-touch",
      status: "online",
    });

    const upsertSpy = spyOn(kernel.object, "upsertBridgeSession");
    try {
      // Fresh session within 30s throttle window with unchanged workspacePath skips DB write.
      expect(
        await wakeService.touchBridgeSession(agentPrincipal, {
          sessionId: "thr_touch_guard",
          workspacePath: "/tmp/ws-touch",
        }),
      ).toBe(true);
      expect(upsertSpy).toHaveBeenCalledTimes(0);

      // Explicitly mark offline (e.g. watch exit or SessionEnd hook).
      await wakeService.heartbeatBridgeSession(agentPrincipal, {
        harnessName: "codex",
        adeKind: "codex",
        externalThreadId: "thr_touch_guard",
        workspacePath: "/tmp/ws-touch",
        status: "offline",
      });
      upsertSpy.mockClear();

      // Late in-flight MCP request must NOT revive the explicitly offline session.
      expect(
        await wakeService.touchBridgeSession(agentPrincipal, {
          sessionId: "thr_touch_guard",
          workspacePath: "/tmp/ws-touch",
        }),
      ).toBe(false);
      expect(upsertSpy).toHaveBeenCalledTimes(0);

      const sessions = await wakeService.listBridgeSessions(agentPrincipal, {
        includeOffline: true,
      });
      const target = sessions.find((s) => s.externalThreadId === "thr_touch_guard");
      expect(target?.status).toBe("offline");
    } finally {
      upsertSpy.mockRestore();
    }
  });
});
