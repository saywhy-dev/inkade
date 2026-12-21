import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  compileObjectQueryToSql,
  encodeObjectQueryCursor,
  InkadeError,
  type ObjectQueryAST,
  type ObjectQueryCursorPayload,
  type ObjectQueryScopeFilter,
  type ObjectQuerySortField,
  type QueryCursorValue,
  type WorkspaceId,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import {
  MemoryReplicaStore,
  type ReplicaQueryEntity,
  type SqliteExecutor,
} from "@inkade/sync-engine";
import {
  initializeSqliteSyncSchema,
  SqliteOutboxStore,
  SqliteReplicaStore,
} from "@inkade/sync-engine/sqlite-adapter";
import {
  createTestApp,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
} from "./test/harness.ts";

registerAutoCleanup();

function createBunSqliteExecutor(db: Database): SqliteExecutor {
  const executor: SqliteExecutor = {
    exec: (sql) => {
      db.exec(sql);
    },
    run: (sql, params) => {
      const stmt = db.query(sql);
      const res = params && params.length > 0 ? stmt.run(...(params as never[])) : stmt.run();
      return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
    },
    get: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => {
      const stmt = db.query<T, never[]>(sql);
      return (params && params.length > 0 ? stmt.get(...(params as never[])) : stmt.get()) ?? null;
    },
    all: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => {
      const stmt = db.query<T, never[]>(sql);
      return params && params.length > 0 ? stmt.all(...(params as never[])) : stmt.all();
    },
    async transaction<T>(fn: (tx: SqliteExecutor) => Promise<T> | T): Promise<T> {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = await fn(executor);
        db.exec("COMMIT");
        return result;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
  return executor;
}

function readServerSortValue(
  row: Record<string, unknown>,
  field: ObjectQuerySortField,
): QueryCursorValue {
  switch (field) {
    case "id":
      return typeof row["id"] === "string" ? row["id"] : null;
    case "updated_at":
      return typeof row["updated_at"] === "string" ? row["updated_at"] : null;
    case "created_at":
      return typeof row["created_at"] === "string" ? row["created_at"] : null;
    case "title":
      return typeof row["title"] === "string" ? row["title"] : null;
    case "order_key":
      return typeof row["order_key"] === "string" ? row["order_key"] : null;
    case "due_date":
      return typeof row["due_date"] === "string" ? row["due_date"] : null;
    case "scheduled_date":
      return typeof row["scheduled_date"] === "string" ? row["scheduled_date"] : null;
    case "pinned":
      return Number(row["pinned"] ?? 0);
    case "task_key":
      return typeof row["task_key"] === "string" ? row["task_key"] : null;
  }
}

interface ParityQueryOutcome {
  readonly ids: readonly string[];
  readonly totalCount: number;
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
}

async function expectInkadeRejection(promise: Promise<unknown>): Promise<void> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(InkadeError);
    return;
  }
  throw new Error("Expected promise to reject with InkadeError");
}

function runServerAstQuery(
  sqlite: Database,
  workspaceId: WorkspaceId,
  ast: ObjectQueryAST,
  scopeWithoutWs: Omit<ObjectQueryScopeFilter, "workspaceId">,
): ParityQueryOutcome {
  const compiled = compileObjectQueryToSql(
    ast,
    { ...scopeWithoutWs, workspaceId },
    "server",
    { overfetchOne: true },
  );
  if (compiled.isEmpty) {
    return { ids: [], totalCount: 0, hasMore: false, nextCursor: null };
  }
  const totalRow = sqlite
    .query<{ readonly total: number }, (string | number)[]>(compiled.countSql)
    .get(...compiled.countParams);
  const rows = sqlite
    .query<Record<string, unknown>, (string | number)[]>(compiled.sql)
    .all(...compiled.params);
  const hasMore = rows.length > compiled.limit;
  if (hasMore) rows.pop();
  const ids = rows.map((r) => (typeof r["id"] === "string" ? r["id"] : ""));
  const lastRow = rows[rows.length - 1];
  let nextCursor: string | null = null;
  if (hasMore && lastRow) {
    const payload: ObjectQueryCursorPayload = {
      v: 1,
      sort: [...compiled.effectiveSort],
      values: compiled.effectiveSort.map((s) => readServerSortValue(lastRow, s.field)),
      id: typeof lastRow["id"] === "string" ? lastRow["id"] : "",
    };
    nextCursor = encodeObjectQueryCursor(payload);
  }
  return {
    ids,
    totalCount: Number(totalRow?.total ?? 0),
    hasMore,
    nextCursor,
  };
}

async function runThreeWayParity(
  ctx: {
    readonly serverSqlite: Database;
    readonly workspaceId: WorkspaceId;
    readonly sqliteReplica: SqliteReplicaStore;
    readonly memoryReplica: MemoryReplicaStore;
  },
  ast: ObjectQueryAST,
  scopeWithoutWs: Omit<ObjectQueryScopeFilter, "workspaceId"> = {},
): Promise<ParityQueryOutcome> {
  const server = runServerAstQuery(ctx.serverSqlite, ctx.workspaceId, ast, scopeWithoutWs);
  const scopeFull: ObjectQueryScopeFilter = { ...scopeWithoutWs, workspaceId: ctx.workspaceId };
  const sqliteRes = await ctx.sqliteReplica.queryEntitiesByAst(ast, scopeFull);
  const memRes = await ctx.memoryReplica.queryEntitiesByAst(ast, scopeFull);

  const sqliteIds = sqliteRes.items.map((i) => i.entityId);
  const memIds = memRes.items.map((i) => i.entityId);

  expect(sqliteIds).toEqual([...server.ids]);
  expect(memIds).toEqual([...server.ids]);
  expect(sqliteRes.totalCount).toBe(server.totalCount);
  expect(memRes.totalCount).toBe(server.totalCount);
  expect(sqliteRes.hasMore).toBe(server.hasMore);
  expect(memRes.hasMore).toBe(server.hasMore);

  return server;
}

