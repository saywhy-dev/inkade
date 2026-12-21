import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asEntityCommentId,
  asWorkspaceId,
  computeSyncNamespaceId,
  LEGACY_LOCAL_SYNC_STORAGE_VERSION,
  parseStorageMigrationRecord,
  sha256Hex,
  shouldResumeStorageMigrationForward,
  type AttachmentId,
} from "@inkade/core";
import { computeSyncNamespace } from "../core/namespace.ts";
import {
  assertSyncStorageWriterCurrent,
  discoverSyncStorageSourceNamespaces,
  initializeSqliteSyncSchema,
  runSyncSqliteStorageMigration,
  SqliteOutboxStore,
  SyncStorageMigrationError,
  type ExternalBlobStorage,
  type SqliteExecutor,
  type SyncStorageMigrationPointerStore,
  type SyncStorageMigrationStageHookEvent,
} from "../sqlite-adapter.ts";
import type { LocalPendingBlobRecord, OutboxMutationRecord } from "../types/index.ts";

const WS_ID = asWorkspaceId("ws_mig_engine");
const DOC_ID = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5VB1");
const INLINE_ATT_ID = asAttachmentId("att_01ARZ3NDEKTSV4RRFFQ69G5VB2");
const SIDECAR_ATT_ID = asAttachmentId("att_01ARZ3NDEKTSV4RRFFQ69G5VB3");
const CMT_ID = asEntityCommentId("cmt_01ARZ3NDEKTSV4RRFFQ69G5VB4");

function createBunSqliteExecutor(db: Database): SqliteExecutor {
  const executor: SqliteExecutor = {
    exec(sql) {
      db.exec(sql);
    },
    run(sql, params) {
      const stmt = db.query(sql);
      const res = params && params.length > 0 ? stmt.run(...(params as string[])) : stmt.run();
      return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
    },
    get<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, string[]>(sql);
      return (params && params.length > 0 ? stmt.get(...(params as string[])) : stmt.get()) ?? null;
    },
    all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, string[]>(sql);
      return params && params.length > 0 ? stmt.all(...(params as string[])) : stmt.all();
    },
  };
  return executor;
}

class MemorySidecarBlobStorage implements ExternalBlobStorage {
  readonly blobs = new Map<string, Uint8Array>();
  failNextPutWith: Error | null = null;
  putCount = 0;

  put(namespace: string, attachmentId: AttachmentId, bytes: Uint8Array): Promise<string> {
    this.putCount += 1;
    if (this.failNextPutWith) {
      const err = this.failNextPutWith;
      this.failNextPutWith = null;
      return Promise.reject(err);
    }
    const ref = `${namespace}/${attachmentId}`;
    this.blobs.set(ref, new Uint8Array(bytes));
    return Promise.resolve(ref);
  }

  get(ref: string): Promise<Uint8Array> {
    const found = this.blobs.get(ref);
    if (!found) return Promise.reject(new Error(`Missing sidecar blob: ${ref}`));
    return Promise.resolve(new Uint8Array(found));
  }

  delete(ref: string): Promise<void> {
    this.blobs.delete(ref);
    return Promise.resolve();
  }

  clearNamespace(namespace: string): Promise<void> {
    const prefix = `${namespace}/`;
    for (const key of [...this.blobs.keys()]) {
      if (key.startsWith(prefix)) this.blobs.delete(key);
    }
    return Promise.resolve();
  }
}

class MemoryPointerStore implements SyncStorageMigrationPointerStore {
  record: string | null = null;
  activeNamespace: string;
  writerGeneration = 0;
  readonly recordHistory: string[] = [];

  constructor(initialNamespace: string) {
    this.activeNamespace = initialNamespace;
  }

  readRecord(): Promise<string | null> {
    return Promise.resolve(this.record);
  }

  writeRecord(serialized: string): Promise<void> {
    this.record = serialized;
    this.recordHistory.push(serialized);
    return Promise.resolve();
  }

