import { describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asUserId,
  resolveScopeForWorkspaceRole,
  type EntityTypePattern,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createTestApp, registerAutoCleanup } from "../../test/harness.ts";
import type { Principal } from "../../types.ts";

registerAutoCleanup();

/**
 * Boots a real kernel-backed server instance with the briefing LLM stubbed, so the scheduler test
 * exercises the production `BriefingService` wiring (kernel stores + PrincipalResolver) instead of
 * a hand-assembled legacy repository bundle.
 */
async function setupBriefingFixture() {
  const { instance } = await createTestApp({
    prefix: "inkade-briefing-principal-",
    inMemory: true,
    enableBriefingScheduler: false,
  });
  instance.services.briefing.setTestTransport({
    generateBriefingText: () =>
      Promise.resolve({ text: "## Summary\n\nScheduled synthesis ok." }),
  });
  return { instance, kernel: instance.kernel, briefingService: instance.services.briefing };
}

describe("BriefingService PrincipalResolver fail-closed scheduler", () => {
  test("aborts scheduled execution fail-closed when creator API token is revoked", async () => {
    const { kernel, briefingService } = await setupBriefingFixture();
    const tokenId = asApiTokenId("tok_briefing_creator");
    const allowedTypes: EntityTypePattern[] = ["document", "task", "space"];
    const tokenScope = {
      ...resolveScopeForWorkspaceRole("editor"),
      allowedEntityTypes: allowedTypes,
    };
    await kernel.workspaceAuth.createApiToken(DEFAULT_WORKSPACE_ID, {
      id: tokenId,
      name: "Briefing Token",
      scope: tokenScope,
      tokenHash: "hash_briefing_creator",
      tokenPrefix: "tok_b",
    });
    const tokenPrincipal: Principal = {
      kind: "token",
      tokenId,
      tokenName: "Briefing Token",
      workspaceId: DEFAULT_WORKSPACE_ID,
      scope: tokenScope,
      actorType: "agent",
      actorId: tokenId,
    };

    const job = await briefingService.createJob(tokenPrincipal, {
      name: "Token Daily Briefing",
      cronExpr: "0 8 * * *",
      timezone: "UTC",
      promptTemplate: "Summarize tasks.",
      executionPath: "builtin_rag",
      target: { mode: "space_article", targetSpaceId: DEFAULT_SPACE_IDS.research },
      sources: { spaceIds: [DEFAULT_SPACE_IDS.inbox], includeTasks: true },
    });
    expect(job.creatorPrincipalId).toBe(tokenId);

    // Succeeds before revocation
    await briefingService.executeScheduledJob(DEFAULT_WORKSPACE_ID, job.id);
    const activeJob = await kernel.object.getBriefingJobById(DEFAULT_WORKSPACE_ID, job.id);
    expect(activeJob?.lastStatus).toBe("succeeded");

    // Revoke token -> next cron tick fails closed!
    await kernel.workspaceAuth.revokeApiToken(DEFAULT_WORKSPACE_ID, tokenId);
    await briefingService.executeScheduledJob(DEFAULT_WORKSPACE_ID, job.id);
    const revokedJob = await kernel.object.getBriefingJobById(DEFAULT_WORKSPACE_ID, job.id);
    expect(revokedJob?.lastStatus).toBe("failed");
  });

  test("aborts scheduled execution fail-closed when workspace member is demoted from editor to viewer", async () => {
    const { kernel, briefingService } = await setupBriefingFixture();
    const editorId = asUserId("usr_briefing_editor");
    kernel.sqlite
      .prepare(
        "INSERT INTO users (id, email, name, created_at, updated_at) VALUES (?, ?, ?, unixepoch(), unixepoch())",
      )
      .run(editorId, "editor@inkade.local", "Editor User");
    await kernel.workspaceAuth.upsertWorkspaceMember(DEFAULT_WORKSPACE_ID, editorId, "editor");

    const editorPrincipal: Principal = {
      kind: "user",
      userId: editorId,
      workspaceId: DEFAULT_WORKSPACE_ID,
      workspaceRole: "editor",
      scope: resolveScopeForWorkspaceRole("editor"),
      actorType: "human",
      actorId: editorId,
    };
    const job = await briefingService.createJob(editorPrincipal, {
      name: "Editor Member Briefing",
      cronExpr: "0 9 * * *",
      timezone: "UTC",
      promptTemplate: "Summarize projects.",
      executionPath: "builtin_rag",
      target: { mode: "space_article", targetSpaceId: DEFAULT_SPACE_IDS.research },
      sources: { spaceIds: [DEFAULT_SPACE_IDS.inbox] },
    });

    await briefingService.executeScheduledJob(DEFAULT_WORKSPACE_ID, job.id);
    expect(
      (await kernel.object.getBriefingJobById(DEFAULT_WORKSPACE_ID, job.id))?.lastStatus,
    ).toBe("succeeded");

    // Demote member to read-only viewer -> fail-closed!
    await kernel.workspaceAuth.updateWorkspaceMemberRole(
      DEFAULT_WORKSPACE_ID,
      editorId,
      "viewer",
    );
    await briefingService.executeScheduledJob(DEFAULT_WORKSPACE_ID, job.id);
    const demotedJob = await kernel.object.getBriefingJobById(DEFAULT_WORKSPACE_ID, job.id);
    expect(demotedJob?.lastStatus).toBe("failed");
  });
});
