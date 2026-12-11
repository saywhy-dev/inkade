import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { asAttachmentId, asDocumentId, asEntityCommentId } from "@inkade/core";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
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
  initializeSqliteSyncSchema,
  SqliteOutboxStore,
  type SqliteExecutor,
} from "../sqlite-adapter.ts";
import { DexieOutboxStore } from "../idb/outbox-db.ts";
import { buildOutboxDatabaseName } from "../idb/outbox-schema.ts";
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
  test("upgrading a v1 IndexedDB outbox backfills the payload-free summary tables", async () => {
    const factory = new IDBFactory();
    const namespace = "ns_idb_v1_upgrade";
    await seedV1OutboxDatabase(factory, buildOutboxDatabaseName(namespace));

    const outbox = new DexieOutboxStore(namespace, { indexedDB: factory, IDBKeyRange });
    try {
      const blobs = await outbox.listPendingBlobSummaries();
      expect(blobs).toHaveLength(1);
      expect(blobs[0]?.attachmentId).toBe(asAttachmentId("att_summary_1"));
      expect(blobs[0]?.status).toBe("pending_upload");
      expect(await outbox.listMergeReviewSummaries()).toHaveLength(1);
      // The authoritative payload rows survive the upgrade untouched.
      expect((await outbox.listPendingBlobs())[0]?.bytes.byteLength).toBe(8);
      expect((await outbox.listMergeReviews())[0]?.mergedVersion).toBe(2);
    } finally {
      await outbox.close();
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

  test("IndexedDB summaries are served from payload-free mirror tables", async () => {
    const outbox = new DexieOutboxStore("ns_idb_summaries", {
      indexedDB: new IDBFactory(),
      IDBKeyRange,
    });
    try {
      await outbox.putPendingBlob(makeBlob());
      await outbox.putMergeReview(makeReview(1));
      await outbox.updatePendingBlob(asAttachmentId("att_summary_1"), { status: "uploading" });
      expect((await outbox.listPendingBlobSummaries())[0]?.status).toBe("uploading");
      expect(await outbox.listMergeReviewSummaries()).toHaveLength(1);
      await outbox.deletePendingBlob(asAttachmentId("att_summary_1"));
      expect(await outbox.listPendingBlobSummaries()).toEqual([]);
      // The full-body readers still see the authoritative rows.
      await outbox.updatePendingBlob(asAttachmentId("att_summary_1"), { status: "uploading" });
      expect(await outbox.listPendingBlobs()).toEqual([]);
      expect(await outbox.listMergeReviews()).toHaveLength(1);
    } finally {
      await outbox.close();
    }
  });
});

async function seedV1OutboxDatabase(factory: IDBFactory, dbName: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    // Dexie multiplies declared schema versions by 10, so native version 10 == Dexie verno 1.
    const req = factory.open(dbName, 10);
    req.onupgradeneeded = () => {
      const db = req.result;
      const mutations = db.createObjectStore("outbox_mutations", { keyPath: "mutationId" });
      mutations.createIndex("clientSeq", "clientSeq");
      mutations.createIndex("status", "status");
      mutations.createIndex("partitionKey", "partitionKey");
      mutations.createIndex("[partitionKey+clientSeq]", ["partitionKey", "clientSeq"]);
      mutations.createIndex("nextRetryAt", "nextRetryAt");

      const deadLetters = db.createObjectStore("dead_letters", { keyPath: "mutationId" });
      deadLetters.createIndex("failedAt", "failedAt");
      deadLetters.createIndex("partitionKey", "partitionKey");

      const blobs = db.createObjectStore("local_pending_blobs", { keyPath: "attachmentId" });
      blobs.createIndex("documentId", "documentId");
      blobs.createIndex("status", "status");
      blobs.createIndex("orphanedAt", "orphanedAt");
      blobs.createIndex("createdAt", "createdAt");
      blobs.put(makeBlob());

      const diagnostics = db.createObjectStore("sync_diagnostics_log", {
        keyPath: "seq",
        autoIncrement: true,
      });
      diagnostics.createIndex("id", "id");
      diagnostics.createIndex("timestamp", "timestamp");
      diagnostics.createIndex("phase", "phase");

      const reviews = db.createObjectStore("merge_reviews", { keyPath: "id" });
      reviews.createIndex("documentId", "documentId");
      reviews.createIndex("dismissed", "dismissed");
      reviews.createIndex("mergedAt", "mergedAt");
      reviews.put(makeReview(1));

      const aliases = db.createObjectStore("client_aliases", {
        keyPath: ["entityType", "clientEntityId"],
      });
      aliases.createIndex("entityType", "entityType");
      aliases.createIndex("canonicalEntityId", "canonicalEntityId");

      db.createObjectStore("outbox_meta", { keyPath: "key" });
    };
    req.onsuccess = () => {
      req.result.close();
      resolve();
    };
    req.onerror = () => reject(req.error ?? new Error("v1 seed failed"));
  });
}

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

  test("SQLite and IndexedDB enforce the same per-document cap", async () => {
    const db = new Database(":memory:");
    const { executor } = createCountingExecutor(db);
    await initializeSqliteSyncSchema(executor);
    const sqliteOutbox = new SqliteOutboxStore(executor, "ns_reviews_sqlite");
    const dexieOutbox = new DexieOutboxStore("ns_reviews_idb", {
      indexedDB: new IDBFactory(),
      IDBKeyRange,
    });
    try {
      for (let i = 0; i < 8; i += 1) {
        await sqliteOutbox.putMergeReview(makeReview(i));
        await dexieOutbox.putMergeReview(makeReview(i));
      }
      const newestFive = [8, 7, 6, 5, 4];
      const sqliteKept = (await sqliteOutbox.listMergeReviews())
        .map((r) => r.mergedVersion)
        .sort((a, b) => b - a);
      expect(sqliteKept).toEqual(newestFive);
      const idbKept = (await dexieOutbox.listMergeReviews())
        .map((r) => r.mergedVersion)
        .sort((a, b) => b - a);
      expect(idbKept).toEqual(newestFive);
      // A different document keeps its own budget of 5.
      await sqliteOutbox.putMergeReview(makeReview(0, { documentId: asDocumentId("doc_other") }));
      expect(
        (await sqliteOutbox.listMergeReviews()).filter((r) => r.documentId === "doc_other"),
      ).toHaveLength(1);
    } finally {
      await dexieOutbox.close();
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
});
