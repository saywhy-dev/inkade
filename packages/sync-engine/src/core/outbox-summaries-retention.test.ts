import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { asAttachmentId, asDocumentId, asEntityCommentId } from "@inkade/core";
import { refreshEngineState } from "./engine-lifecycle.ts";
import type { EngineRuntimeContext } from "./engine-types.ts";
import { MemoryOutboxStore } from "./memory-outbox-store.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";
import {
  DISMISSED_MERGE_REVIEW_RETENTION_MS,
  MAX_MERGE_REVIEWS_PER_DOCUMENT,
  selectMergeReviewsToPrune,
} from "./merge-review-retention.ts";
import {
  ensurePendingBlobColumns,
  initializeSqliteSyncSchema,
  SqliteOutboxStore,
  type SqliteExecutor,
} from "../sqlite-adapter.ts";
import type {
  AutoMergeReviewRecord,
  LocalPendingBlobRecord,
  SyncEngineState,
} from "../types/index.ts";

function createCountingExecutor(db: Database): {
  readonly executor: SqliteExecutor;
  readonly statements: string[];
} {
  const statements: string[] = [];
  const executor: SqliteExecutor = {
    exec(sql) {
      statements.push(sql);
      db.exec(sql);
    },
    run(sql, params) {
      statements.push(sql);
      const stmt = db.query(sql);
      const res = params && params.length > 0 ? stmt.run(...(params as never[])) : stmt.run();
      return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
    },
    get<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      statements.push(sql);
      const stmt = db.query<T, never[]>(sql);
      return (params && params.length > 0 ? stmt.get(...(params as never[])) : stmt.get()) ?? null;
    },
    all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      statements.push(sql);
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
  return { executor, statements };
}

function makeBlob(sizeBytes = 8): LocalPendingBlobRecord {
  return {
    attachmentId: asAttachmentId("att_summary_1"),
    documentId: asDocumentId("doc_summary_1"),
    filename: "clip.mp4",
    mimeType: "video/mp4",
    byteSize: sizeBytes,
    sha256: "b".repeat(64),
    bytes: new Uint8Array(sizeBytes).fill(7),
    status: "pending_upload",
    createdAt: "2026-01-01T00:00:00.000Z",
    orphanedAt: null,
  };
}

function makeReview(index: number, overrides?: Partial<AutoMergeReviewRecord>): AutoMergeReviewRecord {
  return {
    id: `mrev_${String(index).padStart(4, "0")}`,
    documentId: asDocumentId("doc_summary_1"),
    baseVersion: index,
    mergedVersion: index + 1,
    baseContentMarkdown: `# base ${index} ${"x".repeat(2048)}`,
    mergedContentMarkdown: `# merged ${index} ${"y".repeat(2048)}`,
    orphanedCommentIds: [asEntityCommentId(`cmt_${index}`)],
    mergedAt: new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString(),
    dismissed: false,
    ...overrides,
  };
}

function createFakeRefreshContext(
  outbox: MemoryOutboxStore,
  replica: MemoryReplicaStore,
): EngineRuntimeContext {
  const state = {
    started: true,
    online: true,
    phase: "idle" as const,
    isLeader: false,
    currentPushBatchSize: 100,
    lastSyncAt: null,
    lastError: null,
    quotaDegradedLevel: 0,
    droppedLegacyMutationsCount: 0,
    cachedMeta: null,
    cachedStateSnapshot: null,
    cachedCounts: {
      pendingCount: 0,
      inFlightCount: 0,
      conflictCount: 0,
      deadLetterCount: 0,
      pendingBlobCount: 0,
      mergeReviewCount: 0,
    },
  };
  return {
    replicaStore: replica,
    outboxStore: outbox,
    state,
    leaderElector: { isLeader: false, broadcast: () => undefined },
  } as unknown as EngineRuntimeContext;
}

