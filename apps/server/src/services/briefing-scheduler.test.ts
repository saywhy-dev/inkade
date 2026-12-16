import { describe, expect, test } from "bun:test";
import { InkadeError, type CreateBriefingJobInput } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createCommandPipeline } from "../application/command-pipeline.ts";
import { defineCommand } from "../application/command-contract.ts";
import { createExecutionContext, type AuditSink } from "../application/execution-context.ts";
import { createPostCommitQueue } from "../application/post-commit.ts";
import type { BriefingService } from "./briefing-service.ts";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
  waitForCondition,
} from "../test/harness.ts";

registerAutoCleanup();

/**
 * White-box probe: a live Cron timer is only observable in the private registry, and "no orphan
 * timer after a rolled-back write" cannot be proven any other way.
 */
function activeCronJobIds(service: BriefingService): string[] {
  const registry = (service as unknown as { activeCronJobs: Map<string, unknown> }).activeCronJobs;
  return [...registry.keys()];
}

const deferralJobInput: CreateBriefingJobInput = {
  name: "Post-Commit Deferral Job",
  cronExpr: "0 9 1 1 *",
  timezone: "UTC",
  promptTemplate: "Summarize research",
  sources: { spaceIds: [DEFAULT_SPACE_IDS.research], includeClipsLastDays: 7 },
  target: { mode: "space_article", targetSpaceId: DEFAULT_SPACE_IDS.research },
  enabled: true,
};

