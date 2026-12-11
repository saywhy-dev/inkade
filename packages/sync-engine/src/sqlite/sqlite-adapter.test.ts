import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asEntityCommentId,
  asSpaceId,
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
      async transaction<T>(fn: () => Promise<T> | T): Promise<T> {
        db.exec("BEGIN IMMEDIATE");
        try {
          const result = await fn();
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
      kind: "document.update_content",
      entityId: brandedDocId,
      baseVersion: 1,
      contentMarkdown: markdown,
      contentSha256: "a".repeat(64),
    },
    status: "pending",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z",
    sentContentSnapshot: markdown,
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
    await replica.saveSearchIndexChunks("gen_1", 10, ["chunk_a", "chunk_b"]);

    expect((await search.search("离线同步")).length).toBe(1);
    expect((await replica.listAllEntities()).length).toBe(1);

    // Self-heal reset ONLY Replica Zone
    await replica.selfHealReset();

    expect(await replica.getMeta()).toBeNull();
    expect(await replica.listAllEntities()).toEqual([]);
    expect(await replica.loadSearchIndexChunks()).toBeNull();
    expect(await search.search("离线同步")).toEqual([]);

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
    expect(res1).toEqual({ appliedCount: 1, skippedStaleCount: 0 });

    const res2 = await replica.applyEntriesMonotonic([staleLowerVer, staleSameVerLowerSeq]);
    expect(res2).toEqual({ appliedCount: 0, skippedStaleCount: 2 });
    expect((await replica.getEntity("document", "doc_mono_1"))?.syncSeq).toBe(20);

    const res3 = await replica.applyEntriesMonotonic([newerSameVerHigherSeq]);
    expect(res3).toEqual({ appliedCount: 1, skippedStaleCount: 0 });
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
    expect(nodeRes).toEqual({ appliedCount: 0, skippedStaleCount: 1 });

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

    expect((await search.search("alpha_token")).length).toBe(1);
    const docDeleted = await replica.deleteByRoot("document", "doc_a1");
    expect(docDeleted).toBe(2); // doc_a1 + nod_a1
    expect(await replica.getEntity("outline_node", "nod_a1")).toBeNull();
    expect(await search.search("alpha_token")).toEqual([]);
    expect((await search.search("second_doc_marker")).length).toBe(1);

    const spaceDeleted = await replica.deleteByRoot("space", "spc_a");
    expect(spaceDeleted).toBe(2); // spc_a + doc_a2
    expect(await search.search("second_doc_marker")).toEqual([]);
    expect((await search.search("beta_token")).length).toBe(1);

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

    expect((await search.search("离线同步")).map((h) => h.id)).toEqual([asDocumentId("doc_fts_1")]);
    expect((await search.search("同步")).map((h) => h.id)).toEqual([asDocumentId("doc_fts_1")]);
    expect((await search.search("useDocumentDraft")).map((h) => h.id)).toEqual([
      asDocumentId("doc_fts_1"),
    ]);
    expect((await search.search("sqlite_fts")).map((h) => h.id)).toEqual([
      asDocumentId("doc_fts_1"),
    ]);

    // "Draft" hits both doc_fts_1 (via camelCase split + title boost) and doc_fts_2 (body)
    const draftHits = await search.search("Draft");
    expect(draftHits.map((h) => h.id)).toEqual([
      asDocumentId("doc_fts_1"),
      asDocumentId("doc_fts_2"),
    ]);

    // Space filtering
    expect(
      (await search.search("Draft", { spaceIds: [asSpaceId("spc_2")] })).map((h) => h.id),
    ).toEqual([asDocumentId("doc_fts_2")]);

    // Adversarial FTS5 operator & punctuation queries must never throw syntax errors
    expect(await search.search('C++ "foo-bar" OR (NOT baz*) AND title:hack NEAR/5 test')).toEqual([]);
    expect(await search.search('*** "" () --- ...')).toEqual([]);
    expect(await search.search("   ")).toEqual([]);

    // Snapshot export/import roundtrip
    const chunks = await search.exportChunks(512);
    await search.clear();
    expect((await search.getStats()).docCount).toBe(0);
    await search.importChunks(chunks);
    expect((await search.getStats()).docCount).toBe(2);
    expect((await search.search("离线同步")).map((h) => h.id)).toEqual([asDocumentId("doc_fts_1")]);

    // AbortSignal rejection
    const controller = new AbortController();
    controller.abort();
    let abortErr: unknown = null;
    try {
      await search.search("同步", { signal: controller.signal });
    } catch (err) {
      abortErr = err;
    }
    expect(abortErr).toBeInstanceOf(Error);
    expect((abortErr as Error).name).toBe("AbortError");

    db.close();
  });
});