describe("refreshEngineState reads payload-free summaries (S02-P2-1)", () => {
  test("upgrading a legacy SQLite local_pending_blobs table adds blob_storage_ref while preserving payload and summary reads", async () => {
    const db = new Database(":memory:");
    const { executor } = createCountingExecutor(db);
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
      CREATE TABLE local_merge_reviews (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL,
        base_version INTEGER NOT NULL,
        merged_version INTEGER NOT NULL,
        base_content_markdown TEXT NOT NULL,
        merged_content_markdown TEXT NOT NULL,
        orphaned_comment_ids_json TEXT NOT NULL,
        merged_at TEXT NOT NULL,
        dismissed INTEGER NOT NULL
      );
    `);
    const blob = makeBlob();
    await executor.run(
      `INSERT INTO local_pending_blobs (
        attachment_id, document_id, filename, mime_type, byte_size, sha256, bytes_blob, status, created_at, orphaned_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        blob.attachmentId,
        blob.documentId,
        blob.filename,
        blob.mimeType,
        blob.byteSize,
        blob.sha256,
        blob.bytes,
        blob.status,
        blob.createdAt,
        blob.orphanedAt,
      ],
    );
    const review = makeReview(1);
    await executor.run(
      `INSERT INTO local_merge_reviews (
        id, document_id, base_version, merged_version, base_content_markdown, merged_content_markdown, orphaned_comment_ids_json, merged_at, dismissed
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        review.id,
        review.documentId,
        review.baseVersion,
        review.mergedVersion,
        review.baseContentMarkdown,
        review.mergedContentMarkdown,
        JSON.stringify(review.orphanedCommentIds),
        review.mergedAt,
        review.dismissed ? 1 : 0,
      ],
    );

    await ensurePendingBlobColumns(executor);
    await initializeSqliteSyncSchema(executor);

    const outbox = new SqliteOutboxStore(executor, "ns_sqlite_upgrade");
    try {
      const blobs = await outbox.listPendingBlobSummaries();
      expect(blobs).toHaveLength(1);
      expect(blobs[0]?.attachmentId).toBe(asAttachmentId("att_summary_1"));
      expect(blobs[0]?.status).toBe("pending_upload");
      expect(await outbox.listMergeReviewSummaries()).toHaveLength(1);
      // Authoritative payload rows survive the incremental migration untouched.
      expect((await outbox.listPendingBlobs())[0]?.bytes.byteLength).toBe(8);
      expect((await outbox.listMergeReviews())[0]?.mergedVersion).toBe(2);
    } finally {
      await outbox.close();
      db.close();
    }
  });

  test("never calls the blob-bytes or merge-review-body readers", async () => {
    const outbox = new MemoryOutboxStore("ns_refresh");
    const replica = new MemoryReplicaStore("ns_refresh");
    await outbox.putPendingBlob(makeBlob(1024 * 1024));
    await outbox.putMergeReview(makeReview(1));

    const fullReads: string[] = [];
    const originalBlobs = outbox.listPendingBlobs.bind(outbox);
    const originalReviews = outbox.listMergeReviews.bind(outbox);
    outbox.listPendingBlobs = () => {
      fullReads.push("listPendingBlobs");
      return originalBlobs();
    };
    outbox.listMergeReviews = () => {
      fullReads.push("listMergeReviews");
      return originalReviews();
    };

    const ctx = createFakeRefreshContext(outbox, replica);
    await refreshEngineState(ctx, new Set(), () => ({}) as SyncEngineState);

    expect(fullReads).toEqual([]);
    expect(ctx.state.cachedCounts.pendingBlobCount).toBe(1);
    expect(ctx.state.cachedCounts.mergeReviewCount).toBe(1);
  });

  test("SQLite summaries never project the blob bytes or review bodies", async () => {
    const db = new Database(":memory:");
    const { executor, statements } = createCountingExecutor(db);
    await initializeSqliteSyncSchema(executor);
    const outbox = new SqliteOutboxStore(executor, "ns_summaries");
    await outbox.putPendingBlob(makeBlob());
    await outbox.putMergeReview(makeReview(1));

    statements.length = 0;
    const blobSummaries = await outbox.listPendingBlobSummaries();
    const reviewSummaries = await outbox.listMergeReviewSummaries();

    expect(blobSummaries).toEqual([
      {
        attachmentId: asAttachmentId("att_summary_1"),
        documentId: asDocumentId("doc_summary_1"),
        byteSize: 8,
        status: "pending_upload",
        createdAt: "2026-01-01T00:00:00.000Z",
        orphanedAt: null,
      },
    ]);
    expect(reviewSummaries).toHaveLength(1);
    expect("bytes" in (blobSummaries[0] as unknown as Record<string, unknown>)).toBe(false);
    expect(
      "mergedContentMarkdown" in (reviewSummaries[0] as unknown as Record<string, unknown>),
    ).toBe(false);
    const summarySql = statements.filter((sql) => sql.includes("local_pending_blobs"));
    expect(summarySql).toHaveLength(1);
    expect(summarySql[0]?.includes("bytes_blob")).toBe(false);
    const reviewSql = statements.filter((sql) => sql.includes("local_merge_reviews"));
    expect(reviewSql.some((sql) => sql.includes("merged_content_markdown"))).toBe(false);
  });

  test("SQLite summary updates/deletes stay consistent with full-body readers", async () => {
    const db = new Database(":memory:");
    const { executor } = createCountingExecutor(db);
    await initializeSqliteSyncSchema(executor);
    const outbox = new SqliteOutboxStore(executor, "ns_sqlite_summaries_crud");
    try {
      await outbox.putPendingBlob(makeBlob());
      await outbox.putMergeReview(makeReview(1));
      await outbox.updatePendingBlob(asAttachmentId("att_summary_1"), { status: "uploading" });
      expect((await outbox.listPendingBlobSummaries())[0]?.status).toBe("uploading");
      expect(await outbox.listMergeReviewSummaries()).toHaveLength(1);
      await outbox.deletePendingBlob(asAttachmentId("att_summary_1"));
      expect(await outbox.listPendingBlobSummaries()).toEqual([]);
      // Updating a deleted blob is a clean no-op and merge reviews remain intact.
      await outbox.updatePendingBlob(asAttachmentId("att_summary_1"), { status: "uploading" });
      expect(await outbox.listPendingBlobs()).toEqual([]);
      expect(await outbox.listMergeReviews()).toHaveLength(1);
    } finally {
      await outbox.close();
      db.close();
    }
  });
});

describe("bounded merge-review retention (S02-P2-5)", () => {
  test("keeps only the newest 5 reviews per document and hard-deletes the rest", async () => {
    const outbox = new MemoryOutboxStore("ns_reviews_mem");
    for (let i = 0; i < 9; i += 1) {
      await outbox.putMergeReview(makeReview(i));
    }
    const kept = await outbox.listMergeReviews();
    expect(kept).toHaveLength(MAX_MERGE_REVIEWS_PER_DOCUMENT);
    expect(kept.map((r) => r.mergedVersion).sort((a, b) => a - b)).toEqual([5, 6, 7, 8, 9]);
  });

  test("SQLite and Memory outboxes enforce the same per-document cap", async () => {
    const db = new Database(":memory:");
    const { executor } = createCountingExecutor(db);
    await initializeSqliteSyncSchema(executor);
    const sqliteOutbox = new SqliteOutboxStore(executor, "ns_reviews_sqlite");
    const memoryOutbox = new MemoryOutboxStore("ns_reviews_mem_parity");
    try {
      for (let i = 0; i < 8; i += 1) {
        await sqliteOutbox.putMergeReview(makeReview(i));
        await memoryOutbox.putMergeReview(makeReview(i));
      }
      const newestFive = [8, 7, 6, 5, 4];
      const sqliteKept = (await sqliteOutbox.listMergeReviews())
        .map((r) => r.mergedVersion)
        .sort((a, b) => b - a);
      expect(sqliteKept).toEqual(newestFive);
      const memKept = (await memoryOutbox.listMergeReviews())
        .map((r) => r.mergedVersion)
        .sort((a, b) => b - a);
      expect(memKept).toEqual(newestFive);
      // A different document keeps its own budget of 5.
      await sqliteOutbox.putMergeReview(makeReview(0, { documentId: asDocumentId("doc_other") }));
      expect(
        (await sqliteOutbox.listMergeReviews()).filter((r) => r.documentId === "doc_other"),
      ).toHaveLength(1);
    } finally {
      await sqliteOutbox.close();
      db.close();
    }
  });

  test("dismissed reviews older than the retention window are swept", async () => {
    const nowMs = Date.UTC(2026, 2, 1);
    const staleDismissed = makeReview(0, {
      dismissed: true,
      mergedAt: new Date(nowMs - DISMISSED_MERGE_REVIEW_RETENTION_MS - 60_000).toISOString(),
    });
    const freshDismissed = makeReview(1, {
      dismissed: true,
      mergedAt: new Date(nowMs - 60_000).toISOString(),
    });
    const kept = selectMergeReviewsToPrune([staleDismissed, freshDismissed], {
      documentId: "doc_summary_1",
      nowMs,
    });
    expect(kept).toEqual([staleDismissed.id]);

    const outbox = new MemoryOutboxStore("ns_reviews_age");
    const stale = Date.now() - DISMISSED_MERGE_REVIEW_RETENTION_MS - 60_000;
    await outbox.putMergeReview(
      makeReview(0, { dismissed: true, mergedAt: new Date(stale).toISOString() }),
    );
    // Writing it already sweeps it: a dismissed review past the window is never retained.
    expect(await outbox.listMergeReviews()).toEqual([]);
    await outbox.putMergeReview(makeReview(1, { mergedAt: new Date().toISOString() }));
    await outbox.dismissMergeReview("mrev_0001");
    const remaining = await outbox.listMergeReviews();
    expect(remaining.map((r) => r.id)).toEqual(["mrev_0001"]);
  });

  test("tie-breaks identical mergedAt by id and keeps dismissed reviews exactly at retention cutoff", () => {
    const nowMs = Date.UTC(2026, 2, 1);
    const exactCutoff = new Date(nowMs - DISMISSED_MERGE_REVIEW_RETENTION_MS).toISOString();
    const justBeforeCutoff = new Date(nowMs - DISMISSED_MERGE_REVIEW_RETENTION_MS - 1).toISOString();
    const sameTime = "2026-02-28T00:00:00.000Z";
    const tied = [
      makeReview(1, { id: "mrev_a", mergedAt: sameTime }),
      makeReview(2, { id: "mrev_c", mergedAt: sameTime }),
      makeReview(3, { id: "mrev_b", mergedAt: sameTime }),
      makeReview(4, { id: "mrev_f", mergedAt: sameTime }),
      makeReview(5, { id: "mrev_e", mergedAt: sameTime }),
      makeReview(6, { id: "mrev_d", mergedAt: sameTime }),
    ];
    expect(
      selectMergeReviewsToPrune(tied, { documentId: "doc_summary_1", nowMs }),
    ).toEqual(["mrev_a"]);

    const boundary = [
      makeReview(10, { id: "mrev_exact", dismissed: true, mergedAt: exactCutoff }),
      makeReview(11, { id: "mrev_expired", dismissed: true, mergedAt: justBeforeCutoff }),
      makeReview(12, { id: "mrev_active_old", dismissed: false, mergedAt: justBeforeCutoff }),
      makeReview(13, { id: "mrev_invalid_ts", dismissed: true, mergedAt: "not-a-date" }),
    ];
    expect(
      selectMergeReviewsToPrune(boundary, { documentId: "doc_other", nowMs }),
    ).toEqual(["mrev_expired"]);
  });
});

describe("MemoryOutboxStore core boundary invariants (Slice 5.1b-1)", () => {
  const DOC_ID = asDocumentId("doc_mem_outbox_bounds");

  function makeOutboxRecord(
    mutationId: string,
    clientSeq: number,
    status: "pending" | "in_flight" | "conflict" | "blocked_by_dependency" = "pending",
  ) {
    return {
      mutationId,
      clientId: "cli_mem_bounds",
      clientSeq,
      partitionKey: `doc:${DOC_ID}`,
      groupId: null,
      dependsOn: [],
      op: {
        op: "object.patch" as const,
        entityType: "document" as const,
        entityId: DOC_ID,
        patch: { title: `t-${clientSeq}` },
      },
      status,
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    };
  }

  test("updateMutation returns null without invoking updater when mutationId is missing", async () => {
    const outbox = new MemoryOutboxStore("ns_mem_update_missing");
    let called = false;
    const updated = await outbox.updateMutation("mut_nonexistent", (prev) => {
      called = true;
      return prev;
    });
    expect(updated).toBeNull();
    expect(called).toBe(false);

    await outbox.enqueue(makeOutboxRecord("mut_present", 1));
    const existing = await outbox.updateMutation("mut_present", (prev) => ({
      ...prev,
      retryCount: prev.retryCount + 1,
    }));
    expect(existing?.retryCount).toBe(1);
  });

  test("diagnostic ring buffer retains exactly 50 entries and evicts oldest on the 51st", async () => {
    const outbox = new MemoryOutboxStore("ns_mem_diag_ring");
    for (let i = 1; i <= 50; i += 1) {
      await outbox.appendDiagnostic({
        id: `diag_${i}`,
        timestamp: `2026-01-01T00:00:${String(i % 60).padStart(2, "0")}.000Z`,
        level: "info",
        phase: "push",
        message: `msg_${i}`,
      });
    }
    const atCap = await outbox.listDiagnostics();
    expect(atCap).toHaveLength(50);
    expect(atCap[0]?.id).toBe("diag_1");
    expect(atCap[49]?.id).toBe("diag_50");

    await outbox.appendDiagnostic({
      id: "diag_51",
      timestamp: "2026-01-01T00:01:00.000Z",
      level: "warn",
      phase: "push",
      message: "msg_51",
    });
    const afterCap = await outbox.listDiagnostics();
    expect(afterCap).toHaveLength(50);
    expect(afterCap[0]?.id).toBe("diag_2");
    expect(afterCap[49]?.id).toBe("diag_51");
  });

  test("getPendingCount counts only pending records across mixed outbox statuses", async () => {
    const outbox = new MemoryOutboxStore("ns_mem_pending_count");
    await outbox.enqueue(makeOutboxRecord("m_pending_1", 1, "pending"));
    await outbox.enqueue(makeOutboxRecord("m_inflight_1", 2, "in_flight"));
    await outbox.enqueue(makeOutboxRecord("m_conflict_1", 3, "conflict"));
    await outbox.enqueue(makeOutboxRecord("m_blocked_1", 4, "blocked_by_dependency"));
    await outbox.enqueue(makeOutboxRecord("m_pending_2", 5, "pending"));
    expect(await outbox.getPendingCount()).toBe(2);
  });

  test("pruneRpcDedup keeps monotonic prunedBeforeMs watermark and prunes inclusively at cutoff", async () => {
    const outbox = new MemoryOutboxStore("ns_mem_rpc_dedup_prune");
    await outbox.putRpcDedup({
      requestId: "req_1000",
      sessionGeneration: 1,
      resultJson: "{}",
      createdAt: 1000,
    });
    await outbox.putRpcDedup({
      requestId: "req_1001",
      sessionGeneration: 1,
      resultJson: "{}",
      createdAt: 1001,
    });
    await outbox.putRpcDedup({
      requestId: "req_2500",
      sessionGeneration: 1,
      resultJson: "{}",
      createdAt: 2500,
    });

    const deletedFirst = await outbox.pruneRpcDedup(1000);
    expect(deletedFirst).toBe(1);
    expect(await outbox.getRpcDedup("req_1000")).toBeNull();
    expect(await outbox.getRpcDedup("req_1001")).not.toBeNull();
    expect(await outbox.getRpcDedupPrunedBeforeMs()).toBe(1000);

    // Lower cutoff must never regress the recorded watermark.
    const deletedLower = await outbox.pruneRpcDedup(500);
    expect(deletedLower).toBe(0);
    expect(await outbox.getRpcDedupPrunedBeforeMs()).toBe(1000);

    // Higher cutoff advances the watermark monotonically.
    const deletedHigher = await outbox.pruneRpcDedup(1500);
    expect(deletedHigher).toBe(1);
    expect(await outbox.getRpcDedup("req_1001")).toBeNull();
    expect(await outbox.getRpcDedup("req_2500")).not.toBeNull();
    expect(await outbox.getRpcDedupPrunedBeforeMs()).toBe(1500);
  });
});
