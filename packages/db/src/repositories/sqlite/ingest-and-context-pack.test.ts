import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asTaskId,
  asTemplateId,
  asUserId,
  asWorkspaceId,
  contextPackRulesSchema,
  InkadeError,
  propertyFieldDefinitionSchema,
  type WorkspaceId,
} from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import { documentTemplates, workspaces } from "../../schema/sqlite.ts";
import { createSqliteContextPackRepo } from "./context-pack.repo.ts";
import { createSqliteEntityPropertyRepo } from "./entity-property.repo.ts";
import type { SqliteRepoContext } from "./helpers/index.ts";
import { createSqliteIngestRepo } from "./ingest.repo.ts";
import { createSqliteSpaceRepo } from "./space.repo.ts";
import { SqliteTransactionRunner } from "./transaction.ts";

async function expectErrorCode(promise: Promise<unknown>, expectedCode: string): Promise<void> {
  let actual: string | null = null;
  try {
    await promise;
  } catch (err) {
    actual = err instanceof InkadeError ? err.code : String(err);
  }
  expect(actual).toBe(expectedCode);
}

function setupIngestPackEnv() {
  const { sqlite, db } = createSqliteDatabase(":memory:");
  const ctx: SqliteRepoContext = {
    sqlite,
    db,
    tx: new SqliteTransactionRunner(sqlite),
  };
  const insertWorkspace = (id: WorkspaceId, slug: string, name: string, ownerUserId = "usr_owner") => {
    const ts = "2026-04-12T00:00:00.000Z";
    db.insert(workspaces)
      .values({ id, slug, name, ownerUserId: asUserId(ownerUserId), createdAt: ts, updatedAt: ts })
      .run();
    return id;
  };

  return {
    sqlite,
    db,
    insertWorkspace,
    spaceRepo: createSqliteSpaceRepo(ctx),
    ingestRepo: createSqliteIngestRepo(ctx),
    contextPackRepo: createSqliteContextPackRepo(ctx),
    entityPropertyRepo: createSqliteEntityPropertyRepo(ctx),
  };
}