  readActiveNamespace(): Promise<string | null> {
    return Promise.resolve(this.activeNamespace);
  }

  writeActiveNamespace(namespace: string): Promise<void> {
    this.activeNamespace = namespace;
    return Promise.resolve();
  }

  readWriterGeneration(): Promise<number> {
    return Promise.resolve(this.writerGeneration);
  }

  writeWriterGeneration(generation: number): Promise<void> {
    this.writerGeneration = generation;
    return Promise.resolve();
  }
}

function makeMutation(): OutboxMutationRecord {
  return {
    mutationId: "mut_engine_mig_1",
    clientId: "cli_engine_v3",
    clientSeq: 7,
    partitionKey: `doc:${DOC_ID}`,
    groupId: null,
    dependsOn: [],
    op: {
      op: "object.patch",
      entityType: "document",
      entityId: DOC_ID,
      expectedVersion: 1,
      patch: { title: "Migrated v4 title" },
    },
    status: "pending",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    conflictDetail: null,
  };
}

async function seedSourceDb(
  db: Database,
  namespace: string,
  sidecars: MemorySidecarBlobStorage,
): Promise<{ readonly inlineBytes: Uint8Array; readonly sidecarBytes: Uint8Array }> {
  const exec = createBunSqliteExecutor(db);
  await initializeSqliteSyncSchema(exec);
  const store = new SqliteOutboxStore(exec, namespace, {
    externalBlobStorage: sidecars,
    externalBlobSpilloverBytes: 64,
  });
  await store.enqueue(makeMutation());
  await store.putDeadLetter({
    mutationId: "mut_engine_dlq_1",
    clientId: "cli_engine_v3",
    clientSeq: 8,
    partitionKey: `doc:${DOC_ID}`,
    dependsOn: [],
    op: {
      op: "object.patch",
      entityType: "document",
      entityId: DOC_ID,
      expectedVersion: 1,
      patch: { title: "DLQ entry" },
    },
    errorCode: "VALIDATION_ERROR",
    errorMessage: "bad field",
    failedAt: "2026-12-20T01:00:00.000Z",
    retryable: false,
  });
  await store.putAlias("document", "doc_tmp_1", DOC_ID);
  await store.putMergeReview({
    id: "mr_1",
    documentId: DOC_ID,
    baseVersion: 1,
    mergedVersion: 2,
    baseContentMarkdown: "base",
    mergedContentMarkdown: "merged",
    orphanedCommentIds: [CMT_ID],
    mergedAt: "2026-12-20T02:00:00.000Z",
    dismissed: false,
  });
  await store.appendDiagnostic({
    id: "diag_1",
    timestamp: "2026-12-20T03:00:00.000Z",
    level: "warn",
    phase: "push",
    message: "diagnostic preserved",
    detail: { code: "retry" },
  });
  const inlineBytes = new TextEncoder().encode("small-inline");
  const sidecarBytes = new Uint8Array(256).map((_, idx) => (idx * 31) & 0xff);
  const inlineBlob: LocalPendingBlobRecord = {
    attachmentId: INLINE_ATT_ID,
    documentId: DOC_ID,
    filename: "inline.txt",
    mimeType: "text/plain",
    byteSize: inlineBytes.byteLength,
    sha256: sha256Hex(inlineBytes),
    bytes: inlineBytes,
    status: "pending_upload",
    createdAt: "2026-12-20T04:00:00.000Z",
    orphanedAt: null,
  };
  const sidecarBlob: LocalPendingBlobRecord = {
    attachmentId: SIDECAR_ATT_ID,
    documentId: DOC_ID,
    filename: "sidecar.bin",
    mimeType: "application/octet-stream",
    byteSize: sidecarBytes.byteLength,
    sha256: sha256Hex(sidecarBytes),
    bytes: sidecarBytes,
    status: "pending_upload",
    createdAt: "2026-12-20T04:01:00.000Z",
    orphanedAt: null,
  };
  await store.putPendingBlob(inlineBlob);
  await store.putPendingBlob(sidecarBlob);
  await exec.run(
    "INSERT INTO local_outbox_meta (key, value_text) VALUES ('client_seq', '8'), ('client_id', 'cli_engine_v3')",
  );
  await exec.run(
    "INSERT INTO local_rpc_dedup (request_id, session_generation, result_json, created_at) VALUES ('req_1', 2, '{\"ok\":true}', 1000)",
  );
  return { inlineBytes, sidecarBytes };
}