describe("BriefingService scheduler lifecycle, re-entrancy lock, revoked token refusal & empty LLM guard", () => {
  test("startScheduler / syncScheduler / updateJob reschedule / stopScheduler prevent triggers after stop", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-briefing-sched-life-",
      inMemory: true,
      enableBriefingScheduler: false,
    });
    const owner = makeOwnerPrincipal();

    let ticks = 0;
    instance.services.briefing.setTestTransport({
      generateBriefingText: () => {
        ticks += 1;
        return Promise.resolve({ text: `# Scheduled Briefing Tick ${ticks}` });
      },
    });

    // 6-field every-second cron supported by croner
    const job = await instance.services.briefing.createJob(owner, {
      name: "Per-Second Scheduler Probe",
      cronExpr: "* * * * * *",
      timezone: "UTC",
      promptTemplate: "Summarize updates",
      sources: { spaceIds: [DEFAULT_SPACE_IDS.research], includeClipsLastDays: 1 },
      target: { mode: "space_article", targetSpaceId: DEFAULT_SPACE_IDS.research },
      enabled: true,
    });

    // Scheduler is disabled -> no runs yet
    expect(ticks).toBe(0);

    // startScheduler registers active enabled jobs and fires on tick
    await instance.services.briefing.startScheduler();
    await waitForCondition(() => ticks >= 1, {
      timeoutMs: 3_000,
      label: "scheduler first cron tick",
    });

    // updateJob disabling the job unregisters its live cron
    await instance.services.briefing.updateJob(owner, job.id, { enabled: false });
    const runsAfterDisable = await instance.services.briefing.listRuns(owner, { jobId: job.id });
    expect(runsAfterDisable.length).toBeGreaterThanOrEqual(1);
    expect(runsAfterDisable[0]!.triggerKind).toBe("schedule");
    expect(runsAfterDisable[0]!.status).toBe("succeeded");

    // Re-enable with distant cron (never fires during test), call syncScheduler, then stopScheduler
    await instance.services.briefing.updateJob(owner, job.id, {
      enabled: true,
      cronExpr: "0 0 1 1 *",
    });
    await instance.services.briefing.syncScheduler();
    const ticksBeforeStop = ticks;
    instance.services.briefing.stopScheduler();

    // Update back to every-second cron while stopped -> schedulerEnabled=false so must NOT fire
    await instance.services.briefing.updateJob(owner, job.id, {
      enabled: true,
      cronExpr: "* * * * * *",
    });
    await Bun.sleep(1_150);
    expect(ticks).toBe(ticksBeforeStop);
  });

  test("re-entrancy lock skips overlapping executeScheduledJob calls for the same jobId", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-briefing-reentrancy-",
      inMemory: true,
      enableBriefingScheduler: false,
    });
    const owner = makeOwnerPrincipal();

    let startedCount = 0;
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    instance.services.briefing.setTestTransport({
      generateBriefingText: async () => {
        startedCount += 1;
        await gate;
        return { text: "# Re-entrancy Guarded Output" };
      },
    });

    const job = await instance.services.briefing.createJob(owner, {
      name: "Slow Re-entrancy Job",
      cronExpr: "0 9 * * *",
      timezone: "UTC",
      promptTemplate: "Summarize slowly",
      sources: { spaceIds: [DEFAULT_SPACE_IDS.research], includeClipsLastDays: 1 },
      target: { mode: "space_article", targetSpaceId: DEFAULT_SPACE_IDS.research },
      enabled: true,
    });

    // Launch first scheduled execution and wait until it enters LLM synthesis
    const firstExec = instance.services.briefing.executeScheduledJob(DEFAULT_WORKSPACE_ID, job.id);
    await waitForCondition(() => startedCount === 1, { label: "first scheduled run entered LLM" });

    // Overlapping second call for the same jobId must return immediately without starting a second run
    await instance.services.briefing.executeScheduledJob(DEFAULT_WORKSPACE_ID, job.id);
    expect(startedCount).toBe(1);

    releaseFirst();
    await firstExec;

    const runs = await instance.services.briefing.listRuns(owner, { jobId: job.id });
    expect(runs).toHaveLength(1);
    expect(runs[0]!.status).toBe("succeeded");

    // Once released, a subsequent call can run normally
    await instance.services.briefing.executeScheduledJob(DEFAULT_WORKSPACE_ID, job.id);
    expect(startedCount).toBe(2);
    const runsAfterSecond = await instance.services.briefing.listRuns(owner, { jobId: job.id });
    expect(runsAfterSecond).toHaveLength(2);
  });

  test("refuses execution when bound tokenRuleId or creator token is revoked and records failed run without writing docs", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-briefing-revoked-tok-",
      inMemory: true,
      enableBriefingScheduler: false,
    });
    const owner = makeOwnerPrincipal();

    const policyTok = await instance.services.token.createToken(owner, {
      name: "briefing-policy-tok",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const jobWithPolicy = await instance.services.briefing.createJob(owner, {
      name: "Policy-Bound Briefing",
      cronExpr: "0 9 * * *",
      timezone: "UTC",
      promptTemplate: "Summarize research",
      sources: { spaceIds: [DEFAULT_SPACE_IDS.research], includeClipsLastDays: 7 },
      target: { mode: "space_article", targetSpaceId: DEFAULT_SPACE_IDS.research },
      tokenRuleId: policyTok.token.id,
      enabled: true,
    });

    const docsBefore = await instance.services.document.listDocuments(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
    });

    // Revoke bound tokenRuleId -> runJobNow must record failed run with token policy error & write ZERO docs
    await instance.services.token.revokeToken(owner, policyTok.token.id);
    const failedPolicyRun = await instance.services.briefing.runJobNow(owner, jobWithPolicy.id);
    expect(failedPolicyRun.status).toBe("failed");
    expect(failedPolicyRun.errorMessage).toContain("revoked");
    expect(failedPolicyRun.documentId).toBeNull();

    const docsAfterPolicyFail = await instance.services.document.listDocuments(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
    });
    expect(docsAfterPolicyFail).toHaveLength(docsBefore.length);

    // Creator token revoked -> scheduled run fails closed with recorded failure & zero doc writes
    const creatorTok = await instance.services.token.createToken(owner, {
      name: "briefing-creator-tok",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const creatorPrincipal = {
      kind: "token" as const,
      tokenId: creatorTok.token.id,
      tokenName: creatorTok.token.name,
      workspaceId: DEFAULT_WORKSPACE_ID,
      scope: creatorTok.token.scope,
      actorType: "agent" as const,
      actorId: creatorTok.token.id,
    };

    const creatorJob = await instance.services.briefing.createJob(creatorPrincipal, {
      name: "Creator-Token Briefing",
      cronExpr: "0 9 * * *",
      timezone: "UTC",
      promptTemplate: "Summarize research",
      sources: { spaceIds: [DEFAULT_SPACE_IDS.research], includeClipsLastDays: 7 },
      target: { mode: "space_article", targetSpaceId: DEFAULT_SPACE_IDS.research },
      enabled: true,
    });

    await instance.services.token.revokeToken(owner, creatorTok.token.id);
    await instance.services.briefing.executeScheduledJob(DEFAULT_WORKSPACE_ID, creatorJob.id);

    const creatorRuns = await instance.services.briefing.listRuns(owner, { jobId: creatorJob.id });
    expect(creatorRuns).toHaveLength(1);
    expect(creatorRuns[0]!.status).toBe("failed");
    expect(creatorRuns[0]!.errorMessage).toContain("revoked");
    expect(creatorRuns[0]!.documentId).toBeNull();

    const docsAfterCreatorFail = await instance.services.document.listDocuments(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
    });
    expect(docsAfterCreatorFail).toHaveLength(docsBefore.length);
  });

  test("fails cleanly without dirty document writes when LLM returns an empty text response", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-briefing-empty-llm-",
      inMemory: true,
      enableBriefingScheduler: false,
    });
    const owner = makeOwnerPrincipal();

    instance.services.aiRewrite.setTestTransport({
      allowLocalForTest: true,
      resolveDns: () => Promise.resolve(["93.184.216.34"]),
    });
    await instance.services.aiRewrite.updateSettings(owner, {
      enabled: true,
      provider: "openai",
      baseUrl: "https://api.openai.example/v1",
      model: "gpt-4o-mini",
      apiKey: "sk-briefing-empty-test",
    });

    // Mock upstream OpenAI chat/completions returning whitespace-only content
    instance.services.briefing.setTestTransport({
      allowLocalForTest: true,
      resolveDns: () => Promise.resolve(["93.184.216.34"]),
      fetchFn: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              id: "chatcmpl_empty_briefing",
              object: "chat.completion",
              created: 1_750_000_000,
              model: "gpt-4o-mini",
              choices: [
                {
                  index: 0,
                  message: { role: "assistant", content: "   \n  " },
                  finish_reason: "stop",
                },
              ],
              usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 },
            }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          ),
        ),
    });

    const job = await instance.services.briefing.createJob(owner, {
      name: "Empty LLM Response Job",
      cronExpr: "0 9 * * *",
      timezone: "UTC",
      promptTemplate: "Summarize research",
      sources: { spaceIds: [DEFAULT_SPACE_IDS.research], includeClipsLastDays: 7 },
      target: { mode: "space_article", targetSpaceId: DEFAULT_SPACE_IDS.research },
      enabled: false,
    });

    const docsBefore = await instance.services.document.listDocuments(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
    });

    const run = await instance.services.briefing.runJobNow(owner, job.id);
    expect(run.status).toBe("failed");
    expect(run.errorMessage).toContain("empty briefing response");
    expect(run.documentId).toBeNull();

    // Verify ZERO dirty documents were created in target space
    const docsAfter = await instance.services.document.listDocuments(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
    });
    expect(docsAfter).toHaveLength(docsBefore.length);
  });
});

