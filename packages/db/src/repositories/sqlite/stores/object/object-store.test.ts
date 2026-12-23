import type { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asSpaceId,
  CORE_ENTITY_TYPES,
  InkadeError,
  type DocumentRecord,
  type EntityRef,
  type OutlineNode,
  type ProjectRecord,
  type TaskRecord,
} from "@inkade/core";
import {
  seedTestDocument,
  seedTestOutlineNode,
  withTestDb,
  type TestSqliteContext,
} from "../../../../test-helpers/sqlite-harness.ts";
import { createObjectStore } from "../object.store.ts";
import { seedBuiltInObjectTypesSync } from "../../helpers/object-types-seed.ts";
import { backfillSyncChecksumsIfEmptySync } from "../../sync-hydrate-core.ts";

/** The 102 public methods of the 12 legacy `*.repo.ts` ports the `object` store subsumes. */
const LEGACY_PORT_METHODS = [
  "get", "register", "updateSpace", "markTrashed", "delete",
  "listTagsForEntity", "listEntityTags", "replaceTagsForEntity", "attachTag", "detachTag",
  "listLinks", "listBacklinks", "listOutgoingLinks", "listWorkspaceEdges", "getLinkById",
  "createLink", "updateLink", "deleteLink", "syncOutgoingEntityLinks",
  "resolveSameSpacePendingLinks", "updateReanchorStatus",
  "listComments", "listCommentsByTarget", "listCommentThreads", "getCommentById",
  "createComment", "updateComment", "deleteComment", "markCommentsSentToAgent",
  "updateCommentStatus", "listInboxCommentReplies", "countInboxCommentReplies",
  "listPropertySchemas", "getPropertySchema", "upsertPropertySchema", "replaceEntityProperties",
  "queryPropertyIndex", "reindexAllProperties",
  "listTags", "getTagMeta", "upsertTagMeta", "countOutOfScopeTaggedEntities",
  "renameOrMergeTag", "deleteTag",
  "listSavedViews", "getSavedViewById", "createSavedView", "updateSavedView", "deleteSavedView",
  "listThreadBindings", "getThreadBindingById", "getThreadBindingByExternal",
  "upsertThreadBinding", "updateThreadBinding", "appendThreadActivity", "claimThreadBinding",
  "releaseThreadBinding", "listExpiredLeaseBindings", "listCancelTimedOutBindings",
  "deleteThreadBinding",
  "listBriefingJobs", "listAllEnabledBriefingJobs", "getBriefingJobById", "createBriefingJob",
  "updateBriefingJob", "deleteBriefingJob", "listBriefingRuns", "getBriefingRunById",
  "createBriefingRun", "updateBriefingRun", "dismissBriefingRun",
  "countRecentWakeEvents", "enqueueOrCoalesceWakeEvent", "listPendingWakeEvents",
  "markWakeEventsSkipped", "skipPendingWakeEventsOnTrashedEntities", "expireStalePendingWakeEvents",
  "claimPendingWakeEvents", "getWakeEventById", "ackWakeEvent", "hasPendingUnownedWakeEvents",
  "claimUnownedWakeEvents", "upsertBridgeSession", "getBridgeSessionById", "listBridgeSessions",
  "listContextPacks", "getContextPackById", "getContextPackBySlug", "createContextPack",
  "updateContextPack", "deleteContextPack",
  "listRssFeeds", "getRssFeedById", "createRssFeed", "updateRssFeed", "deleteRssFeed",
  "listIngestWebhooks", "findIngestWebhookByTokenHash", "createIngestWebhook",
  "updateIngestWebhook", "deleteIngestWebhook", "touchIngestWebhookLastUsed",
  // V3.2 open-object surface (Wave 2C).
  "listObjectTypes", "getObjectType", "createObjectType", "updateObjectType",
  "softDeleteObjectType", "countLiveObjectsByType", "countLiveObjectsByCustomType",
  "createObject", "objectIdExists", "getObjectById", "listObjects", "updateObject", "trashObject",
  "restoreObject", "hardDeleteObject", "restoreImportedObjectTimestamps",
] as const;

interface CountingStore {
  readonly store: ReturnType<typeof createObjectStore>;
  readonly statements: () => number;
}

/**
 * Instruments `ctx.db.select(...)` (Drizzle builders) and `ctx.sqlite.query(...)` (raw SQL) so a
 * test can assert the polymorphic loader stays at a bounded statement count.
 */
function createCountingStore(ctx: TestSqliteContext): CountingStore {
  let statements = 0;
  const sqlite = new Proxy(ctx.sqlite, {
    get(target, prop, receiver) {
      if (prop === "query") {
        return (...args: Parameters<Database["query"]>) => {
          statements += 1;
          return target.query(...args);
        };
      }
      const value = Reflect.get(target, prop, receiver) as unknown;
      return typeof value === "function" ? (value as () => unknown).bind(target) : value;
    },
  });
  const db = new Proxy(ctx.db, {
    get(target, prop, receiver) {
      if (prop === "select") {
        return (...args: Parameters<typeof target.select>) => {
          statements += 1;
          return target.select(...args);
        };
      }
      const value = Reflect.get(target, prop, receiver) as unknown;
      return typeof value === "function" ? (value as () => unknown).bind(target) : value;
    },
  });
  return {
    store: createObjectStore({ sqlite, db, tx: ctx.kernel.tx }),
    statements: () => statements,
  };
}

async function seedMixedTargets(
  ctx: TestSqliteContext,
  perType: number,
): Promise<{
  readonly refs: readonly EntityRef[];
  readonly document: DocumentRecord;
  readonly node: OutlineNode;
  readonly task: TaskRecord;
  readonly project: ProjectRecord;
}> {
  const workspaceId = ctx.workspace.id;
  const refs: EntityRef[] = [];
  const firstDocument = await seedTestDocument(ctx, { spaceId: asSpaceId("spc_research"), tags: ["alpha"] });
  refs.push({ entityType: "document", entityId: firstDocument.id });
  const firstNode = await seedTestOutlineNode(ctx, firstDocument.id);
  refs.push({ entityType: "outline_node", entityId: firstNode.id });
  const firstTask = await ctx.kernel.work.createTask(workspaceId, {
    spaceId: asSpaceId("spc_research"),
    title: "Batch task",
  });
  refs.push({ entityType: "task", entityId: firstTask.id });
  const firstProject = await ctx.kernel.work.createProject(workspaceId, {
    spaceId: asSpaceId("spc_research"),
    slug: "batch-project",
    keyPrefix: "BATCH",
    name: "Batch project",
    summary: "",
    color: "indigo",
    status: "in_progress",
    sortOrder: 0,
  });
  refs.push({ entityType: "project", entityId: firstProject.id });

  for (let index = 1; index < perType; index += 1) {
    const document = await seedTestDocument(ctx, {
      spaceId: asSpaceId("spc_research"),
      title: `Batch document ${index}`,
      tags: index % 2 === 0 ? ["alpha"] : ["beta"],
    });
    refs.push({ entityType: "document", entityId: document.id });
    const node = await seedTestOutlineNode(ctx, document.id, { contentMarkdown: `Node ${index}` });
    refs.push({ entityType: "outline_node", entityId: node.id });
    const task = await ctx.kernel.work.createTask(workspaceId, {
      spaceId: asSpaceId("spc_research"),
      title: `Batch task ${index}`,
    });
    refs.push({ entityType: "task", entityId: task.id });
    const project = await ctx.kernel.work.createProject(workspaceId, {
      spaceId: asSpaceId("spc_research"),
      slug: `batch-project-${index}`,
      keyPrefix: `BAT${index}`,
      name: `Batch project ${index}`,
      summary: "",
      color: "indigo",
      status: "in_progress",
      sortOrder: index,
    });
    refs.push({ entityType: "project", entityId: project.id });
  }

  return { refs, document: firstDocument, node: firstNode, task: firstTask, project: firstProject };
}

