import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asEntityCommentId,
  asSpaceId,
  compileObjectQueryToSql,
  computeSyncEntityChecksum,
  type SyncChecksumBucket,
} from "@inkade/core";
import {
  encodeUint8ArrayToBase64,
  initializeSqliteSyncSchema,
  SqliteFtsSearchIndex,
  SqliteOutboxStore,
  SqliteReplicaStore,
  type SqliteExecutor,
} from "../sqlite-adapter.ts";
import { REPLICA_ENTITY_HOT_COLUMNS } from "./schema.ts";
import type {
  DeadLetterRecord,
  OutboxMutationRecord,
  StoredSyncEntity,
} from "../types/index.ts";

function createBunSqliteExecutor(db: Database, useTransactionHook = false): SqliteExecutor {
  const executor: SqliteExecutor = {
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
  };

  if (useTransactionHook) {
    return {
      ...executor,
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
  }

  return executor;
}

function makeMutation(
  mutationId: string,
  clientSeq: number,
  docId: string,
  markdown = "# Body",
): OutboxMutationRecord {
  const brandedDocId = asDocumentId(docId);
  return {
    mutationId,
    clientId: "cli_mobile_1",
    clientSeq,
    partitionKey: `doc:${docId}`,
    dependsOn: [],
    op: {
      op: "prose.patch",
      documentId: brandedDocId,
      baseVersion: 1,
      baseContentSha256: "0".repeat(64),
      contentMarkdown: markdown,
      contentSha256: "a".repeat(64),
      referencedAttachmentIds: [],
    },
    status: "pending",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z",
    sentContentSnapshot: markdown,
    groupId: null,
    derivedFromMutationId: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    conflictDetail: null,
  };
}

function makeDocEntity(params: {
  readonly id: string;
  readonly spaceId: string;
  readonly syncSeq: number;
  readonly version: number;
  readonly title: string;
  readonly contentText: string;
  readonly tags?: readonly string[];
  readonly updatedAt?: string;
}): StoredSyncEntity {
  const docId = asDocumentId(params.id);
  const spaceId = asSpaceId(params.spaceId);
  const updatedAt = params.updatedAt ?? "2026-12-06T00:00:00.000Z";
  return {
    key: `document:${docId}`,
    entityType: "document",
    entityId: docId,
    spaceId,
    scopeRootType: "document",
    scopeRootId: docId,
    syncSeq: params.syncSeq,
    version: params.version,
    updatedAt,
    data: {
      id: docId,
      spaceId,
      title: params.title,
      contentText: params.contentText,
      tags: params.tags ?? [],
      updatedAt,
      trashedAt: null,
      visibility: "user",
    },
  };
}

describe("Dual-Zone SQLite Schema & Self-Heal Isolation", () => {
  test("initializeSqliteSyncSchema creates the V2 tables with no legacy shim columns", async () => {
    const db = new Database(":memory:");
    try {
      const executor = createBunSqliteExecutor(db);
      await initializeSqliteSyncSchema(executor);
      const tableRows = await executor.all<{ readonly name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'");
      const tables = tableRows.map((row) => row.name);
      for (const table of ["local_outbox_mutations", "local_replica_entities", "local_replica_fts"]) {
        expect(tables).toContain(table);
      }
      for (const table of tables) {
        const columns = await executor.all<{ readonly name: string }>(`PRAGMA table_info("${table}")`);
        for (const column of columns) {
          expect(column.name).not.toMatch(/^(?:legacy_|compat_|task_legacy_shim$)/i);
        }
      }
    } finally {
      db.close();
    }
  });

  test("replica.selfHealReset() rebuilds Replica Zone & FTS5 while keeping Outbox Zone 100% untouched", async () => {
    const db = new Database(":memory:");
    const executor = createBunSqliteExecutor(db);
    await initializeSqliteSyncSchema(executor);

    const replica = new SqliteReplicaStore(executor, "ns_mobile_1");
    const outbox = new SqliteOutboxStore(executor, "ns_mobile_1");
    const search = new SqliteFtsSearchIndex(executor);

    // Populate Outbox Zone thoroughly
    const mutation = makeMutation("mut_1", await outbox.nextClientSeq(), "doc_outbox_1");
    await outbox.enqueue(mutation);
    await outbox.putDeadLetter({
      mutationId: "mut_dead_1",
      clientId: "cli_mobile_1",
      clientSeq: await outbox.nextClientSeq(),
      partitionKey: "doc:doc_outbox_1",
      groupId: "grp_mobile_1",
      dependsOn: [],
      derivedFromMutationId: "mut_prev_1",
      op: mutation.op,
      errorCode: "CONFLICT",
      errorMessage: "Version mismatch",
      failedAt: "2026-12-06T01:00:00.000Z",
      retryable: false,
    });
    const blobBytes = new Uint8Array([0, 1, 2, 127, 128, 255]);
    await outbox.putPendingBlob({
      attachmentId: asAttachmentId("att_1"),
      documentId: asDocumentId("doc_outbox_1"),
      filename: "diagram.png",
      mimeType: "image/png",
      byteSize: blobBytes.byteLength,
      sha256: "b".repeat(64),
      bytes: blobBytes,
      status: "pending_upload",
      createdAt: "2026-12-06T01:00:00.000Z",
      orphanedAt: null,
    });
    await outbox.appendDiagnostic({
      id: "diag_1",
      timestamp: "2026-12-06T01:00:00.000Z",
      level: "info",
      phase: "push",
      message: "queued mutation",
    });
    await outbox.putMergeReview({
      id: "rev_1",
      documentId: asDocumentId("doc_outbox_1"),
      baseVersion: 1,
      mergedVersion: 2,
      baseContentMarkdown: "base",
      mergedContentMarkdown: "merged",
      orphanedCommentIds: [asEntityCommentId("cmt_1")],
      mergedAt: "2026-12-06T01:00:00.000Z",
      dismissed: false,
    });
    await outbox.putAlias("document", "doc_local_tmp", "doc_canonical_1");

    // Populate Replica Zone
    await replica.applyEntriesMonotonic(
      [
        makeDocEntity({
          id: "doc_rep_1",
          spaceId: "spc_rep_1",
          syncSeq: 10,
          version: 2,
          title: "离线同步架构",
          contentText: "useDocumentDraft body",
          tags: ["sync"],
        }),
      ],
      undefined,
      { lastSeq: 10, syncEpoch: "evt_epoch_1", bootstrapComplete: true, bootstrapPhase: "ready" },
    );
    expect((await search.searchEnriched("离线同步")).length).toBe(1);
    expect((await replica.listAllEntities()).length).toBe(1);

    // Self-heal reset ONLY Replica Zone
    await replica.selfHealReset();

    expect(await replica.getMeta()).toBeNull();
    expect(await replica.listAllEntities()).toEqual([]);
    expect(await search.searchEnriched("离线同步")).toEqual([]);

    // Outbox Zone must remain 100% intact (including dead-letter groupId & derivedFromMutationId)
    expect(await outbox.getMutation("mut_1")).toEqual(mutation);
    const deadLetters = await outbox.listDeadLetters();
    expect(deadLetters.length).toBe(1);
    expect(deadLetters[0]?.groupId).toBe("grp_mobile_1");
    expect(deadLetters[0]?.derivedFromMutationId).toBe("mut_prev_1");
    expect((await outbox.getPendingBlob(asAttachmentId("att_1")))?.bytes).toEqual(blobBytes);
    expect((await outbox.listDiagnostics()).length).toBe(1);
    expect((await outbox.listMergeReviews()).length).toBe(1);
    expect(await outbox.listAliases()).toEqual([
      { entityType: "document", clientEntityId: "doc_local_tmp", canonicalEntityId: "doc_canonical_1" },
    ]);
    expect(await outbox.nextClientSeq()).toBe(3);

    db.close();
  });
});

describe("SqliteReplicaStore monotonicity, cascades, and checksum parity", () => {
  test("enforces monotonic version and syncSeq guard", async () => {
    const db = new Database(":memory:");
    const replica = new SqliteReplicaStore(createBunSqliteExecutor(db, true));

    const v5 = makeDocEntity({
      id: "doc_mono_1",
      spaceId: "spc_1",
      syncSeq: 20,
      version: 5,
      title: "Version 5",
      contentText: "v5 content",
    });
    const staleLowerVer = makeDocEntity({
      id: "doc_mono_1",
      spaceId: "spc_1",
      syncSeq: 99,
      version: 4,
      title: "Stale V4",
      contentText: "stale v4",
    });
    const staleSameVerLowerSeq = makeDocEntity({
      id: "doc_mono_1",
      spaceId: "spc_1",
      syncSeq: 19,
      version: 5,
      title: "Stale V5 Seq 19",
      contentText: "stale v5",
    });
    const newerSameVerHigherSeq = makeDocEntity({
      id: "doc_mono_1",
      spaceId: "spc_1",
      syncSeq: 21,
      version: 5,
      title: "Newer V5 Seq 21",
      contentText: "newer v5",
    });

    const res1 = await replica.applyEntriesMonotonic([v5]);
    expect(res1).toEqual({
      appliedCount: 1,
      skippedStaleCount: 0,
      appliedEntities: [{ entityType: "document", entityId: "doc_mono_1" }],
      deletedEntities: [],
    });

    const res2 = await replica.applyEntriesMonotonic([staleLowerVer, staleSameVerLowerSeq]);
    expect(res2).toEqual({
      appliedCount: 0,
      skippedStaleCount: 2,
      appliedEntities: [],
      deletedEntities: [],
    });
    expect((await replica.getEntity("document", "doc_mono_1"))?.syncSeq).toBe(20);

    const res3 = await replica.applyEntriesMonotonic([newerSameVerHigherSeq]);
    expect(res3).toEqual({
      appliedCount: 1,
      skippedStaleCount: 0,
      appliedEntities: [{ entityType: "document", entityId: "doc_mono_1" }],
      deletedEntities: [],
    });
    expect((await replica.getEntity("document", "doc_mono_1"))?.syncSeq).toBe(21);

    // Null-version entity uses syncSeq monotonicity
    const nodeSeq10: StoredSyncEntity = {
      key: "outline_node:nod_1",
      entityType: "outline_node",
      entityId: "nod_1",
      spaceId: asSpaceId("spc_1"),
      scopeRootType: "document",
      scopeRootId: "doc_mono_1",
      syncSeq: 10,
      version: null,
      updatedAt: "2026-12-06T00:00:00.000Z",
      data: { id: "nod_1", contentMarkdown: "fresh" },
    };
    const nodeSeq9: StoredSyncEntity = { ...nodeSeq10, syncSeq: 9, data: { id: "nod_1", contentMarkdown: "stale" } };
    await replica.applyEntriesMonotonic([nodeSeq10]);
    const nodeRes = await replica.applyEntriesMonotonic([nodeSeq9]);
    expect(nodeRes).toEqual({
      appliedCount: 0,
      skippedStaleCount: 1,
      appliedEntities: [],
      deletedEntities: [],
    });

    db.close();
  });

  test("deleteByRoot cascades document and space deletions and purges FTS5", async () => {
    const db = new Database(":memory:");
    const executor = createBunSqliteExecutor(db);
    const replica = new SqliteReplicaStore(executor);
    const search = new SqliteFtsSearchIndex(executor);

    await replica.applyEntriesMonotonic([
      {
        key: "space:spc_a",
        entityType: "space",
        entityId: "spc_a",
        spaceId: asSpaceId("spc_a"),
        scopeRootType: "space",
        scopeRootId: "spc_a",
        syncSeq: 1,
        version: null,
        updatedAt: "2026-12-06T00:00:00.000Z",
        data: { id: "spc_a", name: "Space A" },
      },
      makeDocEntity({
        id: "doc_a1",
        spaceId: "spc_a",
        syncSeq: 2,
        version: 1,
        title: "Alpha Doc",
        contentText: "alpha_token",
      }),
      {
        key: "outline_node:nod_a1",
        entityType: "outline_node",
        entityId: "nod_a1",
        spaceId: asSpaceId("spc_a"),
        scopeRootType: "document",
        scopeRootId: "doc_a1",
        syncSeq: 3,
        version: null,
        updatedAt: "2026-12-06T00:00:00.000Z",
        data: { id: "nod_a1" },
      },
      makeDocEntity({
        id: "doc_a2",
        spaceId: "spc_a",
        syncSeq: 4,
        version: 1,
        title: "Alpha Two",
        contentText: "second_doc_marker",
      }),
      makeDocEntity({
        id: "doc_b1",
        spaceId: "spc_b",
        syncSeq: 5,
        version: 1,
        title: "Beta Doc",
        contentText: "beta_token",
      }),
    ]);

    expect((await search.searchEnriched("alpha_token")).length).toBe(1);
    const docDeleted = await replica.deleteByRoot("document", "doc_a1");
    expect(docDeleted).toBe(2); // doc_a1 + nod_a1
    expect(await replica.getEntity("outline_node", "nod_a1")).toBeNull();
    expect(await search.searchEnriched("alpha_token")).toEqual([]);
    expect((await search.searchEnriched("second_doc_marker")).length).toBe(1);

    const spaceDeleted = await replica.deleteByRoot("space", "spc_a");
    expect(spaceDeleted).toBe(2); // spc_a + doc_a2
    expect(await search.searchEnriched("second_doc_marker")).toEqual([]);
    expect((await search.searchEnriched("beta_token")).length).toBe(1);

    db.close();
  });

  test("computeLocalBucketChecksums matches computeSyncEntityChecksum parity", async () => {
    const db = new Database(":memory:");
    const replica = new SqliteReplicaStore(createBunSqliteExecutor(db));

    const docs = [
      makeDocEntity({
        id: "doc_chk_1",
        spaceId: "spc_1",
        syncSeq: 101,
        version: 1,
        title: "Doc 1",
        contentText: "body 1",
      }),
      makeDocEntity({
        id: "doc_chk_2",
        spaceId: "spc_1",
        syncSeq: 102,
        version: 1,
        title: "Doc 2",
        contentText: "body 2",
      }),
      {
        key: "space:spc_1",
        entityType: "space" as const,
        entityId: "spc_1",
        spaceId: asSpaceId("spc_1"),
        scopeRootType: "space" as const,
        scopeRootId: "spc_1",
        syncSeq: 5,
        version: null,
        updatedAt: "2026-12-06T00:00:00.000Z",
        data: { id: "spc_1" },
      },
    ];
    await replica.applyEntriesMonotonic(docs);

    const buckets = await replica.computeLocalBucketChecksums(["document"]);
    const expectedMap = new Map<number, SyncChecksumBucket>();
    for (const d of docs.slice(0, 2)) {
      const parts = computeSyncEntityChecksum(d.entityId, d.syncSeq);
      const prev = expectedMap.get(parts.bucket);
      if (prev) {
        expectedMap.set(parts.bucket, {
          entityType: "document",
          bucket: parts.bucket,
          count: prev.count + 1,
          hashHiSum: prev.hashHiSum + parts.hashHi,
          hashLoSum: prev.hashLoSum + parts.hashLo,
        });
      } else {
        expectedMap.set(parts.bucket, {
          entityType: "document",
          bucket: parts.bucket,
          count: 1,
          hashHiSum: parts.hashHi,
          hashLoSum: parts.hashLo,
        });
      }
    }
    const expected = Array.from(expectedMap.values()).sort((a, b) => a.bucket - b.bucket);
    expect(buckets).toEqual(expected);

    db.close();
  });
});

describe("SqliteOutboxStore atomic transactions, ring buffer, and escape bundle", () => {
  test("rolls back runAtomicOutboxTx completely when callback throws", async () => {
    const db = new Database(":memory:");
    const outbox = new SqliteOutboxStore(createBunSqliteExecutor(db, false));

    const m1 = makeMutation("mut_keep", 1, "doc_tx_1");
    await outbox.enqueue(m1);

    let caught: unknown = null;
    try {
      await outbox.runAtomicOutboxTx(async (tx) => {
        await tx.deleteMutation("mut_keep");
        await tx.putMutation(makeMutation("mut_new", 2, "doc_tx_1"));
        const dl: DeadLetterRecord = {
          mutationId: "mut_dl",
          clientId: "cli_mobile_1",
          clientSeq: 3,
          partitionKey: "doc:doc_tx_1",
          dependsOn: [],
          op: m1.op,
          errorCode: "ABORT",
          errorMessage: "Boom",
          failedAt: "2026-12-06T00:00:00.000Z",
          retryable: false,
        };
        await tx.putDeadLetter(dl);
        await tx.putAlias("document", "doc_tmp", "doc_real");
        throw new Error("Simulated tx failure");
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe("Simulated tx failure");

    expect(await outbox.getMutation("mut_keep")).toEqual(m1);
    expect(await outbox.getMutation("mut_new")).toBeNull();
    expect(await outbox.listDeadLetters()).toEqual([]);
    expect(await outbox.listAliases()).toEqual([]);

    db.close();
  });

  test("enforces strict 50-entry diagnostics ring buffer and pure-JS base64 escape bundle roundtrip", async () => {
    const db = new Database(":memory:");
    const outbox = new SqliteOutboxStore(createBunSqliteExecutor(db), "ns_escape");

    for (let i = 1; i <= 65; i += 1) {
      await outbox.appendDiagnostic({
        id: `diag_${i}`,
        timestamp: `2026-12-06T00:00:${String(i % 60).padStart(2, "0")}.000Z`,
        level: i % 5 === 0 ? "warn" : "info",
        phase: "push",
        message: `Diagnostic entry ${i}`,
        detail: { index: i },
      });
    }

    const diagnostics = await outbox.listDiagnostics();
    expect(diagnostics.length).toBe(50);
    expect(diagnostics[0]?.id).toBe("diag_16");
    expect(diagnostics[49]?.id).toBe("diag_65");

    // Binary bytes including 0x00, 0x7f, 0x80, 0xff
    const rawBinary = new Uint8Array(256);
    for (let i = 0; i < 256; i += 1) {
      rawBinary[i] = i;
    }
    await outbox.putPendingBlob({
      attachmentId: asAttachmentId("att_bin_1"),
      documentId: asDocumentId("doc_bin_1"),
      filename: "binary.bin",
      mimeType: "application/octet-stream",
      byteSize: rawBinary.byteLength,
      sha256: "c".repeat(64),
      bytes: rawBinary,
      status: "pending_upload",
      createdAt: "2026-12-06T02:00:00.000Z",
      orphanedAt: null,
    });

    const bundle = await outbox.exportEscapeBundle();
    expect(bundle.namespace).toBe("ns_escape");
    expect(bundle.pendingBlobs.length).toBe(1);
    const b64 = bundle.pendingBlobs[0]?.base64 ?? "";
    expect(b64).toBe(encodeUint8ArrayToBase64(rawBinary));
    expect(new Uint8Array(Buffer.from(b64, "base64"))).toEqual(rawBinary);

    // Verify status filtering and pending count
    const mA = makeMutation("mut_a", 1, "doc_a");
    const mB: OutboxMutationRecord = { ...makeMutation("mut_b", 2, "doc_b"), status: "conflict" };
    await outbox.enqueue(mA);
    await outbox.enqueue(mB);
    expect(await outbox.getPendingCount()).toBe(2);
    expect((await outbox.listMutations({ status: "conflict" })).map((m) => m.mutationId)).toEqual(["mut_b"]);
    expect(
      (await outbox.listMutations({ status: ["pending", "conflict"] })).map((m) => m.mutationId),
    ).toEqual(["mut_a", "mut_b"]);

    db.close();
  });
});

describe("SqliteFtsSearchIndex native FTS5 hybrid search", () => {
  test("matches CJK substrings, English prefix, camelCase, snake_case, and handles adversarial queries & AbortSignal", async () => {
    const db = new Database(":memory:");
    const executor = createBunSqliteExecutor(db);
    const replica = new SqliteReplicaStore(executor);
    const search = new SqliteFtsSearchIndex(executor);

    await replica.applyEntriesMonotonic([
      makeDocEntity({
        id: "doc_fts_1",
        spaceId: "spc_1",
        syncSeq: 1,
        version: 1,
        title: "离线同步引擎与 useDocumentDraft 设计",
        contentText: "支持本地 sqlite_fts5 全文检索以及 React Native 双区存储。",
        tags: ["offline-sync", "mobile"],
      }),
      makeDocEntity({
        id: "doc_fts_2",
        spaceId: "spc_2",
        syncSeq: 2,
        version: 1,
        title: "General Architecture Note",
        contentText: "Discusses Draft lifecycle in space two.",
        tags: ["architecture"],
      }),
    ]);

    expect((await search.searchEnriched("离线同步")).map((h) => h.id)).toEqual([asDocumentId("doc_fts_1")]);
    expect((await search.searchEnriched("同步")).map((h) => h.id)).toEqual([asDocumentId("doc_fts_1")]);
    expect((await search.searchEnriched("useDocumentDraft")).map((h) => h.id)).toEqual([
      asDocumentId("doc_fts_1"),
    ]);
    expect((await search.searchEnriched("sqlite_fts")).map((h) => h.id)).toEqual([
      asDocumentId("doc_fts_1"),
    ]);

    // "Draft" hits both doc_fts_1 (via camelCase split + title boost) and doc_fts_2 (body)
    const draftHits = await search.searchEnriched("Draft");
    expect(draftHits.map((h) => h.id)).toEqual([
      asDocumentId("doc_fts_1"),
      asDocumentId("doc_fts_2"),
    ]);

    // Space filtering
    expect(
      (await search.searchEnriched("Draft", { spaceIds: [asSpaceId("spc_2")] })).map((h) => h.id),
    ).toEqual([asDocumentId("doc_fts_2")]);

    // Adversarial FTS5 operator & punctuation queries must never throw syntax errors
    expect(await search.searchEnriched('C++ "foo-bar" OR (NOT baz*) AND title:hack NEAR/5 test')).toEqual([]);
    expect(await search.searchEnriched('*** "" () --- ...')).toEqual([]);
    expect(await search.searchEnriched("   ")).toEqual([]);

    // AbortSignal rejection
    const controller = new AbortController();
    controller.abort();
    let abortErr: unknown = null;
    try {
      await search.searchEnriched("同步", { signal: controller.signal });
    } catch (err) {
      abortErr = err;
    }
    expect(abortErr).toBeInstanceOf(Error);
    expect((abortErr as Error).name).toBe("AbortError");

    db.close();
  });

  test("FTS5 upsert/delete/replace/clear routes strictly through rowid map (zero WHERE doc_id = scans)", async () => {
    const db = new Database(":memory:");
    const recordedRunSql: string[] = [];
    const base = createBunSqliteExecutor(db);
    const spyExecutor: SqliteExecutor = {
      exec: (sql) => base.exec(sql),
      get: (sql, params) => base.get(sql, params),
      all: (sql, params) => base.all(sql, params),
      run: (sql, params) => {
        recordedRunSql.push(sql);
        return base.run(sql, params);
      },
      async transaction<T>(fn: (tx: SqliteExecutor) => Promise<T> | T): Promise<T> {
        db.exec("BEGIN IMMEDIATE");
        try {
          const result = await fn(spyExecutor);
          db.exec("COMMIT");
          return result;
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }
      },
    };

    try {
      await initializeSqliteSyncSchema(spyExecutor);
      const replica = new SqliteReplicaStore(spyExecutor);
      const search = new SqliteFtsSearchIndex(spyExecutor);
      const doc1 = {
        id: asDocumentId("doc_rowid_1"),
        spaceId: asSpaceId("spc_1"),
        title: "Alpha Title",
        tags: ["ops"],
        contentText: "Old keyword obsolete_marker_one",
        updatedAt: "2026-12-10T00:00:00.000Z",
      };
      const doc2 = {
        id: asDocumentId("doc_rowid_2"),
        spaceId: asSpaceId("spc_1"),
        title: "Beta Title",
        tags: ["beta"],
        contentText: "Keep keyword retained_marker_two",
        updatedAt: "2026-12-10T00:01:00.000Z",
      };
      await replica.applyEntriesMonotonic([
        makeDocEntity({ ...doc1, syncSeq: 1, version: 1 }),
        makeDocEntity({ ...doc2, syncSeq: 2, version: 1 }),
      ]);
      await search.upsertDocuments([doc1, doc2]);

      const mapCount1 = await spyExecutor.get<{ readonly cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM local_replica_fts_rowid_map",
      );
      expect(mapCount1?.cnt).toBe(2);

      // Update doc1 -> old tokens purged by rowid, new tokens searchable
      await search.upsertDocuments([
        {
          ...doc1,
          contentText: "Replacement fresh_marker_three",
          updatedAt: "2026-12-10T00:02:00.000Z",
        },
      ]);
      expect(await search.searchEnriched("obsolete_marker_one")).toEqual([]);
      expect((await search.searchEnriched("fresh_marker_three")).map((h) => h.id)).toEqual([doc1.id]);

      // Delete doc1 -> FTS and rowid map drop identically
      await search.removeDocuments([doc1.id]);
      expect((await search.getStats()).docCount).toBe(1);
      const mapCount2 = await spyExecutor.get<{ readonly cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM local_replica_fts_rowid_map",
      );
      expect(mapCount2?.cnt).toBe(1);
      expect(recordedRunSql.some((s) => /DELETE FROM local_replica_fts WHERE rowid\s*=/i.test(s))).toBe(true);
      expect(recordedRunSql.some((s) => /DELETE FROM local_replica_fts WHERE doc_id/i.test(s))).toBe(false);

      // replaceAll & clear keep rowid map 100% consistent
      await search.replaceAll([doc1]);
      expect((await search.getStats()).docCount).toBe(1);
      const mapCount3 = await spyExecutor.get<{ readonly cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM local_replica_fts_rowid_map",
      );
      expect(mapCount3?.cnt).toBe(1);

      await search.clear();
      expect((await search.getStats()).docCount).toBe(0);
      const mapCount4 = await spyExecutor.get<{ readonly cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM local_replica_fts_rowid_map",
      );
      expect(mapCount4?.cnt).toBe(0);
    } finally {
      db.close();
    }
  });

  test("upgrades legacy local_replica_entities via ALTER TABLE, backfills FTS rowid map, and maintains all 4 property index drift paths", async () => {
    const db = new Database(":memory:");
    const executor = createBunSqliteExecutor(db);
    try {
      // Simulate pre-V3.3 local schema lacking hot columns, property_index, tags, and rowid map
      db.exec(`
        CREATE TABLE local_replica_meta (key TEXT PRIMARY KEY, meta_json TEXT NOT NULL);
        CREATE TABLE local_replica_entities (
          entity_key TEXT PRIMARY KEY,
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          space_id TEXT,
          scope_root_type TEXT,
          scope_root_id TEXT,
          sync_seq INTEGER NOT NULL,
          version INTEGER,
          updated_at TEXT NOT NULL,
          data_json TEXT NOT NULL,
          oversize INTEGER NOT NULL DEFAULT 0,
          content_sha256 TEXT,
          byte_size INTEGER
        );
        CREATE VIRTUAL TABLE local_replica_fts USING fts5(
          doc_id UNINDEXED, space_id UNINDEXED, updated_at UNINDEXED, title, tags, body,
          tokenize = 'unicode61 remove_diacritics 2'
        );
        INSERT INTO local_replica_fts (doc_id, space_id, updated_at, title, tags, body)
        VALUES ('doc_legacy', 'spc_1', '2026-12-01T00:00:00.000Z', 'legacy_title', '', 'legacy_body');
      `);

      await initializeSqliteSyncSchema(executor);
      const colRows = await executor.all<{ readonly name: string }>(
        "PRAGMA table_info(local_replica_entities)",
      );
      const colSet = new Set(colRows.map((c) => c.name));
      for (const [expectedCol] of REPLICA_ENTITY_HOT_COLUMNS) {
        expect(colSet.has(expectedCol)).toBe(true);
      }

      // Legacy FTS row backfilled into rowid map -> clean deletion works without doc_id scan
      await executor.run(
        `INSERT INTO local_replica_entities (
           entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id,
           sync_seq, version, updated_at, data_json
         ) VALUES ('document:doc_legacy', 'document', 'doc_legacy', 'spc_1', 'document', 'doc_legacy', 1, 1, '2026-12-01T00:00:00.000Z', ?)`,
        [JSON.stringify({ id: "doc_legacy", spaceId: "spc_1", title: "legacy_title", contentText: "legacy_body", tags: [] })],
      );
      const search = new SqliteFtsSearchIndex(executor);
      expect((await search.searchEnriched("legacy_title")).map((h) => h.id)).toEqual([
        asDocumentId("doc_legacy"),
      ]);
      await search.removeDocuments([asDocumentId("doc_legacy")]);
      expect(await search.searchEnriched("legacy_title")).toEqual([]);

      // Drift paths 1-4 on SqliteReplicaStore
      const replica = new SqliteReplicaStore(executor, "ns_drift");
      const now = "2026-12-10T10:00:00.000Z";
      await replica.applyEntriesMonotonic([
        {
          key: "space:spc_root",
          entityType: "space",
          entityId: "spc_root",
          spaceId: null,
          scopeRootType: "space",
          scopeRootId: "spc_root",
          syncSeq: 1,
          version: 1,
          updatedAt: now,
          data: { id: "spc_root", parentId: null, name: "Root" },
        },
        {
          key: "space:spc_child",
          entityType: "space",
          entityId: "spc_child",
          spaceId: null,
          scopeRootType: "space",
          scopeRootId: "spc_child",
          syncSeq: 2,
          version: 1,
          updatedAt: now,
          data: { id: "spc_child", parentId: "spc_root", name: "Child" },
        },
        {
          key: "space:spc_plain",
          entityType: "space",
          entityId: "spc_plain",
          spaceId: null,
          scopeRootType: "space",
          scopeRootId: "spc_plain",
          syncSeq: 3,
          version: 1,
          updatedAt: now,
          data: { id: "spc_plain", parentId: null, name: "Plain" },
        },
        {
          key: "entity_property_schema:eps_root",
          entityType: "entity_property_schema",
          entityId: "eps_root",
          spaceId: asSpaceId("spc_root"),
          scopeRootType: "space",
          scopeRootId: "spc_root",
          syncSeq: 4,
          version: 1,
          updatedAt: now,
          data: {
            id: "eps_root",
            entityType: "document",
            scopeType: "space",
            scopeId: "spc_root",
            schemaVersion: 1,
            fields: [{ key: "priority_score", label: "Score", type: "number", options: [] }],
          },
        },
        {
          key: "document:doc_prop_1",
          entityType: "document",
          entityId: "doc_prop_1",
          spaceId: asSpaceId("spc_child"),
          scopeRootType: "document",
          scopeRootId: "doc_prop_1",
          syncSeq: 5,
          version: 1,
          updatedAt: now,
          data: {
            id: "doc_prop_1",
            spaceId: "spc_child",
            title: "Doc With Inherited Prop",
            tags: ["ops"],
            properties: { priority_score: 42 },
            trashedAt: null,
            visibility: "user",
          },
        },
      ]);

      // Inherited schema from spc_root indexed doc_prop_1 in spc_child
      const idx1 = await replica.queryEntitiesByAst(
        {
          entityTypes: ["document"],
          filters: [{ field: "property:priority_score", op: "gte", value: 40 }],
          limit: 10,
        },
        {},
      );
      expect(idx1.items.map((i) => i.entityId)).toEqual(["doc_prop_1"]);

      // Drift path 2: reparent spc_child away from spc_root -> stale index row cleared
      await replica.applyEntriesMonotonic([
        {
          key: "space:spc_child",
          entityType: "space",
          entityId: "spc_child",
          spaceId: null,
          scopeRootType: "space",
          scopeRootId: "spc_child",
          syncSeq: 6,
          version: 2,
          updatedAt: now,
          data: { id: "spc_child", parentId: "spc_plain", name: "Child" },
        },
      ]);
      const idx2 = await replica.queryEntitiesByAst(
        {
          entityTypes: ["document"],
          filters: [{ field: "property:priority_score", op: "gte", value: 40 }],
          limit: 10,
        },
        {},
      );
      expect(idx2.items).toHaveLength(0);

      // Move doc_prop_1 back into spc_root, then test drift path 1 (schema update & delete)
      await replica.applyEntriesMonotonic([
        {
          key: "document:doc_prop_1",
          entityType: "document",
          entityId: "doc_prop_1",
          spaceId: asSpaceId("spc_root"),
          scopeRootType: "document",
          scopeRootId: "doc_prop_1",
          syncSeq: 7,
          version: 2,
          updatedAt: now,
          data: {
            id: "doc_prop_1",
            spaceId: "spc_root",
            title: "Moved Back",
            tags: ["ops"],
            properties: { priority_score: 99 },
            trashedAt: null,
            visibility: "user",
          },
        },
      ]);
      expect(
        (
          await replica.queryEntitiesByAst(
            {
              entityTypes: ["document"],
              filters: [{ field: "property:priority_score", op: "eq", value: 99 }],
              limit: 10,
            },
            {},
          )
        ).items.map((i) => i.entityId),
      ).toEqual(["doc_prop_1"]);

      // Drift path 3: move doc_prop_1 out of spc_root into spc_plain (no schema)
      await replica.applyEntriesMonotonic([
        {
          key: "document:doc_prop_1",
          entityType: "document",
          entityId: "doc_prop_1",
          spaceId: asSpaceId("spc_plain"),
          scopeRootType: "document",
          scopeRootId: "doc_prop_1",
          syncSeq: 8,
          version: 3,
          updatedAt: now,
          data: {
            id: "doc_prop_1",
            spaceId: "spc_plain",
            title: "Moved Out",
            tags: ["ops"],
            properties: { priority_score: 99 },
            trashedAt: null,
            visibility: "user",
          },
        },
      ]);
      expect(
        (
          await replica.queryEntitiesByAst(
            {
              entityTypes: ["document"],
              filters: [{ field: "property:priority_score", op: "eq", value: 99 }],
              limit: 10,
            },
            {},
          )
        ).items,
      ).toHaveLength(0);

      // Workspace-level schema arrives (path 1) -> doc_prop_1 indexed immediately; then deleted -> 0 rows
      await replica.applyEntriesMonotonic([
        {
          key: "entity_property_schema:eps_ws",
          entityType: "entity_property_schema",
          entityId: "eps_ws",
          spaceId: null,
          scopeRootType: "entity_property_schema",
          scopeRootId: "eps_ws",
          syncSeq: 9,
          version: 1,
          updatedAt: now,
          data: {
            id: "eps_ws",
            entityType: "document",
            scopeType: "workspace",
            scopeId: null,
            schemaVersion: 1,
            fields: [{ key: "priority_score", label: "Score", type: "number", options: [] }],
          },
        },
      ]);
      expect(
        (
          await replica.queryEntitiesByAst(
            {
              entityTypes: ["document"],
              filters: [{ field: "property:priority_score", op: "eq", value: 99 }],
              limit: 10,
            },
            {},
          )
        ).items,
      ).toHaveLength(1);

      await replica.deleteByRoot("entity_property_schema", "eps_ws");
      expect(
        (await executor.get<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM local_replica_property_index"))?.cnt,
      ).toBe(0);

      // Drift path 4: delete document -> 0 property/tag/rowid map rows; clearAll & selfHealReset
      await replica.deleteByRoot("document", "doc_prop_1");
      expect(
        (await executor.get<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM local_replica_tags"))?.cnt,
      ).toBe(0);
      expect(
        (await executor.get<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM local_replica_fts_rowid_map"))?.cnt,
      ).toBe(0);

      // EXPLAIN QUERY PLAN check on replica hot indexes
      const batch = Array.from({ length: 40 }, (_, i) =>
        makeDocEntity({
          id: `doc_eqp_${i}`,
          spaceId: "spc_plain",
          syncSeq: 20 + i,
          version: 1,
          title: `EQP ${i}`,
          contentText: `Body ${i}`,
          updatedAt: `2026-12-10T11:${String(i).padStart(2, "0")}:00.000Z`,
        }),
      );
      await replica.applyEntriesMonotonic(batch);
      db.exec("ANALYZE;");
      const compiledReplica = compileObjectQueryToSql(
        { entityTypes: ["document"], sort: [{ field: "updated_at", dir: "desc" }], limit: 15 },
        {},
        "replica",
      );
      const plan = await executor.all<{ readonly detail: string }>(
        `EXPLAIN QUERY PLAN ${compiledReplica.sql}`,
        compiledReplica.params,
      );
      const planText = plan.map((p) => p.detail).join(" | ");
      expect(planText).toContain("idx_lre_type_list");
      expect(planText).not.toMatch(/\bSCAN local_replica_entities\b/i);
      expect(planText).not.toMatch(/USE TEMP B-TREE/i);

      await replica.clearAll();
      expect(
        (await executor.get<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM local_replica_property_index"))?.cnt,
      ).toBe(0);
      expect(
        (await executor.get<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM local_replica_fts_rowid_map"))?.cnt,
      ).toBe(0);

      await replica.selfHealReset();
      const tablesAfterReset = await executor.all<{ readonly name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table'",
      );
      const tableNames = new Set(tablesAfterReset.map((t) => t.name));
      expect(tableNames.has("local_replica_property_index")).toBe(true);
      expect(tableNames.has("local_replica_tags")).toBe(true);
      expect(tableNames.has("local_replica_fts_rowid_map")).toBe(true);
    } finally {
      db.close();
    }
  });

  test("[W3D P1-3] deletes custom:* tags cleanly and reindexes earlier batch entities after same-batch schema/space drift", async () => {
    const db = new Database(":memory:");
    const executor = createBunSqliteExecutor(db);
    const replica = new SqliteReplicaStore(executor);
    const now = "2026-12-15T00:00:00.000Z";
    const invoiceId = "obj_invoice_p1_3";

    try {
      // Initial state: spc_parent (no schema yet) and spc_leaf with parentId = null (not under spc_parent)
      await replica.applyEntriesMonotonic([
        {
          key: "space:spc_parent",
          entityType: "space",
          entityId: "spc_parent",
          spaceId: null,
          scopeRootType: "space",
          scopeRootId: "spc_parent",
          syncSeq: 1,
          version: 1,
          updatedAt: now,
          data: { id: "spc_parent", parentId: null, name: "Parent" },
        },
        {
          key: "space:spc_leaf",
          entityType: "space",
          entityId: "spc_leaf",
          spaceId: null,
          scopeRootType: "space",
          scopeRootId: "spc_leaf",
          syncSeq: 2,
          version: 1,
          updatedAt: now,
          data: { id: "spc_leaf", parentId: null, name: "Leaf" },
        },
      ]);

      // Single applyEntriesMonotonic batch:
      // 1) custom:invoice arrives FIRST while spc_leaf has no parent & no custom:invoice schema exists
      // 2) entity_tag arrives referencing (custom:invoice, obj_invoice_p1_3)
      // 3) space:spc_leaf reparents under spc_parent AND entity_property_schema:eps_inv arrives AFTER obj_invoice_p1_3
      await replica.applyEntriesMonotonic([
        {
          key: `custom:invoice:${invoiceId}`,
          entityType: "custom:invoice",
          entityId: invoiceId,
          spaceId: asSpaceId("spc_leaf"),
          scopeRootType: "space",
          scopeRootId: "spc_leaf",
          syncSeq: 3,
          version: 1,
          updatedAt: now,
          data: {
            id: invoiceId,
            typeId: "custom:invoice",
            spaceId: "spc_leaf",
            title: "Invoice 1",
            tags: ["finance/q4"],
            data: { amount_due: 250 },
          },
        },
        {
          key: "entity_tag:et_inv_1",
          entityType: "entity_tag",
          entityId: "et_inv_1",
          spaceId: asSpaceId("spc_leaf"),
          scopeRootType: "custom:invoice",
          scopeRootId: invoiceId,
          syncSeq: 4,
          version: 1,
          updatedAt: now,
          data: {
            id: "et_inv_1",
            entityType: "custom:invoice",
            entityId: invoiceId,
            tagKey: "audit/pending",
          },
        },
        {
          key: "space:spc_leaf",
          entityType: "space",
          entityId: "spc_leaf",
          spaceId: null,
          scopeRootType: "space",
          scopeRootId: "spc_leaf",
          syncSeq: 5,
          version: 2,
          updatedAt: now,
          data: { id: "spc_leaf", parentId: "spc_parent", name: "Leaf" },
        },
        {
          key: "entity_property_schema:eps_inv",
          entityType: "entity_property_schema",
          entityId: "eps_inv",
          spaceId: asSpaceId("spc_parent"),
          scopeRootType: "space",
          scopeRootId: "spc_parent",
          syncSeq: 6,
          version: 1,
          updatedAt: now,
          data: {
            id: "eps_inv",
            entityType: "custom:invoice",
            scopeType: "space",
            scopeId: "spc_parent",
            schemaVersion: 1,
            fields: [{ key: "amount_due", label: "Amount Due", type: "number", options: [] }],
          },
        },
      ]);

      // Property index must reflect inherited spc_parent schema immediately after the single batch
      const propRows = await executor.all<{ readonly field_key: string; readonly value_num_int: number | null }>(
        "SELECT field_key, value_num_int FROM local_replica_property_index WHERE entity_key = ?",
        [`custom:invoice:${invoiceId}`],
      );
      expect(propRows).toEqual([{ field_key: "amount_due", value_num_int: 250 * 10000 }]);

      const queryMatches = await replica.queryEntitiesByAst(
        {
          entityTypes: ["custom:invoice"],
          filters: [{ field: "property:amount_due", op: "eq", value: 250 }],
          limit: 10,
        },
        {},
      );
      expect(queryMatches.items.map((item) => item.entityId)).toEqual([invoiceId]);

      const tagRowsBefore = await executor.all<{ readonly tag_key: string }>(
        "SELECT tag_key FROM local_replica_tags ORDER BY tag_key ASC",
      );
      expect(tagRowsBefore.map((r) => r.tag_key)).toEqual(["audit/pending", "finance/q4"]);

      // (a) Delete custom:invoice entity via applies/deletes (WITHOUT deleting entity_tag row directly) -> 0 residual tags
      await replica.applyEntriesMonotonic([], [{ entityType: "custom:invoice", entityId: invoiceId }]);
      const tagRowsAfter = await executor.get<{ readonly cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM local_replica_tags",
      );
      expect(tagRowsAfter?.cnt).toBe(0);

      // (b) Same-batch entry update + delete of entity_property_schema clears catalog/reindexedKeys & removes stale property index rows
      const secondInvoiceId = "obj_inv_reindexed";
      await replica.applyEntriesMonotonic([
        {
          key: `custom:invoice:${secondInvoiceId}`,
          entityType: "custom:invoice",
          entityId: secondInvoiceId,
          spaceId: asSpaceId("spc_leaf"),
          scopeRootType: "custom:invoice",
          scopeRootId: secondInvoiceId,
          syncSeq: 7,
          version: 1,
          updatedAt: now,
          data: {
            id: secondInvoiceId,
            typeId: "custom:invoice",
            spaceId: "spc_leaf",
            title: "Second Invoice",
            data: { amount_due: 500 },
          },
        },
      ]);
      const secondBefore = await executor.all<{ readonly field_key: string }>(
        "SELECT field_key FROM local_replica_property_index WHERE entity_key = ?",
        [`custom:invoice:${secondInvoiceId}`],
      );
      expect(secondBefore.map((r) => r.field_key)).toEqual(["amount_due"]);

      await replica.applyEntriesMonotonic(
        [
          {
            key: `custom:invoice:${secondInvoiceId}`,
            entityType: "custom:invoice",
            entityId: secondInvoiceId,
            spaceId: asSpaceId("spc_leaf"),
            scopeRootType: "custom:invoice",
            scopeRootId: secondInvoiceId,
            syncSeq: 8,
            version: 2,
            updatedAt: now,
            data: {
              id: secondInvoiceId,
              typeId: "custom:invoice",
              spaceId: "spc_leaf",
              title: "Second Invoice Updated",
              data: { amount_due: 600 },
            },
          },
        ],
        [{ entityType: "entity_property_schema", entityId: "eps_inv" }],
      );
      const stalePropsAfterSchemaDelete = await executor.all<{ readonly field_key: string }>(
        "SELECT field_key FROM local_replica_property_index WHERE entity_key = ?",
        [`custom:invoice:${secondInvoiceId}`],
      );
      expect(stalePropsAfterSchemaDelete).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe("Task 2.1 SqliteFtsSearchIndex.searchEnriched, hasAnyEntities & tx.batch", () => {
  test("searchEnriched uses single-SQL JOIN, returns canonical non-tokenized fields, filters trashed/hidden/space/kind/tag, and handles AbortSignal & edge inputs", async () => {
    const db = new Database(":memory:");
    const recordedSql: string[] = [];
    const baseExec = createBunSqliteExecutor(db);
    const spyExecutor: SqliteExecutor = {
      exec(sql) {
        recordedSql.push(sql);
        return baseExec.exec(sql);
      },
      run(sql, params) {
        recordedSql.push(sql);
        return baseExec.run(sql, params);
      },
      get<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
        recordedSql.push(sql);
        return baseExec.get<T>(sql, params);
      },
      all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
        recordedSql.push(sql);
        return baseExec.all<T>(sql, params);
      },
    };

    try {
      const replica = new SqliteReplicaStore(spyExecutor);
      const search = new SqliteFtsSearchIndex(spyExecutor);
      const spc1 = asSpaceId("spc_1");
      const spc2 = asSpaceId("spc_2");

      await replica.applyEntriesMonotonic([
        {
          key: "document:doc_rich_1",
          entityType: "document",
          entityId: "doc_rich_1",
          spaceId: spc1,
          scopeRootType: "document",
          scopeRootId: "doc_rich_1",
          syncSeq: 1,
          version: 1,
          updatedAt: "2026-12-10T01:00:00.000Z",
          data: {
            id: "doc_rich_1",
            spaceId: spc1,
            kind: "outline",
            visibility: "user",
            title: "camelCaseDoc_v2 Canonical Title",
            slug: "camel-case-doc-v2",
            excerpt: "Explicit canonical excerpt",
            contentText: "Detailed body about syncPerfEngine",
            tags: ["#Engineering/Perf", "SQLite"],
            updatedAt: "2026-12-10T01:00:00.000Z",
          },
        },
        {
          key: "document:doc_rich_fallback",
          entityType: "document",
          entityId: "doc_rich_fallback",
          spaceId: spc2,
          scopeRootType: "document",
          scopeRootId: "doc_rich_fallback",
          syncSeq: 2,
          version: 1,
          updatedAt: "2026-12-10T02:00:00.000Z",
          data: {
            id: "doc_rich_fallback",
            spaceId: spc2,
            visibility: "user",
            title: "camelCaseDoc_v2 Fallback Kind",
            contentText: "A".repeat(300),
            tags: ["engineering_other"],
            updatedAt: "2026-12-10T02:00:00.000Z",
          },
        },
        {
          key: "document:doc_rich_trashed",
          entityType: "document",
          entityId: "doc_rich_trashed",
          spaceId: spc1,
          scopeRootType: "document",
          scopeRootId: "doc_rich_trashed",
          syncSeq: 3,
          version: 1,
          updatedAt: "2026-12-10T03:00:00.000Z",
          data: {
            id: "doc_rich_trashed",
            spaceId: spc1,
            kind: "article",
            visibility: "user",
            trashedAt: "2026-12-10T03:05:00.000Z",
            title: "camelCaseDoc_v2 Trashed",
            contentText: "Should not appear in enriched search",
            tags: ["Engineering"],
            updatedAt: "2026-12-10T03:00:00.000Z",
          },
        },
        {
          key: "document:doc_rich_hidden",
          entityType: "document",
          entityId: "doc_rich_hidden",
          spaceId: spc1,
          scopeRootType: "document",
          scopeRootId: "doc_rich_hidden",
          syncSeq: 4,
          version: 1,
          updatedAt: "2026-12-10T04:00:00.000Z",
          data: {
            id: "doc_rich_hidden",
            spaceId: spc1,
            kind: "article",
            visibility: "system_hidden",
            title: "camelCaseDoc_v2 Hidden",
            contentText: "System hidden document",
            tags: ["Engineering"],
            updatedAt: "2026-12-10T04:00:00.000Z",
          },
        },
      ]);

      // Seed direct FTS rows even for trashed & hidden docs to prove SQL JOIN excludes them on e.* columns.
      await search.upsertDocuments([
        {
          id: asDocumentId("doc_rich_trashed"),
          spaceId: spc1,
          title: "camelCaseDoc_v2 Trashed",
          contentText: "camelCaseDoc_v2 trashed body",
          tags: ["Engineering"],
          updatedAt: "2026-12-10T03:00:00.000Z",
        },
        {
          id: asDocumentId("doc_rich_hidden"),
          spaceId: spc1,
          title: "camelCaseDoc_v2 Hidden",
          contentText: "camelCaseDoc_v2 hidden body",
          tags: ["Engineering"],
          updatedAt: "2026-12-10T04:00:00.000Z",
        },
      ]);

      // Confirm local_replica_fts holds augmented tokenized title (never to be surfaced in hit.title).
      const rawFts = await spyExecutor.get<{ readonly title: string }>(
        "SELECT title FROM local_replica_fts WHERE doc_id = ?",
        ["doc_rich_1"],
      );
      expect(rawFts?.title).toContain("camel case doc v 2");

      recordedSql.length = 0;
      const allHits = await search.searchEnriched("camelCaseDoc");
      expect(recordedSql.length).toBe(1);
      expect(recordedSql[0]).toContain("JOIN local_replica_entities e");
      expect(allHits.length).toBe(2);

      const first = allHits.find((h) => h.id === asDocumentId("doc_rich_1"));
      expect(first).toBeDefined();
      expect(first?.title).toBe("camelCaseDoc_v2 Canonical Title");
      expect(first?.slug).toBe("camel-case-doc-v2");
      expect(first?.kind).toBe("outline");
      expect(first?.excerpt).toBe("Explicit canonical excerpt");
      expect(first?.tags).toEqual(["#Engineering/Perf", "SQLite"]);
      expect(first?.spaceId).toBe(spc1);

      const second = allHits.find((h) => h.id === asDocumentId("doc_rich_fallback"));
      expect(second?.kind).toBe("article");
      expect(second?.slug).toBe("");
      expect(second?.excerpt.length).toBe(240);

      // Filters: spaceIds, kind, hierarchical tag (prefix match without sibling leakage)
      expect((await search.searchEnriched("camelCaseDoc", { spaceIds: [spc1] })).map((h) => h.id)).toEqual([
        asDocumentId("doc_rich_1"),
      ]);
      expect((await search.searchEnriched("camelCaseDoc", { kind: "outline" })).map((h) => h.id)).toEqual([
        asDocumentId("doc_rich_1"),
      ]);
      expect((await search.searchEnriched("camelCaseDoc", { kind: "clip" }))).toEqual([]);
      expect((await search.searchEnriched("camelCaseDoc", { tag: "#engineering" })).map((h) => h.id)).toEqual([
        asDocumentId("doc_rich_1"),
      ]);
      expect((await search.searchEnriched("camelCaseDoc", { tag: "engineering" })).map((h) => h.id)).toEqual([
        asDocumentId("doc_rich_1"),
      ]);

      // Empty spaceIds: [], limit <= 0, punctuation-only, empty query
      expect(await search.searchEnriched("camelCaseDoc", { spaceIds: [] })).toEqual([]);
      expect(await search.searchEnriched("camelCaseDoc", { limit: 0 })).toEqual([]);
      expect(await search.searchEnriched("!@#$%^&*()")).toEqual([]);
      expect(await search.searchEnriched("   ")).toEqual([]);

      // AbortSignal fail-closed
      const aborted = new AbortController();
      aborted.abort();
      let abortedError: unknown = null;
      try {
        await search.searchEnriched("camelCaseDoc", { signal: aborted.signal });
      } catch (err) {
        abortedError = err;
      }
      expect(abortedError).toBeInstanceOf(Error);
      expect((abortedError as Error).name).toBe("AbortError");
    } finally {
      db.close();
    }
  });

  test("hasAnyEntities runs O(1) LIMIT 1 check across empty, mismatched, and populated replica stores", async () => {
    const db = new Database(":memory:");
    const recordedSql: string[] = [];
    const baseExec = createBunSqliteExecutor(db);
    const spyExecutor: SqliteExecutor = {
      exec: (sql) => baseExec.exec(sql),
      run: (sql, params) => baseExec.run(sql, params),
      get<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
        recordedSql.push(sql);
        return baseExec.get<T>(sql, params);
      },
      all: (sql, params) => baseExec.all(sql, params),
    };

    try {
      const replica = new SqliteReplicaStore(spyExecutor);
      expect(await replica.hasAnyEntities()).toBe(false);
      expect(await replica.hasAnyEntities(["document"])).toBe(false);
      expect(await replica.hasAnyEntities([])).toBe(false);

      await replica.applyEntriesMonotonic([
        {
          key: "task:tsk_1",
          entityType: "task",
          entityId: "tsk_1",
          spaceId: asSpaceId("spc_1"),
          scopeRootType: "task",
          scopeRootId: "tsk_1",
          syncSeq: 1,
          version: 1,
          updatedAt: "2026-12-10T00:00:00.000Z",
          data: { id: "tsk_1", title: "Task Only" },
        },
      ]);

      recordedSql.length = 0;
      expect(await replica.hasAnyEntities(["document"])).toBe(false);
      expect(await replica.hasAnyEntities(["document", "task"])).toBe(true);
      expect(await replica.hasAnyEntities()).toBe(true);
      expect(await replica.hasAnyEntities([])).toBe(false);
      expect(recordedSql.every((sql) => /\bLIMIT 1\b/i.test(sql))).toBe(true);
    } finally {
      db.close();
    }
  });
});
