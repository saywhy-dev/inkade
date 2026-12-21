import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asTaskId,
  createClientDeterministicId,
  ENTITY_TYPE_MANIFEST_HASH,
  ID_PREFIXES,
  SYNC_WIRE_PROTOCOL_VERSION,
  type SyncPullResponse,
  type SyncPushResponse,
} from "@inkade/core";
import {
  extractDocumentPatchConflictEntries,
  extractObjectPatchConflictEntries,
  MemoryOutboxStore,
  MemoryReplicaStore,
  SyncEngine,
  type OutboxMutationRecord,
  type StoredSyncEntity,
  type SyncReplicaDeltaEvent,
  type SyncTransport,
} from "../index.ts";
import {
  BrowserTabRpcClient,
  BrowserTabRpcHost,
  extractTabRpcReplicaDelta,
  type BroadcastChannelLike,
  type TabRpcResponseMessage,
} from "../browser.ts";
import {
  createTxScopedOutboxStore,
  createTxScopedReplicaStore,
  runInSqliteTransaction,
  runSqliteAtomicWriteTx,
  SqliteOutboxStore,
  SqliteReplicaStore,
  type SqliteExecutor,
} from "../sqlite-adapter.ts";
import { enqueueGroupWithCompaction, enqueueWithCompaction } from "./compactor.ts";

const SPC_ID = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
const NOW_ISO = "2026-12-19T00:00:00.000Z";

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

