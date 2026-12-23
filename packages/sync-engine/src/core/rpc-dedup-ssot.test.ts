import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  createClientDeterministicId,
  ENTITY_TYPE_MANIFEST_HASH,
  ID_PREFIXES,
  SYNC_WIRE_PROTOCOL_VERSION,
  type SyncPullResponse,
  type SyncPushResponse,
} from "@inkade/core";
import {
  MemoryOutboxStore,
  MemoryReplicaStore,
  SyncEngine,
  type OutboxMutationRecord,
  type StoredSyncEntity,
  type SyncTransport,
} from "../index.ts";
import {
  DEFAULT_RPC_DEDUP_RETENTION_MS,
  runSqliteAtomicWriteTx,
  runWithRpcDedup,
  SqliteOutboxStore,
  SqliteReplicaStore,
  SqliteRpcError,
  type SqliteExecutor,
} from "../sqlite-adapter.ts";

const SPC_ID = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
const NOW_MS = 1_000_000_000;
const NOW_ISO = "2026-12-19T00:00:00.000Z";

function createStubTransport(): SyncTransport {
  return {
    push: (req) =>
      Promise.resolve<SyncPushResponse>({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        syncEpoch: "ep_rpc_dedup",
        serverCurrentSeq: 1,
        results: req.mutations.map((m) => ({
          mutationId: m.mutationId,
          status: "applied",
          syncSeq: 1,
          newVersion: 1,
        })),
        workspaceSchemaVersion: 1,
      }),
    pull: (req) =>
      Promise.resolve<SyncPullResponse>({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 1,
        serverInstanceId: "srv_rpc_dedup",
        syncEpoch: "ep_rpc_dedup",
        serverCurrentSeq: req.lastSyncSeq,
        bootstrapStartSeq: null,
        rebootstrapRequired: false,
        rebootstrapReason: null,
        scopeHash: "sc_rpc_dedup",
        entries: [],
        hasMore: false,
        nextCursor: null,
        appliedSeq: req.lastSyncSeq,
      }),
    checksums: (req) =>
      Promise.resolve({
        syncEpoch: req.syncEpoch,
        serverCurrentSeq: req.clientSyncSeq,
        stale: false,
        buckets: [],
      }),
    uploadBlobChunk: () => Promise.reject(new Error("unused")),
    getOversizeEntity: () => Promise.reject(new Error("unused")),
    uploadAttachment: () => Promise.reject(new Error("unused")),
  };
}

function createBunSqliteExecutor(db: Database): SqliteExecutor {
  return {
    exec: (sql) => {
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

function makeDocId() {
  return asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
}

function makePatchOp(entityId: string) {
  return {
    op: "object.patch" as const,
    entityType: "document" as const,
    entityId: asDocumentId(entityId),
    expectedVersion: 1,
    patch: { title: "RPC dedup" },
  };
}

function makeCachedRecord(overrides: Partial<OutboxMutationRecord> = {}): OutboxMutationRecord {
  return {
    mutationId: "mut_cached_rpc_1",
    clientId: "cli_rpc_dedup",
    clientSeq: 1,
    partitionKey: "doc:doc_cached",
    groupId: null,
    dependsOn: [],
    op: makePatchOp("doc_cached"),
    status: "pending",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    conflictDetail: null,
    ...overrides,
  };
}

function makeCachedSingleResult(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    record: { ...makeCachedRecord(), ...overrides },
    appliedEntities: [],
    deletedEntities: [],
  });
}

function makeCachedGroupResult(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    records: [{ ...makeCachedRecord(), ...overrides }],
    appliedEntities: [],
    deletedEntities: [],
  });
}

function makeDocPut(docId: string): StoredSyncEntity {
  return {
    key: `document:${docId}`,
    entityType: "document",
    entityId: docId,
    spaceId: SPC_ID,
    scopeRootType: "document",
    scopeRootId: docId,
    syncSeq: 0,
    version: 1,
    updatedAt: NOW_ISO,
    data: {
      id: docId,
      spaceId: SPC_ID,
      kind: "article",
      visibility: "user",
      title: "RPC dedup",
      contentMarkdown: "# RPC dedup",
      contentText: "RPC dedup",
      tags: [],
      version: 1,
      updatedAt: NOW_ISO,
    },
  };
}

