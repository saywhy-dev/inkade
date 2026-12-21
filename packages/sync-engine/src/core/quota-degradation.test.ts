import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId } from "@inkade/core";
import {
  initializeSqliteSyncSchema,
  SqliteFtsSearchIndex,
  SqliteOutboxStore,
  SqliteReplicaStore,
  type SqliteExecutor,
} from "../sqlite-adapter.ts";
import { applyWithQuotaDegradation } from "./engine-pull-apply.ts";
import type { EngineRuntimeContext } from "./engine-types.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";
import {
  DEFAULT_MAX_WARM_DOCS,
  isQuotaExceededError,
  isReplicaCorruptionError,
  runQuotaDegradationChain,
} from "./quota.ts";

function createBunSqliteExecutor(db: Database): SqliteExecutor {
  return {
    exec(sql) {
      db.exec(sql);
    },
    run(sql, params) {
      const stmt = db.query(sql);
      const res = params && params.length > 0 ? stmt.run(...(params as never[])) : stmt.run();
      return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
    },
    get<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, never[]>(sql);
      return (params && params.length > 0 ? stmt.get(...(params as never[])) : stmt.get()) ?? null;
    },
    all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, never[]>(sql);
      return params && params.length > 0 ? stmt.all(...(params as never[])) : stmt.all();
    },
  };
}

function quotaError(): Error {
  const err = new Error("The quota has been exceeded.");
  err.name = "QuotaExceededError";
  return err;
}

function makeDocEntity(index: number, pinned: boolean) {
  const documentId = asDocumentId(`doc_quota_${index}`);
  return {
    key: `document:${documentId}`,
    entityType: "document" as const,
    entityId: documentId,
    spaceId: asSpaceId("spc_quota"),
    scopeRootType: "document" as const,
    scopeRootId: documentId,
    syncSeq: index + 1,
    version: 1,
    updatedAt: new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString(),
    data: { id: documentId, pinned },
  };
}

