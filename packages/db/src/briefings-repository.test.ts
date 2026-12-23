import { describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  createBriefingJobInputSchema,
  ID_PREFIXES,
  isPrefixedId,
} from "@inkade/core";
import { createSqliteDatabase } from "./client.ts";
import { createInkadeDbKernel } from "./repositories/sqlite/index.ts";
import { workspaces } from "./schema/sqlite.ts";

describe("Agent Briefings schema & BriefingRepo methods", () => {
  test("creates, lists, updates, runs, dismisses, and deletes agent_briefing_jobs & agent_briefing_runs", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      const kernel = createInkadeDbKernel(sqlite, db);
          const ts = "2026-04-12T00:00:00.000Z";
      const wsId = asWorkspaceId("ws_briefings_test");
      const ownerId = asUserId("usr_briefing_owner");
      db.insert(workspaces)
        .values({
          id: wsId,
          slug: "briefings-test",
          name: "Briefings Test",
          ownerUserId: ownerId,
          createdAt: ts,
          updatedAt: ts,
        })
        .run();

      const spaceRepo = kernel.workspaceAuth;
      const tokenRuleRepo = kernel.workspaceAuth;
      const briefingRepo = kernel.object;

      const researchSpace = await spaceRepo.createSpace(
        wsId,
        { slug: "research", name: "Research" },
        { id: asSpaceId("spc_research") },
      );

      const token = await tokenRuleRepo.createApiToken(wsId, {
        name: "briefing-scoped-token",
        tokenHash: "sha256_briefing_test_1",
        tokenPrefix: "tok_brf",
        scope: {
          permission: "write",
          spaceIds: [researchSpace.id],
          includeDescendants: true,
          denyHardDelete: true,
        },
      });

      const parsed = createBriefingJobInputSchema.parse({
        name: "Morning Research Briefing",
        cronExpr: "30 7 * * *",
        timezone: "Asia/Shanghai",
        executionPath: "builtin_rag",
        tokenRuleId: asApiTokenId(token.id),
        promptTemplate: "Summarize recent clips and open tasks.",
        target: {
          mode: "space_article",
          targetSpaceId: researchSpace.id,
          titleTemplate: "Morning Briefing · {{date}}",
          tags: ["briefing"],
        },
      });

      const job = await briefingRepo.createBriefingJob(wsId, parsed, {
        targetEntityType: "space",
        targetEntityId: researchSpace.id,
        creatorPrincipalId: ownerId,
      });
      expect(isPrefixedId(ID_PREFIXES.briefingJob, job.id)).toBe(true);
      expect(job.tokenRuleId).toBe(token.id);
      expect(job.target.targetSpaceId).toBe(researchSpace.id);
      expect(job.targetEntityType).toBe("space");
      expect(job.targetEntityId).toBe(researchSpace.id);
      expect(job.creatorPrincipalId).toBe(ownerId);

      const enabledList = await briefingRepo.listAllEnabledBriefingJobs();
      expect(enabledList.some((j) => j.id === job.id)).toBe(true);

      const runFailed = await briefingRepo.createBriefingRun(wsId, {
        jobId: job.id,
        triggerKind: "manual",
        status: "failed",
        errorMessage: "Provider timeout",
        durationMs: 25,
        finishedAt: new Date().toISOString(),
      });
      expect(isPrefixedId(ID_PREFIXES.briefingRun, runFailed.id)).toBe(true);
      expect(runFailed.dismissedAt).toBeNull();

      const dismissed = await briefingRepo.dismissBriefingRun(wsId, runFailed.id);
      expect(dismissed.dismissedAt).not.toBeNull();

      const activeFailed = await briefingRepo.listBriefingRuns(wsId, {
        status: "failed",
        includeDismissed: false,
      });
      expect(activeFailed).toHaveLength(0);

      const run1 = await briefingRepo.createBriefingRun(wsId, {
        jobId: job.id,
        triggerKind: "manual",
        status: "succeeded",
        startedAt: "2026-04-12T01:00:00.000Z",
        finishedAt: "2026-04-12T01:00:05.000Z",
      });
      const run2 = await briefingRepo.createBriefingRun(wsId, {
        jobId: job.id,
        triggerKind: "manual",
        status: "succeeded",
        startedAt: "2026-04-12T02:00:00.000Z",
        finishedAt: "2026-04-12T02:00:05.000Z",
      });
      const run3 = await briefingRepo.createBriefingRun(wsId, {
        jobId: job.id,
        triggerKind: "manual",
        status: "succeeded",
        startedAt: "2026-04-12T03:00:00.000Z",
        finishedAt: "2026-04-12T03:00:05.000Z",
      });

      const page1 = await briefingRepo.listBriefingRuns(wsId, {
        status: "succeeded",
        limit: 2,
        offset: 0,
      });
      const page2 = await briefingRepo.listBriefingRuns(wsId, {
        status: "succeeded",
        limit: 2,
        offset: 2,
      });
      expect(page1.map((r) => r.id)).toEqual([run3.id, run2.id]);
      expect(page2.map((r) => r.id)).toEqual([run1.id]);

      // Review #12 P2-2: offset sanitization for negative, fractional, non-finite, overflow, and undefined values.
      expect(
        (await briefingRepo.listBriefingRuns(wsId, { status: "succeeded", limit: 2, offset: -5 })).map((r) => r.id),
      ).toEqual([run3.id, run2.id]);
      expect(
        (await briefingRepo.listBriefingRuns(wsId, { status: "succeeded", limit: 2, offset: 1.9 })).map((r) => r.id),
      ).toEqual([run2.id, run1.id]);
      expect(
        (await briefingRepo.listBriefingRuns(wsId, { status: "succeeded", limit: 2, offset: Number.NaN })).map((r) => r.id),
      ).toEqual([run3.id, run2.id]);
      expect(
        (await briefingRepo.listBriefingRuns(wsId, { status: "succeeded", limit: 2, offset: Number.POSITIVE_INFINITY })).map((r) => r.id),
      ).toEqual([run3.id, run2.id]);
      expect(
        (await briefingRepo.listBriefingRuns(wsId, { status: "succeeded", limit: 2, offset: Number.NEGATIVE_INFINITY })).map((r) => r.id),
      ).toEqual([run3.id, run2.id]);
      expect(
        await briefingRepo.listBriefingRuns(wsId, { status: "succeeded", limit: 2, offset: Number.MAX_SAFE_INTEGER + 10 }),
      ).toEqual([]);
      expect(
        (await briefingRepo.listBriefingRuns(wsId, { status: "succeeded", limit: 2, offset: undefined })).map((r) => r.id),
      ).toEqual([run3.id, run2.id]);

      await briefingRepo.deleteBriefingJob(wsId, job.id);
      expect(await briefingRepo.getBriefingJobById(wsId, job.id)).toBeNull();
    } finally {
      sqlite.close();
    }
  });
});
