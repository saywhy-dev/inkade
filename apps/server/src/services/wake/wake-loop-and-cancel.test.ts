import { afterEach, describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asUserId,
  asWorkspaceId,
  DEFAULT_LOCAL_OWNER_ID,
  resolveCancelAckTimeoutMs,
  resolveScopeForWorkspaceRole,
} from "@inkade/core";
import {
  createSqliteDatabase,
  createSqliteRepositories,
  DEFAULT_SPACE_IDS,
  DEFAULT_WORKSPACE_ID,
  seedDefaultWorkspace,
  type SqliteDatabaseBundle,
} from "@inkade/db";
import { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import { ThreadBindingService } from "../thread-binding-service.ts";
import { WakeService } from "../wake-service.ts";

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
  const repos = createSqliteRepositories(bundle.sqlite, bundle.db);
  await seedDefaultWorkspace(repos);
  const sseHub = new SseHub({ spaceRepo: repos.space });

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
  await repos.tokenRule.createApiToken(DEFAULT_WORKSPACE_ID, {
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
    {
      tx: repos.tx,
      threadBindingRepo: repos.threadBinding,
      wakeRepo: repos.wake,
      documentRepo: repos.document,
      spaceRepo: repos.space,
      taskRepo: repos.task,
      projectRepo: repos.project,
      outlineRepo: repos.outline,
      entityTagRepo: repos.entityTag,
      taskAssignmentRepo: repos.taskAssignment,
    },
    sseHub,
    { cancelAckProfiles: { "claude-code": { level: "L1" } } },
  );
  wakeServices.push(wakeService);

  const threadBindingService = new ThreadBindingService(
    {
      tx: repos.tx,
      threadBindingRepo: repos.threadBinding,
      spaceRepo: repos.space,
      documentRepo: repos.document,
      outlineRepo: repos.outline,
      taskRepo: repos.task,
      projectRepo: repos.project,
      entityTagRepo: repos.entityTag,
    },
    sseHub,
    undefined,
    wakeService,
  );

  return { repos, sseHub, owner, agentPrincipal, wakeService, threadBindingService };
}

describe("ThreadBindingService + WakeService inkade.wake.v2", () => {
  test("binds polymorphic task target, appends activity, renews lease, and cancels via wake.v2", async () => {
    const { repos, owner, agentPrincipal, wakeService, threadBindingService } = await setupFixture();
    const task = await repos.task.createTask(DEFAULT_WORKSPACE_ID, {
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
    expect(wake.sourcePayload.rootWakeId).toBeUndefined();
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
    const { repos, owner, agentPrincipal, wakeService, threadBindingService } = await setupFixture();
    const task = await repos.task.createTask(DEFAULT_WORKSPACE_ID, {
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
    await repos.task.setTaskDelegation(DEFAULT_WORKSPACE_ID, task.id, {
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
    const task2 = await repos.task.createTask(DEFAULT_WORKSPACE_ID, {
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
    await repos.threadBinding.updateThreadBinding(DEFAULT_WORKSPACE_ID, binding.id, {
      cancelRequestedAt: new Date(Date.now() - l1TimeoutMs - 5_000).toISOString(),
    });
    const sweepResult = await wakeService.runMaintenanceSweep([asWorkspaceId(DEFAULT_WORKSPACE_ID)]);
    expect(sweepResult.forceReleasedBindings).toBe(1);
    expect(sweepResult.revertedTasks).toBe(1);

    const updatedBinding = await repos.threadBinding.getThreadBindingById(DEFAULT_WORKSPACE_ID, binding.id);
    expect(updatedBinding?.releasedAt).toBeTruthy();
    expect(updatedBinding?.status).toBe("canceled");
    const revertedTask = await repos.task.getTaskById(DEFAULT_WORKSPACE_ID, task.id);
    expect(revertedTask?.delegatedBindingId).toBeNull();
  });
});
