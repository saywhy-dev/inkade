import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import {
  asAgentStepId,
  isInkadeError,
  todayLocalDateString,
  type InkadeEvent,
  type BriefingSourcesConfig,
  type SpaceId,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { createExecutionContext } from "./application/execution-context.ts";
import { registerBriefingRoutes } from "./routes/v1/briefings.ts";
import type { BriefingServiceTransport } from "./services/briefing-service.ts";
import type { InkadeAppEnv } from "./types.ts";
import {
  cleanupAllTestServers,
  expectInkadeError,
  makeOwnerPrincipal,
  startTestServer,
  subscribeSseUntil,
} from "./test/harness.ts";

const startBriefingTestServer = (options?: {
  readonly enableBriefingScheduler?: boolean | undefined;
  readonly briefingTransport?: BriefingServiceTransport | undefined;
}) =>
  startTestServer({
    prefix: "inkade-briefing-jobs-test-",
    enableBriefingScheduler: options?.enableBriefingScheduler ?? false,
    briefingTransport: options?.briefingTransport,
  });

afterEach(cleanupAllTestServers);

describe("SZ-09: scheduled briefings stay inside their creator's scope", () => {
  const JOB_SOURCES: BriefingSourcesConfig = {
    spaceIds: [DEFAULT_SPACE_IDS.inbox],
    projectIds: [],
    includeClipsLastDays: 30,
    includeRssFeeds: true,
    includeTasks: true,
    contextPackIds: [],
    maxItemsPerSource: 10,
  };

  const createJobInput = (overrides: Record<string, unknown> = {}) => ({
    name: "Scoped Scheduler",
    cronExpr: "0 8 * * *",
    timezone: "UTC",
    executionPath: "builtin_rag" as const,
    promptTemplate: "Summarize recent inbox captures.",
    sources: { ...JOB_SOURCES },
    target: { mode: "daily_section" as const, sectionHeading: "## Scoped Digest" },
    enabled: true,
    ...overrides,
  });

  test("rejects sources.spaceIds outside the caller's token scope on create and update", async () => {
    const { baseUrl } = await startBriefingTestServer();
    const sdk = createInkadeClient({ baseUrl });

    const foreignSpace = await sdk.spaces.create({ name: "Foreign Vault", defaultKind: "article" });

    const restricted = await sdk.tokens.create({
      name: "inbox-daily-only",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.inbox, DEFAULT_SPACE_IDS.daily],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const restrictedSdk = createInkadeClient({ baseUrl, token: restricted.rawToken });

    for (const spaceIds of ["*", [foreignSpace.id]] as ("*" | SpaceId[])[]) {
      await expectInkadeError(
        restrictedSdk.briefings.createJob(
          createJobInput({ sources: { ...JOB_SOURCES, spaceIds } }),
        ),
        { status: 403, code: "FORBIDDEN" },
      );
    }

    // The same token may create a job declaring only the spaces it can read today.
    const allowed = await restrictedSdk.briefings.createJob(createJobInput());
    expect(allowed.sources.spaceIds).toEqual([DEFAULT_SPACE_IDS.inbox]);

    for (const spaceIds of ["*", [foreignSpace.id]] as ("*" | SpaceId[])[]) {
      await expectInkadeError(
        restrictedSdk.briefings.updateJob(allowed.id, {
          sources: { ...JOB_SOURCES, spaceIds },
        }),
        { status: 403, code: "FORBIDDEN" },
      );
    }

    // A rejected update leaves the persisted sources untouched.
    const unchanged = await restrictedSdk.briefings.getJob(allowed.id);
    expect(unchanged.sources.spaceIds).toEqual([DEFAULT_SPACE_IDS.inbox]);
  });

  test("runs scheduled jobs under the creator's persisted scope, never admin scope, even if stored sources were widened", async () => {
    const { baseUrl, instance } = await startBriefingTestServer();
    const sdk = createInkadeClient({ baseUrl });

    const foreignSpace = await sdk.spaces.create({ name: "Executive Vault", defaultKind: "article" });
    const foreignDoc = await sdk.documents.create({
      spaceId: foreignSpace.id,
      kind: "article",
      title: "Vault Salary Tables",
      contentMarkdown: "Confidential compensation formula unique-vault-marker.",
      tags: ["vault"],
    });
    const inboxDoc = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Inbox Rendering Clip",
      contentMarkdown: "Frame pipelining notes for the scheduled digest run.",
      sourceUrl: "https://example.com/inbox-rendering",
    });
    await sdk.search.reindex();

    const creator = await sdk.tokens.create({
      name: "scheduler-creator",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.inbox, DEFAULT_SPACE_IDS.daily],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const creatorSdk = createInkadeClient({ baseUrl, token: creator.rawToken });
    const job = await creatorSdk.briefings.createJob(createJobInput());

    const stored = await instance.kernel.object.getBriefingJobById(DEFAULT_WORKSPACE_ID, job.id);
    expect(stored?.createdByTokenId).toBe(creator.token.id);
    expect(stored?.creatorPrincipalId).toBe(creator.token.id);
    expect(stored?.creatorScope?.spaceIds).toEqual([
      DEFAULT_SPACE_IDS.inbox,
      DEFAULT_SPACE_IDS.daily,
    ]);

    // 1) Normal scheduled run under creator's persisted scope cites authorized inbox docs and ignores foreign spaces
    await instance.services.briefing.executeScheduledJob(DEFAULT_WORKSPACE_ID, job.id);

    const inScopeRuns = await sdk.briefings.listRuns({ jobId: job.id });
    const inScopeLatest = inScopeRuns[0];
    expect(inScopeLatest?.status).toBe("succeeded");
    expect(inScopeLatest?.citations.some((c) => c.docId === foreignDoc.id)).toBe(false);
    expect(inScopeLatest?.citations.every((c) => c.spaceId !== foreignSpace.id)).toBe(true);
    expect(inScopeLatest?.citations.some((c) => c.docId === inboxDoc.id)).toBe(true);

    // 2) Tampering with stored sources to widen spaceIds beyond creatorScope fails closed cleanly
    await instance.kernel.object.updateBriefingJob(DEFAULT_WORKSPACE_ID, job.id, {
      sources: { ...JOB_SOURCES, spaceIds: "*" },
    });

    await instance.services.briefing.executeScheduledJob(DEFAULT_WORKSPACE_ID, job.id);

    const tamperedRuns = await sdk.briefings.listRuns({ jobId: job.id });
    const tamperedLatest = tamperedRuns[0];
    expect(tamperedLatest?.status).toBe("failed");
    expect(tamperedLatest?.errorMessage).toContain("permission to read configured sources");
    expect(tamperedLatest?.citations).toEqual([]);
  });

  test("fails closed with a recorded run for legacy jobs without creator scope and for revoked creator tokens", async () => {
    const { baseUrl, instance } = await startBriefingTestServer();
    const sdk = createInkadeClient({ baseUrl });

    const creator = await sdk.tokens.create({
      name: "revoked-creator",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.inbox, DEFAULT_SPACE_IDS.daily],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const creatorSdk = createInkadeClient({ baseUrl, token: creator.rawToken });

    // Legacy row written before creator_scope_json existed: no audit columns at all.
    const legacy = await instance.kernel.object.createBriefingJob(
      DEFAULT_WORKSPACE_ID,
      {
        name: "Legacy Scheduler",
        description: "",
        cronExpr: "0 7 * * *",
        timezone: "UTC",
        executionPath: "builtin_rag",
        promptTemplate: "Legacy job without a recorded creator.",
        sources: { ...JOB_SOURCES },
        target: {
          mode: "daily_section",
          sectionHeading: "## Legacy Digest",
          targetSpaceId: null,
          titleTemplate: "Legacy · {{date}}",
          tags: ["briefing"],
        },
        enabled: true,
      },
    );
    expect(legacy.creatorScope ?? null).toBeNull();

    await instance.services.briefing.executeScheduledJob(DEFAULT_WORKSPACE_ID, legacy.id);

    const legacyRuns = await sdk.briefings.listRuns({ jobId: legacy.id });
    expect(legacyRuns).toHaveLength(1);
    expect(legacyRuns[0]?.status).toBe("failed");
    expect(legacyRuns[0]?.errorMessage).toContain(
      "Legacy briefing job missing creator scope; re-save job to authorize",
    );
    const legacyJob = await sdk.briefings.getJob(legacy.id);
    expect(legacyJob.lastStatus).toBe("failed");
    const today = todayLocalDateString();
    const daily = await sdk.documents.getDaily(today);
    expect(daily.nodes.some((n) => n.contentMarkdown.includes("Legacy Digest"))).toBe(false);

    // Revoked creator token: recorded failure, no data written.
    const revokedJob = await creatorSdk.briefings.createJob(createJobInput());
    await sdk.tokens.revoke(creator.token.id);

    await instance.services.briefing.executeScheduledJob(DEFAULT_WORKSPACE_ID, revokedJob.id);

    const revokedRuns = await sdk.briefings.listRuns({ jobId: revokedJob.id });
    expect(revokedRuns[0]?.status).toBe("failed");
    expect(revokedRuns[0]?.errorMessage).toContain("revoked, or expired");
    const dailyAfter = await sdk.documents.getDaily(today);
    expect(dailyAfter.nodes.some((n) => n.contentMarkdown.includes("Scoped Digest"))).toBe(false);
  });
});

describe("Phase 46: Scheduled Agent Briefings", () => {
  test("validates Cron expressions and IANA timezones and computes nextRunAt across presets", async () => {
    const { baseUrl } = await startBriefingTestServer();
    const sdk = createInkadeClient({ baseUrl });

    const initial = await sdk.briefings.listJobs();
    expect(initial.jobs).toHaveLength(0);
    expect(initial.presets.map((p) => p.id)).toEqual([
      "morning_clips_rss",
      "daily_tasks_focus",
      "weekly_review",
    ]);

    await expectInkadeError(
      sdk.briefings.createJob({
        name: "Bad Cron",
        cronExpr: "not-a-cron",
        timezone: "UTC",
        promptTemplate: "Summarize",
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );

    await expectInkadeError(
      sdk.briefings.createJob({
        name: "Bad Timezone",
        cronExpr: "30 7 * * *",
        timezone: "Invalid/Mars_City",
        promptTemplate: "Summarize",
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );

    const morningPreset = initial.presets.find((p) => p.id === "morning_clips_rss")!;
    const beforeCreateMs = Date.now();
    const created = await sdk.briefings.createJob({
      name: "Morning Clips & RSS",
      cronExpr: morningPreset.cronExpr,
      timezone: "Asia/Shanghai",
      executionPath: morningPreset.executionPath,
      promptTemplate: morningPreset.promptTemplate,
      sources: morningPreset.sources,
      target: morningPreset.target,
      enabled: true,
    });

    expect(created.id.startsWith("brj_")).toBe(true);
    expect(typeof created.nextRunAt).toBe("string");
    const createdNextRunMs = Date.parse(created.nextRunAt!);
    expect(Number.isFinite(createdNextRunMs)).toBe(true);
    expect(createdNextRunMs).toBeGreaterThan(beforeCreateMs - 1_000);
    const [expectedMinute, expectedHour] = morningPreset.cronExpr.split(" ");
    const shanghaiParts = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", {
        timeZone: "Asia/Shanghai",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
        .formatToParts(new Date(createdNextRunMs))
        .map((part) => [part.type, part.value]),
    );
    expect(Number(shanghaiParts["hour"])).toBe(Number(expectedHour));
    expect(Number(shanghaiParts["minute"])).toBe(Number(expectedMinute));
    expect(created.enabled).toBe(true);

    const paused = await sdk.briefings.updateJob(created.id, { enabled: false });
    expect(paused.enabled).toBe(false);
    expect(paused.nextRunAt).toBeNull();

    const resumed = await sdk.briefings.updateJob(created.id, { enabled: true });
    expect(resumed.enabled).toBe(true);
    expect(typeof resumed.nextRunAt).toBe("string");
    const resumedNextRunMs = Date.parse(resumed.nextRunAt!);
    expect(Number.isFinite(resumedNextRunMs)).toBe(true);
    expect(resumedNextRunMs).toBeGreaterThan(beforeCreateMs - 1_000);

    await sdk.briefings.deleteJob(created.id);
    const afterDelete = await sdk.briefings.listJobs();
    expect(afterDelete.jobs).toHaveLength(0);
  });

  test("builtin_rag writes silent cited briefings into Daily Outline & Space Articles without blocking approvals and supports full batchId rollback", async () => {
    const { baseUrl, instance } = await startBriefingTestServer();
    const sdk = createInkadeClient({ baseUrl });

    // Create Work space that the job's token policy CANNOT access
    const secretWorkSpace = await sdk.spaces.create({
      name: "Confidential Work",
      defaultKind: "article",
    });

    const inboxClip = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Browser Rendering Internals Clip",
      contentMarkdown: "Frame pipelining improves web smoothness and INP latency.",
      sourceUrl: "https://example.com/rendering",
      tags: ["web", "perf"],
    });
    const rssClip = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "SQLite WAL Concurrency Digest",
      contentMarkdown: "WAL mode permits concurrent readers alongside single writer commits.",
      sourceUrl: "https://example.com/sqlite-wal",
      tags: ["rss", "sqlite"],
      sourceMeta: { feedId: "rss_test_feed" },
    });
    const researchNote = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Q4 Architecture Priorities",
      contentMarkdown: "- [ ] Ship scheduled briefings pipeline with zero approval popups\nKey focus on observability.",
      tags: ["architecture"],
    });
    const secretWorkDoc = await sdk.documents.create({
      spaceId: secretWorkSpace.id,
      kind: "article",
      title: "Executive Compensation Secret",
      contentMarkdown: "Confidential salary tables and bonus formulas.",
      tags: ["secret"],
    });

    await sdk.search.reindex();

    // Token rule scoped ONLY to Inbox, Daily, Research (excludes secretWorkSpace!)
    const scopedPolicy = await sdk.tokens.create({
      name: "briefing-scoped-policy",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.inbox, DEFAULT_SPACE_IDS.daily, DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: false, // server must still force denyHardDelete=true at runtime
      },
    });

    // 1. Daily outline section job (offline fallback deterministic RAG path -> zero LLM key)
    const dailyJob = await sdk.briefings.createJob({
      name: "Morning Daily Synthesis",
      cronExpr: "30 7 * * *",
      timezone: "UTC",
      executionPath: "builtin_rag",
      tokenRuleId: scopedPolicy.token.id,
      promptTemplate: "Summarize browser rendering, SQLite WAL, and open tasks with citations.",
      sources: {
        spaceIds: "*",
        includeClipsLastDays: 2,
        includeRssFeeds: true,
        includeTasks: true,
        contextPackIds: [],
        maxItemsPerSource: 10,
      },
      target: {
        mode: "daily_section",
        sectionHeading: "## Morning Agent Digest",
        targetSpaceId: null,
        titleTemplate: "Morning · {{date}}",
        tags: ["briefing"],
      },
      enabled: true,
    });

    const dailyRun = await sdk.briefings.runJobNow(dailyJob.id);
    expect(dailyRun.status).toBe("succeeded");
    expect(dailyRun.batchId).toMatch(/^bat_/);
    expect(dailyRun.documentId).toMatch(/^doc_/);
    expect(dailyRun.citations.length).toBeGreaterThanOrEqual(2);
    // Restricted Work space doc MUST NEVER leak into citations
    expect(dailyRun.citations.some((c) => c.docId === secretWorkDoc.id)).toBe(false);
    expect(
      dailyRun.citations.some((c) => c.docId === inboxClip.id || c.docId === rssClip.id),
    ).toBe(true);
    const dailyBatchAuditLogs = await instance.kernel.syncAudit.listAuditLogsByBatch(
      DEFAULT_WORKSPACE_ID,
      dailyRun.batchId!,
    );
    expect(dailyBatchAuditLogs.length).toBeGreaterThanOrEqual(1);
    expect(dailyBatchAuditLogs.some((log) => log.documentId === dailyRun.documentId)).toBe(true);

    // Zero blocking approvals emitted
    const bindings = await sdk.threadBindings.list({});
    expect(bindings.some((b) => b.status === "waiting_input")).toBe(false);

    // Written into Today's Daily Outline with [1]/[2] citations and unreadAgentUpdate=true
    const today = todayLocalDateString();
    const daily = await sdk.documents.getDaily(today);
    expect(daily.document.id).toBe(dailyRun.documentId!);
    expect(daily.document.unreadAgentUpdate).toBe(true);
    const combinedNodesText = daily.nodes.map((n) => n.contentMarkdown).join("\n");
    expect(combinedNodesText).toContain("Morning Agent Digest");
    expect(combinedNodesText).toContain("[1]");

    // Undo Batch rewinds Daily outline completely back before briefing nodes
    const dailyRollback = await sdk.auditLogs.rollbackBatch(dailyRun.batchId!, { force: true });
    expect(dailyRollback.rolledBackCount).toBeGreaterThanOrEqual(1);
    const dailyAfterRollback = await sdk.documents.getDaily(today);
    const nodesTextAfterRollback = dailyAfterRollback.nodes.map((n) => n.contentMarkdown).join("\n");
    expect(nodesTextAfterRollback).not.toContain("Morning Agent Digest");

    // 2. Space article job -> creates standalone article and rolls back cleanly by deleting it
    const articleJob = await sdk.briefings.createJob({
      name: "Weekly Research Synthesis",
      cronExpr: "0 17 * * 5",
      timezone: "UTC",
      executionPath: "builtin_rag",
      tokenRuleId: scopedPolicy.token.id,
      promptTemplate: "Compile weekly synthesis about rendering [1] and priorities [2].",
      target: {
        mode: "space_article",
        sectionHeading: "## Weekly",
        targetSpaceId: DEFAULT_SPACE_IDS.research,
        titleTemplate: "Weekly Synthesis · {{date}}",
        tags: ["briefing", "weekly"],
      },
      enabled: true,
    });

    const articleRun = await sdk.briefings.runJobNow(articleJob.id);
    expect(articleRun.status).toBe("succeeded");
    expect(articleRun.documentId).toMatch(/^doc_/);
    expect(articleRun.batchId).toMatch(/^bat_/);
    expect(articleRun.citations.some((c) => c.docId === researchNote.id)).toBe(true);
    const articleBatchAuditLogs = await instance.kernel.syncAudit.listAuditLogsByBatch(
      DEFAULT_WORKSPACE_ID,
      articleRun.batchId!,
    );
    expect(articleBatchAuditLogs.length).toBeGreaterThanOrEqual(1);
    expect(articleBatchAuditLogs.some((log) => log.documentId === articleRun.documentId)).toBe(true);

    const createdArticle = await sdk.documents.get(articleRun.documentId!);
    expect(createdArticle.spaceId).toBe(DEFAULT_SPACE_IDS.research);
    expect(createdArticle.unreadAgentUpdate).toBe(true);
    expect(createdArticle.contentMarkdown).toContain("[1]");
    expect(createdArticle.contentMarkdown).toContain("## Citations");

    // Full batch rollback with purgeCreated hard-deletes the briefing-created article cleanly
    const articleRollback = await sdk.auditLogs.rollbackBatch(articleRun.batchId!, {
      force: true,
      purgeCreated: true,
    });
    expect(articleRollback.rolledBackCount).toBe(1);
    expect(articleRollback.deletedDocumentIds).toContain(createdArticle.id);
    await expectInkadeError(sdk.documents.get(createdArticle.id), {
      status: 404,
      code: "NOT_FOUND",
    });
  });

  test("handles AI provider failures & simulateError by routing failed runs to Inbox Exceptions and supporting dismissRun", async () => {
    let shouldFailLlm = true;
    const { baseUrl } = await startBriefingTestServer({
      briefingTransport: {
        generateBriefingText: () => {
          if (shouldFailLlm) {
            return Promise.reject(
              new Error("Upstream LLM gateway returned 503 Service Unavailable"),
            );
          }
          return Promise.resolve({ text: "Recovered briefing [1] generated after retry." });
        },
      },
    });
    const sdk = createInkadeClient({ baseUrl });

    await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Sample Clip For Recovery",
      contentMarkdown: "Important note content for citation [1].",
    });

    const job = await sdk.briefings.createJob({
      name: "AI Synthesis Monitor",
      cronExpr: "0 8 * * *",
      timezone: "UTC",
      executionPath: "builtin_rag",
      promptTemplate: "Synthesize updates cleanly.",
      target: {
        mode: "daily_section",
        sectionHeading: "## AI Monitor",
      },
      enabled: true,
    });

    // 1. simulateError explicitly creates a failed run
    const simFailedRun = await sdk.briefings.runJobNow(job.id, {
      simulateError: "Simulated timeout during RSS fetch",
    });
    expect(simFailedRun.status).toBe("failed");
    expect(simFailedRun.errorMessage).toContain("Simulated timeout");

    // 2. Enabled LLM provider failure also creates a failed run (instead of silently hiding)
    const llmFailedRun = await sdk.briefings.runJobNow(job.id);
    expect(llmFailedRun.status).toBe("failed");
    expect(llmFailedRun.errorMessage).toContain("503 Service Unavailable");

    const updatedJob = await sdk.briefings.getJob(job.id);
    expect(updatedJob.lastStatus).toBe("failed");

    const runs = await sdk.briefings.listRuns({ jobId: job.id, undismissedOnly: true });
    expect(runs.filter((r) => r.status === "failed")).toHaveLength(2);

    // Dismissing one leaves 1 undismissed failed run
    const dismissed = await sdk.briefings.dismissRun(simFailedRun.id);
    expect(dismissed.id).toBe(simFailedRun.id);
    expect(typeof dismissed.dismissedAt).toBe("string");
    expect(Number.isFinite(Date.parse(dismissed.dismissedAt!))).toBe(true);

    const remainingRuns = await sdk.briefings.listRuns({
      jobId: job.id,
      undismissedOnly: true,
    });
    expect(remainingRuns.filter((r) => r.status === "failed")).toHaveLength(1);

    // Dismiss second & retry when LLM recovers
    await sdk.briefings.dismissRun(llmFailedRun.id);
    shouldFailLlm = false;
    const recoveredRun = await sdk.briefings.runJobNow(job.id);
    expect(recoveredRun.status).toBe("succeeded");
    expect(recoveredRun.documentId).toMatch(/^doc_/);
    const recoveredDaily = await sdk.documents.getDaily(todayLocalDateString());
    expect(recoveredDaily.document.id).toBe(recoveredRun.documentId!);
    expect(recoveredDaily.nodes.map((n) => n.contentMarkdown).join("\n")).toContain(
      "Recovered briefing [1] generated after retry.",
    );
  });

  test("external_ade emits briefing.wakeup SSE with batchId, updates ThreadBinding steps, and enforces TokenScope", async () => {
    const { baseUrl } = await startBriefingTestServer();
    const sdk = createInkadeClient({ baseUrl });

    const targetDoc = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "ADE Research Coordinator",
      contentMarkdown: "# Coordinator\n\nTarget canvas.",
    });

    const secretSpace = await sdk.spaces.create({
      name: "Private Vault",
      defaultKind: "article",
    });
    const secretDoc = await sdk.documents.create({
      spaceId: secretSpace.id,
      kind: "article",
      title: "Vault Secret",
      contentMarkdown: "Vault key material",
    });

    const pack = await sdk.contextPacks.create({
      name: "Inbox Focus",
      description: "Inbox recent docs",
      maxTokens: 2000,
      rules: {
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
        recentDays: 7,
      },
    });

    const binding = await sdk.threadBindings.upsert({
      target: { entityType: "document", entityId: targetDoc.id },
      adeKind: "bb",
      externalThreadId: "thr_briefing_wakeup_test",
      title: "Nightly Researcher",
      status: "queued",
      progressSteps: [{ id: asAgentStepId("stp_init"), label: "Ready", status: "completed" }],
    });

    const readOnlyToken = await sdk.tokens.create({
      name: "read-only-token",
      scope: {
        permission: "read",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const readOnlySdk = createInkadeClient({ baseUrl, token: readOnlyToken.rawToken });

    // Read-only tokens cannot create or trigger briefings
    await expectInkadeError(
      readOnlySdk.briefings.createJob({
        name: "Unauthorized Create",
        cronExpr: "0 9 * * *",
        timezone: "UTC",
        promptTemplate: "Should fail",
      }),
      { status: 403, code: "FORBIDDEN" },
    );

    const agentScopedPolicy = await sdk.tokens.create({
      name: "ade-briefing-agent",
      scope: {
        permission: "append",
        spaceIds: [DEFAULT_SPACE_IDS.inbox, DEFAULT_SPACE_IDS.daily],
        includeDescendants: true,
        denyHardDelete: false,
      },
    });

    const wakeupJob = await sdk.briefings.createJob({
      name: "External ADE Nightly Ping",
      cronExpr: "0 22 * * *",
      timezone: "UTC",
      executionPath: "external_ade",
      bindingId: binding.id,
      tokenRuleId: agentScopedPolicy.token.id,
      promptTemplate: "Wake external ADE to synthesize inbox findings.",
      sources: {
        spaceIds: "*",
        includeClipsLastDays: 7,
        includeRssFeeds: true,
        includeTasks: true,
        contextPackIds: [pack.id],
        maxItemsPerSource: 10,
      },
      target: {
        mode: "daily_section",
        sectionHeading: "## ADE Nightly",
      },
      enabled: true,
    });

    // Cannot run external_ade using read-only caller token
    await expectInkadeError(readOnlySdk.briefings.runJobNow(wakeupJob.id), {
      status: 403,
      code: "FORBIDDEN",
    });

    // Listen to SSE with the scoped agent token and verify briefing.wakeup arrives
    const sse = await subscribeSseUntil({
      baseUrl,
      token: agentScopedPolicy.rawToken,
    });
    let wakeupEvent: InkadeEvent<"briefing.wakeup">;
    let run: Awaited<ReturnType<typeof sdk.briefings.runJobNow>>;
    try {
      run = await sdk.briefings.runJobNow(wakeupJob.id);
      expect(run.status).toBe("dispatched");
      expect(run.batchId).toMatch(/^bat_/);

      wakeupEvent = (await sse.waitForEvent(
        (evt) => evt.type === "briefing.wakeup",
        "briefing.wakeup",
      )) as InkadeEvent<"briefing.wakeup">;
    } finally {
      sse.close();
    }

    expect(wakeupEvent.type).toBe("briefing.wakeup");
    expect(wakeupEvent.payload.jobId).toBe(wakeupJob.id);
    expect(wakeupEvent.payload.batchId).toBe(run.batchId!);
    expect(wakeupEvent.payload.bindingId).toBe(binding.id);
    expect(wakeupEvent.payload.contextPackSlugs).toContain(pack.slug);
    expect(wakeupEvent.payload.allowedDocumentIds).toContain(targetDoc.id);
    expect(wakeupEvent.payload.allowedDocumentIds).not.toContain(secretDoc.id);
    // TokenScope intersection MUST enforce denyHardDelete=true on wakeup scopeSummary
    expect(wakeupEvent.payload.scopeSummary.denyHardDelete).toBe(true);
    expect(wakeupEvent.payload.scopeSummary.allowedSpaceIds).not.toContain(secretSpace.id);

    const refreshedBinding = await sdk.threadBindings.get(binding.id);
    expect(
      refreshedBinding.progressSteps?.some((step) =>
        step.label.includes("Briefing wakeup: External ADE Nightly Ping"),
      ),
    ).toBe(true);
  });

  test("localizes Chinese offline briefings and omits markdown checkboxes under watchlist so /tasks has zero phantom duplicates", async () => {
    const { baseUrl } = await startBriefingTestServer();
    const sdk = createInkadeClient({ baseUrl });

    await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "索引性能基线观察",
      contentMarkdown:
        "- [ ] 校验本地 RSS 与日历同步策略\nSQLite WAL 模式在并发读取下保持稳定延迟。",
      tags: ["research", "sqlite"],
    });
    await sdk.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "核查每日定时简报与 SQLite WAL 表现",
      parseQuickSyntax: false,
    });
    await sdk.search.reindex();

    const tasksBefore = await sdk.tasks.list({});
    const scopedPolicy = await sdk.tokens.create({
      name: "zh-briefing-policy",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.inbox, DEFAULT_SPACE_IDS.daily, DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const zhJob = await sdk.briefings.createJob({
      name: "每日中文研究简报",
      cronExpr: "0 8 * * *",
      timezone: "Asia/Shanghai",
      executionPath: "builtin_rag",
      tokenRuleId: scopedPolicy.token.id,
      promptTemplate: "汇总近期研究笔记、SQLite WAL 表现与关注待办并附上引用。",
      sources: {
        spaceIds: "*",
        includeClipsLastDays: 7,
        includeRssFeeds: true,
        includeTasks: true,
        contextPackIds: [],
        maxItemsPerSource: 10,
      },
      target: {
        mode: "space_article",
        sectionHeading: "## 研究简报",
        targetSpaceId: DEFAULT_SPACE_IDS.research,
        titleTemplate: "中文研究简报 · {{date}}",
        tags: ["briefing"],
      },
      enabled: true,
    });

    const zhRun = await sdk.briefings.runJobNow(zhJob.id);
    expect(zhRun.status).toBe("succeeded");
    expect(zhRun.documentId).toMatch(/^doc_/);
    expect(zhRun.batchId).toMatch(/^bat_/);

    const createdDoc = await sdk.documents.get(zhRun.documentId!);
    expect(createdDoc.id).toBe(zhRun.documentId!);
    expect(createdDoc.contentMarkdown).toContain("每日中文研究简报");
    expect(createdDoc.contentMarkdown).toContain("### 核心摘录与来源");
    expect(createdDoc.contentMarkdown).toContain("### 关注待办");
    expect(createdDoc.contentMarkdown).toContain("## 参考引用");
    expect(createdDoc.contentMarkdown).not.toContain("- [ ]");
    expect(createdDoc.contentMarkdown).not.toContain("- [x]");

    const tasksAfter = await sdk.tasks.list({});
    expect(tasksAfter.length).toBe(tasksBefore.length);
  });

  test("stores creatorPrincipalId and fails closed on scheduled execution when creator principal is revoked", async () => {
    const { baseUrl, instance } = await startBriefingTestServer();
    const ownerSdk = createInkadeClient({ baseUrl });

    const creator = await ownerSdk.tokens.create({
      name: "Scheduled Creator Principal",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.inbox, DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const creatorSdk = createInkadeClient({ baseUrl, token: creator.rawToken });

    await creatorSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Creator Scoped Note",
      contentMarkdown: "Key note for scheduled revalidation verification.",
    });

    const job = await creatorSdk.briefings.createJob({
      name: "Creator Principal Revalidation Job",
      cronExpr: "0 7 * * *",
      timezone: "UTC",
      executionPath: "builtin_rag",
      promptTemplate: "Summarize creator inbox updates.",
      sources: {
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
        projectIds: [],
        includeClipsLastDays: 7,
        includeRssFeeds: false,
        includeTasks: true,
        contextPackIds: [],
        maxItemsPerSource: 10,
      },
      target: {
        mode: "space_article",
        targetSpaceId: DEFAULT_SPACE_IDS.research,
        titleTemplate: "Creator Check · {{date}}",
        tags: ["briefing"],
      },
      enabled: true,
    });

    const storedBefore = await instance.kernel.object.getBriefingJobById(
      DEFAULT_WORKSPACE_ID,
      job.id,
    );
    expect(storedBefore?.creatorPrincipalId).toBe(creator.token.id);
    expect(storedBefore?.createdByTokenId).toBe(creator.token.id);

    await instance.services.briefing.executeScheduledJob(DEFAULT_WORKSPACE_ID, job.id);
    const storedSucceeded = await instance.kernel.object.getBriefingJobById(
      DEFAULT_WORKSPACE_ID,
      job.id,
    );
    expect(storedSucceeded?.lastStatus).toBe("succeeded");

    await instance.kernel.workspaceAuth.revokeApiToken(DEFAULT_WORKSPACE_ID, creator.token.id);
    await instance.services.briefing.executeScheduledJob(DEFAULT_WORKSPACE_ID, job.id);
    const storedAfterRevoke = await instance.kernel.object.getBriefingJobById(
      DEFAULT_WORKSPACE_ID,
      job.id,
    );
    expect(storedAfterRevoke?.lastStatus).toBe("failed");
  });

  async function seedBriefingTargetOracleFixture(adminSdk: ReturnType<typeof createInkadeClient>) {
    const secretSpace = await adminSdk.spaces.create({ name: "Hidden Briefing Target Space", defaultKind: "article" });
    const secretDoc = await adminSdk.documents.create({
      spaceId: secretSpace.id,
      kind: "article",
      title: "Classified Target Doc",
      contentMarkdown: "## Digest\n\nSecret note",
    });
    const dailyDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.daily,
      kind: "article",
      title: "Daily Digest Target",
      contentMarkdown: "## Daily Digest\n\nInitial",
      tags: ["public-brief"],
    });
    const dailySources: BriefingSourcesConfig = {
      spaceIds: [DEFAULT_SPACE_IDS.daily],
      projectIds: [],
      includeClipsLastDays: 30,
      includeRssFeeds: false,
      includeTasks: false,
      contextPackIds: [],
      maxItemsPerSource: 10,
    };
    const hiddenTargetJob = await adminSdk.briefings.createJob({
      name: "Hidden Entity Target Job",
      cronExpr: "0 8 * * *",
      timezone: "UTC",
      executionPath: "builtin_rag",
      targetEntityType: "document",
      targetEntityId: secretDoc.id,
      promptTemplate: "Write hidden target summary.",
      sources: dailySources,
      target: { mode: "daily_section", sectionHeading: "## Digest" },
      enabled: true,
    });
    await adminSdk.briefings.runJobNow(hiddenTargetJob.id);

    const taggedDailyJob = await adminSdk.briefings.createJob({
      name: "Tagged Daily Target Job",
      cronExpr: "0 9 * * *",
      timezone: "UTC",
      executionPath: "builtin_rag",
      targetEntityType: "document",
      targetEntityId: dailyDoc.id,
      promptTemplate: "Write tagged daily summary.",
      sources: { ...dailySources, maxItemsPerSource: 5 },
      target: { mode: "daily_section", sectionHeading: "## Daily Digest", tags: ["public-brief"] },
      enabled: true,
    });
    return { dailyDoc, hiddenTargetJob, taggedDailyJob };
  }

  test("P1-4: filters briefing jobs/runs by live targetEntityId readability and revalidates live target tags on runJobNow", async () => {
    const { baseUrl } = await startBriefingTestServer({
      briefingTransport: {
        generateBriefingText: () => Promise.resolve({ text: "Daily digest summary." }),
      },
    });
    const adminSdk = createInkadeClient({ baseUrl });
    const { dailyDoc, hiddenTargetJob, taggedDailyJob } = await seedBriefingTargetOracleFixture(adminSdk);

    const { rawToken: dailyTok } = await adminSdk.tokens.create({
      name: "daily-briefing-scoped",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.daily],
        includeDescendants: true,
        denyHardDelete: true,
        allowedEntityTypes: ["document", "space"],
        tagAllowlist: ["public-brief"],
      },
    });
    const dailySdk = createInkadeClient({ baseUrl, token: dailyTok });

    const visibleJobs = await dailySdk.briefings.listJobs();
    const visibleRuns = await dailySdk.briefings.listRuns();
    expect(visibleJobs.jobs.some((j) => j.id === hiddenTargetJob.id)).toBe(false);
    expect(visibleRuns.some((r) => r.jobId === hiddenTargetJob.id)).toBe(false);
    expect(visibleJobs.jobs.some((j) => j.id === taggedDailyJob.id)).toBe(true);

    // Ensure GET /briefings/runs enforces limit end-to-end and forwards undismissedOnly/limit/offset
    // cleanly to BriefingService.listRuns (note: briefing-runs.ts SQLite query currently omits .offset()).
    await adminSdk.briefings.runJobNow(taggedDailyJob.id);
    const allAdminRuns = await adminSdk.briefings.listRuns({});
    expect(allAdminRuns.length).toBeGreaterThanOrEqual(2);
    const firstPage = await adminSdk.briefings.listRuns({ limit: 1 });
    expect(firstPage).toHaveLength(1);
    expect(firstPage[0]?.id).toBe(allAdminRuns[0]?.id);

    const { instance } = await startBriefingTestServer();
    const capturedOpts: Array<Record<string, unknown>> = [];
    const spyBriefing = Object.create(instance.services.briefing) as typeof instance.services.briefing;
    Object.defineProperty(spyBriefing, "listRuns", {
      value: (_p: unknown, opts: Record<string, unknown>) => {
        capturedOpts.push(opts);
        return Promise.resolve([]);
      },
    });
    const spyServices: typeof instance.services = {
      ...instance.services,
      briefing: spyBriefing,
    };
    const router = new Hono<InkadeAppEnv>();
    router.onError((err, c) => {
      if (isInkadeError(err)) {
        return c.json({ error: { code: err.code } }, err.httpStatus as 400);
      }
      return c.json({ error: { code: "INTERNAL_ERROR" } }, 500);
    });
    router.use("*", async (c, next) => {
      c.set("principal", makeOwnerPrincipal());
      c.set("execCtx", createExecutionContext({ transport: "rest" }));
      await next();
    });
    registerBriefingRoutes(router, spyServices);

    expect((await router.request("/briefings/runs?undismissedOnly=true&limit=10&offset=5")).status).toBe(200);
    expect(capturedOpts[0]).toEqual({ includeDismissed: false, limit: 10, offset: 5 });
    expect((await router.request("/briefings/runs")).status).toBe(200);
    expect(capturedOpts[1]).toEqual({});
    await expectInkadeError(dailySdk.briefings.getJob(hiddenTargetJob.id), { status: 404, code: "NOT_FOUND" });
    await expectInkadeError(dailySdk.briefings.runJobNow(hiddenTargetJob.id), { status: 404, code: "NOT_FOUND" });

    // Re-tag live daily target doc to a restricted tag while job.target.tags still holds ["public-brief"]
    await adminSdk.documents.update(dailyDoc.id, { tags: ["restricted-brief"] });
    await expectInkadeError(dailySdk.briefings.runJobNow(taggedDailyJob.id), { status: 404, code: "NOT_FOUND" });
    const postDoc = await adminSdk.documents.get(dailyDoc.id);
    expect(postDoc.contentMarkdown).toBe("## Daily Digest\n\nInitial");
  });
});
