import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asTemplateId,
  propertyFieldDefinitionSchema,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "../../index.ts";
import {
  expectInkadeError,
  seedTestDocument,
  withTestDb,
} from "../../test-helpers/sqlite-harness.ts";

describe("SqliteIngestRepo, SqliteContextPackRepo, SqlitePropertySchemaRepo & SqliteYjsStateRepo", () => {
  test("SqliteIngestRepo supports RSS/Webhook CRUD, token-hash lookup, lastUsed touch, and workspace isolation", async () => {
    await withTestDb(async (ctx) => {
      const { repos, workspace } = ctx;
      const otherWs = await repos.workspace.ensureWorkspace({
        slug: "other-ingest-ws",
        name: "Other Ingest WS",
        ownerUserId: "usr_other",
      });

      // RSS Feeds CRUD + cross-workspace isolation
      const feed = await repos.ingest.createRssFeed(workspace.id, {
        url: "https://example.com/feed.xml",
        title: "Engineering Blog",
        targetSpaceId: DEFAULT_SPACE_IDS.inbox,
        enabled: true,
      });
      expect((await repos.ingest.getRssFeedById(workspace.id, feed.id))?.title).toBe(
        "Engineering Blog",
      );
      expect(await repos.ingest.getRssFeedById(otherWs.id, feed.id)).toBeNull();
      expect(await repos.ingest.listRssFeeds(otherWs.id)).toEqual([]);

      const updatedFeed = await repos.ingest.updateRssFeed(workspace.id, feed.id, {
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

      await expectInkadeError(
        repos.ingest.updateRssFeed(otherWs.id, feed.id, { title: "Cross Edit" }),
        "NOT_FOUND",
      );
      await expectInkadeError(
        repos.ingest.deleteRssFeed(otherWs.id, feed.id),
        "NOT_FOUND",
      );

      await repos.ingest.deleteRssFeed(workspace.id, feed.id);
      expect(await repos.ingest.getRssFeedById(workspace.id, feed.id)).toBeNull();

      // Ingest Webhooks CRUD + findIngestWebhookByTokenHash + touchIngestWebhookLastUsed
      const webhook = await repos.ingest.createIngestWebhook(workspace.id, {
        name: "Readwise Clipper Hook",
        targetSpaceId: DEFAULT_SPACE_IDS.research,
        tokenHash: "sha256_hook_token_abc",
        tokenPrefix: "whk_abc",
        defaultKind: "clip",
        tags: ["reading", "rss"],
        enabled: true,
      });
      expect(webhook.tags).toEqual(["reading", "rss"]);
      expect(webhook.lastUsedAt).toBeNull();

      const foundByHash = await repos.ingest.findIngestWebhookByTokenHash("sha256_hook_token_abc");
      expect(foundByHash?.id).toBe(webhook.id);
      expect(await repos.ingest.findIngestWebhookByTokenHash("sha256_unknown")).toBeNull();

      await repos.ingest.touchIngestWebhookLastUsed(webhook.id, "2026-12-06T09:15:00.000Z");
      const touched = await repos.ingest.findIngestWebhookByTokenHash("sha256_hook_token_abc");
      expect(touched?.lastUsedAt).toBe("2026-12-06T09:15:00.000Z");

      const updatedHook = await repos.ingest.updateIngestWebhook(workspace.id, webhook.id, {
        name: "Updated Hook",
        tags: ["inbox"],
        enabled: false,
      });
      expect(updatedHook).toMatchObject({
        name: "Updated Hook",
        tags: ["inbox"],
        enabled: false,
      });

      expect(await repos.ingest.listIngestWebhooks(otherWs.id)).toEqual([]);
      await expectInkadeError(
        repos.ingest.deleteIngestWebhook(otherWs.id, webhook.id),
        "NOT_FOUND",
      );

      await repos.ingest.deleteIngestWebhook(workspace.id, webhook.id);
      expect(await repos.ingest.listIngestWebhooks(workspace.id)).toEqual([]);
    });
  });

  test("SqliteContextPackRepo enforces per-workspace slug uniqueness and preserves dual JSON doc-ID columns", async () => {
    await withTestDb(async (ctx) => {
      const { repos, workspace, sqlite } = ctx;
      const otherWs = await repos.workspace.ensureWorkspace({
        slug: "other-pack-ws",
        name: "Other Pack WS",
        ownerUserId: "usr_other",
      });

      const docSum = asDocumentId("doc_summary_1");
      const docExcl = asDocumentId("doc_excluded_1");

      const pack = await repos.contextPack.createContextPack(workspace.id, {
        slug: "core-arch",
        name: "Core Architecture",
        description: "Key ADRs",
        rules: {
          spaceIds: [DEFAULT_SPACE_IDS.research],
          summaryOnlyDocIds: [docSum],
          excludedDocIds: [docExcl],
          excludeSystem: true,
        },
        maxTokens: 8000,
      });
      expect(pack.rules.summaryOnlyDocIds).toEqual([docSum]);
      expect(pack.rules.excludedDocIds).toEqual([docExcl]);

      // Verify both dedicated JSON columns and rulesJson persisted faithfully
      const rawRow = sqlite
        .query<
          { summary_only_doc_ids_json: string; excluded_doc_ids_json: string },
          [string]
        >(
          "SELECT summary_only_doc_ids_json, excluded_doc_ids_json FROM context_packs WHERE id = ?",
        )
        .get(pack.id);
      expect(JSON.parse(rawRow!.summary_only_doc_ids_json)).toEqual([docSum]);
      expect(JSON.parse(rawRow!.excluded_doc_ids_json)).toEqual([docExcl]);

      // Same slug in same workspace fails with CONFLICT
      await expectInkadeError(
        repos.contextPack.createContextPack(workspace.id, {
          slug: "CORE-ARCH",
          name: "Duplicate Slug",
          rules: { excludeSystem: true },
        }),
        "CONFLICT",
      );

      // Same slug in another workspace is allowed
      const otherPack = await repos.contextPack.createContextPack(otherWs.id, {
        slug: "core-arch",
        name: "Other Workspace Core",
        rules: { excludeSystem: true },
      });
      expect(otherPack.workspaceId).toBe(otherWs.id);
      expect(otherPack.slug).toBe("core-arch");

      // Rename collision within workspace fails with CONFLICT
      const pack2 = await repos.contextPack.createContextPack(workspace.id, {
        slug: "release-notes",
        name: "Release Notes",
        rules: { excludeSystem: true },
      });
      await expectInkadeError(
        repos.contextPack.updateContextPack(workspace.id, pack2.id, { slug: "core-arch" }),
        "CONFLICT",
      );

      // Update rules updates dual columns cleanly
      const docSum2 = asDocumentId("doc_summary_2");
      const updated = await repos.contextPack.updateContextPack(workspace.id, pack.id, {
        rules: {
          summaryOnlyDocIds: [docSum2],
          excludedDocIds: [],
          excludeSystem: true,
        },
        maxTokens: 16000,
      });
      expect(updated.maxTokens).toBe(16000);
      expect(updated.rules.summaryOnlyDocIds).toEqual([docSum2]);
      expect(updated.rules.excludedDocIds).toEqual([]);

      await repos.contextPack.deleteContextPack(workspace.id, pack2.id);
      expect(await repos.contextPack.getContextPackBySlug(workspace.id, "release-notes")).toBeNull();
    });
  });

  test("SqlitePropertySchemaRepo enforces (spaceId, templateId) XOR, target existence, and idempotent upsert", async () => {
    await withTestDb(async (ctx) => {
      const { repos, workspace } = ctx;
      const tpl = await repos.workspace.createDocumentTemplate(workspace.id, {
        name: "Book Review",
        kind: "article",
        contentMarkdown: "# Review",
      });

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

      // XOR violations: neither provided or both provided -> VALIDATION_ERROR
      await expectInkadeError(
        repos.propertySchema.upsertSpacePropertySchema(workspace.id, {
          fields: [statusField],
        }),
        "VALIDATION_ERROR",
      );

      await expectInkadeError(
        repos.propertySchema.upsertSpacePropertySchema(workspace.id, {
          spaceId: DEFAULT_SPACE_IDS.research,
          templateId: tpl.id,
          fields: [statusField],
        }),
        "VALIDATION_ERROR",
      );

      await expectInkadeError(
        repos.propertySchema.getSpacePropertySchema(workspace.id, {
          spaceId: DEFAULT_SPACE_IDS.research,
          templateId: tpl.id,
        }),
        "VALIDATION_ERROR",
      );

      // Missing space or template -> NOT_FOUND
      await expectInkadeError(
        repos.propertySchema.upsertSpacePropertySchema(workspace.id, {
          spaceId: asSpaceId("spc_nonexistent"),
          fields: [statusField],
        }),
        "NOT_FOUND",
      );

      await expectInkadeError(
        repos.propertySchema.upsertSpacePropertySchema(workspace.id, {
          templateId: asTemplateId("tpl_nonexistent"),
          fields: [statusField],
        }),
        "NOT_FOUND",
      );

      // Upsert on space creates once and overwrites in place on second call
      const createdSpaceSchema = await repos.propertySchema.upsertSpacePropertySchema(
        workspace.id,
        {
          spaceId: DEFAULT_SPACE_IDS.research,
          fields: [statusField],
        },
      );
      const updatedSpaceSchema = await repos.propertySchema.upsertSpacePropertySchema(
        workspace.id,
        {
          spaceId: DEFAULT_SPACE_IDS.research,
          fields: [statusField, ratingField],
        },
      );
      expect(updatedSpaceSchema.id).toBe(createdSpaceSchema.id);
      expect(updatedSpaceSchema.fields).toHaveLength(2);

      // Upsert on template works independently
      const tplSchema = await repos.propertySchema.upsertSpacePropertySchema(workspace.id, {
        templateId: tpl.id,
        fields: [ratingField],
      });
      expect(tplSchema.templateId).toBe(tpl.id);
      expect(tplSchema.spaceId).toBeNull();

      expect(await repos.propertySchema.listSpacePropertySchemas(workspace.id)).toHaveLength(2);
      expect(
        (
          await repos.propertySchema.getSpacePropertySchema(workspace.id, {
            templateId: tpl.id,
          })
        )?.fields.map((f) => f.key),
      ).toEqual(["rating"]);
    });
  });

  test("SqliteYjsStateRepo returns null for empty docs and losslessly overwrites binary Uint8Array payloads", async () => {
    await withTestDb(async (ctx) => {
      const { repos, workspace } = ctx;
      const otherWs = await repos.workspace.ensureWorkspace({
        slug: "other-yjs-ws",
        name: "Other Yjs WS",
        ownerUserId: "usr_other",
      });
      const doc = await seedTestDocument(ctx, { title: "Yjs Realtime Doc" });

      expect(await repos.yjsState.getDocumentYjsState(workspace.id, doc.id)).toBeNull();

      // Round-trip full 0x00..0xFF byte spectrum
      const firstBytes = Uint8Array.from({ length: 256 }, (_, idx) => idx);
      await repos.yjsState.upsertDocumentYjsState(
        workspace.id,
        doc.id,
        Buffer.from(firstBytes).toString("base64"),
      );
      const storedFirst = await repos.yjsState.getDocumentYjsState(workspace.id, doc.id);
      expect(storedFirst).not.toBeNull();
      expect(new Uint8Array(Buffer.from(storedFirst!, "base64"))).toEqual(firstBytes);

      // Workspace isolation on read
      expect(await repos.yjsState.getDocumentYjsState(otherWs.id, doc.id)).toBeNull();

      // Overwrite with updated binary state and empty byte stream boundary
      const secondBytes = Uint8Array.from([0xde, 0xad, 0xbe, 0xef, 0x00, 0x7f]);
      await repos.yjsState.upsertDocumentYjsState(
        workspace.id,
        doc.id,
        Buffer.from(secondBytes).toString("base64"),
      );
      const storedSecond = await repos.yjsState.getDocumentYjsState(workspace.id, doc.id);
      expect(new Uint8Array(Buffer.from(storedSecond!, "base64"))).toEqual(secondBytes);

      await repos.yjsState.upsertDocumentYjsState(
        workspace.id,
        doc.id,
        Buffer.from(new Uint8Array(0)).toString("base64"),
      );
      const storedEmpty = await repos.yjsState.getDocumentYjsState(workspace.id, doc.id);
      expect(storedEmpty).toBe("");
      expect(new Uint8Array(Buffer.from(storedEmpty!, "base64"))).toEqual(new Uint8Array(0));
    });
  });
});
