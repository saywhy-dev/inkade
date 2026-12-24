import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asEntityCommentId,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
  type ObjectQueryAST,
  type ObjectQueryScopeFilter,
} from "@inkade/core";
import {
  mapDeadLetterRow,
  mapDiagnosticRow,
  mapMergeReviewRow,
  mapOutboxMutationRow,
  mapPendingBlobMetadataRow,
  mapPendingBlobRow,
} from "./outbox-mappers.ts";
import { createTxScopedOutboxStore, SqliteOutboxStore } from "./outbox-store.ts";
import { SqliteReplicaStore } from "./replica-store.ts";
import { ensureReplicaFtsTokenizerVersion, initializeSqliteSyncSchema } from "./schema.ts";
import type {
  ExternalBlobStorage,
  LocalPendingBlobRecord,
  SqliteExecutor,
  StoredSyncEntity,
} from "../types/index.ts";

function createExecutor(
  db: Database,
  hooks?: {
    readonly onRun?: (sql: string, params?: readonly unknown[]) => void;
    readonly onGet?: (sql: string, params?: readonly unknown[]) => void;
  },
): SqliteExecutor & { readonly transaction: NonNullable<SqliteExecutor["transaction"]> } {
  return {
    exec(sql) {
      db.exec(sql);
    },
    run(sql, params) {
      hooks?.onRun?.(sql, params);
      const stmt = db.query(sql);
      const args = (params ?? []) as SQLQueryBindings[];
      const res = stmt.run(...args);
      return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
    },
    get<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      hooks?.onGet?.(sql, params);
      const stmt = db.query<T, SQLQueryBindings[]>(sql);
      const args = (params ?? []) as SQLQueryBindings[];
      return stmt.get(...args) ?? null;
    },
    all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, SQLQueryBindings[]>(sql);
      const args = (params ?? []) as SQLQueryBindings[];
      return stmt.all(...args);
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

function makeBlob(
  id: string,
  bytes: Uint8Array,
  overrides: Partial<LocalPendingBlobRecord> = {},
): LocalPendingBlobRecord {
  return {
    attachmentId: asAttachmentId(id),
    documentId: asDocumentId("doc_store_1"),
    filename: `${id}.bin`,
    mimeType: "application/octet-stream",
    byteSize: bytes.byteLength,
    sha256: "a".repeat(64),
    bytes,
    status: "pending_upload",
    createdAt: "2026-12-01T00:00:00.000Z",
    orphanedAt: null,
    ...overrides,
  };
}

function makeMemorySidecar(opts?: { readonly throwOnDelete?: boolean }): {
  readonly storage: ExternalBlobStorage;
  readonly map: Map<string, Uint8Array>;
  readonly deletedRefs: string[];
} {
  const map = new Map<string, Uint8Array>();
  const deletedRefs: string[] = [];
  let seq = 0;
  const storage: ExternalBlobStorage = {
    put(namespace, attachmentId, bytes) {
      seq += 1;
      const ref = `mem:${namespace}:${attachmentId}:${seq}`;
      map.set(ref, new Uint8Array(bytes));
      return Promise.resolve(ref);
    },
    get(ref) {
      const hit = map.get(ref);
      return hit ? Promise.resolve(new Uint8Array(hit)) : Promise.reject(new Error(`Missing ${ref}`));
    },
    delete(ref) {
      deletedRefs.push(ref);
      if (opts?.throwOnDelete) {
        return Promise.reject(new Error("cleanup failed"));
      }
      map.delete(ref);
      return Promise.resolve();
    },
    clearNamespace(namespace) {
      for (const k of map.keys()) {
        if (k.startsWith(`mem:${namespace}:`)) map.delete(k);
      }
      return Promise.resolve();
    },
  };
  return { storage, map, deletedRefs };
}

async function expectReject(p: Promise<unknown>): Promise<Error> {
  try {
    await p;
  } catch (err) {
    // intentional-fallback: return rejection for assertion
    return err instanceof Error ? err : new Error(String(err));
  }
  throw new Error("Expected promise to reject");
}

describe("outbox-mappers edge & null handling", () => {
  test("maps all row types across null, mixed-array, string/ArrayBuffer/number[]/null blob bytes", () => {
    const minMut = mapOutboxMutationRow({
      mutation_id: "mut_1",
      client_id: "cli_1",
      client_seq: 1,
      partition_key: "doc:d1",
      group_id: null,
      depends_on_json: JSON.stringify([42, "dep_1", null]),
      op_json: JSON.stringify({
        op: "object.patch",
        entityType: "document",
        entityId: "doc_1",
        patch: { title: "T" },
      }),
      status: "pending",
      retry_count: 0,
      next_retry_at: 0,
      created_at: "2026-12-01T00:00:00.000Z",
      updated_at: "2026-12-01T00:00:00.000Z",
      derived_from_mutation_id: null,
      sent_content_snapshot: null,
      last_error_code: null,
      last_error_message: null,
      conflict_detail_json: null,
    });
    expect(minMut.dependsOn).toEqual(["dep_1"]);
    expect(minMut.groupId).toBeNull();
    expect(minMut.conflictDetail).toBeNull();

    const fullMut = mapOutboxMutationRow({
      mutation_id: "mut_2",
      client_id: "cli_1",
      client_seq: 2,
      partition_key: "doc:d1",
      group_id: "grp_1",
      depends_on_json: '"not-an-array"',
      op_json: JSON.stringify({
        op: "object.patch",
        entityType: "document",
        entityId: "doc_1",
        patch: { title: "T2" },
      }),
      status: "conflict",
      retry_count: 2,
      next_retry_at: 100,
      created_at: "2026-12-01T00:00:00.000Z",
      updated_at: "2026-12-01T00:00:01.000Z",
      derived_from_mutation_id: "mut_1",
      sent_content_snapshot: "snap",
      last_error_code: "VERSION_CONFLICT",
      last_error_message: "Conflict",
      conflict_detail_json: JSON.stringify({
        entityId: asDocumentId("doc_1"),
        reason: "version_conflict",
        serverVersion: 3,
        serverContentMarkdown: "srv",
        localContentMarkdown: "loc",
        baseVersion: 2,
        detectedAt: "2026-12-01T00:00:00.000Z",
      }),
    });
    expect(fullMut.dependsOn).toEqual([]);
    expect(fullMut.groupId).toBe("grp_1");
    expect(fullMut.derivedFromMutationId).toBe("mut_1");
    expect(fullMut.sentContentSnapshot).toBe("snap");
    expect(fullMut.lastErrorCode).toBe("VERSION_CONFLICT");
    expect(fullMut.lastErrorMessage).toBe("Conflict");
    expect(fullMut.conflictDetail).toEqual({
      entityId: asDocumentId("doc_1"),
      reason: "version_conflict",
      serverVersion: 3,
      serverContentMarkdown: "srv",
      localContentMarkdown: "loc",
      baseVersion: 2,
      detectedAt: "2026-12-01T00:00:00.000Z",
    });

    const minDl = mapDeadLetterRow({
      mutation_id: "dl_1",
      client_id: "cli_1",
      client_seq: 1,
      partition_key: "doc:1",
      group_id: null,
      depends_on_json: JSON.stringify([99, "dep_a"]),
      derived_from_mutation_id: null,
      op_json: JSON.stringify({ op: "object.patch", entityType: "document", entityId: "doc_1", patch: {} }),
      error_code: "ERR",
      error_message: "bad",
      failed_at: "2026-12-01T00:00:00.000Z",
      retryable: 0,
    });
    expect(minDl.dependsOn).toEqual(["dep_a"]);
    expect(minDl.retryable).toBe(false);
    expect("groupId" in minDl).toBe(false);

    const metaNull = mapPendingBlobMetadataRow({
      attachment_id: "att_m1",
      document_id: null,
      filename: "a.txt",
      mime_type: "text/plain",
      byte_size: 4,
      sha256: "b".repeat(64),
      status: "pending_upload",
      created_at: "2026-12-01T00:00:00.000Z",
      orphaned_at: null,
      last_error: null,
      blob_storage_ref: null,
    });
    expect(metaNull.documentId).toBeNull();
    expect("lastError" in metaNull).toBe(false);

    const metaFull = mapPendingBlobMetadataRow({
      attachment_id: "att_m2",
      document_id: "doc_1",
      filename: "b.txt",
      mime_type: "text/plain",
      byte_size: 4,
      sha256: "b".repeat(64),
      status: "pending_upload",
      created_at: "2026-12-01T00:00:00.000Z",
      orphaned_at: "2026-12-02T00:00:00.000Z",
      last_error: "oops",
      blob_storage_ref: null,
    });
    expect(metaFull.documentId).toBe(asDocumentId("doc_1"));
    expect(metaFull.lastError).toBe("oops");

    const fromString = mapPendingBlobRow({
      attachment_id: "att_str",
      document_id: null,
      filename: "s.txt",
      mime_type: "text/plain",
      byte_size: 3,
      sha256: "c".repeat(64),
      bytes_blob: "abc",
      status: "pending_upload",
      created_at: "2026-12-01T00:00:00.000Z",
      orphaned_at: null,
      last_error: null,
    });
    expect(Array.from(fromString.bytes)).toEqual([97, 98, 99]);
    expect(fromString.documentId).toBeNull();
    expect("lastError" in fromString).toBe(false);

    const ab = new Uint8Array([10, 20]).buffer;
    expect(
      Array.from(
        mapPendingBlobRow({
          attachment_id: "att_ab",
          document_id: "doc_1",
          filename: "a",
          mime_type: "application/octet-stream",
          byte_size: 2,
          sha256: "c".repeat(64),
          bytes_blob: ab,
          status: "pending_upload",
          created_at: "2026-12-01T00:00:00.000Z",
          orphaned_at: null,
          last_error: "err",
        }).bytes,
      ),
    ).toEqual([10, 20]);
    expect(
      Array.from(
        mapPendingBlobRow({
          attachment_id: "att_arr",
          document_id: null,
          filename: "a",
          mime_type: "application/octet-stream",
          byte_size: 2,
          sha256: "c".repeat(64),
          bytes_blob: [256 + 5, 7],
          status: "pending_upload",
          created_at: "2026-12-01T00:00:00.000Z",
          orphaned_at: null,
          last_error: null,
        }).bytes,
      ),
    ).toEqual([5, 7]);
    expect(
      mapPendingBlobRow({
        attachment_id: "att_nil",
        document_id: null,
        filename: "a",
        mime_type: "application/octet-stream",
        byte_size: 0,
        sha256: "c".repeat(64),
        bytes_blob: null,
        status: "pending_upload",
        created_at: "2026-12-01T00:00:00.000Z",
        orphaned_at: null,
        last_error: null,
      }).bytes,
    ).toEqual(new Uint8Array(0));

    expect("detail" in mapDiagnosticRow({
      id: "d1",
      timestamp: "2026-12-01T00:00:00.000Z",
      level: "info",
      phase: "push",
      message: "ok",
      detail_json: null,
    })).toBe(false);
    expect("detail" in mapDiagnosticRow({
      id: "d2",
      timestamp: "2026-12-01T00:00:00.000Z",
      level: "info",
      phase: "push",
      message: "ok",
      detail_json: "[1, 2]",
    })).toBe(false);
    expect(
      mapDiagnosticRow({
        id: "d3",
        timestamp: "2026-12-01T00:00:00.000Z",
        level: "warn",
        phase: "pull",
        message: "warn",
        detail_json: JSON.stringify({ code: 500 }),
      }).detail,
    ).toEqual({ code: 500 });

    const rev = mapMergeReviewRow({
      id: "rev_1",
      document_id: "doc_1",
      base_version: 1,
      merged_version: 2,
      base_content_markdown: "a",
      merged_content_markdown: "b",
      orphaned_comment_ids_json: JSON.stringify([12, "cmt_1"]),
      merged_at: "2026-12-01T00:00:00.000Z",
      dismissed: 1,
    });
    expect(rev.orphanedCommentIds).toEqual([asEntityCommentId("cmt_1")]);
    expect(rev.dismissed).toBe(true);
  });
});

describe("SqliteOutboxStore sidecar cleanup, filters, and tx-scoped adapter", () => {
  test("listMutations filters, updateMutation missing, exportEscapeBundle lastError, and tx-scoped outbox", async () => {
    const db = new Database(":memory:");
    try {
      const executor = createExecutor(db);
      await initializeSqliteSyncSchema(executor);
      const store = new SqliteOutboxStore(executor, "ns_outbox_unit");

      expect(await store.listMutations({ status: [] })).toEqual([]);
      expect(await store.updateMutation("missing_mut", (m) => m)).toBeNull();

      await store.enqueue({
        mutationId: "m_1",
        clientId: "c_1",
        clientSeq: await store.nextClientSeq(),
        partitionKey: "doc:a",
        dependsOn: [],
        op: { op: "object.patch", entityType: "document", entityId: asDocumentId("doc_a"), patch: { title: "A" } },
        status: "pending",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        groupId: null,
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        conflictDetail: null,
      });
      await store.enqueue({
        mutationId: "m_2",
        clientId: "c_1",
        clientSeq: await store.nextClientSeq(),
        partitionKey: "doc:b",
        dependsOn: [],
        op: { op: "object.patch", entityType: "document", entityId: asDocumentId("doc_b"), patch: { title: "B" } },
        status: "conflict",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        groupId: null,
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        conflictDetail: null,
      });

      expect((await store.listMutations({ status: ["conflict"] })).map((m) => m.mutationId)).toEqual(["m_2"]);
      expect((await store.listMutations({ partitionKey: "doc:a" })).map((m) => m.mutationId)).toEqual(["m_1"]);

      await store.putPendingBlob(makeBlob("att_no_err", new Uint8Array([1, 2])));
      await store.putPendingBlob(makeBlob("att_with_err", new Uint8Array([3, 4]), { lastError: "net" }));
      const bundle = await store.exportEscapeBundle();
      const noErrBlob = bundle.pendingBlobs.find((b) => b.attachmentId === asAttachmentId("att_no_err"));
      const withErrBlob = bundle.pendingBlobs.find((b) => b.attachmentId === asAttachmentId("att_with_err"));
      expect(noErrBlob && "lastError" in noErrBlob).toBe(false);
      expect(withErrBlob?.lastError).toBe("net");

      // Tx-scoped adapter operations inside transaction
      await executor.transaction(async (tx) => {
        const scoped = createTxScopedOutboxStore(tx);
        expect(scoped.runAtomicOutboxTx).toBeDefined();
        if (!scoped.runAtomicOutboxTx) {
          throw new Error("Expected runAtomicOutboxTx on tx-scoped outbox");
        }
        await scoped.runAtomicOutboxTx(async (otx) => {
          const seq = await scoped.nextClientSeq();
          await otx.putMutation({
            mutationId: "m_tx",
            clientId: "c_1",
            clientSeq: seq,
            partitionKey: "doc:tx",
            dependsOn: [],
            op: { op: "object.patch", entityType: "document", entityId: asDocumentId("doc_tx"), patch: {} },
            status: "pending",
            retryCount: 0,
            nextRetryAt: 0,
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
            groupId: null,
            derivedFromMutationId: null,
            sentContentSnapshot: null,
            lastErrorCode: null,
            lastErrorMessage: null,
            conflictDetail: null,
          });
          await otx.deleteMutation("m_2");
          await otx.putDeadLetter({
            mutationId: "dl_tx",
            clientId: "c_1",
            clientSeq: seq,
            partitionKey: "doc:tx",
            dependsOn: [],
            op: { op: "object.patch", entityType: "document", entityId: asDocumentId("doc_tx"), patch: {} },
            errorCode: "E",
            errorMessage: "M",
            failedAt: "2026-12-01T00:00:00.000Z",
            retryable: false,
          });
          await otx.deleteDeadLetter("dl_tx");
          await otx.putAlias("document", "doc_tmp", "doc_real");
        });
        expect(await scoped.listAliases()).toHaveLength(1);
      });
      expect(await store.getMutation("m_2")).toBeNull();
      expect(await store.getMutation("m_tx")).not.toBeNull();
    } finally {
      db.close();
    }
  });

  test("handles empty ref, zero-byte external payload, overwrite/failure cleanup, concurrent delete race, and vacuum", async () => {
    const db = new Database(":memory:");
    try {
      let failNextBlobUpsert = false;
      let deleteDuringPreRow = false;
      const seenSql: string[] = [];
      const executor = createExecutor(db, {
        onRun: (sql) => {
          seenSql.push(sql);
          if (failNextBlobUpsert && sql.includes("INSERT INTO local_pending_blobs")) {
            failNextBlobUpsert = false;
            throw new Error("simulated SQLite blob write error");
          }
          if (failNextBlobUpsert && sql.includes("UPDATE local_pending_blobs")) {
            failNextBlobUpsert = false;
            throw new Error("simulated SQLite blob update error");
          }
        },
        onGet: (sql, params) => {
          if (
            deleteDuringPreRow &&
            sql.includes("FROM local_pending_blobs") &&
            sql.includes("blob_storage_ref") &&
            !sql.includes("byte_size")
          ) {
            deleteDuringPreRow = false;
            // Remove row right after preRow read simulates concurrent delete before tx runs
            queueMicrotask(() => {
              db.query("DELETE FROM local_pending_blobs WHERE attachment_id = ?").run(
                typeof params?.[0] === "string" ? params[0] : "",
              );
            });
          }
        },
      });
      await initializeSqliteSyncSchema(executor);

      const sidecar = makeMemorySidecar();
      const outbox = new SqliteOutboxStore(executor, "ns_cleanup", {
        externalBlobStorage: sidecar.storage,
        externalBlobSpilloverBytes: 4,
        incrementalVacuumPagesAfterBlobCleanup: 0,
      });

      // Empty string blob_storage_ref hydrates inline; zero-byte external payload does not throw
      await executor.run(
        `INSERT INTO local_pending_blobs (attachment_id, document_id, filename, mime_type, byte_size, sha256, bytes_blob, status, created_at, orphaned_at, last_error, blob_storage_ref)
         VALUES ('att_empty_ref', NULL, 'e.bin', 'application/octet-stream', 2, 'aa', ?, 'pending_upload', '2026-12-01T00:00:00.000Z', NULL, NULL, '')`,
        [new Uint8Array([9, 8])],
      );
      expect(Array.from((await outbox.getPendingBlob(asAttachmentId("att_empty_ref")))?.bytes ?? [])).toEqual([
        9, 8,
      ]);

      const zeroRef = await sidecar.storage.put("ns_cleanup", asAttachmentId("att_zero"), new Uint8Array(0));
      await executor.run(
        `INSERT INTO local_pending_blobs (attachment_id, document_id, filename, mime_type, byte_size, sha256, bytes_blob, status, created_at, orphaned_at, last_error, blob_storage_ref)
         VALUES ('att_zero_ext', NULL, 'z.bin', 'application/octet-stream', 0, 'aa', ?, 'pending_upload', '2026-12-01T00:00:00.000Z', NULL, NULL, ?)`,
        [new Uint8Array(0), zeroRef],
      );
      expect((await outbox.getPendingBlob(asAttachmentId("att_zero_ext")))?.bytes.byteLength).toBe(0);

      // Overwriting an existing spilled blob deletes previousRef
      await outbox.putPendingBlob(makeBlob("att_spilled", new Uint8Array([1, 2, 3, 4, 5])));
      const firstRef = [...sidecar.map.keys()].find((k) => k.includes("att_spilled"));
      await outbox.putPendingBlob(makeBlob("att_spilled", new Uint8Array([6, 7, 8, 9, 10])));
      expect(firstRef && sidecar.deletedRefs.includes(firstRef)).toBe(true);

      // Failed putPendingBlob cleans up newly staged sidecar ref (and survives delete failure too)
      failNextBlobUpsert = true;
      await expectReject(outbox.putPendingBlob(makeBlob("att_fail_put", new Uint8Array([1, 2, 3, 4, 5]))));
      expect([...sidecar.map.keys()].some((k) => k.includes("att_fail_put"))).toBe(false);

      const throwingSidecar = makeMemorySidecar({ throwOnDelete: true });
      const throwingOutbox = new SqliteOutboxStore(executor, "ns_throw", {
        externalBlobStorage: throwingSidecar.storage,
        externalBlobSpilloverBytes: 4,
      });
      failNextBlobUpsert = true;
      await expectReject(
        throwingOutbox.putPendingBlob(makeBlob("att_fail_del_put", new Uint8Array([1, 2, 3, 4, 5]))),
      );
      expect(throwingSidecar.deletedRefs).toHaveLength(1);

      // updatePendingBlob with patch.bytes: missing row no-ops; overwriting spilled deletes old ref; tx error cleans up new ref
      await outbox.updatePendingBlob(asAttachmentId("att_missing"), { bytes: new Uint8Array([1, 2, 3, 4, 5]) });
      const secondRef = [...sidecar.map.keys()].find((k) => k.includes("att_spilled"));
      await outbox.updatePendingBlob(asAttachmentId("att_spilled"), { bytes: new Uint8Array([9, 9, 9, 9, 9]) });
      expect(secondRef && sidecar.deletedRefs.includes(secondRef)).toBe(true);

      failNextBlobUpsert = true;
      await expectReject(
        outbox.updatePendingBlob(asAttachmentId("att_spilled"), { bytes: new Uint8Array([8, 8, 8, 8, 8]) }),
      );

      await throwingOutbox.putPendingBlob(makeBlob("att_upd_throw", new Uint8Array([1, 2])));
      failNextBlobUpsert = true;
      await expectReject(
        throwingOutbox.updatePendingBlob(asAttachmentId("att_upd_throw"), {
          bytes: new Uint8Array([1, 2, 3, 4, 5]),
        }),
      );

      // Concurrent delete during updatePendingBlob cleans up newly staged blobStorageRef without writing row
      await outbox.putPendingBlob(makeBlob("att_race", new Uint8Array([1, 2, 3, 4, 5])));
      const initialRaceRef = [...sidecar.map.keys()].find((k) => k.includes("att_race"));
      deleteDuringPreRow = true;
      await outbox.updatePendingBlob(asAttachmentId("att_race"), { bytes: new Uint8Array([5, 4, 3, 2, 1]) });
      expect(sidecar.deletedRefs.some((r) => r.includes("att_race") && r !== initialRaceRef)).toBe(true);
      expect(await outbox.getPendingBlob(asAttachmentId("att_race"))).toBeNull();

      // Deleting non-existent or inline blob with incrementalVacuumPagesAfterBlobCleanup=0
      seenSql.length = 0;
      await outbox.deletePendingBlob(asAttachmentId("att_never"));
      await outbox.deletePendingBlob(asAttachmentId("att_empty_ref"));
      expect(seenSql.some((s) => s.includes("incremental_vacuum"))).toBe(false);
    } finally {
      db.close();
    }
  });
});

describe("SqliteReplicaStore boundary branches", () => {
  test("covers getMeta invalid JSON, listEntities filters, AST id pagination, chunked getEntitiesByKeys, property clearing, deletes, and checksum filtering", async () => {
    const db = new Database(":memory:");
    try {
      const executor = createExecutor(db);
      await initializeSqliteSyncSchema(executor);
      const replica = new SqliteReplicaStore(executor, "ns_rep_unit");

      // Non-plain-record meta_json returns null
      await executor.run("INSERT INTO local_replica_meta (key, meta_json) VALUES ('primary', '\"corrupt\"')");
      expect(await replica.getMeta()).toBeNull();

      const wsId = asWorkspaceId("ws_rep_u");
      const spcA = asSpaceId("spc_rep_u_a");
      const spcB = asSpaceId("spc_rep_u_b");
      const schemaId = "eps_doc_u";

      await replica.applyEntriesMonotonic([
        {
          key: `space:${spcA}`,
          entityType: "space",
          entityId: spcA,
          spaceId: spcA,
          scopeRootType: "space",
          scopeRootId: spcA,
          syncSeq: 1,
          version: null,
          updatedAt: "2026-12-01T00:00:00.000Z",
          data: { id: spcA, workspaceId: wsId, name: "Space A" },
        },
        {
          key: `entity_property_schema:${schemaId}`,
          entityType: "entity_property_schema",
          entityId: schemaId,
          spaceId: spcA,
          scopeRootType: "workspace",
          scopeRootId: wsId,
          syncSeq: 2,
          version: 1,
          updatedAt: "2026-12-01T00:00:00.000Z",
          data: {
            id: schemaId,
            workspaceId: wsId,
            spaceId: spcA,
            entityType: "document",
            scopeType: "space",
            scopeId: spcA,
            fields: [{ key: "stage", label: "Stage", type: "text", required: false }],
            schemaVersion: 1,
            updatedAt: "2026-12-01T00:00:00.000Z",
          },
        },
        {
          key: "document:doc_u1",
          entityType: "document",
          entityId: asDocumentId("doc_u1"),
          spaceId: spcA,
          scopeRootType: "document",
          scopeRootId: "doc_u1",
          syncSeq: 3,
          version: 1,
          updatedAt: "2026-12-02T00:00:00.000Z",
          data: {
            id: "doc_u1",
            workspaceId: wsId,
            spaceId: spcA,
            kind: "article",
            title: "Doc One",
            pinned: true,
            trashedAt: null,
            properties: { stage: "alpha" },
            tags: [],
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-02T00:00:00.000Z",
          },
        },
        {
          key: "document:doc_u2",
          entityType: "document",
          entityId: asDocumentId("doc_u2"),
          spaceId: spcB,
          scopeRootType: "document",
          scopeRootId: "doc_u2",
          syncSeq: 4,
          version: 1,
          updatedAt: "2026-12-03T00:00:00.000Z",
          data: {
            id: "doc_u2",
            workspaceId: wsId,
            spaceId: spcB,
            kind: "article",
            title: "Doc Two",
            pinned: false,
            trashedAt: null,
            properties: {},
            tags: [],
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-03T00:00:00.000Z",
          },
        },
        {
          key: "task:tsk_u1",
          entityType: "task",
          entityId: asTaskId("tsk_u1"),
          spaceId: spcA,
          scopeRootType: "task",
          scopeRootId: "tsk_u1",
          syncSeq: 5,
          version: 1,
          updatedAt: "2026-12-04T00:00:00.000Z",
          data: {
            id: "tsk_u1",
            workspaceId: wsId,
            spaceId: spcA,
            title: "Task One",
            orderKey: "a0",
            dueDate: "2026-12-15",
            scheduledDate: "2026-12-10",
            taskKey: "TSK-1",
            statusId: "wst_1",
            priority: "p1",
            trashedAt: null,
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-04T00:00:00.000Z",
          },
        },
      ]);

      // Updating doc_u1 to empty properties clears local_replica_property_index
      const propCountBefore = await executor.get<{ readonly cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM local_replica_property_index WHERE entity_key = 'document:doc_u1'",
      );
      expect(propCountBefore?.cnt).toBe(1);
      await replica.applyEntriesMonotonic([
        {
          key: "document:doc_u1",
          entityType: "document",
          entityId: asDocumentId("doc_u1"),
          spaceId: spcA,
          scopeRootType: "document",
          scopeRootId: "doc_u1",
          syncSeq: 6,
          version: 2,
          updatedAt: "2026-12-05T00:00:00.000Z",
          data: {
            id: "doc_u1",
            workspaceId: wsId,
            spaceId: spcA,
            kind: "article",
            title: "Doc One",
            pinned: true,
            trashedAt: null,
            properties: {},
            tags: [],
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-05T00:00:00.000Z",
          },
        },
      ]);
      const propCountAfter = await executor.get<{ readonly cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM local_replica_property_index WHERE entity_key = 'document:doc_u1'",
      );
      expect(propCountAfter?.cnt).toBe(0);

      // listEntities with scopeRootType filter
      expect((await replica.listEntities("document", { scopeRootType: "document" })).length).toBe(2);
      expect((await replica.listEntities("document", { scopeRootType: "space" })).length).toBe(0);

      // Exact limit boundary in queryEntitiesByAst (hasMore: false vs true)
      const scope: ObjectQueryScopeFilter = {};
      const astExact2: ObjectQueryAST = {
        entityTypes: ["document"],
        includeSystem: true,
        includeTrashed: true,
        sort: [{ field: "pinned", dir: "desc" }],
        limit: 2,
      };
      const exactRes = await replica.queryEntitiesByAst(astExact2, scope);
      expect(exactRes.hasMore).toBe(false);
      expect(exactRes.nextCursor).toBeNull();

      // queryEntityIdsByAst sorting across pinned & id cursor pagination (page 1 -> page 2)
      const idPage1 = await replica.queryEntityIdsByAst({ ...astExact2, limit: 1 }, scope);
      expect(idPage1.entityKeys).toEqual(["document:doc_u1"]);
      expect(idPage1.hasMore).toBe(true);
      expect(idPage1.nextCursor).not.toBeNull();
      const idPage2 = await replica.queryEntityIdsByAst(
        { ...astExact2, limit: 1, cursor: idPage1.nextCursor ?? undefined },
        scope,
      );
      expect(idPage2.entityKeys).toEqual(["document:doc_u2"]);
      expect(idPage2.hasMore).toBe(false);
      expect(idPage2.nextCursor).toBeNull();

      // getEntitiesByKeys empty + ordering + missing keys
      expect(await replica.getEntitiesByKeys([])).toEqual([]);
      const ordered = await replica.getEntitiesByKeys([
        "document:doc_u2",
        "document:missing",
        "document:doc_u1",
      ]);
      expect(ordered.map((e) => e.entityId)).toEqual(["doc_u2", "doc_u1"]);

      // computeLocalBucketChecksums: empty array vs undefined (all types) vs filtered entityTypes
      expect(await replica.computeLocalBucketChecksums([])).toEqual([]);
      const allBuckets = await replica.computeLocalBucketChecksums();
      expect(allBuckets.reduce((s, b) => s + b.count, 0)).toBe(5);
      const docBuckets = await replica.computeLocalBucketChecksums(["document"]);
      expect(docBuckets.every((b) => b.entityType === "document")).toBe(true);
      expect(docBuckets.reduce((s, b) => s + b.count, 0)).toBe(2);

      // clearSearchIndex returns count of live FTS rows (doc_u1 + doc_u2 = 2), then 0 when empty, then 1 after re-insert
      expect(await replica.clearSearchIndex()).toBe(2);
      expect(await replica.clearSearchIndex()).toBe(0);
      await executor.run(
        "INSERT INTO local_replica_fts (doc_id, space_id, updated_at, title, tags, body) VALUES ('doc_clr', 'spc_a', '2026-12-01T00:00:00.000Z', 'clr', '', 'clr')",
      );
      await executor.run(
        "INSERT INTO local_replica_fts_rowid_map (doc_id, fts_rowid) VALUES ('doc_clr', last_insert_rowid())",
      );
      expect(await replica.clearSearchIndex()).toBe(1);
      expect(
        (await executor.get<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM local_replica_fts"))?.cnt,
      ).toBe(0);
      expect(
        (await executor.get<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM local_replica_fts_rowid_map"))?.cnt,
      ).toBe(0);

      // deleteEntity & deletes array in applyEntriesMonotonic (non-document + space + empty deletes)
      await replica.applyEntriesMonotonic([], []);
      await replica.deleteEntity("task", "tsk_u1");
      expect(await replica.getEntity("task", "tsk_u1")).toBeNull();

      // Delete space via applyEntriesMonotonic deletes + deleteByRoot("space")
      await replica.applyEntriesMonotonic([], [{ entityType: "space", entityId: spcA }]);
      expect(await replica.getEntity("space", spcA)).toBeNull();
      await replica.applyEntriesMonotonic([
        {
          key: `space:${spcB}`,
          entityType: "space",
          entityId: spcB,
          spaceId: spcB,
          scopeRootType: "space",
          scopeRootId: spcB,
          syncSeq: 7,
          version: null,
          updatedAt: "2026-12-05T00:00:00.000Z",
          data: { id: spcB, workspaceId: wsId, name: "Space B" },
        },
      ]);
      expect(await replica.deleteByRoot("space", spcB)).toBeGreaterThanOrEqual(1);

      const nonDocLeftover: StoredSyncEntity | null = await replica.getEntity("document", "doc_u2");
      expect(nonDocLeftover).toBeNull();

      // Mutation coverage: hasAnyEntities, meta preservation, FTS trash cleanup, same-batch schema BEFORE props, and missing deletes
      expect(await replica.hasAnyEntities()).toBe(false);
      expect(await replica.hasAnyEntities([])).toBe(false);
      expect(await replica.hasAnyEntities(["document"])).toBe(false);

      await replica.applyEntriesMonotonic(
        [
          {
            key: `document:${asDocumentId("doc_fts_trash")}`,
            entityType: "document",
            entityId: asDocumentId("doc_fts_trash"),
            spaceId: spcA,
            scopeRootType: "document",
            scopeRootId: "doc_fts_trash",
            syncSeq: 10,
            version: 1,
            updatedAt: "2026-12-06T00:00:00.000Z",
            data: { id: "doc_fts_trash", spaceId: spcA, title: "Live Fts", contentText: "fts_trash_body", tags: [] },
          },
        ],
        undefined,
        { syncEpoch: "epoch_keep", lastSeq: 10 },
      );
      expect(await replica.hasAnyEntities()).toBe(true);
      expect(await replica.hasAnyEntities(["document"])).toBe(true);
      expect(await replica.hasAnyEntities(["task"])).toBe(false);

      // Update meta while reading existing meta_json, AND transition doc_fts_trash -> trashedAt (deletes existing FTS rowid)
      const trashRes = await replica.applyEntriesMonotonic(
        [
          {
            key: `document:${asDocumentId("doc_fts_trash")}`,
            entityType: "document",
            entityId: asDocumentId("doc_fts_trash"),
            spaceId: spcA,
            scopeRootType: "document",
            scopeRootId: "doc_fts_trash",
            syncSeq: 11,
            version: 2,
            updatedAt: "2026-12-06T01:00:00.000Z",
            data: {
              id: "doc_fts_trash",
              spaceId: spcA,
              title: "Live Fts",
              contentText: "fts_trash_body",
              trashedAt: "2026-12-06T01:00:00.000Z",
              tags: [],
            },
          },
          {
            key: "space:spc_mid_drift",
            entityType: "space",
            entityId: "spc_mid_drift",
            spaceId: asSpaceId("spc_mid_drift"),
            scopeRootType: "space",
            scopeRootId: "spc_mid_drift",
            syncSeq: 12,
            version: 1,
            updatedAt: "2026-12-06T01:00:00.000Z",
            data: { id: "spc_mid_drift", name: "Mid Drift" },
          },
          {
            key: "task:tsk_mid_drift",
            entityType: "task",
            entityId: "tsk_mid_drift",
            spaceId: asSpaceId("spc_mid_drift"),
            scopeRootType: "task",
            scopeRootId: "tsk_mid_drift",
            syncSeq: 13,
            version: 1,
            updatedAt: "2026-12-06T01:00:00.000Z",
            data: { id: "tsk_mid_drift", spaceId: "spc_mid_drift", title: "Task Drift", properties: { k: "v" } },
          },
        ],
        [{ entityType: "entity_tag", entityId: "etg_missing_leaf" }],
        { lastSeq: 13 },
      );
      expect(trashRes.appliedCount).toBe(3);
      expect(trashRes.deletedEntities).toEqual([]);
      expect((await replica.getMeta())?.syncEpoch).toBe("epoch_keep");
      expect(
        await executor.get<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM local_replica_fts_rowid_map"),
      ).toEqual({ cnt: 0 });

      // Meta-only applyEntriesMonotonic (entries=[], deletes=undefined) preserves existing meta fields (metaIdx === 0)
      await replica.applyEntriesMonotonic([], undefined, { lastSeq: 15 });
      expect((await replica.getMeta())?.syncEpoch).toBe("epoch_keep");
      expect((await replica.getMeta())?.lastSeq).toBe(15);
      expect(await replica.deleteByRoot("document", "doc_nonexistent_root")).toBe(0);

      // Batch spy confirms empty properties skip schema catalog preload and empty deletes hit single-batch fast path
      const trackedSql: string[] = [];
      const batchedCalls: number[] = [];
      const trackedExecutor: SqliteExecutor = {
        exec: (sql) => executor.exec(sql),
        run: (sql, params) => {
          trackedSql.push(sql);
          return executor.run(sql, params);
        },
        get: (sql, params) => {
          trackedSql.push(sql);
          return executor.get(sql, params);
        },
        all: (sql, params) => {
          trackedSql.push(sql);
          return executor.all(sql, params);
        },
        batch: async (stmts) => {
          batchedCalls.push(stmts.length);
          const out = [];
          for (const s of stmts) {
            trackedSql.push(s.sql);
            if ((s.kind ?? "run") === "get") {
              out.push({ row: (await executor.get(s.sql, s.params)) ?? null });
            } else if (s.kind === "all") {
              out.push({ rows: await executor.all(s.sql, s.params) });
            } else if (s.kind === "exec") {
              await executor.exec(s.sql);
              out.push({});
            } else {
              const r = await executor.run(s.sql, s.params);
              out.push({ changes: r.changes, lastInsertRowid: r.lastInsertRowid });
            }
          }
          return out;
        },
        transaction: async (fn) => {
          await executor.exec("BEGIN IMMEDIATE");
          try {
            const res = await fn(trackedExecutor);
            await executor.exec("COMMIT");
            return res;
          } catch (err) {
            await executor.exec("ROLLBACK");
            throw err;
          }
        },
      };
      const trackedReplica = new SqliteReplicaStore(trackedExecutor);
      await trackedReplica.hasAnyEntities();
      trackedSql.length = 0;
      batchedCalls.length = 0;
      await trackedReplica.applyEntriesMonotonic(
        [
          {
            key: `document:${asDocumentId("doc_fast_path")}`,
            entityType: "document",
            entityId: asDocumentId("doc_fast_path"),
            spaceId: spcA,
            scopeRootType: "document",
            scopeRootId: "doc_fast_path",
            syncSeq: 16,
            version: 1,
            updatedAt: "2026-12-06T02:00:00.000Z",
            data: { id: "doc_fast_path", spaceId: spcA, title: "Fast", properties: {}, tags: [] },
          },
        ],
        [],
        { lastSeq: 16 },
      );
      expect(batchedCalls.length).toBe(2); // 1 read batch + 1 write batch (including metaUpdate)
      expect(trackedSql.some((s) => s.includes("entity_property_schema"))).toBe(false);

      // F-P2-25: authoritative apply overwrites ahead local syncSeq/version
      const authRes = await replica.applyEntriesMonotonic(
        [
          {
            key: `document:${asDocumentId("doc_fast_path")}`,
            entityType: "document",
            entityId: asDocumentId("doc_fast_path"),
            spaceId: spcA,
            scopeRootType: "document",
            scopeRootId: "doc_fast_path",
            syncSeq: 7,
            version: 1,
            updatedAt: "2026-12-06T03:00:00.000Z",
            data: { id: "doc_fast_path", spaceId: spcA, title: "Authoritative", properties: {}, tags: [] },
          },
        ],
        undefined,
        undefined,
        { authoritative: true },
      );
      expect(authRes.skippedStaleCount).toBe(0);
      const overwritten = await replica.getEntity("document", "doc_fast_path");
      expect(overwritten?.syncSeq).toBe(7);
      expect((overwritten?.data as { title?: string } | undefined)?.title).toBe("Authoritative");

      // F-P2-16: ensureReplicaFtsTokenizerVersion backfills emoji tokens when tokenizer version lags
      await replica.applyEntriesMonotonic([
        {
          key: `document:${asDocumentId("doc_emoji_backfill")}`,
          entityType: "document",
          entityId: asDocumentId("doc_emoji_backfill"),
          spaceId: spcA,
          scopeRootType: "document",
          scopeRootId: "doc_emoji_backfill",
          syncSeq: 20,
          version: 1,
          updatedAt: "2026-12-06T04:00:00.000Z",
          data: {
            id: "doc_emoji_backfill",
            spaceId: spcA,
            title: "Rocket Doc",
            contentText: "Ship 🚀 today",
            tags: [],
            trashedAt: null,
          },
        },
      ]);
      await executor.run(
        "UPDATE local_replica_fts SET body = 'rocket doc ship today' WHERE doc_id = 'doc_emoji_backfill'",
      );
      await executor.run("DELETE FROM local_replica_meta WHERE key = 'fts_tokenizer_version'");
      expect(
        await executor.get(
          "SELECT doc_id FROM local_replica_fts WHERE local_replica_fts MATCH '\"emoji1f680\"'",
        ),
      ).toBeNull();

      const backfilled = await ensureReplicaFtsTokenizerVersion(executor);
      expect(backfilled).toBeGreaterThanOrEqual(1);
      expect(
        await executor.get<{ doc_id: string }>(
          "SELECT doc_id FROM local_replica_fts WHERE local_replica_fts MATCH '\"emoji1f680\"'",
        ),
      ).toEqual({ doc_id: "doc_emoji_backfill" });
      expect(await ensureReplicaFtsTokenizerVersion(executor)).toBe(0);

      // Tokenizer upgrade aggregates active outline_node children (including Emoji) and excludes system_hidden docs
      await replica.applyEntriesMonotonic([
        {
          key: `document:${asDocumentId("doc_outline_upgrade")}`,
          entityType: "document",
          entityId: asDocumentId("doc_outline_upgrade"),
          spaceId: spcA,
          scopeRootType: "document",
          scopeRootId: "doc_outline_upgrade",
          syncSeq: 21,
          version: 1,
          updatedAt: "2026-12-06T05:00:00.000Z",
          data: {
            id: "doc_outline_upgrade",
            spaceId: spcA,
            kind: "outline",
            title: "Outline Upgrade",
            contentText: "",
            tags: [],
            visibility: "user",
            trashedAt: null,
          },
        },
        {
          key: "outline_node:nod_outline_upgrade_1",
          entityType: "outline_node",
          entityId: "nod_outline_upgrade_1",
          spaceId: spcA,
          scopeRootType: "document",
          scopeRootId: "doc_outline_upgrade",
          syncSeq: 22,
          version: 1,
          updatedAt: "2026-12-06T05:00:00.000Z",
          data: {
            id: "nod_outline_upgrade_1",
            documentId: "doc_outline_upgrade",
            orderKey: "a0",
            contentText: "ChildNodeAlpha 🚀 launch",
            noteText: "NodeNoteBeta",
            deletedAt: null,
          },
        },
        {
          key: `document:${asDocumentId("doc_hidden_upgrade")}`,
          entityType: "document",
          entityId: asDocumentId("doc_hidden_upgrade"),
          spaceId: spcA,
          scopeRootType: "document",
          scopeRootId: "doc_hidden_upgrade",
          syncSeq: 23,
          version: 1,
          updatedAt: "2026-12-06T05:00:00.000Z",
          data: {
            id: "doc_hidden_upgrade",
            spaceId: spcA,
            kind: "article",
            title: "HiddenSystemDoc",
            contentText: "HIDDEN_CANARY_TOKEN",
            tags: [],
            visibility: "system_hidden",
            trashedAt: null,
          },
        },
      ]);
      // Simulate pre-upgrade stale FTS rows and missing tokenizer version
      await executor.run(
        "UPDATE local_replica_fts SET body = 'stale' WHERE doc_id = 'doc_outline_upgrade'",
      );
      await executor.run(
        "INSERT INTO local_replica_fts (doc_id, space_id, updated_at, title, tags, body) VALUES ('doc_hidden_upgrade', ?, '2026-12-06T05:00:00.000Z', 'hiddensystemdoc', '', 'hidden_canary_token')",
        [spcA],
      );
      await executor.run("DELETE FROM local_replica_meta WHERE key = 'fts_tokenizer_version'");

      const upgraded = await ensureReplicaFtsTokenizerVersion(executor);
      expect(upgraded).toBeGreaterThanOrEqual(2);
      expect(
        await executor.get<{ doc_id: string }>(
          "SELECT doc_id FROM local_replica_fts WHERE local_replica_fts MATCH 'childnodealpha'",
        ),
      ).toEqual({ doc_id: "doc_outline_upgrade" });
      expect(
        await executor.get<{ doc_id: string }>(
          "SELECT doc_id FROM local_replica_fts WHERE local_replica_fts MATCH '\"emoji1f680\"' AND doc_id = 'doc_outline_upgrade'",
        ),
      ).toEqual({ doc_id: "doc_outline_upgrade" });
      expect(
        await executor.get<{ doc_id: string }>(
          "SELECT doc_id FROM local_replica_fts WHERE local_replica_fts MATCH 'nodenotebeta'",
        ),
      ).toEqual({ doc_id: "doc_outline_upgrade" });
      expect(
        await executor.get(
          "SELECT doc_id FROM local_replica_fts WHERE doc_id = 'doc_hidden_upgrade'",
        ),
      ).toBeNull();
      expect(
        await executor.get(
          "SELECT doc_id FROM local_replica_fts WHERE local_replica_fts MATCH 'hidden_canary_token'",
        ),
      ).toBeNull();

      // data_json.visibility = null with SQL column visibility = 'system_hidden' must also be excluded
      await executor.run(
        `INSERT INTO local_replica_entities (
           entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id,
           sync_seq, version, updated_at, title, kind, visibility, trashed_at, data_json
         ) VALUES ('document:doc_hidden_null_json', 'document', 'doc_hidden_null_json', ?, 'document', 'doc_hidden_null_json', 24, 1, '2026-12-06T06:00:00.000Z', 'HiddenNullJson', 'article', 'system_hidden', NULL, ?)`,
        [spcA, JSON.stringify({ id: "doc_hidden_null_json", spaceId: spcA, title: "HiddenNullJson", contentText: "HIDDEN_NULL_JSON_CANARY", visibility: null, tags: [] })],
      );
      await executor.run("DELETE FROM local_replica_meta WHERE key = 'fts_tokenizer_version'");
      await ensureReplicaFtsTokenizerVersion(executor);
      expect(
        await executor.get("SELECT doc_id FROM local_replica_fts WHERE doc_id = 'doc_hidden_null_json'"),
      ).toBeNull();

      // When !hasDocs && hasFts, orphan FTS rows are cleared and tokenizer version is stamped
      await executor.run("DELETE FROM local_replica_entities");
      await executor.run(
        "INSERT INTO local_replica_fts (doc_id, space_id, updated_at, title, tags, body) VALUES ('doc_orphan_fts', ?, '2026-12-06T07:00:00.000Z', 'orphan', '', 'orphan_fts_canary')",
        [spcA],
      );
      await executor.run("DELETE FROM local_replica_meta WHERE key = 'fts_tokenizer_version'");
      expect(await ensureReplicaFtsTokenizerVersion(executor)).toBe(0);
      expect(await executor.get("SELECT doc_id FROM local_replica_fts LIMIT 1")).toBeNull();
      expect(
        await executor.get("SELECT meta_json FROM local_replica_meta WHERE key = 'fts_tokenizer_version'"),
      ).not.toBeNull();
    } finally {
      db.close();
    }
  });
});