async function expectRejectedError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error("Expected promise to reject, but it resolved");
}

async function createMemoryEngine(nowRef: { current: number }) {
  const outbox = new MemoryOutboxStore("ns_rpc_dedup_mem");
  const replica = new MemoryReplicaStore("ns_rpc_dedup_mem");
  await replica.putMeta({
    key: "primary",
    syncEpoch: "ep_rpc_dedup",
    lastSeq: 0,
    scopeHash: "sc_rpc_dedup",
    bootstrapComplete: true,
    bootstrapPhase: "ready",
    bootstrapStartSeq: null,
    bootstrapCursor: null,
    lastChecksumAt: null,
    lastPullAt: null,
    lastPushAt: null,
    serverInstanceId: "srv_rpc_dedup",
  });
  const engine = new SyncEngine({
    namespace: "ns_rpc_dedup_mem",
    outboxStore: outbox,
    replicaStore: replica,
    transport: createStubTransport(),
    initialOnline: false,
    fallbackPullIntervalMs: 0,
    now: () => nowRef.current,
  });
  await engine.start();
  return { engine, outbox, replica };
}

describe("direct request RPC dedup SSOT fail-closed matrix", () => {
  test("expired cached record and expired sentAtMs reject with RPC_REQUEST_EXPIRED and zero outbox writes", async () => {
    const nowRef = { current: NOW_MS };
    const { engine, outbox } = await createMemoryEngine(nowRef);
    try {
      await outbox.putRpcDedup({
        requestId: "req_expired_cache",
        sessionGeneration: 0,
        resultJson: "{}",
        createdAt: NOW_MS - DEFAULT_RPC_DEDUP_RETENTION_MS - 1,
      });
      const expired = await expectRejectedError(
        engine.enqueueMutationWithProjection({
          op: makePatchOp(makeDocId()),
          requestId: "req_expired_cache",
        }),
      );
      expect(expired).toBeInstanceOf(SqliteRpcError);
      expect((expired as SqliteRpcError).code).toBe("RPC_REQUEST_EXPIRED");
      expect(await outbox.listMutations()).toHaveLength(0);

      const lateSent = await expectRejectedError(
        engine.enqueueMutationWithProjection({
          op: makePatchOp(makeDocId()),
          requestId: "req_expired_sent_at",
          sentAtMs: NOW_MS - DEFAULT_RPC_DEDUP_RETENTION_MS - 1,
        }),
      );
      expect(lateSent).toBeInstanceOf(SqliteRpcError);
      expect((lateSent as SqliteRpcError).code).toBe("RPC_REQUEST_EXPIRED");
      expect(await outbox.listMutations()).toHaveLength(0);
    } finally {
      await engine.stop();
    }
  });

  test("pruned watermark rejects late requests with RPC_REQUEST_EXPIRED and zero outbox writes", async () => {
    const nowRef = { current: NOW_MS };
    const { engine, outbox } = await createMemoryEngine(nowRef);
    try {
      const cutoff = NOW_MS - 1_000;
      await outbox.putRpcDedup({
        requestId: "req_pruned_old",
        sessionGeneration: 0,
        resultJson: "{}",
        createdAt: cutoff,
      });
      expect(await outbox.pruneRpcDedup(cutoff)).toBe(1);
      expect(await outbox.getRpcDedupPrunedBeforeMs()).toBe(cutoff);

      // A lower cutoff must not regress the monotonic watermark.
      await outbox.pruneRpcDedup(cutoff - 5_000);
      expect(await outbox.getRpcDedupPrunedBeforeMs()).toBe(cutoff);

      const pruned = await expectRejectedError(
        engine.enqueueMutationWithProjection({
          op: makePatchOp(makeDocId()),
          requestId: "req_pruned_late",
          sentAtMs: cutoff,
        }),
      );
      expect(pruned).toBeInstanceOf(SqliteRpcError);
      expect((pruned as SqliteRpcError).code).toBe("RPC_REQUEST_EXPIRED");
      expect(await outbox.listMutations()).toHaveLength(0);
    } finally {
      await engine.stop();
    }
  });

  test("corrupt JSON, invalid status, and invalid op.op reject with RPC_DEDUP_CACHE_CORRUPT and zero outbox writes", async () => {
    const cases: ReadonlyArray<{
      readonly name: string;
      readonly resultJson: string;
      readonly grouped: boolean;
    }> = [
      { name: "broken json", resultJson: "{not-json", grouped: false },
      {
        name: "invalid status",
        resultJson: makeCachedSingleResult({ status: "not_a_status" }),
        grouped: false,
      },
      {
        name: "invalid op.op",
        resultJson: JSON.stringify({
          record: {
            ...makeCachedRecord(),
            op: { op: "not.a.sync.op", entityType: "document", entityId: "doc_cached" },
          },
          appliedEntities: [],
          deletedEntities: [],
        }),
        grouped: false,
      },
      {
        name: "invalid grouped status",
        resultJson: makeCachedGroupResult({ status: "not_a_status" }),
        grouped: true,
      },
    ];

    for (const entry of cases) {
      const nowRef = { current: NOW_MS };
      const { engine, outbox } = await createMemoryEngine(nowRef);
      try {
        const requestId = `req_corrupt_${entry.name.replace(/\s+/g, "_")}`;
        await outbox.putRpcDedup({
          requestId,
          sessionGeneration: 0,
          resultJson: entry.resultJson,
          createdAt: NOW_MS,
        });
        const corrupt = await expectRejectedError(
          entry.grouped
            ? engine.enqueueMutationGroupWithProjection({
                ops: [makePatchOp(makeDocId())],
                requestId,
              })
            : engine.enqueueMutationWithProjection({
                op: makePatchOp(makeDocId()),
                requestId,
              }),
        );
        expect(corrupt).toBeInstanceOf(SqliteRpcError);
        expect((corrupt as SqliteRpcError).code).toBe("RPC_DEDUP_CACHE_CORRUPT");
        expect(await outbox.listMutations()).toHaveLength(0);
      } finally {
        await engine.stop();
      }
    }

    // Low-level SQLite ledger path also fails closed on malformed cached JSON.
    const db = new Database(":memory:");
    const executor = createBunSqliteExecutor(db);
    try {
      const outbox = new SqliteOutboxStore(executor, "ns_rpc_corrupt_low_level");
      await outbox.putRpcDedup({
        requestId: "req_low_level_corrupt",
        sessionGeneration: 0,
        resultJson: "{bad-json",
        createdAt: NOW_MS,
      });
      let executed = 0;
      const err = await expectRejectedError(
        runWithRpcDedup(executor, {
          requestId: "req_low_level_corrupt",
          sessionGeneration: 0,
          sentAtMs: NOW_MS,
          nowMs: NOW_MS,
          execute: () => {
            executed += 1;
            return { ok: true };
          },
        }),
      );
      expect(err).toBeInstanceOf(SqliteRpcError);
      expect((err as SqliteRpcError).code).toBe("RPC_DEDUP_CACHE_CORRUPT");
      expect(executed).toBe(0);
    } finally {
      db.close();
    }
  });

  test("cross-sessionGeneration replay rejects with RPC_STALE_GENERATION while same-generation replay stays idempotent", async () => {
    const nowRef = { current: NOW_MS };
    const { engine, outbox } = await createMemoryEngine(nowRef);
    try {
      const docId = makeDocId();
      const first = await engine.enqueueMutationWithProjection({
        op: makePatchOp(docId),
        requestId: "req_generation_1",
        sessionGeneration: 1,
        sentAtMs: NOW_MS,
      });
      expect(await outbox.listMutations()).toHaveLength(1);
      expect((await outbox.getRpcDedup("req_generation_1"))?.sessionGeneration).toBe(1);

      const replay = await engine.enqueueMutationWithProjection({
        op: makePatchOp(docId),
        requestId: "req_generation_1",
        sessionGeneration: 1,
        sentAtMs: NOW_MS,
      });
      expect(replay.record.mutationId).toBe(first.record.mutationId);
      expect(await outbox.listMutations()).toHaveLength(1);

      const stale = await expectRejectedError(
        engine.enqueueMutationWithProjection({
          op: makePatchOp(docId),
          requestId: "req_generation_1",
          sessionGeneration: 2,
          sentAtMs: NOW_MS,
        }),
      );
      expect(stale).toBeInstanceOf(SqliteRpcError);
      expect((stale as SqliteRpcError).code).toBe("RPC_STALE_GENERATION");
      expect(await outbox.listMutations()).toHaveLength(1);

      for (const invalidGeneration of [-1, 1.5, Number.NaN]) {
        const invalid = await expectRejectedError(
          engine.enqueueMutationWithProjection({
            op: makePatchOp(docId),
            requestId: `req_generation_invalid_${String(invalidGeneration)}`,
            sessionGeneration: invalidGeneration,
            sentAtMs: NOW_MS,
          }),
        );
        expect(invalid).toBeInstanceOf(SqliteRpcError);
        expect((invalid as SqliteRpcError).code).toBe("RPC_STALE_GENERATION");
      }
      expect(await outbox.listMutations()).toHaveLength(1);
    } finally {
      await engine.stop();
    }
  });

  test("SQLite atomic tx commits outbox, replica projection, and rpc dedup together and rejects expired/pruned retries without writes", async () => {
    const db = new Database(":memory:");
    const executor = createBunSqliteExecutor(db);
    const outbox = new SqliteOutboxStore(executor, "ns_rpc_dedup_sqlite");
    const replica = new SqliteReplicaStore(executor, "ns_rpc_dedup_sqlite");
    const nowRef = { current: NOW_MS };
    const engine = new SyncEngine({
      namespace: "ns_rpc_dedup_sqlite",
      outboxStore: outbox,
      replicaStore: replica,
      runAtomicWriteTx: (fn) => runSqliteAtomicWriteTx(executor, fn),
      transport: createStubTransport(),
      initialOnline: false,
      fallbackPullIntervalMs: 0,
      now: () => nowRef.current,
    });
    try {
      await engine.start();
      const docId = makeDocId();
      const first = await engine.enqueueMutationWithProjection({
        op: {
          op: "object.upsert",
          entityType: "document",
          entityId: docId,
          payload: { spaceId: SPC_ID, kind: "article", title: "Atomic", contentMarkdown: "# Atomic" },
        },
        projection: { puts: [makeDocPut(docId)] },
        requestId: "req_sqlite_atomic_1",
        sessionGeneration: 4,
        sentAtMs: NOW_MS,
      });
      expect(await outbox.listMutations()).toHaveLength(1);
      expect(await replica.listEntities("document")).toHaveLength(1);
      const ledger = await outbox.getRpcDedup("req_sqlite_atomic_1");
      expect(ledger?.sessionGeneration).toBe(4);
      expect(ledger?.createdAt).toBe(NOW_MS);

      const replay = await engine.enqueueMutationWithProjection({
        op: {
          op: "object.upsert",
          entityType: "document",
          entityId: docId,
          payload: { spaceId: SPC_ID, kind: "article", title: "Atomic", contentMarkdown: "# Atomic" },
        },
        projection: { puts: [makeDocPut(docId)] },
        requestId: "req_sqlite_atomic_1",
        sessionGeneration: 4,
        sentAtMs: NOW_MS,
      });
      expect(replay.record.mutationId).toBe(first.record.mutationId);
      expect(await outbox.listMutations()).toHaveLength(1);

      // Retention expiry on both ledger createdAt and sentAtMs fails closed.
      nowRef.current = NOW_MS + DEFAULT_RPC_DEDUP_RETENTION_MS + 1;
      const expired = await expectRejectedError(
        engine.enqueueMutationWithProjection({
          op: makePatchOp(makeDocId()),
          requestId: "req_sqlite_atomic_1",
          sessionGeneration: 4,
          sentAtMs: nowRef.current,
        }),
      );
      expect(expired).toBeInstanceOf(SqliteRpcError);
      expect((expired as SqliteRpcError).code).toBe("RPC_REQUEST_EXPIRED");
      const lateSent = await expectRejectedError(
        engine.enqueueMutationWithProjection({
          op: makePatchOp(makeDocId()),
          requestId: "req_sqlite_late_sent",
          sessionGeneration: 4,
          sentAtMs: nowRef.current - DEFAULT_RPC_DEDUP_RETENTION_MS - 1,
        }),
      );
      expect(lateSent).toBeInstanceOf(SqliteRpcError);
      expect((lateSent as SqliteRpcError).code).toBe("RPC_REQUEST_EXPIRED");
      expect(await outbox.listMutations()).toHaveLength(1);

      // SQLite prune watermark is read through the tx-scoped ledger and rejects late retries.
      const cutoff = nowRef.current - 1_000;
      await outbox.pruneRpcDedup(cutoff);
      expect(await outbox.getRpcDedupPrunedBeforeMs()).toBe(cutoff);
      const pruned = await expectRejectedError(
        engine.enqueueMutationWithProjection({
          op: makePatchOp(makeDocId()),
          requestId: "req_sqlite_pruned_late",
          sessionGeneration: 4,
          sentAtMs: cutoff,
        }),
      );
      expect(pruned).toBeInstanceOf(SqliteRpcError);
      expect((pruned as SqliteRpcError).code).toBe("RPC_REQUEST_EXPIRED");
      expect(await outbox.listMutations()).toHaveLength(1);

      // Corrupt cached status in SQLite fails closed before any write.
      await outbox.putRpcDedup({
        requestId: "req_sqlite_corrupt_status",
        sessionGeneration: 4,
        resultJson: makeCachedSingleResult({ status: "not_a_status" }),
        createdAt: nowRef.current,
      });
      const corrupt = await expectRejectedError(
        engine.enqueueMutationWithProjection({
          op: makePatchOp(makeDocId()),
          requestId: "req_sqlite_corrupt_status",
          sessionGeneration: 4,
          sentAtMs: nowRef.current,
        }),
      );
      expect(corrupt).toBeInstanceOf(SqliteRpcError);
      expect((corrupt as SqliteRpcError).code).toBe("RPC_DEDUP_CACHE_CORRUPT");
      expect(await outbox.listMutations()).toHaveLength(1);
    } finally {
      await engine.stop();
      db.close();
    }
  });

  test("EXT-30 direct retry without sessionGeneration replays Tab-RPC gen=1 entry while explicit mismatches still reject", async () => {
    const nowRef = { current: NOW_MS };
    const { engine, outbox } = await createMemoryEngine(nowRef);
    try {
      const docId = makeDocId();
      // First write simulates Tab-RPC host recording generation 1.
      const first = await engine.enqueueMutationWithProjection({
        op: makePatchOp(docId),
        requestId: "req_shared_gen1",
        sessionGeneration: 1,
        sentAtMs: NOW_MS,
      });
      expect(await outbox.listMutations()).toHaveLength(1);

      // Direct leader retry omitting sessionGeneration aligns to the ledger entry and replays cleanly.
      const replayed = await engine.enqueueMutationWithProjection({
        op: makePatchOp(docId),
        requestId: "req_shared_gen1",
        sentAtMs: NOW_MS,
      });
      expect(replayed.record.mutationId).toBe(first.record.mutationId);
      expect(await outbox.listMutations()).toHaveLength(1);

      // Explicit stale/mismatched generations remain strictly rejected.
      for (const badGen of [0, 2]) {
        const stale = await expectRejectedError(
          engine.enqueueMutationWithProjection({
            op: makePatchOp(docId),
            requestId: "req_shared_gen1",
            sessionGeneration: badGen,
            sentAtMs: NOW_MS,
          }),
        );
        expect(stale).toBeInstanceOf(SqliteRpcError);
        expect((stale as SqliteRpcError).code).toBe("RPC_STALE_GENERATION");
      }
      expect(await outbox.listMutations()).toHaveLength(1);

      // Low-level ledger with explicit activeSessionGeneration=2 still rejects gen=1 implicit replay.
      const db = new Database(":memory:");
      const executor = createBunSqliteExecutor(db);
      try {
        await new SqliteOutboxStore(executor, "ns_rpc_ext30").listMutations();
        await runWithRpcDedup(executor, {
          requestId: "req_superseded",
          sessionGeneration: 1,
          sentAtMs: NOW_MS,
          nowMs: NOW_MS,
          execute: () => ({ ok: true }),
        });
        const superseded = await expectRejectedError(
          runWithRpcDedup(executor, {
            requestId: "req_superseded",
            activeSessionGeneration: 2,
            sentAtMs: NOW_MS,
            nowMs: NOW_MS,
            execute: () => ({ ok: false }),
          }),
        );
        expect(superseded).toBeInstanceOf(SqliteRpcError);
        expect((superseded as SqliteRpcError).code).toBe("RPC_STALE_GENERATION");
      } finally {
        db.close();
      }
    } finally {
      await engine.stop();
    }
  });
});
