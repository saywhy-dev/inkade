import { describe, expect, test } from "bun:test";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
  waitForCondition,
} from "../test/harness.ts";

registerAutoCleanup();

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
