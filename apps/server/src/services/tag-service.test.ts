import { describe, expect, test } from "bun:test";
import { asSpaceId } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { createExecutionContext } from "../application/execution-context.ts";
import { createPostCommitQueue } from "../application/post-commit.ts";
import {
  cleanupAllTestServers,
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  registerAutoCleanup,
  startTestServer,
} from "../test/harness.ts";

registerAutoCleanup();

describe("tag service target authorization and post-commit effects", () => {
  test("validates target kinds, emits document indexes, and keeps custom objects index-free", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-tag-service-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const tags = instance.services.tag;
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: asSpaceId("spc_research"),
      kind: "article",
      title: "Tag host",
      contentMarkdown: "body",
    });

    await expectInkadeError(
      tags.attachTag(owner, {
        entityType: "entity_comment",
        entityId: "cmt_tag_host",
        tagKey: "ops",
      }),
      { status: 400, code: "VALIDATION_ERROR", messageIncludes: "do not support" },
    );
    await expectInkadeError(
      tags.attachTag(owner, {
        entityType: "outline_node",
        entityId: "nod_missing_tag",
        tagKey: "ops",
      }),
      { status: 404, code: "NOT_FOUND", messageIncludes: "Outline node" },
    );

    const queue = createPostCommitQueue();
    await tags.attachTag(
      owner,
      { entityType: "document", entityId: doc.id, tagKey: "ops" },
      createExecutionContext({ transport: "rest", postCommit: queue }),
    );
    expect(queue.pendingCounts()).toMatchObject({
      sseEvents: 1,
      documentIndexes: 1,
    });

    await instance.kernel.object.createObjectType(owner.workspaceId, {
      typeId: "custom:tagged_asset",
      name: "Tagged asset",
      pluralName: "Tagged assets",
      capabilities: ["tags"],
    });
    const object = await instance.kernel.object.createObject(owner.workspaceId, {
      typeId: "custom:tagged_asset",
      title: "Tagged object",
      spaceId: asSpaceId("spc_research"),
    });
    const customQueue = createPostCommitQueue();
    await tags.attachTag(
      owner,
      { entityType: "custom:tagged_asset", entityId: object.id, tagKey: "asset_tag" },
      createExecutionContext({ transport: "rest", postCommit: customQueue }),
    );
    expect(customQueue.pendingCounts()).toMatchObject({
      sseEvents: 1,
      documentIndexes: 0,
    });

    await tags.updateTag(owner, "ops", { displayName: "Operations" });
    await tags.updateTag(owner, "ops", { displayName: "Ops" });
    const listed = await tags.listTags(owner);
    expect(listed.some((entry) => entry.tagKey === "ops")).toBe(true);
  });

  test("GET /api/v1/tags/:tag/impact returns exact canonical counts and enforces fail-closed scope pushdown", async () => {
    const { baseUrl } = await startTestServer();
    try {
      const adminSdk = createInkadeClient({ baseUrl });
      const targetTag = "impact-alpha";

      const docInResearch = await adminSdk.documents.create({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Impact Doc Research",
        tags: [targetTag],
        contentMarkdown: "research doc",
      });
      await adminSdk.documents.create({
        spaceId: DEFAULT_SPACE_IDS.inbox,
        kind: "article",
        title: "Impact Doc Inbox",
        tags: [targetTag],
        contentMarkdown: "inbox doc",
      });
      await adminSdk.tasks.create({
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Impact Task Research",
        tags: [targetTag],
        parseQuickSyntax: false,
      });
      await adminSdk.tasks.create({
        spaceId: DEFAULT_SPACE_IDS.inbox,
        title: "Impact Task Inbox",
        tags: [targetTag],
        parseQuickSyntax: false,
      });
      await adminSdk.savedViews.create({
        targetEntityType: "document",
        name: "Canonical Rule Impact View",
        filter: {
          rules: [{ dimId: "tag", operator: "is_any_of", values: [targetTag] }],
        },
      });
      await adminSdk.savedViews.create({
        targetEntityType: "document",
        name: "Legacy Tag Impact View",
        filter: { tag: targetTag },
      });
      const scopedToken = await adminSdk.tokens.create({
        name: "impact-scoped-token",
        scope: {
          permission: "read",
          spaceIds: [DEFAULT_SPACE_IDS.research],
          tagAllowlist: [targetTag],
        },
      });
      await adminSdk.contextPacks.create({
        name: "Impact Pack",
        rules: { tags: [targetTag] },
      });
      await adminSdk.webhooks.create({
        name: "Impact Hook",
        tags: [targetTag],
      });
      await adminSdk.briefings.createJob({
        name: "Impact Briefing",
        cronExpr: "0 9 * * *",
        timezone: "UTC",
        executionPath: "builtin_rag",
        promptTemplate: "Summarize",
        sources: { spaceIds: "*", includeTasks: true },
        target: { mode: "space_article", targetSpaceId: DEFAULT_SPACE_IDS.research, tags: [targetTag] },
      });

      const ownerImpact = await adminSdk.tags.impact(targetTag);
      expect(ownerImpact).toMatchObject({
        tag: targetTag,
        documents: 2,
        tasks: 2,
        totalEntityCount: 4,
        savedViews: 2,
        apiTokens: 1,
        contextPacks: 1,
        webhooks: 1,
        briefings: 1,
        includesWorkspaceConfigs: true,
      });
      expect(docInResearch.id.length).toBeGreaterThan(0);

      // Restricted token sees only research-space doc & task and zero workspace-admin config counts.
      const restrictedSdk = createInkadeClient({ baseUrl, token: scopedToken.rawToken });
      const restrictedImpact = await restrictedSdk.tags.impact(targetTag);
      expect(restrictedImpact).toMatchObject({
        tag: targetTag,
        documents: 1,
        tasks: 1,
        totalEntityCount: 2,
        savedViews: 2,
        apiTokens: 0,
        contextPacks: 0,
        webhooks: 0,
        briefings: 0,
        includesWorkspaceConfigs: false,
      });

      // Hierarchical tag filters: a view filtering "impact-alpha" affects "impact-alpha/nested".
      const hierarchicalImpact = await adminSdk.tags.impact(`${targetTag}/nested`);
      expect(hierarchicalImpact).toMatchObject({
        tag: `${targetTag}/nested`,
        documents: 0,
        tasks: 0,
        savedViews: 2,
      });

      // Tag outside allowlist fails closed to all zeros.
      const outOfAllowlist = await restrictedSdk.tags.impact("unrelated-tag");
      expect(outOfAllowlist).toMatchObject({
        tag: "unrelated-tag",
        documents: 0,
        tasks: 0,
        totalEntityCount: 0,
        savedViews: 0,
        apiTokens: 0,
        contextPacks: 0,
        webhooks: 0,
        briefings: 0,
        includesWorkspaceConfigs: false,
      });
    } finally {
      await cleanupAllTestServers();
    }
  });
});