describe("quota degradation level 2 evicts cold documents (S02-P2-3)", () => {
  test("applyWithQuotaDegradation runs the documented cold-document eviction before retrying", async () => {
    const replica = new MemoryReplicaStore("ns_quota_l2");
    const totalDocs = DEFAULT_MAX_WARM_DOCS + 20;
    const entities = Array.from({ length: totalDocs }, (_, i) => makeDocEntity(i, i === 0));
    await replica.applyEntriesMonotonic(entities);

    const levels: number[] = [];
    const diagnostics: string[] = [];
    let attempts = 0;
    const ctx = {
      replicaStore: replica,
      searchIndex: undefined,
      state: {
        quotaDegradedLevel: 0,
        phase: "syncing",
        lastError: null,
      },
      onQuotaDegraded: (level: number) => {
        levels.push(level);
      },
      recordDiagnostic: (_level: string, _phase: string, message: string) => {
        diagnostics.push(message);
        return Promise.resolve();
      },
    } as unknown as EngineRuntimeContext;

    await applyWithQuotaDegradation(ctx, () => {
      attempts += 1;
      if (attempts <= 2) {
        throw quotaError();
      }
      return Promise.resolve();
    });

    expect(attempts).toBe(3);
    expect(levels).toEqual([1, 2]);
    expect(ctx.state.quotaDegradedLevel).toBe(2);
    expect(ctx.state.phase).toBe("syncing");
    expect(diagnostics.some((message) => message.includes("level 2: evicted 19 cold"))).toBe(true);

    // `maxWarmDocs` bounds the cold documents; the pinned document sits on top of that budget.
    const remainingDocs = await replica.listEntities("document");
    expect(remainingDocs).toHaveLength(DEFAULT_MAX_WARM_DOCS + 1);
    // The pinned document is never evicted; eviction is oldest-first.
    expect(remainingDocs.some((doc) => doc.entityId === "doc_quota_0")).toBe(true);
    expect(remainingDocs.some((doc) => doc.entityId === "doc_quota_1")).toBe(false);
  });

  test("level 3 still marks the replica read-only when eviction cannot free space", async () => {
    const replica = new MemoryReplicaStore("ns_quota_l3");
    await replica.applyEntriesMonotonic([makeDocEntity(0, true)]);
    const levels: number[] = [];
    const ctx = {
      replicaStore: replica,
      searchIndex: undefined,
      state: { quotaDegradedLevel: 0, phase: "syncing", lastError: null },
      onQuotaDegraded: (level: number) => {
        levels.push(level);
      },
      recordDiagnostic: () => Promise.resolve(),
    } as unknown as EngineRuntimeContext;

    let captured: unknown = null;
    try {
      await applyWithQuotaDegradation(ctx, () => Promise.reject(quotaError()));
    } catch (err) {
      captured = err;
    }
    expect((captured as Error | null)?.message).toContain("quota");
    expect(levels).toEqual([1, 2, 3]);
    expect(ctx.state.phase).toBe("degraded_quota");
  });

  test("SQLite 3-level degradation chain preserves pinned docs and outbox across levels 1, 2, and 3", async () => {
    const db = new Database(":memory:");
    const executor = createBunSqliteExecutor(db);
    await initializeSqliteSyncSchema(executor);
    const outbox = new SqliteOutboxStore(executor, "ns_quota_sql");
    const replica = new SqliteReplicaStore(executor, "ns_quota_sql");

    try {
      await outbox.enqueue({
        mutationId: "mut_quota_keep",
        clientId: "cli_1",
        clientSeq: 1,
        partitionKey: "doc:keep",
        dependsOn: [],
        op: {
          op: "object.lifecycle",
          entityType: "document",
          entityId: asDocumentId("doc_quota_keep"),
          transition: "archive",
        },
        status: "pending",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        groupId: null,
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        conflictDetail: null,
      });

      const pinnedId = asDocumentId("doc_sql_pinned");
      await replica.applyEntriesMonotonic([
        {
          key: `document:${pinnedId}`,
          entityType: "document",
          entityId: pinnedId,
          spaceId: asSpaceId("spc_quota"),
          scopeRootType: "document",
          scopeRootId: pinnedId,
          syncSeq: 1,
          version: 1,
          updatedAt: "2026-01-01T00:00:00.000Z",
          data: { id: pinnedId, pinned: true, title: "Pinned Quota Doc", contentText: "pinned live fts" },
        },
      ]);

      for (let i = 1; i <= 5; i += 1) {
        const docId = asDocumentId(`doc_sql_cold_${i}`);
        await replica.applyEntriesMonotonic([
          {
            key: `document:${docId}`,
            entityType: "document",
            entityId: docId,
            spaceId: asSpaceId("spc_quota"),
            scopeRootType: "document",
            scopeRootId: docId,
            syncSeq: i + 1,
            version: 1,
            updatedAt: `2026-12-0${i}T00:00:00.000Z`,
            data: { id: docId, pinned: false },
          },
          {
            key: `outline_node:nod_sql_cold_${i}`,
            entityType: "outline_node",
            entityId: `nod_sql_cold_${i}`,
            spaceId: asSpaceId("spc_quota"),
            scopeRootType: "document",
            scopeRootId: docId,
            syncSeq: i + 10,
            version: 1,
            updatedAt: `2026-12-0${i}T00:00:00.000Z`,
            data: { id: `nod_sql_cold_${i}`, documentId: docId },
          },
        ]);
      }

      // Level 1: clears live local_replica_fts + rowid map even when clearAttachmentCache returns false
      const ftsBeforeL1 = await executor.get<{ readonly cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM local_replica_fts",
      );
      const mapBeforeL1 = await executor.get<{ readonly cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM local_replica_fts_rowid_map",
      );
      expect(ftsBeforeL1?.cnt).toBeGreaterThan(0);
      expect(mapBeforeL1?.cnt).toBeGreaterThan(0);

      let cacheCleared = false;
      expect(
        await runQuotaDegradationChain({
          replicaStore: replica,
          clearAttachmentCache: () => {
            cacheCleared = true;
            return Promise.resolve(false);
          },
          maxWarmDocs: 2,
        }),
      ).toBe(1);
      expect(cacheCleared).toBe(true);
      expect(
        (await executor.get<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM local_replica_fts"))?.cnt,
      ).toBe(0);
      expect(
        (await executor.get<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM local_replica_fts_rowid_map"))?.cnt,
      ).toBe(0);

      // Level 1 with number=0 cache result & empty FTS falls through to level 2 when probe passes
      expect(
        await runQuotaDegradationChain({
          replicaStore: replica,
          clearAttachmentCache: () => Promise.resolve(0),
          maxWarmDocs: 2,
          probeSpace: () => Promise.resolve(true),
        }),
      ).toBe(2);

      const remainingDocs = await replica.listEntities("document");
      expect(remainingDocs.map((d) => d.entityId).sort()).toEqual(
        [pinnedId, "doc_sql_cold_4", "doc_sql_cold_5"].sort(),
      );
      expect(await replica.getEntity("outline_node", "nod_sql_cold_1")).toBeNull();
      expect(await replica.getEntity("outline_node", "nod_sql_cold_5")).not.toBeNull();

      // Level 2 when probeSpace rejects still escalates to level 3
      await replica.applyEntriesMonotonic([makeDocEntity(99, false)]);
      expect(
        await runQuotaDegradationChain({
          replicaStore: replica,
          maxWarmDocs: 2,
          probeSpace: () => Promise.resolve(false),
        }),
      ).toBe(3);

      // Level 1 callback returning void counts as freed when probe passes
      expect(
        await runQuotaDegradationChain({
          replicaStore: replica,
          clearAttachmentCache: () => Promise.resolve(undefined),
          maxWarmDocs: 2,
          probeSpace: () => Promise.resolve(true),
        }),
      ).toBe(1);

      // Outbox remained untouched
      expect((await outbox.getMutation("mut_quota_keep"))?.mutationId).toBe("mut_quota_keep");
    } finally {
      db.close();
    }
  });

  test("isQuotaExceededError and isReplicaCorruptionError handle DOM codes, wrapped trees, and cycles", () => {
    expect(isQuotaExceededError(null)).toBe(false);
    expect(isQuotaExceededError("QuotaExceededError")).toBe(false);
    expect(isQuotaExceededError({ name: "QuotaExceeded" })).toBe(true);
    expect(isQuotaExceededError({ name: "NS_ERROR_DOM_QUOTA_REACHED" })).toBe(true);
    expect(isQuotaExceededError({ code: 22 })).toBe(true);
    expect(isQuotaExceededError({ code: 1014 })).toBe(true);
    expect(isQuotaExceededError({ code: "QuotaExceededError" })).toBe(true);
    expect(isQuotaExceededError({ message: "NS_ERROR_DOM_QUOTA_REACHED hit" })).toBe(true);
    expect(isQuotaExceededError({ cause: { name: "QuotaExceededError" } })).toBe(true);
    expect(isQuotaExceededError({ failures: [{ inner: { code: 22 } }] })).toBe(true);

    const cyclic: Record<string, unknown> = { name: "OtherError" };
    cyclic.cause = cyclic;
    expect(isQuotaExceededError(cyclic)).toBe(false);
    expect(isReplicaCorruptionError(cyclic)).toBe(false);

    expect(isReplicaCorruptionError({ name: "UnknownError" })).toBe(true);
    expect(isReplicaCorruptionError({ name: "DataError" })).toBe(true);
    expect(isReplicaCorruptionError({ name: "InvalidStateError" })).toBe(true);
    expect(isReplicaCorruptionError({ name: "AbortError" })).toBe(true);
    expect(
      isReplicaCorruptionError({ name: "AbortError", inner: { name: "QuotaExceededError" } }),
    ).toBe(false);
  });

  test("initializeSqliteSyncSchema drops zombie local_replica_search_chunks and L1 applyWithQuotaDegradation clears live FTS", async () => {
    const db = new Database(":memory:");
    const executor = createBunSqliteExecutor(db);
    try {
      db.exec(`
        CREATE TABLE local_replica_search_chunks (
          chunk_id TEXT PRIMARY KEY,
          generation TEXT NOT NULL,
          seq INTEGER NOT NULL,
          chunk_index INTEGER NOT NULL,
          total_chunks INTEGER NOT NULL,
          data TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      await initializeSqliteSyncSchema(executor);
      const zombieTable = await executor.get<{ readonly name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'local_replica_search_chunks'",
      );
      expect(zombieTable).toBeNull();

      const replica = new SqliteReplicaStore(executor, "ns_quota_live_fts");
      const search = new SqliteFtsSearchIndex(executor);
      const seedDoc = {
        key: "document:doc_fts_l1",
        entityType: "document" as const,
        entityId: asDocumentId("doc_fts_l1"),
        spaceId: asSpaceId("spc_quota"),
        scopeRootType: "document" as const,
        scopeRootId: asDocumentId("doc_fts_l1"),
        syncSeq: 1,
        version: 1,
        updatedAt: "2026-01-01T00:00:00.000Z",
        data: { id: "doc_fts_l1", title: "Live FTS L1", contentText: "evictable_fts_token" },
      };

      // Path A: searchIndex omitted -> replicaStore.clearSearchIndex() clears live local_replica_fts
      await replica.applyEntriesMonotonic([seedDoc]);
      expect((await search.getStats()).docCount).toBe(1);
      let attemptsA = 0;
      const ctxNoSearchIndex = {
        replicaStore: replica,
        searchIndex: undefined,
        state: { quotaDegradedLevel: 0, phase: "syncing", lastError: null },
        recordDiagnostic: () => Promise.resolve(),
      } as unknown as EngineRuntimeContext;
      await applyWithQuotaDegradation(ctxNoSearchIndex, () => {
        attemptsA += 1;
        if (attemptsA === 1) throw quotaError();
        return Promise.resolve();
      });
      expect(attemptsA).toBe(2);
      expect(ctxNoSearchIndex.state.quotaDegradedLevel).toBe(1);
      expect((await search.getStats()).docCount).toBe(0);
      expect(
        (await executor.get<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM local_replica_fts_rowid_map"))?.cnt,
      ).toBe(0);

      // Path B: searchIndex provided -> searchIndex.clear() clears live local_replica_fts
      await replica.applyEntriesMonotonic([{ ...seedDoc, syncSeq: 2, version: 2 }]);
      expect((await search.getStats()).docCount).toBe(1);
      let attemptsB = 0;
      const ctxWithSearchIndex = {
        replicaStore: replica,
        searchIndex: search,
        state: { quotaDegradedLevel: 0, phase: "syncing", lastError: null },
        recordDiagnostic: () => Promise.resolve(),
      } as unknown as EngineRuntimeContext;
      await applyWithQuotaDegradation(ctxWithSearchIndex, () => {
        attemptsB += 1;
        if (attemptsB === 1) throw quotaError();
        return Promise.resolve();
      });
      expect(attemptsB).toBe(2);
      expect(ctxWithSearchIndex.state.quotaDegradedLevel).toBe(1);
      expect((await search.getStats()).docCount).toBe(0);
      expect(
        (await executor.get<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM local_replica_fts_rowid_map"))?.cnt,
      ).toBe(0);
    } finally {
      db.close();
    }
  });
});