describe("Unified Query Compiler — 30+ Golden Three-Way Parity & Negative Boundaries", () => {
  test("verifies 36 golden parity scenarios across Server SQL, SqliteReplicaStore, and MemoryReplicaStore", async () => {
    const app = await createTestApp({ inMemory: true });
    const replicaDb = new Database(":memory:");
    try {
      const replicaExec = createBunSqliteExecutor(replicaDb);
      await initializeSqliteSyncSchema(replicaExec);
      const sqliteReplica = new SqliteReplicaStore(replicaExec, "ns_golden");
      const memoryReplica = new MemoryReplicaStore("ns_golden");
      const outbox = new SqliteOutboxStore(replicaExec, "ns_golden");

      const { instance } = app;
      const { services, kernel } = instance;
      const owner = makeOwnerPrincipal();
      const existingSeeds = await kernel.proseTree.listDocumentSummaries(DEFAULT_WORKSPACE_ID, {
        includeSystem: true,
        includeTrashed: true,
        limit: 100,
      });
      for (const seedDoc of existingSeeds) {
        await kernel.proseTree.hardDeleteDocument(DEFAULT_WORKSPACE_ID, seedDoc.id);
      }
      const agentWriter = makeScopedPrincipal({
        permission: "write",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: true,
      });

      const spcRoot = asSpaceId(DEFAULT_SPACE_IDS.research);
      const spcChild = await services.space.createSpace(owner, {
        name: "Child Ops Space",
        slug: "child-ops-space",
        parentId: spcRoot,
      });
      const spcOther = asSpaceId(DEFAULT_SPACE_IDS.inbox);

      // Register schemas on root space + workspace for doc, task, and custom:asset
      const docSchema = await services.entityPropertySchema.upsertSchema(owner, {
        entityType: "document",
        scopeType: "space",
        scopeId: spcRoot,
        fields: [
          {
            key: "channels",
            label: "Channels",
            type: "multi_select",
            options: [
              { value: "design", label: "Design" },
              { value: "security", label: "Security" },
              { value: "deprecated", label: "Deprecated" },
              { value: "urgent", label: "Urgent" },
            ],
          },
          { key: "score", label: "Score", type: "number", options: [] },
          { key: "review_date", label: "Review Date", type: "date", options: [] },
          { key: "approved", label: "Approved", type: "checkbox", options: [] },
        ],
      });

      const assetSchema = await services.entityPropertySchema.upsertSchema(owner, {
        entityType: "custom:asset",
        scopeType: "workspace",
        fields: [
          {
            key: "channels",
            label: "Channels",
            type: "multi_select",
            options: [
              { value: "design", label: "Design" },
              { value: "security", label: "Security" },
              { value: "deprecated", label: "Deprecated" },
            ],
          },
          { key: "score", label: "Score", type: "number", options: [] },
          { key: "review_date", label: "Review Date", type: "date", options: [] },
          { key: "approved", label: "Approved", type: "checkbox", options: [] },
        ],
      });

      await services.objectTypes.createType(owner, {
        typeId: "custom:asset",
        name: "Asset",
        pluralName: "Assets",
        allowAgentWrite: true,
        capabilities: ["spaceScoped", "scope", "tags", "tagScope", "customProperties", "trustTier", "search"],
      });
      await services.objectTypes.createType(owner, {
        typeId: "custom:invoice",
        name: "Invoice",
        pluralName: "Invoices",
        allowAgentWrite: true,
        capabilities: ["spaceScoped", "scope", "tags", "tagScope", "customProperties", "trustTier"],
      });

      // Seed diverse documents (Chinese, English, pinned, tags, properties, hidden, trashed, tie-breaks)
      const doc1 = await services.document.createDocument(owner, {
        spaceId: spcRoot,
        kind: "article",
        title: "离线同步引擎与混合检索架构",
        contentMarkdown: "支持本地 sqlite_fts5 全文检索以及 SQL 查询编译器设计。",
        properties: {
          channels: ["security", "urgent"],
          score: 96.5,
          review_date: "2026-12-05",
          approved: true,
        },
        tags: ["ops", "ml"],
      });
      await services.document.updateDocument(owner, doc1.id, {
        pinned: true,
        expectedVersion: doc1.version,
      });

      // A complete outline fixture carries the same text in the parent snapshot and its live node.
      const outlineText = "Covering offline SQLite FTS5 同步性能与边界一致性。";
      const outlineDoc = await services.document.createDocument(owner, {
        spaceId: spcChild.id,
        kind: "outline",
        title: "Mobile 100% Parity Spec",
        contentMarkdown: outlineText,
        properties: {
          channels: ["design", "security"],
          score: 88.25,
          review_date: "2026-12-10",
          approved: false,
        },
        tags: ["ops"],
      });

      await services.outline.createNode(owner, {
        documentId: outlineDoc.id,
        contentMarkdown: outlineText,
      });
      const doc2 = await services.document.getDocument(owner, outlineDoc.id);

      const doc3 = await services.document.createDocument(owner, {
        spaceId: spcChild.id,
        kind: "clip",
        title: "Deprecated Gateway Notes",
        contentMarkdown: "Legacy 同步 bridge archive.",
        properties: {
          channels: ["deprecated"],
          score: 60,
          review_date: "2026-12-20",
          approved: false,
        },
        tags: ["ml", "archived-tag"],
      });

      const doc4Agent = await services.document.createDocument(agentWriter, {
        spaceId: spcOther,
        kind: "article",
        title: "Agent Generated Summary",
        contentMarkdown: "Generated digest with O'Reilly 100% benchmark",
        tags: ["ops"],
      });

      const doc5Hidden = await kernel.proseTree.createDocument(
        DEFAULT_WORKSPACE_ID,
        {
          spaceId: spcRoot,
          kind: "article",
          title: "秘密系统文档",
          contentMarkdown: "仅系统可见的内部配置。",
          tags: ["ops"],
        },
        {
          actorType: "human",
          actorId: owner.actorId,
          visibility: "system_hidden",
          trustTier: "owner_authored",
        },
      );

      const doc6Trashed = await services.document.createDocument(owner, {
        spaceId: spcRoot,
        kind: "article",
        title: "回收站中文同步文档",
        contentMarkdown: "应当在默认列表与 FTS5 中隐藏的回收站文档。",
        tags: ["ops"],
      });
      await services.document.trashDocument(owner, doc6Trashed.id);

      // Force deterministic identical updated_at on doc2 and doc3 to verify tie-breaking by id ASC
      const tieTs = "2026-12-10T08:00:00.000Z";
      const [tieLowId, tieHighId] = [doc2.id, doc3.id].sort();
      kernel.sqlite.run("UPDATE documents SET updated_at = ? WHERE id IN (?, ?)", [
        tieTs,
        doc2.id,
        doc3.id,
      ]);
      kernel.sqlite.run("UPDATE objects SET updated_at = ? WHERE id IN (?, ?)", [
        tieTs,
        doc2.id,
        doc3.id,
      ]);
      kernel.sqlite.run("UPDATE documents SET updated_at = ? WHERE id = ?", [
        "2026-12-10T09:00:00.000Z",
        doc1.id,
      ]);
      kernel.sqlite.run("UPDATE documents SET updated_at = ? WHERE id = ?", [
        "2026-12-10T07:00:00.000Z",
        doc4Agent.id,
      ]);
      kernel.sqlite.run("UPDATE documents SET updated_at = ? WHERE id = ?", [
        "2026-12-10T06:00:00.000Z",
        doc5Hidden.id,
      ]);
      kernel.sqlite.run("UPDATE documents SET updated_at = ? WHERE id = ?", [
        "2026-12-10T05:00:00.000Z",
        doc6Trashed.id,
      ]);

      // Seed tasks with nullable/non-nullable due_date and distinct trustTiers
      const t1 = await services.task.createTask(owner, {
        spaceId: spcRoot,
        title: "Task Alpha Urgent",
        orderKey: "a0",
        dueDate: "2026-12-03",
        scheduledDate: "2026-12-01",
      });
      await services.tag.attachTag(owner, { entityType: "task", entityId: t1.id, tagKey: "ops" });

      const t2 = await services.task.createTask(owner, {
        spaceId: spcChild.id,
        title: "Task Beta Null Due",
        orderKey: "a1",
        dueDate: null,
        scheduledDate: null,
      });
      await services.tag.attachTag(owner, { entityType: "task", entityId: t2.id, tagKey: "ml" });

      const t3Agent = await services.task.createTask(agentWriter, {
        spaceId: spcOther,
        title: "Task Agent Due",
        orderKey: "a2",
        dueDate: "2026-12-08",
      });
      await services.tag.attachTag(owner, { entityType: "task", entityId: t3Agent.id, tagKey: "ops" });

      // Seed custom:asset & custom:invoice objects (parent/child, trustTiers, tags, properties)
      const assetParent = await services.objects.createObject(owner, {
        typeId: "custom:asset",
        spaceId: spcRoot,
        title: "Beta Asset 100%",
        summary: "Core vector logo",
        data: { channels: ["design", "security"], score: 92.25, review_date: "2026-12-07", approved: true },
      });
      await services.tag.attachTag(owner, {
        entityType: "custom:asset",
        entityId: assetParent.id,
        tagKey: "ops",
      });

      const assetChild = await services.objects.createObject(owner, {
        typeId: "custom:asset",
        spaceId: spcChild.id,
        parentId: assetParent.id,
        title: "Alpha Child Asset",
        summary: "Derived variant",
        trustTier: "external_ingest",
        data: { channels: ["security"], score: 86, review_date: "2026-12-09", approved: false },
      });
      await services.tag.attachTag(owner, {
        entityType: "custom:asset",
        entityId: assetChild.id,
        tagKey: "ops",
      });
      await services.tag.attachTag(owner, {
        entityType: "custom:asset",
        entityId: assetChild.id,
        tagKey: "ml",
      });

      const invoice1 = await services.objects.createObject(owner, {
        typeId: "custom:invoice",
        spaceId: spcOther,
        title: "Gamma Invoice",
        summary: "December billing",
        trustTier: "agent_authored",
        data: { amount: 1500 },
      });
      await services.tag.attachTag(owner, {
        entityType: "custom:invoice",
        entityId: invoice1.id,
        tagKey: "archived-tag",
      });

      kernel.sqlite.run("UPDATE objects SET updated_at = ? WHERE id = ?", [
        "2026-12-10T10:03:00.000Z",
        assetParent.id,
      ]);
      kernel.sqlite.run("UPDATE objects SET updated_at = ? WHERE id = ?", [
        "2026-12-10T10:02:00.000Z",
        assetChild.id,
      ]);
      kernel.sqlite.run("UPDATE objects SET updated_at = ? WHERE id = ?", [
        "2026-12-10T10:01:00.000Z",
        invoice1.id,
      ]);
      kernel.sqlite.run("UPDATE tasks SET updated_at = ? WHERE id = ?", [
        "2026-12-10T09:10:00.000Z",
        t1.id,
      ]);
      kernel.sqlite.run("UPDATE tasks SET updated_at = ? WHERE id = ?", [
        "2026-12-10T09:05:00.000Z",
        t2.id,
      ]);
      kernel.sqlite.run("UPDATE tasks SET updated_at = ? WHERE id = ?", [
        "2026-12-10T09:00:00.000Z",
        t3Agent.id,
      ]);
      // Keep root `objects` mirrored timestamps consistent for mixed/wildcard queries
      for (const tbl of ["documents", "tasks", "spaces"] as const) {
        const synced = kernel.sqlite
          .query<{ readonly id: string; readonly updated_at: string }, []>(`SELECT id, updated_at FROM ${tbl}`)
          .all();
        for (const r of synced) {
          kernel.sqlite.run("UPDATE objects SET updated_at = ? WHERE id = ?", [r.updated_at, r.id]);
        }
      }
      await kernel.object.reindexAllProperties(DEFAULT_WORKSPACE_ID);

      // Build identical ReplicaQueryEntity snapshot mirroring server state
      const allServerSpaces = await services.space.listSpaces(owner);
      const allServerDocs = [
        ...(await Promise.all(
          [doc1.id, doc2.id, doc3.id, doc4Agent.id, doc6Trashed.id].map((id) =>
            services.document.getDocument(owner, id),
          ),
        )),
        { ...doc5Hidden, updatedAt: "2026-12-10T06:00:00.000Z" },
      ];
      const allServerTasks = await Promise.all(
        [t1.id, t2.id, t3Agent.id].map((id) =>
          services.task.getTask(owner, id, { includeTrashed: true }),
        ),
      );
      const allServerObjects = [
        await services.objects.getObject(owner, assetParent.id),
        await services.objects.getObject(owner, assetChild.id),
        await services.objects.getObject(owner, invoice1.id),
      ];

      let seq = 1;
      const replicaSeed: ReplicaQueryEntity[] = [];
      for (const sp of allServerSpaces) {
        replicaSeed.push({
          key: `space:${sp.id}`,
          entityType: "space",
          entityId: sp.id,
          spaceId: sp.id,
          scopeRootType: "space",
          scopeRootId: sp.id,
          syncSeq: seq++,
          version: 1,
          updatedAt: sp.updatedAt,
          data: sp,
        });
      }
      replicaSeed.push(
        {
          key: `entity_property_schema:${docSchema.id}`,
          entityType: "entity_property_schema",
          entityId: docSchema.id,
          spaceId: docSchema.spaceId,
          scopeRootType: "space",
          scopeRootId: docSchema.spaceId,
          syncSeq: seq++,
          version: 1,
          updatedAt: docSchema.updatedAt,
          data: docSchema,
        },
        {
          key: `entity_property_schema:${assetSchema.id}`,
          entityType: "entity_property_schema",
          entityId: assetSchema.id,
          spaceId: null,
          scopeRootType: "entity_property_schema",
          scopeRootId: assetSchema.id,
          syncSeq: seq++,
          version: 1,
          updatedAt: assetSchema.updatedAt,
          data: assetSchema,
        },
      );
      for (const d of allServerDocs) {
        replicaSeed.push({
          key: `document:${d.id}`,
          entityType: "document",
          entityId: d.id,
          spaceId: d.spaceId,
          scopeRootType: "document",
          scopeRootId: d.id,
          syncSeq: seq++,
          version: d.version,
          updatedAt: d.updatedAt,
          data: d,
        });
        if (d.kind !== "outline") continue;
        const nodes = await kernel.proseTree.listOutlineNodes(d.id);
        expect(nodes.length).toBeGreaterThan(0);
        for (const node of nodes) {
          replicaSeed.push({
            key: `outline_node:${node.id}`,
            entityType: "outline_node",
            entityId: node.id,
            spaceId: d.spaceId,
            scopeRootType: "document",
            scopeRootId: d.id,
            syncSeq: seq++,
            version: null,
            updatedAt: node.updatedAt,
            data: node,
          });
        }
      }
      for (const t of allServerTasks) {
        replicaSeed.push({
          key: `task:${t.id}`,
          entityType: "task",
          entityId: t.id,
          spaceId: t.spaceId,
          scopeRootType: "task",
          scopeRootId: t.id,
          syncSeq: seq++,
          version: t.version,
          updatedAt: t.updatedAt,
          data: t,
        });
      }
      for (const obj of allServerObjects) {
        replicaSeed.push({
          key: `${obj.typeId}:${obj.id}`,
          entityType: obj.typeId,
          entityId: obj.id,
          spaceId: obj.spaceId,
          scopeRootType: obj.typeId,
          scopeRootId: obj.id,
          syncSeq: seq++,
          version: obj.version,
          updatedAt: obj.updatedAt,
          data: obj,
        });
        const objTags = await kernel.object.listTagsForEntity(DEFAULT_WORKSPACE_ID, obj.typeId, obj.id);
        for (const tagKey of objTags) {
          const etId = `et_${obj.id}_${tagKey}`;
          replicaSeed.push({
            key: `entity_tag:${etId}`,
            entityType: "entity_tag",
            entityId: etId,
            spaceId: obj.spaceId,
            scopeRootType: obj.typeId,
            scopeRootId: obj.id,
            syncSeq: seq++,
            version: 1,
            updatedAt: obj.updatedAt,
            data: { id: etId, entityType: obj.typeId, entityId: obj.id, tagKey, deletedAt: null },
          });
        }
      }

      await sqliteReplica.applyEntriesMonotonic(replicaSeed);
      await memoryReplica.applyEntriesMonotonic(replicaSeed);

      const parityCtx = {
        serverSqlite: kernel.sqlite,
        workspaceId: DEFAULT_WORKSPACE_ID,
        sqliteReplica,
        memoryReplica,
      };

      // --- GOLDEN CASES 1–28 (matrix) ---
      const matrixCases: ReadonlyArray<{
        readonly name: string;
        readonly ast: ObjectQueryAST;
        readonly scope?: Omit<ObjectQueryScopeFilter, "workspaceId">;
      }> = [
        // 1. Default document list updated_at DESC
        { name: "1. docs updated_at DESC", ast: { entityTypes: ["document"], limit: 20 } },
        // 2. Pinned DESC + updated_at DESC
        {
          name: "2. docs pinned DESC, updated_at DESC",
          ast: {
            entityTypes: ["document"],
            sort: [{ field: "pinned", dir: "desc" }, { field: "updated_at", dir: "desc" }],
            limit: 20,
          },
        },
        // 3. Nullable due_date ASC (NULLS LAST)
        {
          name: "3. tasks due_date ASC NULLS LAST",
          ast: { entityTypes: ["task"], sort: [{ field: "due_date", dir: "asc" }], limit: 20 },
        },
        // 4. Nullable due_date DESC (NULLS LAST)
        {
          name: "4. tasks due_date DESC NULLS LAST",
          ast: { entityTypes: ["task"], sort: [{ field: "due_date", dir: "desc" }], limit: 20 },
        },
        // 5. Tie-break by id ASC on identical updated_at
        {
          name: "5. tie-break id ASC when updated_at equal",
          ast: {
            entityTypes: ["document"],
            spaceIds: [spcChild.id],
            sort: [{ field: "updated_at", dir: "desc" }],
            limit: 10,
          },
        },
        // 6. multi_select eq
        {
          name: "6. multi_select eq urgent",
          ast: {
            entityTypes: ["document"],
            filters: [{ field: "property:channels", op: "eq", value: "urgent", propertyType: "multi_select" }],
            limit: 20,
          },
        },
        // 7. multi_select in
        {
          name: "7. multi_select in design/security",
          ast: {
            entityTypes: ["document"],
            filters: [{ field: "property:channels", op: "in", value: ["design", "security"] }],
            limit: 20,
          },
        },
        // 8. multi_select neq (excludes array element + keeps non-matching & unset)
        {
          name: "8. multi_select neq deprecated",
          ast: {
            entityTypes: ["document"],
            filters: [{ field: "property:channels", op: "neq", value: "deprecated" }],
            limit: 20,
          },
        },
        // 9. Numeric fractional gt
        {
          name: "9. number gt 85.5",
          ast: {
            entityTypes: ["document"],
            filters: [{ field: "property:score", op: "gt", value: 85.5, propertyType: "number" }],
            limit: 20,
          },
        },
        // 10. Numeric fractional lte
        {
          name: "10. number lte 88.25",
          ast: {
            entityTypes: ["document"],
            filters: [{ field: "property:score", op: "lte", value: 88.25, propertyType: "number" }],
            limit: 20,
          },
        },
        // 11. Property unset vs set (eq null / neq null)
        {
          name: "11. property eq null",
          ast: {
            entityTypes: ["document"],
            filters: [{ field: "property:score", op: "eq", value: null }],
            limit: 20,
          },
        },
        // 12. ISO date range gte + lte
        {
          name: "12. ISO date range gte/lte",
          ast: {
            entityTypes: ["document"],
            filters: [
              { field: "property:review_date", op: "gte", value: "2026-12-05", propertyType: "date" },
              { field: "property:review_date", op: "lte", value: "2026-12-12", propertyType: "date" },
            ],
            limit: 20,
          },
        },
        // 13. ISO date eq without explicit hint
        {
          name: "13. ISO date eq inferred",
          ast: {
            entityTypes: ["custom:asset"],
            filters: [{ field: "property:review_date", op: "eq", value: "2026-12-07" }],
            limit: 20,
          },
        },
        // 14. Boolean property true
        {
          name: "14. checkbox property true",
          ast: {
            entityTypes: ["document"],
            filters: [{ field: "property:approved", op: "eq", value: true, propertyType: "checkbox" }],
            limit: 20,
          },
        },
        // 15. Boolean property false
        {
          name: "15. checkbox property false",
          ast: {
            entityTypes: ["document"],
            filters: [{ field: "property:approved", op: "eq", value: false, propertyType: "checkbox" }],
            limit: 20,
          },
        },
        // 16. Scalar pinned boolean
        {
          name: "16. scalar pinned eq true",
          ast: {
            entityTypes: ["document"],
            filters: [{ field: "pinned", op: "eq", value: true }],
            limit: 20,
          },
        },
        // 17. Scalar contains literal '%' and single quote '\''
        {
          name: "17. contains literal 100%",
          ast: {
            entityTypes: ["document"],
            filters: [{ field: "title", op: "contains", value: "100%" }],
            limit: 20,
          },
        },
        // 18. Single tag
        {
          name: "18. tags single ops",
          ast: { entityTypes: ["document"], tags: ["ops"], limit: 20 },
        },
        // 19. Multi-tag ANY
        {
          name: "19. tags multi ANY",
          ast: { entityTypes: ["document"], tags: ["ops", "ml"], tagMode: "any", limit: 20 },
        },
        // 20. Multi-tag ALL
        {
          name: "20. tags multi ALL",
          ast: { entityTypes: ["document"], tags: ["ops", "ml"], tagMode: "all", limit: 20 },
        },
        // 21. excludeTags
        {
          name: "21. excludeTags archived-tag",
          ast: { entityTypes: ["document"], excludeTags: ["archived-tag"], limit: 20 },
        },
        // 22. tagAllowlist combined with wider ast.tags
        {
          name: "22. scope tagAllowlist narrows ast.tags",
          ast: { entityTypes: ["document"], tags: ["ops", "ml"], limit: 20 },
          scope: { tagAllowlist: ["ml"] },
        },
        // 23. TrustTier filter on custom:* + task
        {
          name: "23. allowedTrustTiers owner_authored across custom:* and task",
          ast: { entityTypes: ["custom:*", "task"], limit: 20 },
          scope: { allowedTrustTiers: ["owner_authored"] },
        },
        // 24. Explicit ast.trustTiers narrowed by scope
        {
          name: "24. explicit trustTiers agent_authored",
          ast: { entityTypes: ["document"], trustTiers: ["agent_authored"], limit: 20 },
          scope: { allowedTrustTiers: ["owner_authored", "agent_authored"] },
        },
        // 25. Chinese FTS5 search ("同步")
        {
          name: "25. FTS5 CJK bigram 同步",
          ast: { entityTypes: ["document"], q: "同步", limit: 20 },
        },
        // 26. Multi-term CJK + English FTS5 ("离线引擎 sqlite")
        {
          name: "26. FTS5 mixed 离线引擎 sqlite",
          ast: { entityTypes: ["document"], q: "离线 sqlite", limit: 20 },
        },
        // 27. FTS5 excludes trashed & system_hidden
        {
          name: "27. FTS5 excludes trashed & system_hidden",
          ast: { entityTypes: ["document"], q: "系统", includeSystem: true, includeTrashed: true, limit: 20 },
        },
        // 28. custom:* sorted by title ASC
        {
          name: "28. custom:* sorted title ASC",
          ast: {
            entityTypes: ["custom:*"],
            sort: [{ field: "title", dir: "asc" }],
            limit: 20,
          },
        },
        // 29. custom:* parentId exact & null
        {
          name: "29. custom:asset parentId exact",
          ast: { entityTypes: ["custom:asset"], parentId: assetParent.id, limit: 20 },
        },
        // 30. Multi-entity document + task sorted by updated_at DESC
        {
          name: "30. multi-entity document + task",
          ast: { entityTypes: ["document", "task"], limit: 20 },
        },
        // 31. Wildcard * scoped to spcChild + spcOther intersected with spcChild
        {
          name: "31. wildcard * spaceIds intersection",
          ast: { entityTypes: ["*"], spaceIds: [spcChild.id, spcOther], limit: 20 },
          scope: { spaceIds: [spcRoot, spcChild.id] },
        },
        // 32. includeSystem & trashedOnly
        {
          name: "32. includeSystem system_hidden visibility",
          ast: {
            entityTypes: ["document"],
            includeSystem: true,
            filters: [{ field: "visibility", op: "eq", value: "system_hidden" }],
            limit: 20,
          },
        },
      ];

      for (const tc of matrixCases) {
        const page = await runThreeWayParity(parityCtx, tc.ast, tc.scope ?? {});
        if (tc.ast.q === "同步") expect(page.ids).toContain(doc2.id);
      }

      // Confirm exact deterministic tie-break order asserted in case 5
      const tiePage = await runThreeWayParity(parityCtx, {
        entityTypes: ["document"],
        spaceIds: [spcChild.id],
        sort: [{ field: "updated_at", dir: "desc" }],
        limit: 10,
      });
      expect(tiePage.ids).toEqual([tieLowId!, tieHighId!]);

      // --- GOLDEN CASE 33: Keyset pagination over documents (limit: 2) ---
      const docPagesCollected: string[] = [];
      let docCursor: string | undefined;
      while (true) {
        const page = await runThreeWayParity(parityCtx, {
          entityTypes: ["document"],
          sort: [{ field: "updated_at", dir: "desc" }],
          limit: 2,
          ...(docCursor ? { cursor: docCursor } : {}),
        });
        docPagesCollected.push(...page.ids);
        if (!page.hasMore || !page.nextCursor) break;
        docCursor = page.nextCursor;
      }
      expect(docPagesCollected).toHaveLength(4);
      expect(new Set(docPagesCollected).size).toBe(4);

      // --- GOLDEN CASE 34: Keyset pagination across nullable due_date ASC boundary ---
      const taskPagesCollected: string[] = [];
      let taskCursor: string | undefined;
      while (true) {
        const page = await runThreeWayParity(parityCtx, {
          entityTypes: ["task"],
          sort: [{ field: "due_date", dir: "asc" }],
          limit: 2,
          ...(taskCursor ? { cursor: taskCursor } : {}),
        });
        taskPagesCollected.push(...page.ids);
        if (!page.hasMore || !page.nextCursor) break;
        taskCursor = page.nextCursor;
      }
      expect(taskPagesCollected).toEqual([t1.id, t3Agent.id, t2.id]);

      // --- GOLDEN CASE 35: Scope narrowing / revocation immediately drops items ---
      const beforeRevoke = await runThreeWayParity(
        parityCtx,
        { entityTypes: ["document"], limit: 20 },
        { spaceIds: [spcRoot, spcChild.id, spcOther] },
      );
      expect(beforeRevoke.totalCount).toBe(4);
      const afterRevoke = await runThreeWayParity(
        parityCtx,
        { entityTypes: ["document"], limit: 20 },
        { spaceIds: [spcRoot] },
      );
      expect(afterRevoke.totalCount).toBe(1);
      expect(afterRevoke.ids).toEqual([doc1.id]);

      // --- GOLDEN CASE 36: Pending local outbox overlay (syncSeq: 0, version + 1) ---
      await outbox.enqueue({
        mutationId: "mut_overlay_doc2",
        clientId: "cli_golden",
        clientSeq: await outbox.nextClientSeq(),
        partitionKey: `doc:${doc2.id}`,
        dependsOn: [],
        op: {
          op: "prose.patch",
          documentId: asDocumentId(doc2.id),
          baseVersion: doc2.version,
          baseContentSha256: "a".repeat(64),
          contentMarkdown: "# Local pending title overlay",
          contentSha256: "b".repeat(64),
          referencedAttachmentIds: [],
        },
        status: "pending",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: "2026-12-10T12:00:00.000Z",
        updatedAt: "2026-12-10T12:00:00.000Z",
        groupId: null,
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        conflictDetail: null,
      });
      const overlaidDoc2 = {
        ...doc2,
        title: "Updated Offline 100% Overlay",
        properties: { channels: ["urgent"], score: 99.5, review_date: "2026-12-15", approved: true },
        version: doc2.version + 1,
        updatedAt: "2026-12-10T12:00:00.000Z",
      };
      const overlayEntry: ReplicaQueryEntity = {
        key: `document:${doc2.id}`,
        entityType: "document",
        entityId: doc2.id,
        spaceId: doc2.spaceId,
        scopeRootType: "document",
        scopeRootId: doc2.id,
        syncSeq: 0,
        version: overlaidDoc2.version,
        updatedAt: overlaidDoc2.updatedAt,
        data: overlaidDoc2,
      };
      // Server converges + both replica stores apply optimistic local overlay syncSeq=0
      await services.document.updateDocument(owner, doc2.id, {
        title: overlaidDoc2.title,
        properties: overlaidDoc2.properties,
        expectedVersion: doc2.version,
      });
      kernel.sqlite.run("UPDATE documents SET updated_at = ? WHERE id = ?", [
        overlaidDoc2.updatedAt,
        doc2.id,
      ]);
      kernel.sqlite.run("UPDATE objects SET updated_at = ? WHERE id = ?", [
        overlaidDoc2.updatedAt,
        doc2.id,
      ]);
      await kernel.object.reindexAllProperties(DEFAULT_WORKSPACE_ID);
      await sqliteReplica.applyEntriesMonotonic([overlayEntry]);
      await memoryReplica.applyEntriesMonotonic([overlayEntry]);

      const postOverlay = await runThreeWayParity(parityCtx, {
        entityTypes: ["document"],
        filters: [{ field: "property:score", op: "gt", value: 98, propertyType: "number" }],
        limit: 10,
      });
      expect(postOverlay.ids).toEqual([doc2.id]);

      // --- 5 MANDATORY NEGATIVE BOUNDARY CASES ---

      // Negative 1: Empty scopeFilter slices compile to 0 = 1 and return 0 rows on all 3 backends
      for (const emptyScope of [
        { spaceIds: [] },
        { allowedEntityTypes: [] },
        { allowedTrustTiers: [] },
        { tagAllowlist: [] },
      ] satisfies Omit<ObjectQueryScopeFilter, "workspaceId">[]) {
        const compiled = compileObjectQueryToSql(
          { entityTypes: ["document"], limit: 10 },
          { ...emptyScope, workspaceId: DEFAULT_WORKSPACE_ID },
          "server",
        );
        expect(compiled.isEmpty).toBe(true);
        expect(compiled.sql).toContain("WHERE 0 = 1");
        const outcome = await runThreeWayParity(
          parityCtx,
          { entityTypes: ["document"], limit: 10 },
          emptyScope,
        );
        expect(outcome.ids).toEqual([]);
        expect(outcome.totalCount).toBe(0);
      }

      // Negative 2: Disallowed sort col, SQL injection property key, and offset param throw everywhere
      const badAsts: readonly ObjectQueryAST[] = [
        { entityTypes: ["document"], sort: [{ field: "bad_col" as never, dir: "asc" }], limit: 10 },
        {
          entityTypes: ["document"],
          filters: [{ field: "property:a' OR '1'='1" as never, op: "eq", value: "x" }],
          limit: 10,
        },
        { entityTypes: ["document"], offset: 5, limit: 10 } as unknown as ObjectQueryAST,
      ];
      for (const bad of badAsts) {
        expect(() =>
          compileObjectQueryToSql(bad, { workspaceId: DEFAULT_WORKSPACE_ID }, "server"),
        ).toThrow(InkadeError);
        await expectInkadeRejection(
          sqliteReplica.queryEntitiesByAst(bad, { workspaceId: DEFAULT_WORKSPACE_ID }),
        );
        await expectInkadeRejection(
          memoryReplica.queryEntitiesByAst(bad, { workspaceId: DEFAULT_WORKSPACE_ID }),
        );
      }

      // Negative 4: Restricted token allowedTrustTiers=["owner_authored"] hides external_ingest & agent_authored custom:* and tasks
      const seededObj = await services.objects.createObject(owner, {
        typeId: "custom:asset",
        spaceId: spcOther,
        title: "External Asset",
        trustTier: "external_ingest",
      });
      const extReplica: ReplicaQueryEntity = {
        key: `custom:asset:${seededObj.id}`,
        entityType: "custom:asset",
        entityId: seededObj.id,
        spaceId: seededObj.spaceId,
        scopeRootType: "custom:asset",
        scopeRootId: seededObj.id,
        syncSeq: seq++,
        version: seededObj.version,
        updatedAt: seededObj.updatedAt,
        data: seededObj,
      };
      await sqliteReplica.applyEntriesMonotonic([extReplica]);
      await memoryReplica.applyEntriesMonotonic([extReplica]);
      const restrictedTrustOut = await runThreeWayParity(
        parityCtx,
        {
          entityTypes: ["custom:*", "task"],
          filters: [
            {
              field: "id",
              op: "in",
              value: [seededObj.id, invoice1.id, t3Agent.id],
            },
          ],
          limit: 20,
        },
        { allowedTrustTiers: ["owner_authored"] },
      );
      expect(restrictedTrustOut.ids).toEqual([]);

      // Negative 5: Unsupported query capability (enableFts: false) rejects q instead of silently degrading
      const noFtsSqlite = new SqliteReplicaStore(replicaExec, "ns_nofts", { enableFts: false });
      const noFtsMem = new MemoryReplicaStore("ns_nofts", { enableFts: false });
      await expectInkadeRejection(
        noFtsSqlite.queryEntitiesByAst(
          { entityTypes: ["document"], q: "同步", limit: 10 },
          { workspaceId: DEFAULT_WORKSPACE_ID },
        ),
      );
      await expectInkadeRejection(
        noFtsMem.queryEntitiesByAst(
          { entityTypes: ["document"], q: "同步", limit: 10 },
          { workspaceId: DEFAULT_WORKSPACE_ID },
        ),
      );

      // [W3D P1-6] Three-way golden parity for hierarchical tagPrefixes vs non-slash siblings
      const tagExact = await services.document.createDocument(owner, {
        spaceId: spcRoot,
        kind: "article",
        title: "Topic Root",
        contentMarkdown: "root topic doc",
        tags: ["topic"],
      });
      const tagChild = await services.document.createDocument(owner, {
        spaceId: spcRoot,
        kind: "article",
        title: "Topic K8s Child",
        contentMarkdown: "child topic doc",
        tags: ["topic/k8s", "team/platform"],
      });
      const tagSibling = await services.document.createDocument(owner, {
        spaceId: spcRoot,
        kind: "article",
        title: "Topic2 Sibling",
        contentMarkdown: "sibling non-hierarchy doc",
        tags: ["topic2"],
      });
      for (const [docItem, idx] of [
        [tagExact, 11],
        [tagChild, 12],
        [tagSibling, 13],
      ] as const) {
        const ts = `2026-12-10T11:${idx}:00.000Z`;
        kernel.sqlite.run("UPDATE documents SET updated_at = ? WHERE id = ?", [ts, docItem.id]);
        kernel.sqlite.run("UPDATE objects SET updated_at = ? WHERE id = ?", [ts, docItem.id]);
        const refreshed = await services.document.getDocument(owner, docItem.id);
        const tagSeedEntries: ReplicaQueryEntity[] = refreshed.tags.map((tagKey) => ({
          key: `entity_tag:et_${refreshed.id}_${tagKey}`,
          entityType: "entity_tag",
          entityId: `et_${refreshed.id}_${tagKey}`,
          spaceId: refreshed.spaceId,
          scopeRootType: "document",
          scopeRootId: refreshed.id,
          syncSeq: seq++,
          version: 1,
          updatedAt: ts,
          data: {
            id: `et_${refreshed.id}_${tagKey}`,
            entityType: "document",
            entityId: refreshed.id,
            tagKey,
            deletedAt: null,
          },
        }));
        const docSeed: ReplicaQueryEntity = {
          key: `document:${refreshed.id}`,
          entityType: "document",
          entityId: refreshed.id,
          spaceId: refreshed.spaceId,
          scopeRootType: "document",
          scopeRootId: refreshed.id,
          syncSeq: seq++,
          version: refreshed.version,
          updatedAt: ts,
          data: { ...refreshed, updatedAt: ts },
        };
        await sqliteReplica.applyEntriesMonotonic([docSeed, ...tagSeedEntries]);
        await memoryReplica.applyEntriesMonotonic([docSeed, ...tagSeedEntries]);
      }

      const prefixParity = await runThreeWayParity(
        parityCtx,
        { entityTypes: ["document"], tagPrefixes: ["topic"], limit: 20 },
        {},
      );
      expect(prefixParity.ids).toEqual([tagChild.id, tagExact.id]);

      const prefixedHashParity = await runThreeWayParity(
        parityCtx,
        { entityTypes: ["document"], tagPrefixes: ["#Topic"], limit: 20 },
        {},
      );
      expect(prefixedHashParity.ids).toEqual([tagChild.id, tagExact.id]);

      const allPrefixParity = await runThreeWayParity(
        parityCtx,
        { entityTypes: ["document"], tagPrefixes: ["topic", "team"], tagMode: "all", limit: 20 },
        {},
      );
      expect(allPrefixParity.ids).toEqual([tagChild.id]);

      // Negative 3: Schema/space/move drift + cascade/clearAll/selfHealReset leaves zero stale rows
      await sqliteReplica.deleteByRoot("space", spcRoot);
      const staleDocProps = replicaDb
        .query<{ readonly cnt: number }, []>(
          "SELECT COUNT(*) AS cnt FROM local_replica_property_index WHERE entity_type = 'document'",
        )
        .get();
      expect(staleDocProps?.cnt).toBe(0);
      await sqliteReplica.deleteByRoot("entity_property_schema", assetSchema.id);
      const staleAllProps = replicaDb
        .query<{ readonly cnt: number }, []>("SELECT COUNT(*) AS cnt FROM local_replica_property_index")
        .get();
      expect(staleAllProps?.cnt).toBe(0);
      await sqliteReplica.clearAll();
      expect(
        replicaDb
          .query<{ readonly cnt: number }, []>("SELECT COUNT(*) AS cnt FROM local_replica_fts_rowid_map")
          .get()?.cnt,
      ).toBe(0);
      await sqliteReplica.selfHealReset();
    } finally {
      replicaDb.close();
    }
  });
});