describe("SqliteIngestRepo, SqliteContextPackRepo & SqliteEntityPropertyRepo", () => {
  test("SqliteIngestRepo supports RSS/Webhook CRUD, token-hash lookup, lastUsed touch, and workspace isolation", async () => {
    const env = setupIngestPackEnv();
    try {
      const ws1 = env.insertWorkspace(asWorkspaceId("ws_ingest_1"), "ingest-1", "Ingest 1");
      const ws2 = env.insertWorkspace(asWorkspaceId("ws_ingest_2"), "other-ingest-ws", "Other Ingest WS", "usr_other");
      const inboxSpace = await env.spaceRepo.createSpace(ws1, { slug: "inbox", name: "Inbox" }, { id: asSpaceId("spc_inbox") });
      const researchSpace = await env.spaceRepo.createSpace(ws1, { slug: "research", name: "Research" }, { id: asSpaceId("spc_research") });

      // RSS Feeds CRUD + cross-workspace isolation
      const feed = await env.ingestRepo.createRssFeed(ws1, {
        url: "https://example.com/feed.xml",
        title: "Engineering Blog",
        targetSpaceId: inboxSpace.id,
        enabled: true,
      });
      expect((await env.ingestRepo.getRssFeedById(ws1, feed.id))?.title).toBe("Engineering Blog");
      expect(await env.ingestRepo.getRssFeedById(ws2, feed.id)).toBeNull();
      expect(await env.ingestRepo.listRssFeeds(ws2)).toEqual([]);

      const updatedFeed = await env.ingestRepo.updateRssFeed(ws1, feed.id, {
        title: "Engineering Feed v2",
        enabled: false,
        etag: '"etag-123"',
        lastModified: "Sun, 06 Dec 2026 00:00:00 GMT",
        lastFetchedAt: "2026-12-06T08:00:00.000Z",
        lastError: "Timeout",
      });
      expect(updatedFeed).toMatchObject({
        title: "Engineering Feed v2",
        enabled: false,
        etag: '"etag-123"',
        lastError: "Timeout",
      });

      await expectErrorCode(
        env.ingestRepo.updateRssFeed(ws2, feed.id, { title: "Cross Edit" }),
        "NOT_FOUND",
      );
      await expectErrorCode(env.ingestRepo.deleteRssFeed(ws2, feed.id), "NOT_FOUND");

      await env.ingestRepo.deleteRssFeed(ws1, feed.id);
      expect(await env.ingestRepo.getRssFeedById(ws1, feed.id)).toBeNull();

      // Ingest Webhooks CRUD + findIngestWebhookByTokenHash + touchIngestWebhookLastUsed
      const webhook = await env.ingestRepo.createIngestWebhook(ws1, {
        name: "Readwise Clipper Hook",
        targetSpaceId: researchSpace.id,
        tokenHash: "sha256_hook_token_abc",
        tokenPrefix: "whk_abc",
        defaultKind: "clip",
        tags: ["reading", "rss"],
        enabled: true,
      });
      expect(webhook.tags).toEqual(["reading", "rss"]);
      expect(webhook.lastUsedAt).toBeNull();

      const foundByHash = await env.ingestRepo.findIngestWebhookByTokenHash("sha256_hook_token_abc");
      expect(foundByHash?.id).toBe(webhook.id);
      expect(await env.ingestRepo.findIngestWebhookByTokenHash("sha256_unknown")).toBeNull();

      await env.ingestRepo.touchIngestWebhookLastUsed(webhook.id, "2026-12-06T09:15:00.000Z");
      const touched = await env.ingestRepo.findIngestWebhookByTokenHash("sha256_hook_token_abc");
      expect(touched?.lastUsedAt).toBe("2026-12-06T09:15:00.000Z");

      const updatedHook = await env.ingestRepo.updateIngestWebhook(ws1, webhook.id, {
        name: "Updated Hook",
        tags: ["inbox"],
        enabled: false,
      });
      expect(updatedHook).toMatchObject({
        name: "Updated Hook",
        tags: ["inbox"],
        enabled: false,
      });

      expect(await env.ingestRepo.listIngestWebhooks(ws2)).toEqual([]);
      await expectErrorCode(env.ingestRepo.deleteIngestWebhook(ws2, webhook.id), "NOT_FOUND");

      await env.ingestRepo.deleteIngestWebhook(ws1, webhook.id);
      expect(await env.ingestRepo.listIngestWebhooks(ws1)).toEqual([]);
    } finally {
      env.sqlite.close();
    }
  });

  test("SqliteContextPackRepo enforces per-workspace slug uniqueness and stores V2 entity-ref rules cleanly", async () => {
    const env = setupIngestPackEnv();
    try {
      const ws1 = env.insertWorkspace(asWorkspaceId("ws_pack_1"), "pack-1", "Pack 1");
      const ws2 = env.insertWorkspace(asWorkspaceId("ws_pack_2"), "other-pack-ws", "Other Pack WS", "usr_other");
      const researchSpace = await env.spaceRepo.createSpace(ws1, { slug: "research", name: "Research" }, { id: asSpaceId("spc_research") });

      const docSum = asDocumentId("doc_summary_1");
      const taskExcl = asTaskId("tsk_excluded_1");

      const pack = await env.contextPackRepo.createContextPack(ws1, {
        slug: "core-arch",
        name: "Core Architecture",
        description: "Key ADRs",
        rules: {
          spaceIds: [researchSpace.id],
          summaryOnlyEntities: [{ entityType: "document", entityId: docSum }],
          excludedEntities: [{ entityType: "task", entityId: taskExcl }],
          excludeSystem: true,
        },
        maxTokens: 8000,
      });
      expect(pack.rules.summaryOnlyEntities).toEqual([{ entityType: "document", entityId: docSum }]);
      expect(pack.rules.excludedEntities).toEqual([{ entityType: "task", entityId: taskExcl }]);

      const rawRow = env.sqlite
        .query<{ rules_json: string }, [string]>("SELECT rules_json FROM context_packs WHERE id = ?")
        .get(pack.id);
      const parsedRaw = JSON.parse(rawRow!.rules_json) as {
        summaryOnlyEntities: unknown[];
        excludedEntities: unknown[];
      };
      expect(parsedRaw.summaryOnlyEntities).toEqual([{ entityType: "document", entityId: docSum }]);
      expect(parsedRaw.excludedEntities).toEqual([{ entityType: "task", entityId: taskExcl }]);

      // Same slug in same workspace fails with CONFLICT
      await expectErrorCode(
        env.contextPackRepo.createContextPack(ws1, {
          slug: "CORE-ARCH",
          name: "Duplicate Slug",
          rules: { excludeSystem: true },
        }),
        "CONFLICT",
      );

      // Same slug in another workspace is allowed
      const otherPack = await env.contextPackRepo.createContextPack(ws2, {
        slug: "core-arch",
        name: "Other Workspace Core",
        rules: { excludeSystem: true },
      });
      expect(otherPack.workspaceId).toBe(ws2);
      expect(otherPack.slug).toBe("core-arch");

      // Rename collision within workspace fails with CONFLICT
      const pack2 = await env.contextPackRepo.createContextPack(ws1, {
        slug: "release-notes",
        name: "Release Notes",
        rules: { excludeSystem: true },
      });
      await expectErrorCode(
        env.contextPackRepo.updateContextPack(ws1, pack2.id, { slug: "core-arch" }),
        "CONFLICT",
      );

      const docSum2 = asDocumentId("doc_summary_2");
      const updated = await env.contextPackRepo.updateContextPack(ws1, pack.id, {
        rules: contextPackRulesSchema.parse({
          summaryOnlyEntities: [{ entityType: "document", entityId: docSum2 }],
          excludedEntities: [],
          excludeSystem: true,
        }),
        maxTokens: 16000,
      });
      expect(updated.maxTokens).toBe(16000);
      expect(updated.rules.summaryOnlyEntities).toEqual([{ entityType: "document", entityId: docSum2 }]);
      expect(updated.rules.excludedEntities).toEqual([]);

      await env.contextPackRepo.deleteContextPack(ws1, pack2.id);
      expect(await env.contextPackRepo.getContextPackBySlug(ws1, "release-notes")).toBeNull();
    } finally {
      env.sqlite.close();
    }
  });

  test("SqliteEntityPropertyRepo enforces scope rules and idempotently bumps schemaVersion on upsert", async () => {
    const env = setupIngestPackEnv();
    try {
      const ws1 = env.insertWorkspace(asWorkspaceId("ws_props_1"), "props-1", "Props 1");
      const researchSpace = await env.spaceRepo.createSpace(ws1, { slug: "research", name: "Research" }, { id: asSpaceId("spc_research") });
      const tplId = asTemplateId("tpl_book_review");
      const ts = "2026-04-12T00:00:00.000Z";
      env.db
        .insert(documentTemplates)
        .values({
          id: tplId,
          workspaceId: ws1,
          name: "Book Review",
          kind: "article",
          description: "",
          contentMarkdown: "# Review",
          isDefaultDaily: false,
          createdAt: ts,
          updatedAt: ts,
        })
        .run();

      const statusField = propertyFieldDefinitionSchema.parse({
        key: "status",
        label: "Status",
        type: "select",
        options: [{ value: "reading", label: "Reading" }],
      });
      const ratingField = propertyFieldDefinitionSchema.parse({
        key: "rating",
        label: "Rating",
        type: "number",
      });

      // Missing scopeId for space/template scope throws VALIDATION_ERROR
      await expectErrorCode(
        env.entityPropertyRepo.upsertPropertySchema(ws1, {
          entityType: "document",
          scopeType: "space",
          scopeId: null,
          fields: [statusField],
        }),
        "VALIDATION_ERROR",
      );

      // Upsert on space creates once and increments schemaVersion in place on second call
      const createdSpaceSchema = await env.entityPropertyRepo.upsertPropertySchema(ws1, {
        entityType: "document",
        scopeType: "space",
        scopeId: researchSpace.id,
        fields: [statusField],
      });
      expect(createdSpaceSchema.schemaVersion).toBe(1);
      expect(createdSpaceSchema.spaceId).toBe(researchSpace.id);

      const updatedSpaceSchema = await env.entityPropertyRepo.upsertPropertySchema(ws1, {
        entityType: "document",
        scopeType: "space",
        scopeId: researchSpace.id,
        fields: [statusField, ratingField],
      });
      expect(updatedSpaceSchema.id).toBe(createdSpaceSchema.id);
      expect(updatedSpaceSchema.schemaVersion).toBe(2);
      expect(updatedSpaceSchema.fields).toHaveLength(2);

      // Upsert on template works independently and supports entityType filtering
      const tplSchema = await env.entityPropertyRepo.upsertPropertySchema(ws1, {
        entityType: "task",
        scopeType: "template",
        scopeId: tplId,
        fields: [ratingField],
      });
      expect(tplSchema.scopeId).toBe(tplId);
      expect(tplSchema.spaceId).toBeNull();

      expect(await env.entityPropertyRepo.listPropertySchemas(ws1)).toHaveLength(2);
      expect(await env.entityPropertyRepo.listPropertySchemas(ws1, "task")).toHaveLength(1);
      expect(
        (
          await env.entityPropertyRepo.getPropertySchema(ws1, {
            entityType: "task",
            scopeType: "template",
            scopeId: tplId,
          })
        )?.fields.map((f) => f.key),
      ).toEqual(["rating"]);
    } finally {
      env.sqlite.close();
    }
  });
});
