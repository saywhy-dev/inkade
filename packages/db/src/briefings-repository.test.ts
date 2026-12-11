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
import { createSqliteBriefingRepo } from "./repositories/sqlite/briefing.repo.ts";
import type { SqliteRepoContext } from "./repositories/sqlite/helpers/index.ts";
import { createSqliteSpaceRepo } from "./repositories/sqlite/space.repo.ts";
import { createSqliteTokenRuleRepo } from "./repositories/sqlite/token-rule.repo.ts";
import { SqliteTransactionRunner } from "./repositories/sqlite/transaction.ts";
import { workspaces } from "./schema/sqlite.ts";

describe("Agent Briefings schema & BriefingRepo methods", () => {
  test("creates, lists, updates, runs, dismisses, and deletes agent_briefing_jobs & agent_briefing_runs", async () => {
    const { sqlite, db } = createSqliteDatabase(":memory:");
    try {
      const ctx: SqliteRepoContext = {
        sqlite,
        db,
        tx: new SqliteTransactionRunner(sqlite),
      };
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

      const spaceRepo = createSqliteSpaceRepo(ctx);
      const tokenRuleRepo = createSqliteTokenRuleRepo(ctx);
      const briefingRepo = createSqliteBriefingRepo(ctx);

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

      await briefingRepo.deleteBriefingJob(wsId, job.id);
      expect(await briefingRepo.getBriefingJobById(wsId, job.id)).toBeNull();
    } finally {
      sqlite.close();
    }
  });
});