describe("BriefingService job writes defer Cron + SSE to post-commit", () => {
  test("createJob registers the timer and emits its frame only after the caller's commit", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-briefing-postcommit-",
      inMemory: true,
      enableBriefingScheduler: false,
    });
    const owner = makeOwnerPrincipal();
    await instance.services.briefing.startScheduler();

    const published: string[] = [];
    instance.sseHub.onPublish((event) => {
      if (event.type === "entity.changed") published.push(event.payload.entity);
    });

    const queue = createPostCommitQueue();
    const ctx = createExecutionContext({ transport: "rest", postCommit: queue });
    const job = await instance.services.briefing.createJob(owner, deferralJobInput, ctx);

    // Nothing escaped the not-yet-committed write: no timer, no frame.
    expect(activeCronJobIds(instance.services.briefing)).toEqual([]);
    expect(published).toEqual([]);
    expect(queue.pendingCounts()).toMatchObject({ cleanups: 1, sseEvents: 1 });

    await queue.flush({ syncAudit: instance.kernel.syncAudit, publish: () => undefined });

    expect(activeCronJobIds(instance.services.briefing)).toEqual([job.id]);
    expect(published).toEqual(["briefing_job"]);
    instance.services.briefing.stopScheduler();
  });

  test("a rolled-back create leaves no orphan Cron timer and emits zero frames", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-briefing-postcommit-rollback-",
      inMemory: true,
      enableBriefingScheduler: false,
    });
    const owner = makeOwnerPrincipal();
    await instance.services.briefing.startScheduler();

    const published: string[] = [];
    instance.sseHub.onPublish((event) => {
      if (event.type === "entity.changed") published.push(event.payload.entity);
    });

    const pipeline = createCommandPipeline({
      kernel: instance.kernel,
      sseHub: instance.sseHub,
      auditService: instance.services.audit,
    });
    const failingCreate = defineCommand<CreateBriefingJobInput, undefined, unknown>({
      kind: "test.briefing.create_rollback",
      commit: async ({ principal, input, execCtx }) => {
        await instance.services.briefing.createJob(principal, input, execCtx);
        throw new InkadeError("VALIDATION_ERROR", "simulated rollback after createJob");
      },
    });

    const error = await pipeline
      .run(failingCreate, owner, deferralJobInput, createExecutionContext({ transport: "rest" }))
      .then(
        () => null,
        (err: unknown) => err,
      );

    expect(error).toBeInstanceOf(InkadeError);
    // The row rolled back, so no timer may survive it and no frame may announce it.
    expect((await instance.services.briefing.listJobs(owner)).jobs).toHaveLength(0);
    expect(activeCronJobIds(instance.services.briefing)).toEqual([]);
    expect(published).toEqual([]);
    instance.services.briefing.stopScheduler();
  });

  test("deleteJob keeps the live timer until the delete commits", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-briefing-postcommit-delete-",
      inMemory: true,
      enableBriefingScheduler: false,
    });
    const owner = makeOwnerPrincipal();
    await instance.services.briefing.startScheduler();

    const job = await instance.services.briefing.createJob(owner, deferralJobInput);
    expect(activeCronJobIds(instance.services.briefing)).toEqual([job.id]);

    const rollbackQueue = createPostCommitQueue();
    const rollbackCtx = createExecutionContext({ transport: "rest", postCommit: rollbackQueue });
    await instance.services.briefing.deleteJob(owner, job.id, rollbackCtx);
    expect(rollbackQueue.pendingCounts()).toMatchObject({ cleanups: 1, sseEvents: 1 });
    rollbackQueue.discard();
    expect(activeCronJobIds(instance.services.briefing)).toEqual([job.id]);

    instance.services.briefing.stopScheduler();
  });
});