describe("sync-engine SQLite six-stage v3->v4 storage migration", () => {
  test("discovers both 32-hex and 24-hex v3 source namespaces (DEC-3)", () => {
    const discovered = discoverSyncStorageSourceNamespaces({
      serverIdentity: "https://Notes.Example.com/",
      workspaceId: WS_ID,
      principalId: "usr_1",
      storageVersion: LEGACY_LOCAL_SYNC_STORAGE_VERSION,
    });
    const expected32 = computeSyncNamespaceId(
      "https://Notes.Example.com/",
      WS_ID,
      "usr_1",
      LEGACY_LOCAL_SYNC_STORAGE_VERSION,
    );
    const expected24 = computeSyncNamespace({
      serverOrigin: "https://Notes.Example.com/",
      serverInstanceId: "https://Notes.Example.com/",
      workspaceId: WS_ID,
      principalId: "usr_1",
      storageVersion: LEGACY_LOCAL_SYNC_STORAGE_VERSION,
    });
    expect(discovered).toEqual([expected32, expected24]);
    expect(expected32).toHaveLength(32);
    expect(expected24).toHaveLength(24);
  });

  test("executes all 6 stages preserving mutationId, clientSeq, clientIdHash, sidecar blobs, and strict v4 outbox nulls", async () => {
    const v3Db = new Database(":memory:");
    const v4Db = new Database(":memory:");
    const v3Ns = "a".repeat(32);
    const v4Ns = "b".repeat(32);
    const sidecars = new MemorySidecarBlobStorage();
    const { sidecarBytes } = await seedSourceDb(v3Db, v3Ns, sidecars);
    const pointer = new MemoryPointerStore(v3Ns);
    const stages: SyncStorageMigrationStageHookEvent[] = [];
    const cleanedSourceNamespaces: string[] = [];

    const result = await runSyncSqliteStorageMigration({
      fromNamespace: v3Ns,
      toNamespace: v4Ns,
      fromStorageVersion: 3,
      toStorageVersion: 4,
      sourceExecutor: createBunSqliteExecutor(v3Db),
      targetExecutor: createBunSqliteExecutor(v4Db),
      sourceBlobStorage: sidecars,
      targetBlobStorage: sidecars,
      pointerStore: pointer,
      clientId: "cli_engine_v3",
      cleanupSource: (ns) => {
        cleanedSourceNamespaces.push(ns);
        return sidecars.clearNamespace(ns);
      },
      onStage: (stage) => {
        stages.push(stage);
      },
    });

    expect(result.status).toBe("migrated");
    expect(result.record.surface).toBe("sync_engine");
    expect(result.record.phase).toBe("completed");
    expect(result.record.committedAt).not.toBeNull();
    expect(result.record.completedAt).not.toBeNull();
    expect(result.record.clientIdHash).toBe(sha256Hex("cli_engine_v3"));
    expect(cleanedSourceNamespaces).toEqual([v3Ns]);
    expect(pointer.activeNamespace).toBe(v4Ns);

    const parsedPhases = pointer.recordHistory.map((raw) => {
      const parsed = parseStorageMigrationRecord(raw);
      return parsed?.ok ? parsed.value.phase : "invalid";
    });
    expect(parsedPhases).toEqual([
      "preparing",
      "copying",
      "reconciling",
      "committed",
      "verified",
      "completed",
    ]);

    const targetStore = new SqliteOutboxStore(createBunSqliteExecutor(v4Db), v4Ns, {
      externalBlobStorage: sidecars,
      externalBlobSpilloverBytes: 64,
    });
    const muts = await targetStore.listMutations();
    expect(muts).toHaveLength(1);
    expect(muts[0]?.mutationId).toBe("mut_engine_mig_1");
    expect(muts[0]?.clientSeq).toBe(7);
    expect(muts[0]?.groupId).toBeNull();
    expect(muts[0]?.derivedFromMutationId).toBeNull();
    expect(muts[0]?.sentContentSnapshot).toBeNull();
    expect(muts[0]?.lastErrorCode).toBeNull();
    expect(muts[0]?.lastErrorMessage).toBeNull();
    expect(muts[0]?.conflictDetail).toBeNull();

    const dlqs = await targetStore.listDeadLetters();
    expect(dlqs).toHaveLength(1);
    expect(dlqs[0]?.clientSeq).toBe(8);
    expect(await targetStore.listAliases()).toHaveLength(1);
    expect(await targetStore.listMergeReviews()).toHaveLength(1);
    expect(await targetStore.listDiagnostics()).toHaveLength(1);

    const migratedSidecar = await targetStore.getPendingBlob(SIDECAR_ATT_ID);
    expect(migratedSidecar?.sha256).toBe(sha256Hex(sidecarBytes));
    expect(migratedSidecar?.bytes).toEqual(sidecarBytes);
    expect(stages.includes("after_pointer_switch")).toBe(true);
    expect(sidecars.blobs.has(`${v3Ns}/${SIDECAR_ATT_ID}`)).toBe(false);
    expect(sidecars.blobs.has(`${v4Ns}/${SIDECAR_ATT_ID}`)).toBe(true);
  });

  test("Fault 1 (crash recovery): pre-commit crashes retain v3; post-commit crashes resume forward without rollback", async () => {
    const preCommitCrashes: readonly SyncStorageMigrationStageHookEvent[] = [
      "after_copy",
      "after_reconcile",
    ];
    for (const crashAt of preCommitCrashes) {
      const v3Db = new Database(":memory:");
      const v4Db = new Database(":memory:");
      const v3Ns = "c".repeat(24);
      const v4Ns = "d".repeat(32);
      const sidecars = new MemorySidecarBlobStorage();
      await seedSourceDb(v3Db, v3Ns, sidecars);
      const pointer = new MemoryPointerStore(v3Ns);
      let cleaned = false;

      let crashErr: unknown = null;
      try {
        await runSyncSqliteStorageMigration({
          fromNamespace: v3Ns,
          toNamespace: v4Ns,
          sourceExecutor: createBunSqliteExecutor(v3Db),
          targetExecutor: createBunSqliteExecutor(v4Db),
          sourceBlobStorage: sidecars,
          targetBlobStorage: sidecars,
          pointerStore: pointer,
          clientId: "cli_engine_v3",
          cleanupSource: () => {
            cleaned = true;
            return Promise.resolve();
          },
          onStage: (stage) => {
            if (stage === crashAt) throw new Error(`simulated crash at ${crashAt}`);
          },
        });
      } catch (err) {
        crashErr = err;
      }
      expect(crashErr).toBeInstanceOf(Error);
      expect((crashErr as Error).message).toContain(`simulated crash at ${crashAt}`);

      expect(pointer.activeNamespace).toBe(v3Ns);
      expect(cleaned).toBe(false);
      const parsed = parseStorageMigrationRecord(pointer.record);
      expect(parsed?.ok && parsed.value.phase).toBe("aborted");
      expect(sidecars.blobs.has(`${v4Ns}/${SIDECAR_ATT_ID}`)).toBe(false);
      expect(sidecars.blobs.has(`${v3Ns}/${SIDECAR_ATT_ID}`)).toBe(true);
    }

    const postCommitCrashes: readonly SyncStorageMigrationStageHookEvent[] = [
      "after_commit_record",
      "after_pointer_switch",
      "after_verify",
      "after_cleanup",
    ];
    for (const crashAt of postCommitCrashes) {
      const v3Db = new Database(":memory:");
      const v4Db = new Database(":memory:");
      const v3Ns = "e".repeat(32);
      const v4Ns = "f".repeat(32);
      const sidecars = new MemorySidecarBlobStorage();
      await seedSourceDb(v3Db, v3Ns, sidecars);
      const pointer = new MemoryPointerStore(v3Ns);

      let crashErr: unknown = null;
      try {
        await runSyncSqliteStorageMigration({
          fromNamespace: v3Ns,
          toNamespace: v4Ns,
          sourceExecutor: createBunSqliteExecutor(v3Db),
          targetExecutor: createBunSqliteExecutor(v4Db),
          sourceBlobStorage: sidecars,
          targetBlobStorage: sidecars,
          pointerStore: pointer,
          clientId: "cli_engine_v3",
          cleanupSource: () => sidecars.clearNamespace(v3Ns),
          onStage: (stage) => {
            if (stage === crashAt) throw new Error(`simulated crash at ${crashAt}`);
          },
        });
      } catch (err) {
        crashErr = err;
      }
      expect(crashErr).toBeInstanceOf(Error);
      expect((crashErr as Error).message).toContain(`simulated crash at ${crashAt}`);

      const midRecord = parseStorageMigrationRecord(pointer.record);
      expect(midRecord?.ok).toBe(true);
      if (midRecord?.ok) {
        expect(shouldResumeStorageMigrationForward(midRecord.value)).toBe(true);
      }

      const resumed = await runSyncSqliteStorageMigration({
        fromNamespace: v3Ns,
        toNamespace: v4Ns,
        sourceExecutor: createBunSqliteExecutor(v3Db),
        targetExecutor: createBunSqliteExecutor(v4Db),
        sourceBlobStorage: sidecars,
        targetBlobStorage: sidecars,
        pointerStore: pointer,
        clientId: "cli_engine_v3",
        cleanupSource: () => sidecars.clearNamespace(v3Ns),
      });
      expect(resumed.status).toBe("resumed_completed");
      expect(resumed.record.phase).toBe("completed");
      expect(pointer.activeNamespace).toBe(v4Ns);
      expect(sidecars.blobs.has(`${v3Ns}/${SIDECAR_ATT_ID}`)).toBe(false);
    }
  });

  test("Fault 2 (ENOSPC / QuotaExceededError): aborts cleanly, deletes partial v4 sidecars, leaves v3 intact", async () => {
    const v3Db = new Database(":memory:");
    const v4Db = new Database(":memory:");
    const v3Ns = "1".repeat(32);
    const v4Ns = "2".repeat(32);
    const sidecars = new MemorySidecarBlobStorage();
    await seedSourceDb(v3Db, v3Ns, sidecars);
    sidecars.failNextPutWith = Object.assign(new Error("ENOSPC: no space left on device"), {
      name: "QuotaExceededError",
      code: "ENOSPC",
    });
    const pointer = new MemoryPointerStore(v3Ns);

    let caught: unknown = null;
    try {
      await runSyncSqliteStorageMigration({
        fromNamespace: v3Ns,
        toNamespace: v4Ns,
        sourceExecutor: createBunSqliteExecutor(v3Db),
        targetExecutor: createBunSqliteExecutor(v4Db),
        sourceBlobStorage: sidecars,
        targetBlobStorage: sidecars,
        pointerStore: pointer,
        clientId: "cli_engine_v3",
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(SyncStorageMigrationError);
    expect((caught as SyncStorageMigrationError).code).toBe("QUOTA_EXCEEDED");
    expect(pointer.activeNamespace).toBe(v3Ns);
    expect(sidecars.blobs.has(`${v3Ns}/${SIDECAR_ATT_ID}`)).toBe(true);
    expect(sidecars.blobs.has(`${v4Ns}/${SIDECAR_ATT_ID}`)).toBe(false);
    const targetStore = new SqliteOutboxStore(createBunSqliteExecutor(v4Db), v4Ns);
    expect(await targetStore.listMutations()).toHaveLength(0);
    const v3Store = new SqliteOutboxStore(createBunSqliteExecutor(v3Db), v3Ns, {
      externalBlobStorage: sidecars,
    });
    expect(await v3Store.listMutations()).toHaveLength(1);
  });

  test("Fault 3 (concurrency) & Fault 4 (stale writer): serializes concurrent runs and rejects stale writerGeneration", async () => {
    const v3Db = new Database(":memory:");
    const v4Db = new Database(":memory:");
    const v3Ns = "3".repeat(32);
    const v4Ns = "4".repeat(32);
    const sidecars = new MemorySidecarBlobStorage();
    await seedSourceDb(v3Db, v3Ns, sidecars);
    const pointer = new MemoryPointerStore(v3Ns);

    const [first, second] = await Promise.all([
      runSyncSqliteStorageMigration({
        fromNamespace: v3Ns,
        toNamespace: v4Ns,
        sourceExecutor: createBunSqliteExecutor(v3Db),
        targetExecutor: createBunSqliteExecutor(v4Db),
        sourceBlobStorage: sidecars,
        targetBlobStorage: sidecars,
        pointerStore: pointer,
        clientId: "cli_engine_v3",
        cleanupSource: () => sidecars.clearNamespace(v3Ns),
      }),
      runSyncSqliteStorageMigration({
        fromNamespace: v3Ns,
        toNamespace: v4Ns,
        sourceExecutor: createBunSqliteExecutor(v3Db),
        targetExecutor: createBunSqliteExecutor(v4Db),
        sourceBlobStorage: sidecars,
        targetBlobStorage: sidecars,
        pointerStore: pointer,
        clientId: "cli_engine_v3",
        cleanupSource: () => sidecars.clearNamespace(v3Ns),
      }),
    ]);

    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual(["already_completed", "migrated"]);
    expect(pointer.writerGeneration).toBe(1);
    expect(first.record.clientIdHash).toBe(second.record.clientIdHash);

    let staleErr1: unknown = null;
    try {
      await assertSyncStorageWriterCurrent({
        pointerStore: pointer,
        expectedGeneration: 0,
        expectedNamespace: v3Ns,
      });
    } catch (err) {
      staleErr1 = err;
    }
    expect(staleErr1).toBeInstanceOf(SyncStorageMigrationError);
    expect((staleErr1 as SyncStorageMigrationError).code).toBe("STALE_WRITER");

    const v3Db2 = new Database(":memory:");
    const v4Db2 = new Database(":memory:");
    const pointer2 = new MemoryPointerStore(v3Ns);
    pointer2.writerGeneration = 5;
    await seedSourceDb(v3Db2, v3Ns, new MemorySidecarBlobStorage());
    let staleErr2: unknown = null;
    try {
      await runSyncSqliteStorageMigration({
        fromNamespace: v3Ns,
        toNamespace: v4Ns,
        sourceExecutor: createBunSqliteExecutor(v3Db2),
        targetExecutor: createBunSqliteExecutor(v4Db2),
        pointerStore: pointer2,
        expectedWriterGeneration: 4,
        clientId: "cli_engine_v3",
      });
    } catch (err) {
      staleErr2 = err;
    }
    expect(staleErr2).toBeInstanceOf(SyncStorageMigrationError);
    expect((staleErr2 as SyncStorageMigrationError).code).toBe("STALE_WRITER");
  });

  test("F8: fails closed on self-migration, shared executor, invalid version range, and mismatched post-commit resume", async () => {
    const db = new Database(":memory:");
    const exec = createBunSqliteExecutor(db);
    const sidecars = new MemorySidecarBlobStorage();
    await seedSourceDb(db, "a".repeat(32), sidecars);
    const pointer = new MemoryPointerStore("a".repeat(32));

    const captureErr = async (fn: () => Promise<unknown>): Promise<unknown> => {
      try {
        await fn();
      } catch (err) {
        return err;
      }
      throw new Error("Expected promise to reject");
    };

    // Same namespace must throw without deleting source outbox rows.
    const selfNsErr = await captureErr(() =>
      runSyncSqliteStorageMigration({
        fromNamespace: "a".repeat(32),
        toNamespace: "a".repeat(32),
        sourceExecutor: exec,
        targetExecutor: createBunSqliteExecutor(new Database(":memory:")),
        pointerStore: pointer,
      }),
    );
    expect(selfNsErr).toBeInstanceOf(SyncStorageMigrationError);

    // Same executor must throw without deleting source outbox rows.
    const selfExecErr = await captureErr(() =>
      runSyncSqliteStorageMigration({
        fromNamespace: "a".repeat(32),
        toNamespace: "b".repeat(32),
        sourceExecutor: exec,
        targetExecutor: exec,
        pointerStore: pointer,
      }),
    );
    expect(selfExecErr).toBeInstanceOf(SyncStorageMigrationError);
    const intactStore = new SqliteOutboxStore(exec, "a".repeat(32), { externalBlobStorage: sidecars });
    expect(await intactStore.listMutations()).toHaveLength(1);

    // toStorageVersion <= fromStorageVersion must fail closed.
    const badRangeErr = await captureErr(() =>
      runSyncSqliteStorageMigration({
        fromNamespace: "a".repeat(32),
        toNamespace: "b".repeat(32),
        fromStorageVersion: 4,
        toStorageVersion: 4,
        sourceExecutor: exec,
        targetExecutor: createBunSqliteExecutor(new Database(":memory:")),
        pointerStore: pointer,
      }),
    );
    expect(badRangeErr).toBeInstanceOf(SyncStorageMigrationError);

    // Post-commit resume must validate expectedWriterGeneration and identity match BEFORE resuming.
    const committedRecord = JSON.stringify({
      schemaVersion: 1,
      surface: "sync_engine",
      fromStorageVersion: 3,
      toStorageVersion: 4,
      fromNamespace: "x".repeat(32),
      toNamespace: "y".repeat(32),
      phase: "committed",
      startedAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
      committedAt: "2026-12-20T00:00:00.000Z",
      completedAt: null,
      checksums: {},
      counts: { outbox: 0, deadLetters: 0, pendingBlobs: 0, aliases: 0, drafts: 0 },
      clientIdHash: null,
      lastError: null,
    });
    const resumePointer = new MemoryPointerStore("x".repeat(32));
    resumePointer.record = committedRecord;
    resumePointer.writerGeneration = 3;

    const staleGenErr = await captureErr(() =>
      runSyncSqliteStorageMigration({
        fromNamespace: "x".repeat(32),
        toNamespace: "y".repeat(32),
        sourceExecutor: exec,
        targetExecutor: createBunSqliteExecutor(new Database(":memory:")),
        pointerStore: resumePointer,
        expectedWriterGeneration: 2,
      }),
    );
    expect(staleGenErr).toMatchObject({ code: "STALE_WRITER" });
    expect(resumePointer.activeNamespace).toBe("x".repeat(32));

    const mismatchErr = await captureErr(() =>
      runSyncSqliteStorageMigration({
        fromNamespace: "z".repeat(32),
        toNamespace: "y".repeat(32),
        sourceExecutor: exec,
        targetExecutor: createBunSqliteExecutor(new Database(":memory:")),
        pointerStore: resumePointer,
        expectedWriterGeneration: 3,
      }),
    );
    expect(mismatchErr).toBeInstanceOf(SyncStorageMigrationError);
    expect(resumePointer.activeNamespace).toBe("x".repeat(32));
  });
});