describe("SqliteObjectStore", () => {
  test("exposes all legacy port methods plus open-object and batch-load methods, and nothing else", () =>
    withTestDb((ctx) => {
      const store = createObjectStore({ sqlite: ctx.sqlite, db: ctx.db, tx: ctx.kernel.tx });
      const keys = Object.keys(store).sort();
      expect(keys).toEqual([...LEGACY_PORT_METHODS, "batchLoadEntityTargets"].sort());
      const surface = store as Record<string, unknown>;
      for (const key of keys) {
        expect(typeof surface[key]).toBe("function");
      }
      return Promise.resolve();
    }));

  test("batchLoadEntityTargets loads mixed targets with legacy single-target parity", async () => {
    await withTestDb(async (ctx) => {
      const workspaceId = ctx.workspace.id;
      const seeded = await seedMixedTargets(ctx, 2);
      const { store, statements } = createCountingStore(ctx);

      const loaded = await store.batchLoadEntityTargets(workspaceId, [
        ...seeded.refs,
        { entityType: "document", entityId: seeded.document.id },
        { entityType: "document", entityId: "doc_missing" },
      ]);

      expect(loaded.size).toBe(seeded.refs.length);
      expect(statements()).toBeLessThanOrEqual(6);

      // Re-read after outline-node creation bumped the document row, so parity compares live rows.
      const legacyDocument = await ctx.kernel.proseTree.getDocumentById(workspaceId, seeded.document.id);
      if (!legacyDocument) throw new Error("seeded document must exist");

      const documentTarget = loaded.get(`document:${seeded.document.id}`);
      expect(documentTarget?.document).toEqual(legacyDocument);
      expect(documentTarget?.scopeEntityType).toBe("document");
      expect(documentTarget?.entitySubtype).toBe(seeded.document.kind);
      expect(documentTarget?.tags).toEqual(seeded.document.tags);
      expect(documentTarget?.trustTier).toBe(seeded.document.trustTier);
      expect(documentTarget?.title).toBe(seeded.document.title);
      expect(documentTarget?.trashed).toBe(false);

      const nodeTarget = loaded.get(`outline_node:${seeded.node.id}`);
      expect(nodeTarget?.document).toEqual(legacyDocument);
      expect(nodeTarget?.scopeEntityType).toBe("document");
      expect(nodeTarget?.entitySubtype).toBe(seeded.document.kind);
      expect(nodeTarget?.spaceId).toBe(seeded.document.spaceId);
      expect(nodeTarget?.tags).toEqual(seeded.document.tags);
      expect(nodeTarget?.title).toBe(seeded.node.contentText || seeded.document.title);
      expect(nodeTarget?.trashed).toBe(seeded.node.deletedAt !== null || seeded.document.trashedAt !== null);

      const taskTarget = loaded.get(`task:${seeded.task.id}`);
      expect(taskTarget?.task).toEqual(seeded.task);
      expect(taskTarget?.scopeEntityType).toBe("task");
      expect(taskTarget?.title).toBe(seeded.task.title);
      expect(taskTarget?.trashed).toBe(seeded.task.trashedAt !== null);

      const projectTarget = loaded.get(`project:${seeded.project.id}`);
      expect(projectTarget?.project).toEqual(seeded.project);
      expect(projectTarget?.scopeEntityType).toBe("project");
      expect(projectTarget?.title).toBe(seeded.project.name);
      expect(projectTarget?.trashed).toBe(false);
      const projectTags = await ctx.kernel.object.listTagsForEntity(workspaceId, "project", seeded.project.id);
      expect(projectTarget?.tags).toEqual(projectTags);
      expect(loaded.has("document:doc_missing")).toBe(false);
    });
  });

  test("batchLoadEntityTargets stays at five SQL statements for 500 mixed targets", async () => {
    await withTestDb(async (ctx) => {
      const workspaceId = ctx.workspace.id;
      const seeded = await seedMixedTargets(ctx, 125);
      const { store, statements } = createCountingStore(ctx);

      const loaded = await store.batchLoadEntityTargets(workspaceId, seeded.refs);

      expect(seeded.refs).toHaveLength(500);
      expect(loaded.size).toBe(500);
      expect(statements()).toBe(5);
    });
  });

  test("batchLoadEntityTargets fails closed on trashed parents and unsupported entity types", async () => {
    await withTestDb(async (ctx) => {
      const workspaceId = ctx.workspace.id;
      const document = await seedTestDocument(ctx, { spaceId: asSpaceId("spc_research") });
      const node = await seedTestOutlineNode(ctx, document.id);
      const store = createObjectStore({ sqlite: ctx.sqlite, db: ctx.db, tx: ctx.kernel.tx });

      await ctx.kernel.proseTree.trashDocument(workspaceId, document.id);

      const trashed = await store.batchLoadEntityTargets(workspaceId, [
        { entityType: "outline_node", entityId: node.id },
        { entityType: "document", entityId: document.id },
      ]);
      expect(trashed.get(`outline_node:${node.id}`)?.trashed).toBe(true);
      expect(trashed.get(`document:${document.id}`)?.trashed).toBe(true);

      const error = await store
        .batchLoadEntityTargets(workspaceId, [
          { entityType: "space", entityId: "spc_research" } as unknown as EntityRef,
        ])
        .catch((err: unknown) => err);
      expect(error).toBeInstanceOf(InkadeError);
      expect((error as InkadeError).code).toBe("VALIDATION_ERROR");
      expect((error as InkadeError).message).toContain("not supported");
    });
  });

  test("ObjectType governance keeps built-ins immutable and blocks deletion of in-use custom types", async () => {
    await withTestDb(async (ctx) => {
      const store = createObjectStore({ sqlite: ctx.sqlite, db: ctx.db, tx: ctx.kernel.tx });
      const builtInDenied = await store
        .updateObjectType(ctx.workspace.id, "document", { name: "Hacked" })
        .catch((err: unknown) => err);
      expect(builtInDenied).toBeInstanceOf(InkadeError);
      expect((builtInDenied as InkadeError).message).toContain("built-in and immutable");
      const builtInDelete = await store.softDeleteObjectType(ctx.workspace.id, "document").catch((err: unknown) => err);
      expect(builtInDelete).toBeInstanceOf(InkadeError);

      const type = await store.createObjectType(ctx.workspace.id, {
        typeId: "custom:invoice",
        name: "Invoice",
        pluralName: "Invoices",
        capabilities: ["tags", "search", "customProperties", "trustTier"],
      });
      expect(type.builtIn).toBe(false);
      expect(type.capabilities).toContain("search");
      expect(await store.countLiveObjectsByType(ctx.workspace.id, "custom:invoice")).toBe(0);

      const object = await store.createObject(ctx.workspace.id, {
        typeId: "custom:invoice",
        spaceId: asSpaceId("spc_research"),
        title: "Invoice 1",
        data: { amount: 42 },
      });
      expect(object.id.startsWith("obj_")).toBe(true);
      expect(await store.countLiveObjectsByType(ctx.workspace.id, "custom:invoice")).toBe(1);

      const inUseDelete = await store.softDeleteObjectType(ctx.workspace.id, "custom:invoice").catch((err: unknown) => err);
      expect(inUseDelete).toBeInstanceOf(InkadeError);
      expect((inUseDelete as InkadeError).code).toBe("CONFLICT");
      expect((await store.getObjectType(ctx.workspace.id, "custom:invoice"))?.deletedAt).toBeNull();

      await store.hardDeleteObject(ctx.workspace.id, object.id);
      expect(await store.softDeleteObjectType(ctx.workspace.id, "custom:invoice")).toBe(true);
      expect((await store.getObjectType(ctx.workspace.id, "custom:invoice"))?.deletedAt).not.toBeNull();
    });
  });

  test("restoreImportedObjectTimestamps validates ISO timestamps and workspace/type identity", async () => {
    await withTestDb(async (ctx) => {
      const store = createObjectStore({ sqlite: ctx.sqlite, db: ctx.db, tx: ctx.kernel.tx });
      await store.createObjectType(ctx.workspace.id, {
        typeId: "custom:archive_item",
        name: "Archive Item",
        pluralName: "Archive Items",
        capabilities: ["tags", "customProperties"],
      });
      const object = await store.createObject(ctx.workspace.id, {
        typeId: "custom:archive_item",
        spaceId: asSpaceId("spc_research"),
        title: "Imported archive item",
      });
      const createdAt = "2020-02-03T04:05:06.000Z";
      const updatedAt = "2021-03-04T05:06:07.000Z";
      await store.restoreImportedObjectTimestamps(
        ctx.workspace.id,
        object.id,
        object.typeId,
        createdAt,
        updatedAt,
      );
      const restored = await store.getObjectById(ctx.workspace.id, object.id);
      expect(restored?.createdAt).toBe(createdAt);
      expect(restored?.updatedAt).toBe(updatedAt);

      const badTimestamp = await Promise.resolve()
        .then(() =>
          store.restoreImportedObjectTimestamps(
            ctx.workspace.id,
            object.id,
            object.typeId,
            "not-a-timestamp",
            updatedAt,
          ),
        )
        .catch((error: unknown) => error);
      expect(badTimestamp).toBeInstanceOf(InkadeError);
      if (!(badTimestamp instanceof InkadeError)) throw new Error("expected InkadeError");
      expect(badTimestamp.code).toBe("VALIDATION_ERROR");

      const wrongType = await store
        .restoreImportedObjectTimestamps(
          ctx.workspace.id,
          object.id,
          "custom:other_type",
          createdAt,
          updatedAt,
        )
        .catch((error: unknown) => error);
      expect(wrongType).toBeInstanceOf(InkadeError);
      if (!(wrongType instanceof InkadeError)) throw new Error("expected InkadeError");
      expect(wrongType.code).toBe("NOT_FOUND");
    });
  });

  test("custom object full lifecycle: optimistic lock, trash/restore, explicit 9-table/FTS/checksum cleanup", async () => {
    await withTestDb(async (ctx) => {
      const store = createObjectStore({ sqlite: ctx.sqlite, db: ctx.db, tx: ctx.kernel.tx });
      await store.createObjectType(ctx.workspace.id, {
        typeId: "custom:media_asset",
        name: "Media Asset",
        pluralName: "Media Assets",
        capabilities: ["tags", "search", "customProperties"],
      });
      const object = await store.createObject(ctx.workspace.id, {
        typeId: "custom:media_asset",
        spaceId: asSpaceId("spc_research"),
        title: "Logo",
        trustTier: "owner_authored",
        data: { width: 640, height: 480 },
      });
      await store.attachTag(ctx.workspace.id, asSpaceId("spc_research"), { entityType: object.typeId, entityId: object.id }, "brand");
      await store.createComment(ctx.workspace.id, {
        spaceId: asSpaceId("spc_research"),
        targetType: object.typeId,
        targetId: object.id,
        bodyMarkdown: "Approved",
        authorType: "human",
        authorName: "Owner",
      });
      await ctx.kernel.searchRag.upsertSearchIndexAndFts({
        entityKey: `obj:${object.id}`,
        workspaceId: ctx.workspace.id,
        entityType: object.typeId,
        entityId: object.id,
        scopeRootId: object.id,
        spaceId: asSpaceId("spc_research"),
        title: object.title,
        body: "Logo preview",
        updatedAt: object.updatedAt,
      });
      ctx.sqlite.query(
        `INSERT OR REPLACE INTO sync_entity_checksums
           (workspace_id, entity_type, entity_id, scope_root_type, scope_root_id, space_id, trust_tier, bucket, entity_seq, hash_hi, hash_lo)
         VALUES (?, ?, ?, ?, ?, ?, 'owner_authored', 0, 1, 0, 0)`,
      ).run(ctx.workspace.id, object.typeId, object.id, object.typeId, object.id, "spc_research");
      ctx.sqlite.query(
        `INSERT OR REPLACE INTO sync_changelog
           (workspace_id, entity_type, entity_id, sync_seq, scope_root_type, scope_root_id, space_id, op, occurred_at)
         VALUES (?, ?, ?, 990001, ?, ?, ?, 'put', ?)`,
      ).run(ctx.workspace.id, object.typeId, object.id, object.typeId, object.id, "spc_research", object.updatedAt);

      const conflict = await store.updateObject(ctx.workspace.id, object.id, { title: "Stale", expectedVersion: 99 }).catch((err: unknown) => err);
      expect(conflict).toBeInstanceOf(InkadeError);
      expect((conflict as InkadeError).code).toBe("VERSION_CONFLICT");

      const updated = await store.updateObject(ctx.workspace.id, object.id, { title: "Logo v2", data: { width: 800 } });
      expect(updated.version).toBe(2);
      expect(await ctx.kernel.searchRag.searchFts(ctx.workspace.id, "Logo")).toHaveLength(1);

      const trashed = await store.trashObject(ctx.workspace.id, object.id);
      expect(trashed.trashedAt).not.toBeNull();
      expect(trashed.deletedAt).toBeNull();
      expect(await ctx.kernel.searchRag.searchFts(ctx.workspace.id, "Logo")).toHaveLength(0);
      const restored = await store.restoreObject(ctx.workspace.id, object.id);
      expect(restored.trashedAt).toBeNull();
      expect(await ctx.kernel.searchRag.searchFts(ctx.workspace.id, "Logo")).toHaveLength(1);

      expect(await store.hardDeleteObject(ctx.workspace.id, object.id)).toBe(true);
      expect(await store.getObjectById(ctx.workspace.id, object.id)).toBeNull();
      const satelliteColumns: ReadonlyArray<readonly [string, string, string]> = [
        ["entity_tags", "entity_type", "entity_id"],
        ["entity_comments", "target_type", "target_id"],
        ["entity_links", "src_type", "src_id"],
        ["entity_property_index", "entity_type", "entity_id"],
        ["entity_chunks", "entity_type", "entity_id"],
        ["search_index", "entity_type", "entity_id"],
        ["object_blobs", "object_type", "object_id"],
        ["ade_thread_bindings", "target_type", "target_id"],
        ["thread_wake_events", "target_type", "target_id"],
      ];
      for (const [table, typeColumn, idColumn] of satelliteColumns) {
        const row = ctx.sqlite.query(`SELECT COUNT(*) AS count FROM ${table} WHERE ${typeColumn} = ? AND ${idColumn} = ?`).get(object.typeId, object.id) as { count: number };
        expect(row.count).toBe(0);
      }
      for (const table of ["search_fts", "sync_entity_checksums"]) {
        const row = ctx.sqlite.query(`SELECT COUNT(*) AS count FROM ${table} WHERE entity_type = ? AND entity_id = ?`).get(object.typeId, object.id) as { count: number };
        expect(row.count).toBe(0);
      }
      const clRow = ctx.sqlite
        .query<{ op: string }, [string, string]>("SELECT op FROM sync_changelog WHERE entity_type = ? AND entity_id = ?")
        .get(object.typeId, object.id);
      expect(clRow?.op).toBe("del");
      expect(ctx.sqlite.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
    });
  });

  test("custom objects fail closed under trust-tier and visibility scope in listObjects", async () => {
    await withTestDb(async (ctx) => {
      const store = createObjectStore({ sqlite: ctx.sqlite, db: ctx.db, tx: ctx.kernel.tx });
      await store.createObjectType(ctx.workspace.id, {
        typeId: "custom:secret",
        name: "Secret",
        pluralName: "Secrets",
        capabilities: ["trustTier", "search"],
      });
      const visible = await store.createObject(ctx.workspace.id, {
        typeId: "custom:secret", spaceId: asSpaceId("spc_research"), title: "Owned", trustTier: "owner_authored",
      });
      await store.createObject(ctx.workspace.id, {
        typeId: "custom:secret", spaceId: asSpaceId("spc_research"), title: "External", trustTier: "external_ingest",
      });
      await store.createObject(ctx.workspace.id, {
        typeId: "custom:secret", spaceId: asSpaceId("spc_research"), title: "Hidden", visibility: "system_hidden",
      });

      const scoped = await store.listObjects(ctx.workspace.id, {
        typeId: "custom:secret",
        scope: { allowedTrustTiers: ["owner_authored"] },
      });
      expect(scoped.objects.map((o) => o.id)).toEqual([visible.id]);
      expect(await store.getObjectById(ctx.workspace.id, visible.id, { scope: { allowedTrustTiers: ["external_ingest"] } })).toBeNull();
      const hidden = await store.listObjects(ctx.workspace.id, { typeId: "custom:secret" });
      expect(hidden.objects.every((o) => o.visibility === "user")).toBe(true);
    });
  });

  test("batchLoadEntityTargets handles 500 mixed targets in 6 SQL statements and chunks custom objects", async () => {
    await withTestDb(async (ctx) => {
      const workspaceId = ctx.workspace.id;
      const store = createObjectStore({ sqlite: ctx.sqlite, db: ctx.db, tx: ctx.kernel.tx });
      await store.createObjectType(workspaceId, {
        typeId: "custom:asset", name: "Asset", pluralName: "Assets", capabilities: ["tags"],
      });
      const seeded = await seedMixedTargets(ctx, 120);
      const customRefs: EntityRef[] = [];
      for (let index = 0; index < 20; index += 1) {
        const object = await store.createObject(workspaceId, {
          typeId: "custom:asset",
          spaceId: asSpaceId("spc_research"),
          title: `Asset ${index}`,
        });
        customRefs.push({ entityType: object.typeId, entityId: object.id });
      }
      const refs = [...seeded.refs, ...customRefs];
      expect(refs).toHaveLength(500);

      const counting = createCountingStore(ctx);
      const loaded = await counting.store.batchLoadEntityTargets(workspaceId, refs);
      expect(loaded.size).toBe(500);
      expect(counting.statements()).toBe(6);
      expect(loaded.get(`${customRefs[0]!.entityType}:${customRefs[0]!.entityId}`)?.object?.title).toBe("Asset 0");

      const manyRefs: EntityRef[] = [];
      for (let index = 0; index < 501; index += 1) {
        const object = await store.createObject(workspaceId, {
          typeId: "custom:asset", spaceId: asSpaceId("spc_research"), title: `Chunk ${index}`,
        });
        manyRefs.push({ entityType: object.typeId, entityId: object.id });
      }
      const chunked = createCountingStore(ctx);
      const chunkedLoaded = await chunked.store.batchLoadEntityTargets(workspaceId, manyRefs);
      expect(chunkedLoaded.size).toBe(501);
      expect(chunked.statements()).toBeLessThanOrEqual(4);
      expect(chunked.statements()).toBeGreaterThanOrEqual(2);
    });
  });

  test("deleteSpaceIfEmpty rejects a space containing custom objects", async () => {
    await withTestDb(async (ctx) => {
      const store = createObjectStore({ sqlite: ctx.sqlite, db: ctx.db, tx: ctx.kernel.tx });
      await store.createObjectType(ctx.workspace.id, {
        typeId: "custom:nested", name: "Nested", pluralName: "Nested",
      });
      await store.createObject(ctx.workspace.id, {
        typeId: "custom:nested", spaceId: asSpaceId("spc_research"), title: "Blocks deletion",
      });
      expect(await ctx.kernel.workspaceAuth.deleteSpaceIfEmpty(ctx.workspace.id, asSpaceId("spc_research"))).toBe(false);
    });
  });

  test("restoreDocumentCreatedAt mirrors objects.created_at and documents.created_at", async () => {
    await withTestDb(async (ctx) => {
      const document = await seedTestDocument(ctx);
      const importedAt = "2020-01-02T03:04:05.000Z";
      await ctx.kernel.proseTree.restoreDocumentCreatedAt(ctx.workspace.id, document.id, importedAt);
      const docRow = ctx.sqlite.query<{ created_at: string }, [string]>("SELECT created_at FROM documents WHERE id = ?").get(document.id);
      const objectRow = ctx.sqlite.query<{ created_at: string }, [string]>("SELECT created_at FROM objects WHERE id = ?").get(document.id);
      expect(docRow?.created_at).toBe(importedAt);
      expect(objectRow?.created_at).toBe(importedAt);
    });
  });


  test("seedBuiltInObjectTypesSync re-seeds after rollback and workspace recreation (no WeakMap cache)", async () => {
    await withTestDb(async (ctx) => {
      await Promise.resolve();
      const workspaceId = "ws_reseed_regression";
      ctx.sqlite
        .query(
          `INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at)
           VALUES (?, 'reseed', 'Reseed', 'usr_owner', '2026-12-14T00:00:00.000Z', '2026-12-14T00:00:00.000Z')`,
        )
        .run(workspaceId);
      const countTypes = (): number =>
        Number(
          ctx.sqlite
            .query<{ count: number }, [string]>("SELECT COUNT(*) AS count FROM object_types WHERE workspace_id = ?")
            .get(workspaceId)?.count ?? 0,
        );
      seedBuiltInObjectTypesSync(ctx.db, workspaceId, "2026-12-14T00:00:00.000Z");
      expect(countTypes()).toBe(CORE_ENTITY_TYPES.values.length);

      ctx.sqlite.query("DELETE FROM object_types WHERE workspace_id = ?").run(workspaceId);
      expect(countTypes()).toBe(0);

      // A seed inside a transaction that rolls back must not poison any in-memory memoization.
      ctx.sqlite.exec("BEGIN IMMEDIATE;");
      try {
        seedBuiltInObjectTypesSync(ctx.db, workspaceId, "2026-12-14T00:00:00.000Z");
        expect(countTypes()).toBe(CORE_ENTITY_TYPES.values.length);
      } finally {
        ctx.sqlite.exec("ROLLBACK;");
      }
      expect(countTypes()).toBe(0);
      seedBuiltInObjectTypesSync(ctx.db, workspaceId, "2026-12-14T00:00:00.000Z");
      expect(countTypes()).toBe(CORE_ENTITY_TYPES.values.length);

      // Same workspace ID recreated: the composite type registry must be rebuilt from SQL.
      ctx.sqlite.query("DELETE FROM workspaces WHERE id = ?").run(workspaceId);
      expect(countTypes()).toBe(0);
      ctx.sqlite
        .query(
          `INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at)
           VALUES (?, 'default', 'Reborn', 'usr_owner', '2026-12-14T00:00:00.000Z', '2026-12-14T00:00:00.000Z')`,
        )
        .run(workspaceId);
      seedBuiltInObjectTypesSync(ctx.db, workspaceId, "2026-12-14T00:00:00.000Z");
      expect(countTypes()).toBe(CORE_ENTITY_TYPES.values.length);
    });
  });

  test("clearCoverBlobSync emits a host put (never an object_blob del keyed by host id)", async () => {
    await withTestDb(async (ctx) => {
      const workspaceId = ctx.workspace.id;
      const document = await seedTestDocument(ctx);
      const blobId = "att_cover_regression";
      await ctx.kernel.blob.createAttachment(workspaceId, {
        id: blobId as never,
        mimeType: "image/png",
        byteSize: 128,
        sha256: "a".repeat(64),
        storageKey: `blobs/${blobId}.png`,
        filename: "cover.png",
        draftLeaseExpiresAt: "2026-12-01T00:00:00.000Z",
      });
      await ctx.kernel.blob.bindObjectBlob(workspaceId, {
        objectType: "document",
        objectId: document.id,
        blobId: blobId as never,
        role: "cover",
        source: "explicit",
      });
      ctx.sqlite
        .query("UPDATE objects SET cover_blob_id = ? WHERE id = ?")
        .run(blobId, document.id);
      const seqBefore = Number(
        ctx.sqlite
          .query<{ sync_seq: number }, [string, string]>(
            `SELECT sync_seq FROM sync_changelog
             WHERE workspace_id = ? AND entity_type = 'document' AND entity_id = ? AND op = 'put'`,
          )
          .get(workspaceId, document.id)?.sync_seq ?? 0,
      );
      await ctx.kernel.blob.deleteAttachment(workspaceId, blobId as never);
      const putRow = ctx.sqlite
        .query<{ op: string; sync_seq: number }, [string, string]>(
          `SELECT op, sync_seq FROM sync_changelog
           WHERE workspace_id = ? AND entity_type = 'document' AND entity_id = ?`,
        )
        .get(workspaceId, document.id);
      expect(putRow?.op).toBe("put");
      expect(Number(putRow?.sync_seq ?? 0)).toBeGreaterThan(seqBefore);

      const forged = ctx.sqlite
        .query<{ count: number }, [string, string]>(
          `SELECT COUNT(*) AS count FROM sync_changelog
           WHERE workspace_id = ? AND entity_type = 'object_blob' AND entity_id = ? AND op = 'del'`,
        )
        .get(workspaceId, document.id);
      expect(forged?.count ?? 0).toBe(0);
      const hostPut = ctx.sqlite
        .query<{ op: string }, [string, string]>(
          `SELECT op FROM sync_changelog WHERE workspace_id = ? AND entity_type = 'document' AND entity_id = ?`,
        )
        .get(workspaceId, document.id);
      expect(hostPut?.op).toBe("put");
      const cover = ctx.sqlite
        .query<{ cover_blob_id: string | null }, [string]>("SELECT cover_blob_id FROM objects WHERE id = ?")
        .get(document.id);
      expect(cover?.cover_blob_id).toBeNull();
    });
  });


  test("Sync V3 tracks object_type schema_version, custom:* roots, and hard-delete tombstones with non-null trust tier", async () => {
    await withTestDb(async (ctx) => {
      const store = createObjectStore({ sqlite: ctx.sqlite, db: ctx.db, tx: ctx.kernel.tx });
      const workspaceId = ctx.workspace.id;
      const readSchemaVer = (): number =>
        ctx.sqlite
          .query<{ schema_version: number }, [string]>(
            "SELECT schema_version FROM sync_workspace_state WHERE workspace_id = ?",
          )
          .get(workspaceId)?.schema_version ?? 0;

      await store.createObjectType(workspaceId, {
        typeId: "custom:v3_asset", name: "V3 Asset", pluralName: "V3 Assets", capabilities: ["tags", "links", "comments"],
      });
      expect(readSchemaVer()).toBe(2);

      const object = await store.createObject(workspaceId, {
        typeId: "custom:v3_asset", spaceId: asSpaceId("spc_research"), title: "Sync V3 Custom",
      });
      await store.attachTag(workspaceId, asSpaceId("spc_research"), { entityType: object.typeId, entityId: object.id }, "v3-tag");
      const comment = await store.createComment(workspaceId, {
        spaceId: asSpaceId("spc_research"), targetType: object.typeId, targetId: object.id,
        bodyMarkdown: "Sync V3 comment", authorType: "human", authorName: "Owner",
      });

      const rootChangelog = ctx.sqlite
        .query<{ op: string; prev_trust_tiers_json: string | null }, [string, string, string]>(
          `SELECT op, prev_trust_tiers_json FROM sync_changelog WHERE workspace_id = ? AND entity_type = ? AND entity_id = ?`,
        )
        .get(workspaceId, object.typeId, object.id);
      expect(rootChangelog?.op).toBe("put");
      expect(rootChangelog?.prev_trust_tiers_json).toBe('["owner_authored"]');

      const rootChecksum = ctx.sqlite
        .query<{ trust_tier: string | null }, [string, string, string]>(
          `SELECT trust_tier FROM sync_entity_checksums WHERE workspace_id = ? AND entity_type = ? AND entity_id = ?`,
        )
        .get(workspaceId, object.typeId, object.id);
      expect(rootChecksum?.trust_tier).toBe("owner_authored");

      const commentChangelog = ctx.sqlite
        .query<{ op: string; scope_root_type: string; scope_root_id: string }, [string, string]>(
          `SELECT op, scope_root_type, scope_root_id FROM sync_changelog WHERE workspace_id = ? AND entity_type = 'entity_comment' AND entity_id = ?`,
        )
        .get(workspaceId, comment.id);
      expect(commentChangelog).toEqual({ op: "put", scope_root_type: "custom:v3_asset", scope_root_id: object.id });

      await store.trashObject(workspaceId, object.id);
      expect(
        ctx.sqlite
          .query<{ op: string }, [string, string, string]>(
            `SELECT op FROM sync_changelog WHERE workspace_id = ? AND entity_type = ? AND entity_id = ?`,
          )
          .get(workspaceId, object.typeId, object.id)?.op,
      ).toBe("put");

      // Backfill reconciles without dropping custom:* or object_type checksums
      ctx.sqlite.query("DELETE FROM sync_entity_checksums WHERE workspace_id = ?").run(workspaceId);
      backfillSyncChecksumsIfEmptySync(ctx.sqlite, workspaceId);
      const customChecksumCount = ctx.sqlite
        .query<{ count: number }, [string, string, string]>(
          `SELECT COUNT(*) AS count FROM sync_entity_checksums WHERE workspace_id = ? AND entity_type = ? AND entity_id = ?`,
        )
        .get(workspaceId, object.typeId, object.id)?.count ?? 0;
      expect(customChecksumCount).toBe(1);

      expect(await store.hardDeleteObject(workspaceId, object.id)).toBe(true);
      const delRow = ctx.sqlite
        .query<{ op: string }, [string, string, string]>(
          `SELECT op FROM sync_changelog WHERE workspace_id = ? AND entity_type = ? AND entity_id = ?`,
        )
        .get(workspaceId, object.typeId, object.id);
      expect(delRow?.op).toBe("del");
      const leftoverChecksums = ctx.sqlite
        .query<{ count: number }, [string, string, string]>(
          `SELECT COUNT(*) AS count FROM sync_entity_checksums WHERE workspace_id = ? AND (entity_id = ? OR scope_root_id = ?)`,
        )
        .get(workspaceId, object.id, object.id)?.count ?? 0;
      expect(leftoverChecksums).toBe(0);

      expect(await store.softDeleteObjectType(workspaceId, "custom:v3_asset")).toBe(true);
      expect(readSchemaVer()).toBe(3);
      expect(
        ctx.sqlite
          .query<{ op: string }, [string]>(
            `SELECT op FROM sync_changelog WHERE workspace_id = ? AND entity_type = 'object_type' AND entity_id = 'custom:v3_asset'`,
          )
          .get(workspaceId)?.op,
      ).toBe("del");
    });
  });

});

describe("V3.2 open-object store mutations", () => {
  test("object cursors reject malformed payloads and includeSystem reveals hidden rows", async () => {
    await withTestDb(async (ctx) => {
      const store = createObjectStore({ sqlite: ctx.sqlite, db: ctx.db, tx: ctx.kernel.tx });
      await store.createObjectType(ctx.workspace.id, {
        typeId: "custom:cursor_asset", name: "Cursor asset", pluralName: "Cursor assets",
      });
      const visible = await store.createObject(ctx.workspace.id, {
        typeId: "custom:cursor_asset", spaceId: asSpaceId("spc_research"), title: "Visible",
      });
      await store.createObject(ctx.workspace.id, {
        typeId: "custom:cursor_asset", spaceId: asSpaceId("spc_research"), title: "Hidden",
        visibility: "system_hidden",
      });
      const malformedCursor = Buffer.from(
        JSON.stringify({ updatedAt: 1, id: visible.id }),
        "utf8",
      ).toString("base64url");
      const error = await store
        .listObjects(ctx.workspace.id, { typeId: "custom:cursor_asset", cursor: malformedCursor })
        .catch((err: unknown) => err);
      expect(error).toBeInstanceOf(InkadeError);
      expect((error as InkadeError).code).toBe("VALIDATION_ERROR");

      const withSystem = await store.listObjects(ctx.workspace.id, {
        typeId: "custom:cursor_asset",
        includeSystem: true,
      });
      expect(withSystem.objects.some((object) => object.visibility === "system_hidden")).toBe(true);
      const withoutSystem = await store.listObjects(ctx.workspace.id, { typeId: "custom:cursor_asset" });
      expect(withoutSystem.objects.every((object) => object.visibility === "user")).toBe(true);
    });
  });

  test("object updates preserve unspecified fields and reindex only searchable live rows", async () => {
    await withTestDb(async (ctx) => {
      const store = createObjectStore({ sqlite: ctx.sqlite, db: ctx.db, tx: ctx.kernel.tx });
      await store.createObjectType(ctx.workspace.id, {
        typeId: "custom:indexed_asset", name: "Indexed asset", pluralName: "Indexed assets",
        capabilities: ["search", "customProperties"],
      });
      const object = await store.createObject(ctx.workspace.id, {
        typeId: "custom:indexed_asset",
        spaceId: asSpaceId("spc_research"),
        title: "Indexed",
        summary: "keep me",
        icon: "star",
        data: { depth: 2 },
      });
      const attestationTs = "2026-06-01T00:00:00.000Z";
      const attestedAt = (): string | null =>
        ctx.sqlite
          .query<{ owner_attested_at: string | null }, [string]>(
            "SELECT owner_attested_at FROM objects WHERE id = ?",
          )
          .get(object.id)?.owner_attested_at ?? null;
      ctx.sqlite
        .query(
          "UPDATE objects SET owner_attested_at = ?, owner_attested_by = ?, owner_attested_hash = ? WHERE id = ?",
        )
        .run(attestationTs, "usr_owner", "hash_owner", object.id);
      await store.updateObject(ctx.workspace.id, object.id, { summary: "keep me" });
      expect(attestedAt()).toBe(attestationTs);
      const summaryOnly = await store.updateObject(ctx.workspace.id, object.id, { summary: "renamed summary" });
      expect(summaryOnly.data).toEqual({ depth: 2 });
      expect(summaryOnly.icon).toBe("star");
      expect(attestedAt()).toBeNull();
      const iconOnly = await store.updateObject(ctx.workspace.id, object.id, { icon: "bolt" });
      expect(iconOnly.summary).toBe("renamed summary");
      expect(iconOnly.icon).toBe("bolt");
      const indexed = (): number =>
        Number(
          ctx.sqlite
            .query<{ count: number }, [string]>(
              "SELECT COUNT(*) AS count FROM search_fts WHERE entity_key = ?",
            )
            .get(`obj:${object.id}`)?.count ?? 0,
        );
      expect(indexed()).toBe(1);

      const hidden = await store.createObject(ctx.workspace.id, {
        typeId: "custom:indexed_asset",
        spaceId: asSpaceId("spc_research"),
        title: "Hidden indexed",
        visibility: "system_hidden",
      });
      expect(
        ctx.sqlite
          .query<{ count: number }, [string]>(
            "SELECT COUNT(*) AS count FROM search_fts WHERE entity_key = ?",
          )
          .get(`obj:${hidden.id}`)?.count ?? 0,
      ).toBe(0);

      await store.createObjectType(ctx.workspace.id, {
        typeId: "custom:plain_asset", name: "Plain asset", pluralName: "Plain assets",
        capabilities: ["tags"],
      });
      const plain = await store.createObject(ctx.workspace.id, {
        typeId: "custom:plain_asset",
        spaceId: asSpaceId("spc_research"),
        title: "Plain",
      });
      expect(
        ctx.sqlite
          .query<{ count: number }, [string]>(
            "SELECT COUNT(*) AS count FROM search_fts WHERE entity_key = ?",
          )
          .get(`obj:${plain.id}`)?.count ?? 0,
      ).toBe(0);
    });
  });

  test("object type updates validate versions, patch partial fields, and refuse deleted types", async () => {
    await withTestDb(async (ctx) => {
      const store = createObjectStore({ sqlite: ctx.sqlite, db: ctx.db, tx: ctx.kernel.tx });
      await store.createObjectType(ctx.workspace.id, {
        typeId: "custom:typed_asset", name: "Typed asset", pluralName: "Typed assets",
      });
      const conflict = await store
        .updateObjectType(ctx.workspace.id, "custom:typed_asset", { name: "Stale", expectedVersion: 99 })
        .catch((err: unknown) => err);
      expect(conflict).toBeInstanceOf(InkadeError);
      expect((conflict as InkadeError).code).toBe("VERSION_CONFLICT");

      const described = await store.updateObjectType(ctx.workspace.id, "custom:typed_asset", {
        description: "Described",
      });
      expect(described.description).toBe("Described");
      expect(described.name).toBe("Typed asset");
      const toggled = await store.updateObjectType(ctx.workspace.id, "custom:typed_asset", {
        allowAgentWrite: true,
      });
      expect(toggled.allowAgentWrite).toBe(true);

      expect(await store.softDeleteObjectType(ctx.workspace.id, "custom:typed_asset")).toBe(true);
      const deletedUpdate = await store
        .updateObjectType(ctx.workspace.id, "custom:typed_asset", { name: "Nope" })
        .catch((err: unknown) => err);
      expect(deletedUpdate).toBeInstanceOf(InkadeError);
      expect((deletedUpdate as InkadeError).code).toBe("NOT_FOUND");
    });
  });

  test("P0-2/P2-6: rejects cross-workspace spaceId, blocks built-in trash/hardDelete, clears chunk_embeddings, incoming links, and null-space indexes", async () => {
    await withTestDb(async (ctx) => {
      const store = createObjectStore({ sqlite: ctx.sqlite, db: ctx.db, tx: ctx.kernel.tx });
      const foreignSpace = await ctx.kernel.workspaceAuth.createWorkspace({
        slug: "foreign-store-ws",
        name: "Foreign Store WS",
        ownerUserId: ctx.workspace.ownerUserId,
      });
      const foreignSpc = await ctx.kernel.workspaceAuth.createSpace(foreignSpace.id, {
        name: "Foreign Space",
      });
      await store.createObjectType(ctx.workspace.id, {
        typeId: "custom:indexed_p26",
        name: "Indexed P26",
        pluralName: "Indexed P26s",
        capabilities: ["search", "customProperties", "links"],
      });
      await store.upsertPropertySchema(ctx.workspace.id, {
        entityType: "custom:indexed_p26",
        scopeType: "workspace",
        fields: [
          {
            key: "tag_label",
            label: "Tag Label",
            type: "text",
            options: [],
            showInTable: true,
            showInCard: true,
            requiredByAgent: false,
          },
        ],
      });
      const src = await store.createObject(ctx.workspace.id, {
        typeId: "custom:indexed_p26",
        spaceId: asSpaceId("spc_research"),
        title: "Source Object",
        data: { tag_label: "findme" },
      });
      const dst = await store.createObject(ctx.workspace.id, {
        typeId: "custom:indexed_p26",
        spaceId: asSpaceId("spc_research"),
        title: "Incoming Target",
        data: { tag_label: "target" },
      });
      await store.createLink(ctx.workspace.id, {
        srcType: "custom:indexed_p26",
        srcId: src.id,
        srcSpaceId: asSpaceId("spc_research"),
        dstType: "custom:indexed_p26",
        dstId: dst.id,
        dstSpaceId: asSpaceId("spc_research"),
        relationKind: "relates_to",
      });

      // Cross-workspace spaceId rejected in updateObject.
      const crossWsErr = await store
        .updateObject(ctx.workspace.id, src.id, { spaceId: foreignSpc.id })
        .catch((err: unknown) => err);
      expect(crossWsErr).toBeInstanceOf(InkadeError);
      expect((crossWsErr as InkadeError).code).toBe("NOT_FOUND");

      // Setting spaceId: null must purge search_index, search_fts, and entity_property_index.
      const movedNull = await store.updateObject(ctx.workspace.id, src.id, { spaceId: null });
      expect(movedNull.spaceId).toBeNull();
      expect(
        ctx.sqlite
          .query<{ count: number }, [string]>("SELECT COUNT(*) AS count FROM search_fts WHERE entity_id = ?")
          .get(src.id)?.count,
      ).toBe(0);
      expect(
        ctx.sqlite
          .query<{ count: number }, [string]>("SELECT COUNT(*) AS count FROM search_index WHERE entity_id = ?")
          .get(src.id)?.count,
      ).toBe(0);
      expect(
        ctx.sqlite
          .query<{ count: number }, [string]>("SELECT COUNT(*) AS count FROM entity_property_index WHERE entity_id = ?")
          .get(src.id)?.count,
      ).toBe(0);

      // chunk_embeddings and incoming entity_links are removed when dst is hard-deleted.
      const now = new Date().toISOString();
      ctx.sqlite
        .query(
          `INSERT INTO entity_chunks (id, workspace_id, space_id, scope_root_type, scope_root_id,
            entity_type, entity_id, chunk_index, heading_path, token_count, snippet, content_text,
            content_hash, trust_tier, trashed_at, updated_at)
           VALUES ('ech_p26_dst', ?, ?, 'custom:indexed_p26', ?, 'custom:indexed_p26', ?, 0, NULL, 2, 'dst', 'dst', 'h_p26', 'owner_authored', NULL, ?)`,
        )
        .run(ctx.workspace.id, "spc_research", dst.id, dst.id, now);
      ctx.sqlite
        .query(
          "INSERT INTO chunk_embeddings (chunk_id, workspace_id, model_key, dimensions, vector_blob, updated_at) VALUES ('ech_p26_dst', ?, 'test-model', 2, ?, ?)",
        )
        .run(ctx.workspace.id, new Uint8Array([1, 2]), now);

      expect(await store.hardDeleteObject(ctx.workspace.id, dst.id)).toBe(true);
      expect(
        ctx.sqlite
          .query<{ count: number }, [string]>("SELECT COUNT(*) AS count FROM chunk_embeddings WHERE chunk_id = ?")
          .get("ech_p26_dst")?.count,
      ).toBe(0);
      expect(
        ctx.sqlite
          .query<{ count: number }, [string]>("SELECT COUNT(*) AS count FROM entity_links WHERE dst_id = ?")
          .get(dst.id)?.count,
      ).toBe(0);

      // Built-in document cannot be trashed or hard-deleted through generic object ops.
      const builtInDoc = await seedTestDocument(ctx);
      const trashBuiltIn = await store.trashObject(ctx.workspace.id, builtInDoc.id).catch((err: unknown) => err);
      expect(trashBuiltIn).toBeInstanceOf(InkadeError);
      expect((trashBuiltIn as InkadeError).code).toBe("NOT_FOUND");
      expect(await store.hardDeleteObject(ctx.workspace.id, builtInDoc.id)).toBe(false);

      // Soft-deleted custom type must reject object creation with NOT_FOUND.
      await store.createObjectType(ctx.workspace.id, {
        typeId: "custom:deleted_p27",
        name: "Deleted P27",
        pluralName: "Deleted P27s",
      });
      await store.softDeleteObjectType(ctx.workspace.id, "custom:deleted_p27");
      const deletedTypeErr = await store
        .createObject(ctx.workspace.id, {
          typeId: "custom:deleted_p27",
          spaceId: asSpaceId("spc_research"),
          title: "Should fail",
        })
        .catch((err: unknown) => err);
      expect(deletedTypeErr instanceof InkadeError ? deletedTypeErr.code : null).toBe("NOT_FOUND");

      // includeSystem without explicit typeId reveals built-in rows stored in `objects`.
      const systemListed = await store.listObjects(ctx.workspace.id, { includeSystem: true });
      expect(systemListed.objects.some((item) => String(item.id) === builtInDoc.id)).toBe(true);
    });
  });

  test("coverBlobId on createObject and updateObject claims draft blob lease so hardDelete frees orphan GC", async () => {
    await withTestDb(async (ctx) => {
      const store = createObjectStore({ sqlite: ctx.sqlite, db: ctx.db, tx: ctx.kernel.tx });
      await store.createObjectType(ctx.workspace.id, {
        typeId: "custom:cover_claim",
        name: "Cover Claim",
        pluralName: "Cover Claims",
      });
      const coverA = asAttachmentId("att_cover_claim_a");
      const coverB = asAttachmentId("att_cover_claim_b");
      const futureLease = "2099-01-01T00:00:00.000Z";
      await ctx.kernel.blob.createAttachment(ctx.workspace.id, {
        id: coverA,
        mimeType: "image/png",
        byteSize: 64,
        sha256: "b".repeat(64),
        storageKey: `blobs/${coverA}.png`,
        filename: "a.png",
        draftLeaseExpiresAt: futureLease,
      });
      await ctx.kernel.blob.createAttachment(ctx.workspace.id, {
        id: coverB,
        mimeType: "image/png",
        byteSize: 64,
        sha256: "c".repeat(64),
        storageKey: `blobs/${coverB}.png`,
        filename: "b.png",
        draftLeaseExpiresAt: futureLease,
      });

      const readLifecycle = (id: string) =>
        ctx.sqlite.query<{ lifecycle: string }, [string]>("SELECT lifecycle FROM blobs WHERE id = ?").get(id)?.lifecycle;

      const created = await store.createObject(ctx.workspace.id, {
        typeId: "custom:cover_claim",
        spaceId: asSpaceId("spc_research"),
        title: "Cover host",
        coverBlobId: coverA,
      });
      const claimedA = await ctx.kernel.blob.getAttachmentById(ctx.workspace.id, coverA);
      expect(readLifecycle(coverA)).toBe("live");
      expect(claimedA?.draftLeaseExpiresAt).toBeNull();

      // Protected while live and while trashed; replacing cover frees coverA for immediate GC.
      expect(await ctx.kernel.blob.findOrphanCandidates(ctx.workspace.id, "2026-12-14T00:00:00.000Z")).toEqual([]);
      await store.updateObject(ctx.workspace.id, created.id, { coverBlobId: coverB });
      const claimedB = await ctx.kernel.blob.getAttachmentById(ctx.workspace.id, coverB);
      expect(readLifecycle(coverB)).toBe("live");
      expect(claimedB?.draftLeaseExpiresAt).toBeNull();
      const orphansAfterSwap = await ctx.kernel.blob.findOrphanCandidates(
        ctx.workspace.id,
        "2026-12-14T00:00:00.000Z",
      );
      expect(orphansAfterSwap.map((item) => item.id)).toEqual([coverA]);

      await store.trashObject(ctx.workspace.id, created.id);
      const orphansWhileTrashed = await ctx.kernel.blob.findOrphanCandidates(
        ctx.workspace.id,
        "2026-12-14T00:00:00.000Z",
      );
      expect(orphansWhileTrashed.map((item) => item.id)).toEqual([coverA]);

      await store.hardDeleteObject(ctx.workspace.id, created.id);
      const reclaimed = await ctx.kernel.blob.reclaimOrphanCandidates(
        ctx.workspace.id,
        "2026-12-14T00:00:00.000Z",
        [coverA, coverB],
      );
      expect(reclaimed.reclaimed.map((item) => item.id).sort()).toEqual([coverA, coverB].sort());
    });
  });

  test("[W3D P2-2] reindexAllProperties rebuilds entity_property_index for live and trashed custom:* objects", async () => {
    await withTestDb(async (ctx) => {
      const store = createObjectStore({ sqlite: ctx.sqlite, db: ctx.db, tx: ctx.kernel.tx });
      const spaceId = asSpaceId("spc_research");
      await store.createObjectType(ctx.workspace.id, {
        typeId: "custom:asset",
        name: "Asset",
        pluralName: "Assets",
      });
      await store.upsertPropertySchema(ctx.workspace.id, {
        entityType: "custom:asset",
        scopeType: "workspace",
        scopeId: null,
        fields: [
          {
            key: "score",
            label: "Score",
            type: "number",
            options: [],
            showInTable: true,
            showInCard: true,
            requiredByAgent: false,
          },
          {
            key: "vendor",
            label: "Vendor",
            type: "text",
            options: [],
            showInTable: true,
            showInCard: true,
            requiredByAgent: false,
          },
          {
            key: "approved",
            label: "Approved",
            type: "checkbox",
            options: [],
            showInTable: true,
            showInCard: true,
            requiredByAgent: false,
          },
          {
            key: "due_on",
            label: "Due On",
            type: "date",
            options: [],
            showInTable: true,
            showInCard: true,
            requiredByAgent: false,
          },
        ],
      });

      const liveObj = await store.createObject(ctx.workspace.id, {
        typeId: "custom:asset",
        spaceId,
        title: "Live Asset",
        data: { score: 42.5, vendor: "Acme", approved: true, due_on: "2026-12-20" },
      });
      const trashedObj = await store.createObject(ctx.workspace.id, {
        typeId: "custom:asset",
        spaceId,
        title: "Trashed Asset",
        data: { score: 10.0, vendor: "Beta", approved: false, due_on: "2026-12-21" },
      });
      await store.trashObject(ctx.workspace.id, trashedObj.id);
      const deletedObj = await store.createObject(ctx.workspace.id, {
        typeId: "custom:asset",
        spaceId,
        title: "Hard Deleted Asset",
        data: { score: 99.0, vendor: "Gamma", approved: true, due_on: "2026-12-22" },
      });
      await store.hardDeleteObject(ctx.workspace.id, deletedObj.id);

      ctx.sqlite.run("DELETE FROM entity_property_index");
      expect(
        await store.queryPropertyIndex(ctx.workspace.id, {
          entityType: "custom:asset",
          fieldKey: "score",
        }),
      ).toEqual([]);

      const reindexedCount = await store.reindexAllProperties(ctx.workspace.id);
      expect(reindexedCount).toBeGreaterThanOrEqual(8);

      const liveScoreRows = await store.queryPropertyIndex(ctx.workspace.id, {
        entityType: "custom:asset",
        fieldKey: "score",
      });
      expect(liveScoreRows.map((r) => [r.entityId, r.valueNumInt])).toEqual([
        [liveObj.id, 425000],
      ]);

      const withTrashedScoreRows = await store.queryPropertyIndex(ctx.workspace.id, {
        entityType: "custom:asset",
        fieldKey: "score",
        scope: { includeTrashed: true },
      });
      expect(withTrashedScoreRows.map((r) => [r.entityId, r.valueNumInt]).sort()).toEqual(
        [
          [liveObj.id, 425000],
          [trashedObj.id, 100000],
        ].sort(),
      );

      const vendorRows = await store.queryPropertyIndex(ctx.workspace.id, {
        entityType: "custom:asset",
        fieldKey: "vendor",
        valueText: "Acme",
      });
      expect(vendorRows.map((r) => r.entityId)).toEqual([liveObj.id]);
    });
  });

  test("object visibility transitions record sync_changelog tombstones and listEntityTags filters by entity, tag, deleted, and trustTier", async () => {
    await withTestDb(async (ctx) => {
      const store = createObjectStore({ sqlite: ctx.sqlite, db: ctx.db, tx: ctx.kernel.tx });
      const spaceId = asSpaceId("spc_research");
      await store.createObjectType(ctx.workspace.id, {
        typeId: "custom:vis_tag_probe",
        name: "Vis tag",
        pluralName: "Vis tags",
      });

      const objUser = await store.createObject(ctx.workspace.id, {
        typeId: "custom:vis_tag_probe",
        spaceId,
        title: "Visible Object",
        visibility: "user",
      });
      ctx.sqlite.run("DELETE FROM sync_changelog WHERE entity_id = ?", [objUser.id]);
      await store.trashObject(ctx.workspace.id, objUser.id);
      expect(
        ctx.sqlite
          .query<{ op: string }, [string]>("SELECT op FROM sync_changelog WHERE entity_id = ?")
          .all(objUser.id)
          .map((r) => r.op),
      ).toEqual(["put"]);

      await store.restoreObject(ctx.workspace.id, objUser.id);
      ctx.sqlite.run("DELETE FROM sync_changelog WHERE entity_id = ?", [objUser.id]);
      await store.updateObject(ctx.workspace.id, objUser.id, { visibility: "system_hidden" });
      expect(
        ctx.sqlite
          .query<{ op: string }, [string]>("SELECT op FROM sync_changelog WHERE entity_id = ?")
          .all(objUser.id)
          .map((r) => r.op),
      ).toEqual(["del"]);

      // Trashing a system_hidden object does not emit a put changelog entry.
      ctx.sqlite.run("DELETE FROM sync_changelog WHERE entity_id = ?", [objUser.id]);
      await store.trashObject(ctx.workspace.id, objUser.id, { scope: { includeSystem: true } });
      expect(
        ctx.sqlite
          .query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM sync_changelog WHERE entity_id = ?")
          .get(objUser.id)?.n,
      ).toBe(0);

      const taggedObj = await store.createObject(ctx.workspace.id, {
        typeId: "custom:vis_tag_probe",
        spaceId,
        title: "Tagged Object",
        trustTier: "owner_authored",
      });
      await store.attachTag(ctx.workspace.id, spaceId, { entityType: "custom:vis_tag_probe", entityId: taggedObj.id }, "#alpha");
      await store.attachTag(ctx.workspace.id, spaceId, { entityType: "custom:vis_tag_probe", entityId: taggedObj.id }, "beta");
      await store.detachTag(ctx.workspace.id, { entityType: "custom:vis_tag_probe", entityId: taggedObj.id }, "beta");

      const activeFiltered = await store.listEntityTags(ctx.workspace.id, {
        entityType: "custom:vis_tag_probe",
        entityId: taggedObj.id,
        spaceId,
        tagKey: "#alpha",
      });
      expect(activeFiltered.map((t) => t.tagKey)).toEqual(["alpha"]);

      const withDeleted = await store.listEntityTags(ctx.workspace.id, {
        entityType: "custom:vis_tag_probe",
        entityId: taggedObj.id,
        includeDeleted: true,
      });
      expect(withDeleted.map((t) => t.tagKey).sort()).toEqual(["alpha", "beta"]);

      expect(
        await store.listEntityTags(ctx.workspace.id, {
          allowedTrustTiers: [],
        }),
      ).toEqual([]);
      const trustFiltered = await store.listEntityTags(ctx.workspace.id, {
        entityType: "custom:vis_tag_probe",
        entityId: taggedObj.id,
        spaceId,
        tagKey: "#alpha",
        allowedTrustTiers: ["owner_authored"],
      });
      expect(trustFiltered.map((t) => t.tagKey)).toEqual(["alpha"]);

      // listObjects tags filter matches mixed-case stored tag_key case-insensitively and strips leading #
      ctx.sqlite
        .query("UPDATE entity_tags SET tag_key = 'Design/UI' WHERE workspace_id = ? AND entity_id = ? AND deleted_at IS NULL")
        .run(ctx.workspace.id, taggedObj.id);
      const listedLower = await store.listObjects(ctx.workspace.id, {
        typeId: "custom:vis_tag_probe",
        tags: ["#design/ui"],
      });
      const listedUpper = await store.listObjects(ctx.workspace.id, {
        typeId: "custom:vis_tag_probe",
        tags: ["DESIGN/UI"],
      });
      expect(listedLower.objects.map((o) => o.id)).toEqual([taggedObj.id]);
      expect(listedUpper.objects.map((o) => o.id)).toEqual([taggedObj.id]);
    });
  });

  test("reindexAllProperties preloads schemas and spaces once across many custom:* objects (zero N+1)", async () => {
    await withTestDb(async (ctx) => {
      const store = createObjectStore({ sqlite: ctx.sqlite, db: ctx.db, tx: ctx.kernel.tx });
      const spaceId = asSpaceId("spc_research");
      await store.createObjectType(ctx.workspace.id, {
        typeId: "custom:bulk_asset",
        name: "Bulk Asset",
        pluralName: "Bulk Assets",
        capabilities: ["customProperties"],
      });
      await store.upsertPropertySchema(ctx.workspace.id, {
        entityType: "custom:bulk_asset",
        scopeType: "workspace",
        scopeId: null,
        fields: [
          {
            key: "rank",
            label: "Rank",
            type: "number",
            options: [],
            showInTable: true,
            showInCard: true,
            requiredByAgent: false,
          },
          {
            key: "label",
            label: "Label",
            type: "text",
            options: [],
            showInTable: true,
            showInCard: true,
            requiredByAgent: false,
          },
        ],
      });
      await store.upsertPropertySchema(ctx.workspace.id, {
        entityType: "custom:bulk_asset",
        scopeType: "space",
        scopeId: spaceId,
        fields: [
          {
            key: "space_note",
            label: "Space Note",
            type: "text",
            options: [],
            showInTable: true,
            showInCard: true,
            requiredByAgent: false,
          },
        ],
      });

      const objectCount = 25;
      const createdIds: string[] = [];
      for (let i = 0; i < objectCount; i += 1) {
        const obj = await store.createObject(ctx.workspace.id, {
          typeId: "custom:bulk_asset",
          spaceId,
          title: `Asset ${i}`,
          data: { rank: i + 1, label: `L-${i}`, space_note: `SN-${i}` },
        });
        createdIds.push(obj.id);
      }

      ctx.sqlite.run("DELETE FROM entity_property_index");

      let schemaSelectCalls = 0;
      let spaceSelectCalls = 0;
      const schemaTableName = "entity_property_schemas";
      const spacesTableName = "spaces";
      const origSelect = ctx.db.select.bind(ctx.db);
      const countingDb = new Proxy(ctx.db, {
        get(target, prop, receiver) {
          if (prop === "select") {
            return (...args: Parameters<typeof target.select>) => {
              const builder = origSelect(...args);
              const origFrom = builder.from.bind(builder);
              return new Proxy(builder, {
                get(bTarget, bProp, bReceiver) {
                  if (bProp === "from") {
                    return (table: unknown) => {
                      const rawName =
                        typeof table === "object" && table !== null
                          ? (table as Record<symbol, unknown>)[Symbol.for("drizzle:Name")]
                          : undefined;
                      const tableName = typeof rawName === "string" ? rawName : "";
                      if (tableName === schemaTableName) schemaSelectCalls += 1;
                      if (tableName === spacesTableName) spaceSelectCalls += 1;
                      return origFrom(table as Parameters<typeof origFrom>[0]);
                    };
                  }
                  const bVal = Reflect.get(bTarget, bProp, bReceiver) as unknown;
                  return typeof bVal === "function" ? (bVal as () => unknown).bind(bTarget) : bVal;
                },
              });
            };
          }
          const val = Reflect.get(target, prop, receiver) as unknown;
          return typeof val === "function" ? (val as () => unknown).bind(target) : val;
        },
      });
      const countingStore = createObjectStore({ sqlite: ctx.sqlite, db: countingDb, tx: ctx.kernel.tx });

      const reindexed = await countingStore.reindexAllProperties(ctx.workspace.id);
      expect(reindexed).toBe(objectCount * 3);
      expect(schemaSelectCalls).toBe(1);
      expect(spaceSelectCalls).toBe(1);

      const rankRows = await store.queryPropertyIndex(ctx.workspace.id, {
        entityType: "custom:bulk_asset",
        fieldKey: "rank",
      });
      expect(rankRows.map((r) => r.entityId).sort()).toEqual([...createdIds].sort());
      const spaceNoteRows = await store.queryPropertyIndex(ctx.workspace.id, {
        entityType: "custom:bulk_asset",
        fieldKey: "space_note",
      });
      expect(spaceNoteRows).toHaveLength(objectCount);
    });
  });
});
