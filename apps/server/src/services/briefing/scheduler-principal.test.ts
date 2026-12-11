import { afterEach, describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asUserId,
  resolveScopeForWorkspaceRole,
  type EntityTypePattern,
} from "@inkade/core";
import {
  createSqliteDatabase,
  createSqliteRepositories,
  DEFAULT_SPACE_IDS,
  DEFAULT_WORKSPACE_ID,
  seedDefaultWorkspace,
  type SqliteDatabaseBundle,
} from "@inkade/db";
import { PrincipalResolver } from "../../auth/principal-resolver.ts";
import { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import { AuditService } from "../audit-service.ts";
import { BriefingService } from "../briefing-service.ts";
import type { ContextPackService } from "../context-pack-service.ts";
import { DocumentService } from "../document-service.ts";
import type { OutlineService } from "../outline-service.ts";
import type { SemanticSearchService } from "../semantic-search-service.ts";
import { ThreadBindingService } from "../thread-binding-service.ts";

const bundles: SqliteDatabaseBundle[] = [];
const services: BriefingService[] = [];

afterEach(() => {
  while (services.length > 0) {
    services.pop()?.stopScheduler();
  }
  while (bundles.length > 0) {
    bundles.pop()?.sqlite.close();
  }
});

async function setupBriefingFixture() {
  const bundle = createSqliteDatabase(":memory:");
  bundles.push(bundle);
  const repos = createSqliteRepositories(bundle.sqlite, bundle.db);
  await seedDefaultWorkspace(repos);
  const sseHub = new SseHub({ spaceRepo: repos.space });
  const auditService = new AuditService(repos.audit, repos.space);
  const principalResolver = new PrincipalResolver({
    tokenRuleRepo: repos.tokenRule,
    workspaceRepo: repos.workspace,
  });
  const documentService = new DocumentService(
    {
      tx: repos.tx,
      documentRepo: repos.document,
      outlineRepo: repos.outline,
      revisionRepo: repos.revision,
      entityLinkRepo: repos.entityLink,
      spaceRepo: repos.space,
      entityPropertyRepo: repos.entityProperty,
    },
    sseHub,
    undefined,
    auditService,
  );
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
    auditService,
  );
  const semanticSearch = {
    searchChunks: () => Promise.resolve([]),
  } as unknown as SemanticSearchService;
  const contextPackService = {} as ContextPackService;
  const outlineService = {} as OutlineService;

  const briefingService = new BriefingService(
    {
      threadBindingRepo: repos.threadBinding,
      briefingRepo: repos.briefing,
      ingestRepo: repos.ingest,
      contextPackRepo: repos.contextPack,
      aiConfigRepo: repos.aiConfig,
      documentRepo: repos.document,
      outlineRepo: repos.outline,
      spaceRepo: repos.space,
      tokenRuleRepo: repos.tokenRule,
      revisionRepo: repos.revision,
      taskRepo: repos.task,
      projectRepo: repos.project,
      entityTagRepo: repos.entityTag,
      workspaceRepo: repos.workspace,
      principalResolver,
      documentService,
      outlineService,
      contextPackService,
      semanticSearch,
      threadBindingService,
      auditService,
      sseHub,
    },
    { generateBriefingText: () => Promise.resolve({ text: "## Summary\n\nScheduled synthesis ok." }) },
  );
  services.push(briefingService);

  return { bundle, repos, briefingService };
}

describe("BriefingService PrincipalResolver fail-closed scheduler", () => {
  test("aborts scheduled execution fail-closed when creator API token is revoked", async () => {
    const { repos, briefingService } = await setupBriefingFixture();
    const tokenId = asApiTokenId("tok_briefing_creator");
    const allowedTypes: EntityTypePattern[] = ["document", "task", "space"];
    const tokenScope = {
      ...resolveScopeForWorkspaceRole("editor"),
      allowedEntityTypes: allowedTypes,
    };
    await repos.tokenRule.createApiToken(DEFAULT_WORKSPACE_ID, {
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
    const activeJob = await repos.briefing.getBriefingJobById(DEFAULT_WORKSPACE_ID, job.id);
    expect(activeJob?.lastStatus).toBe("succeeded");

    // Revoke token -> next cron tick fails closed!
    await repos.tokenRule.revokeApiToken(DEFAULT_WORKSPACE_ID, tokenId);
    await briefingService.executeScheduledJob(DEFAULT_WORKSPACE_ID, job.id);
    const revokedJob = await repos.briefing.getBriefingJobById(DEFAULT_WORKSPACE_ID, job.id);
    expect(revokedJob?.lastStatus).toBe("failed");
  });

  test("aborts scheduled execution fail-closed when workspace member is demoted from editor to viewer", async () => {
    const { bundle, repos, briefingService } = await setupBriefingFixture();
    const editorId = asUserId("usr_briefing_editor");
    bundle.sqlite
      .prepare("INSERT INTO users (id, email, name, created_at, updated_at) VALUES (?, ?, ?, unixepoch(), unixepoch())")
      .run(editorId, "editor@inkade.local", "Editor User");
    await repos.workspace.upsertWorkspaceMember(DEFAULT_WORKSPACE_ID, editorId, "editor");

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
    expect((await repos.briefing.getBriefingJobById(DEFAULT_WORKSPACE_ID, job.id))?.lastStatus).toBe("succeeded");

    // Demote member to read-only viewer -> fail-closed!
    await repos.workspace.updateWorkspaceMemberRole(DEFAULT_WORKSPACE_ID, editorId, "viewer");
    await briefingService.executeScheduledJob(DEFAULT_WORKSPACE_ID, job.id);
    const demotedJob = await repos.briefing.getBriefingJobById(DEFAULT_WORKSPACE_ID, job.id);
    expect(demotedJob?.lastStatus).toBe("failed");
  });
});
