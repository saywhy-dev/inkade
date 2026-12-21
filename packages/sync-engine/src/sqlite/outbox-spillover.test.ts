import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asSpaceId,
  type ObjectQueryAST,
  type ObjectQueryScopeFilter,
} from "@inkade/core";
import { enqueueWithCompaction } from "../core/compactor.ts";
import {
  applySqlitePragmas,
  checkSqliteIntegrity,
  createTxScopedOutboxStore,
  ensurePendingBlobColumns,
  initializeSqliteSyncSchema,
  OUTBOX_ZONE_SCHEMA_SQL,
  pruneRpcDedupSql,
  readSqlitePragmaSnapshot,
  resetReplicaZoneSchema,
  runIncrementalVacuum,
  runWithRpcDedup,
  SqliteOutboxStore,
  SqliteReplicaStore,
  SqliteRpcError,
  type ExternalBlobStorage,
  type SqliteExecutor,
} from "../sqlite-adapter.ts";
import type { LocalPendingBlobRecord, StoredSyncEntity } from "../types/index.ts";

function createBunExecutor(db: Database): SqliteExecutor {
  return {
    exec(sql) {
      db.exec(sql);
    },
    run(sql, params) {
      const stmt = db.query(sql);
      const res = params && params.length > 0 ? stmt.run(...(params as never[])) : stmt.run();
      return {
        changes: res.changes,
        lastInsertRowid: res.lastInsertRowid,
      };
    },
    get<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, never[]>(sql);
      return (params && params.length > 0 ? stmt.get(...(params as never[])) : stmt.get()) ?? null;
    },
    all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, never[]>(sql);
      return params && params.length > 0 ? stmt.all(...(params as never[])) : stmt.all();
    },
    async transaction<T>(fn: (tx: SqliteExecutor) => Promise<T> | T): Promise<T> {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = await fn(this);
        db.exec("COMMIT");
        return result;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
}

function createMemoryExternalBlobStorage() {
  const buckets = new Map<string, Uint8Array>();
  const ops: string[] = [];

  const storage: ExternalBlobStorage = {
    async put(namespace, attachmentId, bytes) {
      const ref = `opfs:inkade-blobs/${namespace}/${attachmentId}`;
      ops.push(`put:${ref}:${bytes.byteLength}`);
      buckets.set(ref, new Uint8Array(bytes));
      return Promise.resolve(ref);
    },
    async get(ref) {
      ops.push(`get:${ref}`);
      const hit = buckets.get(ref);
      if (!hit) {
        throw new Error(`Missing external blob for ref "${ref}"`);
      }
      return Promise.resolve(new Uint8Array(hit));
    },
    async delete(ref) {
      ops.push(`delete:${ref}`);
      buckets.delete(ref);
      return Promise.resolve();
    },
    async clearNamespace(namespace) {
      ops.push(`clearNamespace:${namespace}`);
      const prefix = `opfs:inkade-blobs/${namespace}/`;
      for (const key of buckets.keys()) {
        if (key.startsWith(prefix)) {
          buckets.delete(key);
        }
      }
      return Promise.resolve();
    },
  };

  return { storage, buckets, ops };
}

async function expectRejectedError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    // intentional-fallback: surface rejected error to test assertions.
    return err;
  }
  throw new Error("Expected promise to reject, but it resolved");
}

function makePendingBlob(
  id: string,
  bytes: Uint8Array,
  overrides?: Partial<LocalPendingBlobRecord>,
): LocalPendingBlobRecord {
  return {
    attachmentId: asAttachmentId(id),
    documentId: asDocumentId("doc_spillover_1"),
    filename: `${id}.bin`,
    mimeType: "application/octet-stream",
    byteSize: bytes.byteLength,
    sha256: "f".repeat(64),
    bytes,
    status: "pending_upload",
    createdAt: "2026-06-01T00:00:00.000Z",
    orphanedAt: null,
    ...overrides,
  };
}