function createStubTransport(): SyncTransport {
  return {
    push: (req) =>
      Promise.resolve<SyncPushResponse>({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        syncEpoch: "ep_atomic",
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
        serverInstanceId: "srv_atomic",
        syncEpoch: "ep_atomic",
        serverCurrentSeq: req.lastSyncSeq,
        bootstrapStartSeq: null,
        rebootstrapRequired: false,
        rebootstrapReason: null,
        ...(req.mode === "bootstrap_hot" || req.mode === "bootstrap_full"
          ? { bootstrapStartSeq: req.lastSyncSeq }
          : {}),
        scopeHash: "sc_atomic",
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

function createInMemoryBroadcastBus(): (name: string) => BroadcastChannelLike {
  const peersByName = new Map<string, Set<BroadcastChannelLike>>();
  return (name) => {
    const peers = peersByName.get(name) ?? new Set<BroadcastChannelLike>();
    peersByName.set(name, peers);
    const channel: BroadcastChannelLike = {
      onmessage: null,
      postMessage(message) {
        const cloned = structuredClone(message);
        queueMicrotask(() => {
          for (const peer of peers) {
            if (peer !== channel) peer.onmessage?.({ data: cloned });
          }
        });
      },
      close() {
        channel.onmessage = null;
        peers.delete(channel);
      },
    };
    peers.add(channel);
    return channel;
  };
}

function makeDocPut(docId: string, title: string): StoredSyncEntity {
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
      title,
      contentMarkdown: `# ${title}`,
      contentText: title,
      tags: [],
      version: 1,
      updatedAt: NOW_ISO,
    },
  };
}

describe("Stage 3.1 atomic Outbox+Replica tx, Tab RPC projection ops, and task conflicts", () => {
  test("concurrent enqueueMutationWithProjection & group calls share one tx handle with zero FIFO deadlock", async () => {
    const db = new Database(":memory:");
    const executor = createBunSqliteExecutor(db);
    const outbox = new SqliteOutboxStore(executor, "ns_atomic");
    const replica = new SqliteReplicaStore(executor, "ns_atomic");
    const events: SyncReplicaDeltaEvent[] = [];

    const engine = new SyncEngine({
      namespace: "ns_atomic",
      replicaStore: replica,
      outboxStore: outbox,
      runAtomicWriteTx: (fn) => runSqliteAtomicWriteTx(executor, fn),
      transport: createStubTransport(),
      initialOnline: false,
      fallbackPullIntervalMs: 0,
    });
    engine.subscribeReplicaDelta((ev) => events.push(ev));

    try {
      await engine.start();
      const docIds = Array.from({ length: 12 }, () =>
        createClientDeterministicId(ID_PREFIXES.document),
      ).map((id, i) => ({ id, title: `Doc ${i}` }));

      const singleWrites = docIds.slice(0, 8).map(({ id, title }) =>
        engine.enqueueMutationWithProjection({
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId: id,
            payload: { spaceId: SPC_ID, kind: "article", title, contentMarkdown: `# ${title}` },
          },
          projection: { puts: [makeDocPut(id, title)] },
        }),
      );
      const groupWrite = engine.enqueueMutationGroupWithProjection({
        ops: docIds.slice(8).map(({ id, title }) => ({
          op: "object.upsert" as const,
          entityType: "document" as const,
          entityId: id,
          payload: { spaceId: SPC_ID, kind: "article" as const, title, contentMarkdown: `# ${title}` },
        })),
        projection: { puts: docIds.slice(8).map(({ id, title }) => makeDocPut(id, title)) },
      });

      const results = await Promise.all([...singleWrites, groupWrite]);
      expect(results).toHaveLength(9);

      const storedMutations = await outbox.listMutations();
      expect(storedMutations).toHaveLength(12);
      const storedDocs = await replica.listEntities("document");
      expect(storedDocs).toHaveLength(12);
      expect(events.length).toBe(9);
      const emittedIds = new Set(events.flatMap((e) => e.upserts.map((u) => u.entityId)));
      expect(emittedIds.size).toBe(12);
    } finally {
      await engine.stop();
      db.close();
    }
  });

  test("failed projection rolls back outbox atomically and never fires onReplicaDelta", async () => {
    const db = new Database(":memory:");
    const executor = createBunSqliteExecutor(db);
    const outbox = new SqliteOutboxStore(executor, "ns_rollback");
    const replica = new SqliteReplicaStore(executor, "ns_rollback");
    const events: SyncReplicaDeltaEvent[] = [];

    const engine = new SyncEngine({
      namespace: "ns_rollback",
      replicaStore: replica,
      outboxStore: outbox,
      runAtomicWriteTx: (fn) =>
        runSqliteAtomicWriteTx(executor, async (tx) =>
          fn({
            outbox: tx.outbox,
            replica: {
              ...tx.replica,
              applyEntriesMonotonic: () => Promise.reject(new Error("injected replica failure")),
            },
          }),
        ),
      transport: createStubTransport(),
      initialOnline: false,
      fallbackPullIntervalMs: 0,
    });
    engine.subscribeReplicaDelta((ev) => events.push(ev));

    try {
      await engine.start();
      const docId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
      let rollbackErr: unknown = null;
      try {
        await engine.enqueueMutationWithProjection({
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId: docId,
            payload: { spaceId: SPC_ID, kind: "article", title: "Ghost", contentMarkdown: "# Ghost" },
          },
          projection: { puts: [makeDocPut(docId, "Ghost")] },
        });
      } catch (err) {
        rollbackErr = err;
      }
      expect(rollbackErr).toBeInstanceOf(Error);
      expect((rollbackErr as Error).message).toContain("injected replica failure");

      expect(await outbox.listMutations()).toHaveLength(0);
      expect(await replica.listEntities("document")).toHaveLength(0);
      expect(events).toHaveLength(0);
    } finally {
      await engine.stop();
      db.close();
    }
  });

  test("BrowserTabRpcHost fires onMutationCommitted post-commit once (skipping replay) and returns delta refs", async () => {
    const db = new Database(":memory:");
    const executor = createBunSqliteExecutor(db);
    const replica = new SqliteReplicaStore(executor, "ns_rpc_proj");
    await replica.getMeta();
    const channelFactory = createInMemoryBroadcastBus();
    const leaderDeltas: SyncReplicaDeltaEvent[] = [];

    const host = new BrowserTabRpcHost({
      namespace: "ns_rpc_proj",
      executor,
      replicaStore: replica,
      sessionGeneration: 1,
      broadcastChannelFactory: channelFactory,
      lifecycleTarget: null,
      handleMutation: async (tx, req) => {
        const payload = req.payload as {
          readonly clientId: string;
          readonly op?: Parameters<typeof enqueueWithCompaction>[1]["op"];
          readonly ops?: Parameters<typeof enqueueGroupWithCompaction>[1]["ops"];
          readonly puts: readonly StoredSyncEntity[];
          readonly nowIso: string;
          readonly nowMs: number;
        };
        if (req.op === "sync.enqueue_with_projection" && payload.op) {
          const record = await enqueueWithCompaction(createTxScopedOutboxStore(tx), {
            clientId: payload.clientId,
            op: payload.op,
            nowIso: payload.nowIso,
            nowMs: payload.nowMs,
          });
          const res = await createTxScopedReplicaStore(tx).applyEntriesMonotonic(payload.puts);
          return {
            record,
            appliedEntities: res.appliedEntities,
            deletedEntities: res.deletedEntities,
          };
        }
        if (req.op === "sync.enqueue_group_with_projection" && payload.ops) {
          const records = await enqueueGroupWithCompaction(createTxScopedOutboxStore(tx), {
            clientId: payload.clientId,
            ops: payload.ops,
            nowIso: payload.nowIso,
            nowMs: payload.nowMs,
          });
          const res = await createTxScopedReplicaStore(tx).applyEntriesMonotonic(payload.puts);
          return {
            records,
            appliedEntities: res.appliedEntities,
            deletedEntities: res.deletedEntities,
          };
        }
        throw new Error(`Unexpected op ${req.op}`);
      },
      onMutationCommitted: ({ request, result, replayed }) => {
        if (replayed) return;
        const delta = extractTabRpcReplicaDelta(request.op, result);
        if (delta) leaderDeltas.push(delta);
      },
    });
    const client = new BrowserTabRpcClient({
      namespace: "ns_rpc_proj",
      sessionGeneration: 1,
      broadcastChannelFactory: channelFactory,
      lifecycleTarget: null,
    });

    try {
      host.start();
      client.start();
      const doc1 = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
      const doc2 = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
      const nowMs = Date.now();
      const singlePayload = {
        clientId: "cli_follower",
        op: {
          op: "object.upsert" as const,
          entityType: "document" as const,
          entityId: doc1,
          payload: { spaceId: SPC_ID, kind: "article" as const, title: "RPC 1", contentMarkdown: "# 1" },
        },
        puts: [makeDocPut(doc1, "RPC 1")],
        nowIso: NOW_ISO,
        nowMs,
      };
      const first = await client.mutate<typeof singlePayload, { readonly appliedEntities: readonly { readonly entityType: string; readonly entityId: string }[]; readonly deletedEntities: readonly unknown[] }>(
        "sync.enqueue_with_projection",
        singlePayload,
        { requestId: "req_proj_1", sentAtMs: nowMs },
      );
      expect(first.replayed).toBe(false);
      expect(first.result.appliedEntities).toEqual([{ entityType: "document", entityId: doc1 }]);
      expect(leaderDeltas).toHaveLength(1);

      const replay = await client.mutate("sync.enqueue_with_projection", singlePayload, {
        requestId: "req_proj_1",
        sentAtMs: nowMs,
      });
      expect(replay.replayed).toBe(true);
      expect(leaderDeltas).toHaveLength(1);

      const groupRes = await client.mutate<
        unknown,
        { readonly appliedEntities: readonly { readonly entityType: string; readonly entityId: string }[]; readonly deletedEntities: readonly unknown[] }
      >(
        "sync.enqueue_group_with_projection",
        {
          clientId: "cli_follower",
          ops: [
            {
              op: "object.upsert",
              entityType: "document",
              entityId: doc2,
              payload: { spaceId: SPC_ID, kind: "article", title: "RPC 2", contentMarkdown: "# 2" },
            },
          ],
          puts: [makeDocPut(doc2, "RPC 2")],
          nowIso: NOW_ISO,
          nowMs,
        },
        { requestId: "req_proj_grp_1", sentAtMs: nowMs },
      );
      expect(groupRes.result.appliedEntities).toEqual([{ entityType: "document", entityId: doc2 }]);
      expect(leaderDeltas).toHaveLength(2);
      const _unusedTypeCheck: TabRpcResponseMessage | null = null;
      expect(_unusedTypeCheck).toBeNull();
    } finally {
      await client.close();
      await host.stop();
      db.close();
    }
  });

  test("extractObjectPatchConflictEntries and SyncEngine resolve task patch & lifecycle conflicts cleanly", async () => {
    const taskId = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5FA1");
    const serverTask = {
      id: taskId,
      spaceId: SPC_ID,
      title: "Server Task",
      priority: "p1",
      version: 4,
      updatedAt: NOW_ISO,
    };
    const conflictRecord: OutboxMutationRecord = {
      mutationId: "mut_task_patch_conf",
      clientId: "cli_1",
      clientSeq: 1,
      partitionKey: `task:${taskId}`,
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "task",
        entityId: taskId,
        expectedVersion: 2,
        patch: { priority: "p3", title: "Local Task", expectedVersion: 2 },
      },
      status: "conflict",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
      conflictDetail: {
        entityId: asDocumentId(taskId),
        baseVersion: 2,
        serverVersion: 4,
        reason: "metadata_version_conflict",
        serverContentMarkdown: "",
        localContentMarkdown: "",
        detectedAt: NOW_ISO,
        serverSyncSeq: 40,
        serverEntity: serverTask,
      },
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
    };

    expect(extractDocumentPatchConflictEntries(conflictRecord)).toEqual([]);
    expect(extractObjectPatchConflictEntries(conflictRecord)).toEqual([
      { field: "priority", localValue: "p3", serverValue: "p1" },
      { field: "title", localValue: "Local Task", serverValue: "Server Task" },
    ]);
    // Kill scalar/JSON/pinned/serverEntity-guard mutants in conflict-resolution-helpers.ts
    const docPatchRecord: OutboxMutationRecord = {
      ...conflictRecord,
      mutationId: "mut_doc_patch_conf_pinned",
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: asDocumentId("doc_patch_conf_pinned"),
        expectedVersion: 1,
        patch: { pinned: true },
      },
      conflictDetail: {
        ...conflictRecord.conflictDetail!,
        serverEntity: { title: "Server Title", pinned: false },
      },
    };
    expect(extractObjectPatchConflictEntries(docPatchRecord)).toEqual([
      { field: "title", localValue: "Server Title", serverValue: "Server Title" },
      { field: "pinned", localValue: true, serverValue: false },
    ]);
    const arrayTaskRecord: OutboxMutationRecord = {
      ...conflictRecord,
      mutationId: "mut_task_patch_conf_array",
      op: {
        op: "object.patch",
        entityType: "task",
        entityId: taskId,
        patch: { tags: ["a", "b"], expectedVersion: 2 },
      },
      conflictDetail: {
        ...conflictRecord.conflictDetail!,
        serverEntity: { tags: ["a"] },
      },
    };
    expect(extractObjectPatchConflictEntries(arrayTaskRecord)).toEqual([
      { field: "tags", localValue: '["a","b"]', serverValue: '["a"]' },
    ]);

    const replica = new MemoryReplicaStore("ns_task_conf");
    const outbox = new MemoryOutboxStore("ns_task_conf");
    const engine = new SyncEngine({
      namespace: "ns_task_conf",
      replicaStore: replica,
      outboxStore: outbox,
      transport: createStubTransport(),
      initialOnline: false,
      fallbackPullIntervalMs: 0,
    });
    await engine.start();
    try {
      await outbox.enqueue(conflictRecord);
      let manualMergeErr: unknown = null;
      try {
        await engine.resolveConflictManualMerge(conflictRecord.mutationId, "nope");
      } catch (err) {
        manualMergeErr = err;
      }
      expect(manualMergeErr).toBeInstanceOf(Error);

      let duplicateErr: unknown = null;
      try {
        await engine.resolveConflictDuplicateAsNew(conflictRecord.mutationId, {
          spaceId: SPC_ID,
          title: "Copy",
          kind: "article",
        });
      } catch (err) {
        duplicateErr = err;
      }
      expect(duplicateErr).toBeInstanceOf(Error);

      await engine.resolveConflictAcceptServer(conflictRecord.mutationId);
      expect(await replica.getEntity("document", taskId)).toBeNull();
      const restored = await replica.getEntity<Record<string, unknown>>("task", taskId);
      expect(restored?.version).toBe(4);
      expect(restored?.syncSeq).toBe(40);
      expect(restored?.data.priority).toBe("p1");

      const lifecycleConflict: OutboxMutationRecord = {
        ...conflictRecord,
        mutationId: "mut_task_lc_conf",
        op: {
          op: "object.lifecycle",
          entityType: "task",
          entityId: taskId,
          transition: "trash",
          expectedVersion: 2,
        },
      };
      await outbox.enqueue(lifecycleConflict);
      await engine.resolveConflictKeepLocal(lifecycleConflict.mutationId);
      const pending = await outbox.listMutations({ status: "pending" });
      expect(pending[0]?.op.op).toBe("object.lifecycle");
      if (pending[0]?.op.op === "object.lifecycle") {
        expect(pending[0].op.expectedVersion).toBe(4);
      }
    } finally {
      await engine.stop();
    }

    // Verify runInSqliteTransaction itself doesn't break when called sequentially after atomic tx.
    const db = new Database(":memory:");
    const exec = createBunSqliteExecutor(db);
    await runInSqliteTransaction(exec, async (tx) => {
      await tx.exec("SELECT 1");
    });
    db.close();
  });
});