describe("BriefingService run auditing never double-records", () => {
  test("a prepare-phase LLM failure leaves the caller sink for briefing.run.failed and writes no generic row", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-briefing-failed-audit-",
      inMemory: true,
      enableBriefingScheduler: false,
    });
    const owner = makeOwnerPrincipal();
    instance.services.briefing.setTestTransport({
      generateBriefingText: () => Promise.reject(new Error("provider exploded")),
    });

    const job = await instance.services.briefing.createJob(owner, deferralJobInput);
    const sink: AuditSink = {};
    const ctx = createExecutionContext({ transport: "rest", auditSink: sink });

    const run = await instance.services.briefing.runJobNow(
      owner,
      job.id,
      { triggerKind: "manual" },
      ctx,
    );

    expect(run.status).toBe("failed");
    // The sink is the only channel the REST audit middleware writes from: it must carry the
    // failure action and stay unrecorded, otherwise the pipeline's generic `briefing.write failed`
    // row would replace `briefing.run.failed` (or a Cron run would audit twice).
    expect(sink.action).toBe("briefing.run.failed");
    expect(sink.recorded).toBeUndefined();

    const logs = await instance.kernel.syncAudit.listAuditLogs(DEFAULT_WORKSPACE_ID, {
      limit: 200,
    });
    expect(logs.filter((log) => log.action === "briefing.write")).toHaveLength(0);
    expect(logs.filter((log) => log.action === "briefing.run.failed")).toHaveLength(0);
  });

  test("a Cron failure records exactly one briefing.run.failed row with no envelope duplicate", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-briefing-cron-audit-",
      inMemory: true,
      enableBriefingScheduler: false,
    });
    const owner = makeOwnerPrincipal();
    instance.services.briefing.setTestTransport({
      generateBriefingText: () => Promise.reject(new Error("provider exploded")),
    });

    const job = await instance.services.briefing.createJob(owner, deferralJobInput);
    await instance.services.briefing.executeScheduledJob(DEFAULT_WORKSPACE_ID, job.id);

    const logs = await instance.kernel.syncAudit.listAuditLogs(DEFAULT_WORKSPACE_ID, {
      limit: 200,
    });
    expect(logs.filter((log) => log.action === "briefing.run.failed")).toHaveLength(1);
    expect(logs.filter((log) => log.action === "briefing.write")).toHaveLength(0);
  });
});