describe("SQLite PRAGMAs, external blob spillover, and local_rpc_dedup", () => {
  test("spills >1 MiB blobs (including 20 MiB) to ExternalBlobStorage, keeps <=1 MiB inline, and preserves refs on metadata updates", async () => {
    const db = new Database(":memory:");
    const executor = createBunExecutor(db);
    await applySqlitePragmas(executor, { journalMode: "DELETE", synchronous: "NORMAL" });

    const { storage, buckets, ops } = createMemoryExternalBlobStorage();
    const outbox = new SqliteOutboxStore(executor, "ns_web", {
      externalBlobStorage: storage,
    });

    // Exactly 1 MiB stays inline
    const oneMiB = new Uint8Array(1024 * 1024);
    oneMiB[0] = 42;
    oneMiB[oneMiB.length - 1] = 99;
    await outbox.putPendingBlob(makePendingBlob("att_exact_1m", oneMiB));

    const row1m = await executor.get<{
      readonly bytes_blob: Uint8Array;
      readonly blob_storage_ref: string | null;
      readonly byte_size: number;
    }>("SELECT bytes_blob, blob_storage_ref, byte_size FROM local_pending_blobs WHERE attachment_id = ?", [
      "att_exact_1m",
    ]);
    expect(row1m?.blob_storage_ref).toBeNull();
    expect(row1m?.bytes_blob.byteLength).toBe(1024 * 1024);
    expect(row1m?.byte_size).toBe(1024 * 1024);

    // 20 MiB spills to external storage while SQLite row holds empty bytes_blob + non-null ref
    const twentyMiBSize = 20 * 1024 * 1024;
    const twentyMiB = new Uint8Array(twentyMiBSize);
    twentyMiB[0] = 0xab;
    twentyMiB[twentyMiBSize - 1] = 0xcd;
    await outbox.putPendingBlob(makePendingBlob("att_20m", twentyMiB));

    const row20m = await executor.get<{
      readonly bytes_blob: Uint8Array;
      readonly blob_storage_ref: string | null;
      readonly byte_size: number;
    }>("SELECT bytes_blob, blob_storage_ref, byte_size FROM local_pending_blobs WHERE attachment_id = ?", [
      "att_20m",
    ]);
    expect(row20m?.blob_storage_ref).toBe("opfs:inkade-blobs/ns_web/att_20m");
    expect(row20m?.bytes_blob.byteLength).toBe(0);
    expect(row20m?.byte_size).toBe(twentyMiBSize);

    // Metadata-only update (patch.bytes === undefined) must NOT read/rewrite bytes_blob or blob_storage_ref
    const opsBeforeMetaUpdate = ops.length;
    await outbox.updatePendingBlob(asAttachmentId("att_20m"), {
      status: "uploading",
      orphanedAt: "2026-06-01T01:00:00.000Z",
      lastError: "transient network timeout",
      documentId: asDocumentId("doc_redirected"),
    });
    expect(ops.length).toBe(opsBeforeMetaUpdate);

    const row20mAfterMeta = await executor.get<{
      readonly status: string;
      readonly blob_storage_ref: string | null;
      readonly bytes_blob: Uint8Array;
      readonly byte_size: number;
    }>(
      "SELECT status, blob_storage_ref, bytes_blob, byte_size FROM local_pending_blobs WHERE attachment_id = ?",
      ["att_20m"],
    );
    expect(row20mAfterMeta?.status).toBe("uploading");
    expect(row20mAfterMeta?.blob_storage_ref).toBe("opfs:inkade-blobs/ns_web/att_20m");
    expect(row20mAfterMeta?.bytes_blob.byteLength).toBe(0);
    expect(row20mAfterMeta?.byte_size).toBe(twentyMiBSize);

    // On-demand hydration via getPendingBlob and exportEscapeBundle restores real 20 MiB payload
    const hydrated = await outbox.getPendingBlob(asAttachmentId("att_20m"));
    expect(hydrated?.bytes.byteLength).toBe(twentyMiBSize);
    expect(hydrated?.bytes[0]).toBe(0xab);
    expect(hydrated?.bytes[twentyMiBSize - 1]).toBe(0xcd);

    // Fail-closed when external sidecar vanishes
    buckets.delete("opfs:inkade-blobs/ns_web/att_20m");
    const missingGetErr = await expectRejectedError(
      outbox.getPendingBlob(asAttachmentId("att_20m")),
    );
    expect(missingGetErr).toBeInstanceOf(Error);
    expect((missingGetErr as Error).message).toMatch(/Missing external blob/i);
    const missingExportErr = await expectRejectedError(outbox.exportEscapeBundle());
    expect(missingExportErr).toBeInstanceOf(Error);
    expect((missingExportErr as Error).message).toMatch(/Missing external blob/i);

    db.close();
  });

  test("patch.bytes migrates across spillover boundary, delete/clearAll cleans sidecars + incremental_vacuum", async () => {
    const db = new Database(":memory:");
    const executor = createBunExecutor(db);
    await applySqlitePragmas(executor, { journalMode: "DELETE" });

    const { storage, buckets } = createMemoryExternalBlobStorage();
    const outbox = new SqliteOutboxStore(executor, "ns_clean", {
      externalBlobStorage: storage,
    });

    const largeBytes = new Uint8Array(2 * 1024 * 1024).fill(7);
    await outbox.putPendingBlob(makePendingBlob("att_switch", largeBytes));
    expect(buckets.has("opfs:inkade-blobs/ns_clean/att_switch")).toBe(true);

    // Shrink via patch.bytes to inline (<= 1 MiB) deletes old external ref
    const smallBytes = new Uint8Array([1, 2, 3, 4]);
    await outbox.updatePendingBlob(asAttachmentId("att_switch"), { bytes: smallBytes });
    expect(buckets.has("opfs:inkade-blobs/ns_clean/att_switch")).toBe(false);
    const updatedRow = await executor.get<{ readonly blob_storage_ref: string | null }>(
      "SELECT blob_storage_ref FROM local_pending_blobs WHERE attachment_id = ?",
      ["att_switch"],
    );
    expect(updatedRow?.blob_storage_ref).toBeNull();

    // Re-spill and deletePendingBlob unlinks sidecar + vacuums
    await outbox.putPendingBlob(makePendingBlob("att_del", largeBytes));
    expect(buckets.has("opfs:inkade-blobs/ns_clean/att_del")).toBe(true);
    await outbox.deletePendingBlob(asAttachmentId("att_del"));
    expect(buckets.has("opfs:inkade-blobs/ns_clean/att_del")).toBe(false);

    // Re-spill and clearAll clears namespace + local_rpc_dedup + incremental_vacuum
    await outbox.putPendingBlob(makePendingBlob("att_clear", largeBytes));
    await runWithRpcDedup(executor, {
      requestId: "req_before_clear",
      sessionGeneration: 1,
      sentAtMs: 1_000,
      nowMs: 1_000,
      execute: () => ({ ok: true }),
    });
    await outbox.clearAll();
    expect(buckets.size).toBe(0);
    const dedupCnt = await executor.get<{ readonly cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM local_rpc_dedup",
    );
    expect(dedupCnt?.cnt).toBe(0);

    db.close();
  });

  test("Mobile without ExternalBlobStorage keeps inline bytes_blob and applies incremental schema migration", async () => {
    const db = new Database(":memory:");
    const executor = createBunExecutor(db);

    // Simulate an older Mobile table missing `blob_storage_ref`
    await executor.exec(`
      CREATE TABLE local_pending_blobs (
        attachment_id TEXT PRIMARY KEY,
        document_id TEXT,
        filename TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        byte_size INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        bytes_blob BLOB NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        orphaned_at TEXT,
        last_error TEXT
      );
    `);
    await ensurePendingBlobColumns(executor);
    await initializeSqliteSyncSchema(executor);

    const outbox = new SqliteOutboxStore(executor, "mobile_ns");
    const bigMobileBlob = new Uint8Array(2 * 1024 * 1024);
    bigMobileBlob[0] = 0x55;
    await outbox.putPendingBlob(makePendingBlob("att_mob", bigMobileBlob));

    // Matches native Kotlin/Swift InkadeOfflineShellModule direct SQL read
    const nativeRow = await executor.get<{
      readonly mime_type: string;
      readonly bytes_blob: Uint8Array;
      readonly blob_storage_ref: string | null;
    }>("SELECT mime_type, bytes_blob, blob_storage_ref FROM local_pending_blobs WHERE attachment_id = ? LIMIT 1", [
      "att_mob",
    ]);
    expect(nativeRow?.mime_type).toBe("application/octet-stream");
    expect(nativeRow?.blob_storage_ref).toBeNull();
    expect(nativeRow?.bytes_blob.byteLength).toBe(2 * 1024 * 1024);
    expect(nativeRow?.bytes_blob[0]).toBe(0x55);

    db.close();
  });

  test("PRAGMA contract activates INCREMENTAL vacuum and integrity_check passes; local_rpc_dedup survives Replica Zone resets and rejects expired/stale retries", async () => {
    const db = new Database(":memory:");
    const executor = createBunExecutor(db);
    const snap = await applySqlitePragmas(executor, { journalMode: "DELETE", synchronous: "NORMAL" });
    expect(snap.foreignKeys).toBe(1);
    expect(snap.autoVacuum).toBe(2);
    expect(snap.cacheSize).toBe(-8000);
    expect(snap.tempStore).toBe(2);
    expect(snap.synchronous).toBe(1);

    await initializeSqliteSyncSchema(executor);
    const integrity = await checkSqliteIntegrity(executor);
    expect(integrity.ok).toBe(true);
    expect(integrity.messages).toEqual(["ok"]);

    // Verify Replica DROP SQL does NOT drop local_rpc_dedup
    let execCount = 0;
    const first = await runWithRpcDedup(executor, {
      requestId: "req_tx_1",
      sessionGeneration: 3,
      activeSessionGeneration: 3,
      sentAtMs: 10_000,
      nowMs: 10_100,
      retentionMs: 60_000,
      execute: async (tx) => {
        execCount += 1;
        await tx.run(
          `INSERT INTO local_outbox_meta (key, value_text) VALUES ('test_counter', ?)`,
          [String(execCount)],
        );
        return { committed: true, seq: 1 };
      },
    });
    expect(first).toEqual({ replayed: false, result: { committed: true, seq: 1 } });

    // Rebuild Replica Zone (simulating self-heal reset)
    await resetReplicaZoneSchema(executor);
    expect(OUTBOX_ZONE_SCHEMA_SQL).toContain("local_rpc_dedup");

    // Retry same requestId across Replica reset -> replays from ledger with 0 duplicate execution
    const retry = await runWithRpcDedup(executor, {
      requestId: "req_tx_1",
      sessionGeneration: 3,
      activeSessionGeneration: 3,
      sentAtMs: 10_000,
      nowMs: 25_000,
      retentionMs: 60_000,
      execute: () => {
        execCount += 1;
        return { committed: true, seq: 999 };
      },
    });
    expect(retry).toEqual({ replayed: true, result: { committed: true, seq: 1 } });
    expect(execCount).toBe(1);

    // Late retry beyond retention window MUST reject with RPC_REQUEST_EXPIRED (never re-execute!)
    const expiredErr = await expectRejectedError(
      runWithRpcDedup(executor, {
        requestId: "req_tx_1",
        sessionGeneration: 3,
        activeSessionGeneration: 3,
        sentAtMs: 10_000,
        nowMs: 90_000,
        retentionMs: 60_000,
        execute: () => {
          execCount += 1;
          return { shouldNeverRun: true };
        },
      }),
    );
    expect(expiredErr).toBeInstanceOf(SqliteRpcError);
    expect((expiredErr as SqliteRpcError).code).toBe("RPC_REQUEST_EXPIRED");
    expect(execCount).toBe(1);

    // Pruned old requestId MUST also reject with RPC_REQUEST_EXPIRED rather than executing as fresh write
    await pruneRpcDedupSql(executor, 50_000);
    const prunedErr = await expectRejectedError(
      runWithRpcDedup(executor, {
        requestId: "req_pruned_late_retry",
        sessionGeneration: 3,
        activeSessionGeneration: 3,
        sentAtMs: 40_000,
        nowMs: 70_000,
        retentionMs: 60_000,
        execute: () => {
          execCount += 1;
          return { shouldNeverRun: true };
        },
      }),
    );
    expect(prunedErr).toBeInstanceOf(SqliteRpcError);
    expect((prunedErr as SqliteRpcError).code).toBe("RPC_REQUEST_EXPIRED");
    expect(execCount).toBe(1);

    // Stale generation fenced
    const staleErr = await expectRejectedError(
      runWithRpcDedup(executor, {
        requestId: "req_old_gen",
        sessionGeneration: 2,
        activeSessionGeneration: 3,
        sentAtMs: 70_000,
        nowMs: 70_010,
        execute: () => ({}),
      }),
    );
    expect(staleErr).toBeInstanceOf(SqliteRpcError);
    expect((staleErr as SqliteRpcError).code).toBe("RPC_STALE_GENERATION");

    // Confirm incremental vacuum + pragma read on populated then cleared DB
    await runIncrementalVacuum(executor, 200);
    const snap2 = await readSqlitePragmaSnapshot(executor);
    expect(snap2.autoVacuum).toBe(2);

    db.close();
  });

  test("SqliteReplicaStore.queryEntityIdsByAst paginates IDs deterministically without cloning full bodies and getEntitiesByKeys hydrates in order", async () => {
    const db = new Database(":memory:");
    const executor = createBunExecutor(db);
    await applySqlitePragmas(executor, { journalMode: "DELETE" });
    const replica = new SqliteReplicaStore(executor, "ns_ids");

    const spaceId = asSpaceId("spc_pages");
    const docs: StoredSyncEntity[] = [];
    for (let i = 1; i <= 5; i += 1) {
      const docId = asDocumentId(`doc_page_${i}`);
      docs.push({
        key: `document:${docId}`,
        entityType: "document",
        entityId: docId,
        spaceId,
        scopeRootType: "document",
        scopeRootId: docId,
        syncSeq: i,
        version: 1,
        updatedAt: `2026-06-0${i}T00:00:00.000Z`,
        data: {
          id: docId,
          spaceId,
          kind: "article",
          visibility: "user",
          title: `Page ${i}`,
          contentMarkdown: "X".repeat(4096),
          createdAt: `2026-06-0${i}T00:00:00.000Z`,
          updatedAt: `2026-06-0${i}T00:00:00.000Z`,
          pinned: i === 5,
        },
      });
    }
    await replica.applyEntriesMonotonic(docs);

    const astPage1: ObjectQueryAST = {
      entityTypes: ["document"],
      sort: [{ field: "updated_at", dir: "desc" }],
      limit: 2,
    };
    const scopeFilter: ObjectQueryScopeFilter = { spaceIds: [spaceId] };

    const idPage1 = await replica.queryEntityIdsByAst(astPage1, scopeFilter);
    const fullPage1 = await replica.queryEntitiesByAst(astPage1, scopeFilter);

    expect(idPage1.totalCount).toBe(5);
    expect(idPage1.hasMore).toBe(true);
    expect([...idPage1.entityKeys]).toEqual(fullPage1.items.map((item) => item.key));
    expect(idPage1.nextCursor).toBe(fullPage1.nextCursor);

    const idPage2 = await replica.queryEntityIdsByAst(
      { ...astPage1, cursor: idPage1.nextCursor ?? undefined },
      scopeFilter,
    );
    expect(idPage2.entityKeys).toEqual(["document:doc_page_3", "document:doc_page_2"]);
    expect(idPage2.hasMore).toBe(true);

    const hydrated = await replica.getEntitiesByKeys(idPage2.entityKeys);
    expect(hydrated.map((e) => e.key)).toEqual([...idPage2.entityKeys]);

    // Exact page limit match (limit=5 with 5 docs) sets hasMore=false and nextCursor=null
    const exactPage = await replica.queryEntityIdsByAst(
      { ...astPage1, limit: 5 },
      scopeFilter,
    );
    expect(exactPage.entityKeys).toHaveLength(5);
    expect(exactPage.hasMore).toBe(false);
    expect(exactPage.nextCursor).toBeNull();

    // Pinned sort cursor pagination + scopeRootType-only filter + empty deletes / non-doc deleteByRoot
    const pinnedPage1 = await replica.queryEntitiesByAst(
      {
        entityTypes: ["document"],
        sort: [
          { field: "pinned", dir: "desc" },
          { field: "id", dir: "asc" },
        ],
        limit: 2,
      },
      scopeFilter,
    );
    expect(pinnedPage1.items.map((item) => item.entityId)).toEqual(["doc_page_5", "doc_page_1"]);
    expect(pinnedPage1.hasMore).toBe(true);
    const pinnedPage2 = await replica.queryEntitiesByAst(
      {
        entityTypes: ["document"],
        sort: [
          { field: "pinned", dir: "desc" },
          { field: "id", dir: "asc" },
        ],
        limit: 2,
        cursor: pinnedPage1.nextCursor ?? undefined,
      },
      scopeFilter,
    );
    expect(pinnedPage2.items.map((item) => item.entityId)).toEqual(["doc_page_2", "doc_page_3"]);

    await replica.applyEntriesMonotonic(
      [
        {
          key: "outline_node:nod_scope_1",
          entityType: "outline_node",
          entityId: "nod_scope_1",
          spaceId,
          scopeRootType: "document",
          scopeRootId: "doc_page_1",
          syncSeq: 6,
          version: null,
          updatedAt: "2026-06-06T00:00:00.000Z",
          data: { id: "nod_scope_1", documentId: "doc_page_1" },
        },
      ],
      [],
    );
    expect(await replica.listEntities("outline_node", { scopeRootType: "document" })).toHaveLength(1);
    expect(await replica.deleteByRoot("outline_node", "nod_scope_1")).toBe(1);

    db.close();
  });

  test("outbox-dedup monotonic prune cutoff, retention boundaries, and checkSqliteIntegrity row formatting", async () => {
    const db = new Database(":memory:");
    const executor = createBunExecutor(db);
    await initializeSqliteSyncSchema(executor);

    // Monotonic prune cutoff: smaller subsequent cutoff must NOT lower existing cutoff
    await pruneRpcDedupSql(executor, 50_000);
    await pruneRpcDedupSql(executor, 10_000);

    const atCutoffErr = await expectRejectedError(
      runWithRpcDedup(executor, {
        requestId: "req_at_cutoff",
        sessionGeneration: 1,
        sentAtMs: 50_000,
        nowMs: 50_005,
        retentionMs: 60_000,
        execute: () => ({ ok: true }),
      }),
    );
    expect(atCutoffErr).toBeInstanceOf(SqliteRpcError);
    expect((atCutoffErr as SqliteRpcError).code).toBe("RPC_REQUEST_EXPIRED");

    // Exact retention boundary (nowMs - sentAtMs === retentionMs) succeeds; NaN sentAtMs rejects
    const atBoundary = await runWithRpcDedup(executor, {
      requestId: "req_exact_boundary",
      sessionGeneration: 1,
      sentAtMs: 50_001,
      nowMs: 60_001,
      retentionMs: 10_000,
      execute: () => ({ ok: "boundary" }),
    });
    expect(atBoundary).toEqual({ replayed: false, result: { ok: "boundary" } });

    // Replay at exact retention boundary (nowMs - createdAt === retentionMs) succeeds; 1ms past rejects
    const replayBoundary = await runWithRpcDedup(executor, {
      requestId: "req_exact_boundary",
      sessionGeneration: 1,
      sentAtMs: 65_000,
      nowMs: 70_001,
      retentionMs: 10_000,
      execute: () => ({ ok: "should_not_run" }),
    });
    expect(replayBoundary).toEqual({ replayed: true, result: { ok: "boundary" } });

    const expiredReplayErr = await expectRejectedError(
      runWithRpcDedup(executor, {
        requestId: "req_exact_boundary",
        sessionGeneration: 1,
        sentAtMs: 65_000,
        nowMs: 70_002,
        retentionMs: 10_000,
        execute: () => ({ ok: "expired" }),
      }),
    );
    expect(expiredReplayErr).toBeInstanceOf(SqliteRpcError);
    expect((expiredReplayErr as SqliteRpcError).code).toBe("RPC_REQUEST_EXPIRED");

    const nanSentErr = await expectRejectedError(
      runWithRpcDedup(executor, {
        requestId: "req_nan_sent",
        sessionGeneration: 1,
        sentAtMs: Number.NaN,
        nowMs: 70_001,
        retentionMs: 10_000,
        execute: () => ({}),
      }),
    );
    expect(nanSentErr).toBeInstanceOf(SqliteRpcError);

    // checkSqliteIntegrity formatting for non-string / multi-row results
    const stubIntegrity = async (rows: readonly Record<string, unknown>[]) =>
      checkSqliteIntegrity({
        exec: () => undefined,
        run: () => ({ changes: 0, lastInsertRowid: 0 }),
        get: () => null,
        all: <T>() => rows as unknown as T[],
      });
    expect(await stubIntegrity([{ integrity_check: null }])).toEqual({ ok: false, messages: [""] });
    expect(await stubIntegrity([{ integrity_check: 42 }])).toEqual({ ok: false, messages: ["42"] });
    expect(await stubIntegrity([{ integrity_check: 9n }])).toEqual({ ok: false, messages: ["9"] });
    expect(await stubIntegrity([{ integrity_check: { page: 7 } }])).toEqual({
      ok: false,
      messages: ['{"page":7}'],
    });
    expect(await stubIntegrity([{ integrity_check: "ok" }, { integrity_check: "ok" }])).toEqual({
      ok: false,
      messages: ["ok", "ok"],
    });
    expect(await stubIntegrity([{ integrity_check: "ok" }])).toEqual({ ok: true, messages: ["ok"] });

    // readSqlitePragmaSnapshot missing rows + runIncrementalVacuum boundary guards
    const emptyPragmaSnap = await readSqlitePragmaSnapshot({
      exec: () => undefined,
      run: () => ({ changes: 0, lastInsertRowid: 0 }),
      get: () => null,
      all: () => [],
    });
    expect(emptyPragmaSnap.journalMode).toBe("");
    expect(emptyPragmaSnap.cacheSize).toBe(0);
    for (const invalidPages of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const vacuumErr = await expectRejectedError(runIncrementalVacuum(executor, invalidPages));
      expect(vacuumErr).toBeInstanceOf(RangeError);
    }

    // createTxScopedOutboxStore runs compaction inside an already-open transaction
    await executor.run(
      `INSERT INTO local_client_aliases (entity_type, client_entity_id, canonical_entity_id) VALUES (?, ?, ?)`,
      ["document", "doc_tmp_tx", "doc_canon_tx"],
    );
    const txRes = await runWithRpcDedup(executor, {
      requestId: "req_tx_scoped_1",
      sessionGeneration: 1,
      sentAtMs: 75_000,
      nowMs: 75_000,
      retentionMs: 10_000,
      execute: (tx) =>
        enqueueWithCompaction(createTxScopedOutboxStore(tx), {
          clientId: "cli_tx",
          op: {
            op: "object.patch",
            entityType: "document",
            entityId: asDocumentId("doc_tmp_tx"),
            expectedVersion: 1,
            patch: { title: "Compacted via tx outbox" },
          },
          nowIso: "2026-01-01T00:00:00.000Z",
          nowMs: 75_000,
        }),
    });
    expect(txRes.replayed).toBe(false);
    expect(txRes.result).toMatchObject({ partitionKey: "doc:doc_canon_tx" });

    db.close();
  });

  test("[P2-1] deletePendingBlob, clearAll, and overflowing put/update preserve existing external sidecars on SQLite rollback and use versioned refs", async () => {
    const db = new Database(":memory:");
    const baseExec = createBunExecutor(db);
    await initializeSqliteSyncSchema(baseExec);
    await applySqlitePragmas(baseExec, { journalMode: "DELETE", synchronous: "NORMAL" });

    let failDelete = false;
    let failUpsert = false;
    const txAbortExec: SqliteExecutor = {
      exec: (sql) => baseExec.exec(sql),
      run: async (sql, params) => {
        if (failDelete && sql.includes("DELETE FROM local_pending_blobs")) {
          throw new Error("simulated SQLite delete failure");
        }
        if (failUpsert && (sql.includes("INSERT INTO local_pending_blobs") || sql.includes("UPDATE local_pending_blobs"))) {
          throw new Error("simulated SQLite upsert failure");
        }
        return baseExec.run(sql, params);
      },
      get: (sql, params) => baseExec.get(sql, params),
      all: (sql, params) => baseExec.all(sql, params),
      transaction: (fn) =>
        baseExec.transaction!(async () => fn(txAbortExec)),
    };

    const { storage, buckets, ops } = createMemoryExternalBlobStorage();
    const outbox = new SqliteOutboxStore(txAbortExec, "ns_p21_atomic", {
      externalBlobStorage: storage,
      externalBlobSpilloverBytes: 8,
    });

    const v1Bytes = new Uint8Array(64).fill(11);
    const attId = asAttachmentId("att_p21_atomic");
    await outbox.putPendingBlob(makePendingBlob(attId, v1Bytes));
    const v1Ref = "opfs:inkade-blobs/ns_p21_atomic/att_p21_atomic";
    expect(buckets.get(v1Ref)).toEqual(v1Bytes);

    // 1. Failing putPendingBlob overwrite rolls back SQLite and leaves original sidecar completely intact
    failUpsert = true;
    const v2RollbackBytes = new Uint8Array(64).fill(22);
    const putRollbackErr = await expectRejectedError(
      outbox.putPendingBlob(makePendingBlob(attId, v2RollbackBytes)),
    );
    expect((putRollbackErr as Error).message).toContain("simulated SQLite upsert failure");
    expect(buckets.get(v1Ref)).toEqual(v1Bytes);
    expect(buckets.size).toBe(1);

    // 2. Failing updatePendingBlob overwrite also cleans up staged versioned sidecar and keeps original sidecar intact
    const updRollbackErr = await expectRejectedError(
      outbox.updatePendingBlob(attId, { bytes: v2RollbackBytes }),
    );
    expect((updRollbackErr as Error).message).toContain("simulated SQLite upsert failure");
    expect(buckets.get(v1Ref)).toEqual(v1Bytes);
    expect(buckets.size).toBe(1);
    failUpsert = false;

    // 3. Committed updatePendingBlob uses distinct versioned ref and deletes v1Ref only post-commit
    ops.length = 0;
    const v2CommittedBytes = new Uint8Array(64).fill(33);
    await outbox.updatePendingBlob(attId, { bytes: v2CommittedBytes });
    const rowAfterUpdate = await baseExec.get<{ readonly blob_storage_ref: string | null }>(
      "SELECT blob_storage_ref FROM local_pending_blobs WHERE attachment_id = ?",
      [attId],
    );
    const v2Ref = rowAfterUpdate?.blob_storage_ref ?? "";
    expect(v2Ref).not.toBe(v1Ref);
    expect(v2Ref).toContain(`${attId}__v`);
    expect(buckets.has(v1Ref)).toBe(false);
    expect(buckets.get(v2Ref)).toEqual(v2CommittedBytes);
    expect((await outbox.getPendingBlob(attId))?.bytes).toEqual(v2CommittedBytes);

    // 4. Failing deletePendingBlob & clearAll do NOT delete external sidecar before SQLite commit
    failDelete = true;
    const delErr = await expectRejectedError(outbox.deletePendingBlob(attId));
    expect((delErr as Error).message).toContain("simulated SQLite delete failure");
    expect(buckets.get(v2Ref)).toEqual(v2CommittedBytes);

    const clearErr = await expectRejectedError(outbox.clearAll());
    expect((clearErr as Error).message).toContain("simulated SQLite delete failure");
    expect(buckets.get(v2Ref)).toEqual(v2CommittedBytes);
    failDelete = false;

    // 5. Committed deletePendingBlob removes SQLite row first and then deletes sidecar
    await outbox.deletePendingBlob(attId);
    expect(buckets.has(v2Ref)).toBe(false);
    expect(buckets.size).toBe(0);

    // 6. Committed clearAll deletes multiple spilled blobs post-commit
    await outbox.putPendingBlob(makePendingBlob("att_p21_clear_a", new Uint8Array(32).fill(44)));
    await outbox.putPendingBlob(makePendingBlob("att_p21_clear_b", new Uint8Array(32).fill(55)));
    expect(buckets.size).toBe(2);
    await outbox.clearAll();
    expect(buckets.size).toBe(0);

    db.close();
  });

  test("listActiveBlobStorageRefs returns only non-null sidecar refs and hasInFlightBlobStaging tracks active stageBlobBytes", async () => {
    const db = new Database(":memory:");
    const executor = createBunExecutor(db);
    await initializeSqliteSyncSchema(executor);

    let releasePut!: () => void;
    let putStarted!: () => void;
    const putStartedPromise = new Promise<void>((resolve) => {
      putStarted = resolve;
    });
    const gatePutPromise = new Promise<void>((resolve) => {
      releasePut = resolve;
    });

    const backing = createMemoryExternalBlobStorage();
    const gatedStorage: ExternalBlobStorage = {
      ...backing.storage,
      async put(namespace, attachmentId, bytes) {
        if (attachmentId === "att_inflight") {
          putStarted();
          await gatePutPromise;
        }
        return backing.storage.put(namespace, attachmentId, bytes);
      },
    };

    const outbox = new SqliteOutboxStore(executor, "ns_refs", {
      externalBlobStorage: gatedStorage,
      externalBlobSpilloverBytes: 8,
    });

    await outbox.putPendingBlob(makePendingBlob("att_inline", new Uint8Array([1, 2, 3])));
    await outbox.putPendingBlob(makePendingBlob("att_spilled", new Uint8Array(32).fill(9)));
    expect(outbox.hasInFlightBlobStaging()).toBe(false);
    expect([...(await outbox.listActiveBlobStorageRefs())]).toEqual([
      "opfs:inkade-blobs/ns_refs/att_spilled",
    ]);

    const pendingPut = outbox.putPendingBlob(
      makePendingBlob("att_inflight", new Uint8Array(32).fill(5)),
    );
    await putStartedPromise;
    expect(outbox.hasInFlightBlobStaging()).toBe(true);
    releasePut();
    await pendingPut;
    expect(outbox.hasInFlightBlobStaging()).toBe(false);
    expect((await outbox.listActiveBlobStorageRefs()).size).toBe(2);

    // Inline (non-spilled) rollback must NOT call externalBlobStorage.delete(null).
    const deleteCalls: string[] = [];
    let abortInlineWrite = false;
    const inlineAbortExec: SqliteExecutor = {
      exec: (sql) => executor.exec(sql),
      run: async (sql, params) => {
        if (
          abortInlineWrite &&
          (sql.includes("INSERT INTO local_pending_blobs") ||
            sql.includes("UPDATE local_pending_blobs"))
        ) {
          throw new Error("inline abort");
        }
        return executor.run(sql, params);
      },
      get: (sql, params) => executor.get(sql, params),
      all: (sql, params) => executor.all(sql, params),
      transaction: (fn) => executor.transaction!(async () => fn(inlineAbortExec)),
    };
    const inlineOutbox = new SqliteOutboxStore(inlineAbortExec, "ns_inline_guard", {
      externalBlobStorage: {
        ...backing.storage,
        delete: async (ref) => {
          deleteCalls.push(String(ref));
          return backing.storage.delete(ref);
        },
      },
      externalBlobSpilloverBytes: 64,
    });
    await inlineOutbox.putPendingBlob(makePendingBlob("att_inline_ok", new Uint8Array([1, 2, 3])));
    abortInlineWrite = true;
    await expectRejectedError(
      inlineOutbox.putPendingBlob(makePendingBlob("att_inline_new", new Uint8Array([4, 5, 6]))),
    );
    await expectRejectedError(
      inlineOutbox.updatePendingBlob(asAttachmentId("att_inline_ok"), {
        bytes: new Uint8Array([7, 8, 9]),
      }),
    );
    abortInlineWrite = false;
    expect(deleteCalls).toEqual([]);

    // Empty deleteMutations is a strict no-op.
    await inlineOutbox.runAtomicOutboxTx(async (tx) => {
      await tx.deleteMutations?.([]);
    });

    db.close();
  });
});
