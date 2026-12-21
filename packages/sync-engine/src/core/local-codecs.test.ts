import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  LOCAL_SYNC_STORAGE_VERSION,
} from "@inkade/core/worker-safe";
import { initializeSqliteSyncSchema } from "../sqlite/schema.ts";
import { SqliteReplicaStore } from "../sqlite/replica-store.ts";
import type { SqliteExecutor } from "../types/index.ts";
import type { ReplicaSyncMetaWithProjectionState } from "./engine-types.ts";
import { attachWaSqliteWorkerHost } from "../browser/wa-sqlite-worker.ts";
import { createInMemoryWorkerPortPair } from "../browser/worker-protocol.ts";
import { BrowserTabRpcClient } from "../browser/browser-tab-rpc.ts";
import { mapDeadLetterRow, mapOutboxMutationRow } from "../sqlite/outbox-mappers.ts";
import { DEFAULT_REPLICA_META, parseReplicaSyncMetaJson } from "../sqlite/replica-mappers.ts";
import {
  isValidTabRpcResponseOrSignal,
  isValidWorkerRequestShape,
  parseEntityDeleteRefShape,
  parseOutboxMutationStatus,
  parseOutboxOpEnvelope,
  parseReplicaSyncMeta,
  parseReplicaSyncMetaPatch,
  parseStoredSyncEntityShape,
  parseSyncConflictDetailShape,
  parseTabRpcRequest,
} from "./local-codecs.ts";
import type { ReplicaSyncMeta } from "../types/index.ts";

const BASE_META: ReplicaSyncMeta = {
  key: "primary",
  syncEpoch: "ep_base",
  lastSeq: 0,
  scopeHash: null,
  bootstrapComplete: false,
  bootstrapPhase: "idle",
  bootstrapStartSeq: null,
  bootstrapCursor: null,
  lastChecksumAt: null,
  lastPullAt: null,
  lastPushAt: null,
  serverInstanceId: null,
};

const VALID_ENTITY = {
  key: "document:doc_1",
  entityType: "document" as const,
  entityId: "doc_1",
  spaceId: asSpaceId("spc_1"),
  scopeRootType: "document" as const,
  scopeRootId: "doc_1",
  syncSeq: 5,
  version: 2,
  updatedAt: "2026-12-01T00:00:00.000Z",
  data: { id: "doc_1" },
};

describe("sync-engine local-codecs zero-zod closure", () => {
  test("local-codecs.ts and browser.ts bundle without runtime schema markers, core root barrel, or engine-helpers", async () => {
    // Single Bun.build invocation avoids Bun 1.3.14's repeated-file cache bug across calls in one process.
    const built = await Bun.build({
      entrypoints: [
        join(import.meta.dirname, "local-codecs.ts"),
        join(import.meta.dirname, "../browser.ts"),
      ],
      target: "browser",
      metafile: true,
      external: ["nanoid", "zod"],
    });
    expect(built.success).toBe(true);
    const inputs = Object.keys(built.metafile?.inputs ?? {});
    expect(inputs.some((p) => p.endsWith("packages/core/src/index.ts"))).toBe(false);
    expect(inputs.some((p) => p.endsWith("engine-helpers.ts"))).toBe(false);
    expect(inputs.some((p) => p.includes("node_modules/zod") || p === "zod")).toBe(false);
    for (const out of built.outputs) {
      const text = await out.text();
      for (const marker of ["_zod", "$Zod", "zod/v4", "ZodError", "toJSONSchema"]) {
        expect(text).not.toContain(marker);
      }
    }
  });
});

describe("ReplicaSyncMeta projection state round-trip (P0)", () => {
  test("preserves and validates confirmedBaselines and discardedMutations across parse and SqliteReplicaStore", async () => {
    const confirmedBaselines = {
      "document:doc_1": { kind: "absent" as const },
      "document:doc_2": { kind: "present" as const, entity: VALID_ENTITY },
    };
    const discardedMutations = [
      {
        namespace: "ns_rt",
        entityType: "document" as const,
        entityId: "doc_1",
        mutationId: "mut_1",
        reason: "explicit_discard" as const,
      },
      {
        namespace: "ns_rt",
        entityType: "task" as const,
        entityId: "tsk_1",
        mutationId: "mut_2",
        reason: "accepted_server" as const,
      },
    ];

    expect(
      parseReplicaSyncMeta({ ...BASE_META, confirmedBaselines: "bad" }, BASE_META),
    ).toBeNull();
    expect(
      parseReplicaSyncMeta(
        { ...BASE_META, confirmedBaselines: { "doc:1": { kind: "unknown" } } },
        BASE_META,
      ),
    ).toBeNull();
    expect(
      parseReplicaSyncMeta(
        { ...BASE_META, confirmedBaselines: { "doc:1": { kind: "present", entity: { bad: true } } } },
        BASE_META,
      ),
    ).toBeNull();
    expect(
      parseReplicaSyncMeta({ ...BASE_META, discardedMutations: "bad" }, BASE_META),
    ).toBeNull();
    expect(
      parseReplicaSyncMeta(
        {
          ...BASE_META,
          discardedMutations: [{ ...discardedMutations[0], reason: "other" }],
        },
        BASE_META,
      ),
    ).toBeNull();
    expect(
      parseReplicaSyncMeta(
        {
          ...BASE_META,
          discardedMutations: [{ ...discardedMutations[0], entityType: "custom:BAD" }],
        },
        BASE_META,
      ),
    ).toBeNull();
    expect(
      parseReplicaSyncMetaPatch({ confirmedBaselines, discardedMutations }),
    ).toEqual({
      ok: true,
      value: { confirmedBaselines, discardedMutations },
    });

    const db = new Database(":memory:");
    try {
      const exec: SqliteExecutor = {
        exec: (sql) => void db.exec(sql),
        run: (sql, params) => {
          const r = db.query(sql).run(...((params ?? []) as []));
          return { changes: r.changes, lastInsertRowid: r.lastInsertRowid };
        },
        get: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
          db.query<T, []>(sql).get(...((params ?? []) as [])) ?? null,
        all: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
          db.query<T, []>(sql).all(...((params ?? []) as [])),
      };
      await initializeSqliteSyncSchema(exec);
      const store = new SqliteReplicaStore(exec, "ns_rt");
      const metaToSave: ReplicaSyncMetaWithProjectionState = {
        ...BASE_META,
        protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
        confirmedBaselines,
        discardedMutations,
      };
      await store.putMeta(metaToSave);
      const loaded = await store.getMeta();
      expect(loaded).toMatchObject({ confirmedBaselines, discardedMutations });

      await store.applyEntriesMonotonic([VALID_ENTITY], undefined, { lastSeq: 10 });
      const afterApply = await store.getMeta();
      expect(afterApply).toMatchObject({
        lastSeq: 10,
        confirmedBaselines,
        discardedMutations,
      });
    } finally {
      db.close();
    }
  });
});

describe("ReplicaSyncMeta & patch codecs (Red #2)", () => {
  test("parseReplicaSyncMetaJson rejects invalid fields, negative versions, and empty/unknown objects", () => {
    expect(parseReplicaSyncMetaJson(123)).toBeNull();
    expect(parseReplicaSyncMetaJson("{invalid")).toBeNull();
    expect(parseReplicaSyncMetaJson("[]")).toBeNull();
    expect(parseReplicaSyncMetaJson("{}")).toBeNull();
    expect(parseReplicaSyncMetaJson(JSON.stringify({ bogus: true }))).toBeNull();
    expect(
      parseReplicaSyncMetaJson(JSON.stringify({ lastSeq: "abc", bootstrapPhase: "bogus" })),
    ).toBeNull();
    expect(parseReplicaSyncMetaJson(JSON.stringify({ protocolVersion: -1 }))).toBeNull();
    expect(parseReplicaSyncMetaJson(JSON.stringify({ protocolVersion: 3.5 }))).toBeNull();
    expect(parseReplicaSyncMetaJson(JSON.stringify({ workspaceSchemaVersion: -2 }))).toBeNull();
    expect(parseReplicaSyncMetaJson(JSON.stringify({ lastPullAt: "now" }))).toBeNull();
    expect(parseReplicaSyncMetaJson(JSON.stringify({ key: "secondary" }))).toBeNull();
    expect(parseReplicaSyncMetaJson(JSON.stringify({ bootstrapComplete: "yes" }))).toBeNull();
  });

  test("parseReplicaSyncMeta accepts active v3, unversioned legacy, null versions, and all bootstrap phases", () => {
    for (const phase of ["idle", "hot", "full", "ready"] as const) {
      const parsed = parseReplicaSyncMeta(
        {
          key: "primary",
          syncEpoch: "ep_1",
          lastSeq: 12,
          scopeHash: "hash_1",
          bootstrapComplete: true,
          bootstrapPhase: phase,
          bootstrapStartSeq: 1,
          bootstrapCursor: "cur_1",
          lastChecksumAt: 100,
          lastPullAt: 200,
          lastPushAt: 300,
          serverInstanceId: "srv_1",
          protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
          workspaceSchemaVersion: 2,
        },
        BASE_META,
      );
      expect(parsed).toEqual({
        key: "primary",
        syncEpoch: "ep_1",
        lastSeq: 12,
        scopeHash: "hash_1",
        bootstrapComplete: true,
        bootstrapPhase: phase,
        bootstrapStartSeq: 1,
        bootstrapCursor: "cur_1",
        lastChecksumAt: 100,
        lastPullAt: 200,
        lastPushAt: 300,
        serverInstanceId: "srv_1",
        protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
        workspaceSchemaVersion: 2,
      });
    }

    // Minimal v3 row without protocolVersion must NOT fabricate protocolVersion=3 (D5 depends on omission)
    const unversioned = parseReplicaSyncMetaJson(
      JSON.stringify({ syncEpoch: "ep_old", lastSeq: 3, bootstrapComplete: false, bootstrapPhase: "hot" }),
    );
    expect(unversioned).not.toBeNull();
    expect(unversioned?.syncEpoch).toBe("ep_old");
    expect(unversioned?.lastSeq).toBe(3);
    expect(unversioned?.bootstrapPhase).toBe("hot");
    expect(unversioned && "protocolVersion" in unversioned).toBe(false);
    expect(unversioned && "workspaceSchemaVersion" in unversioned).toBe(false);

    // Null protocolVersion and workspaceSchemaVersion preserved explicitly
    const nulled = parseReplicaSyncMeta(
      {
        protocolVersion: null,
        workspaceSchemaVersion: null,
        lastChecksumAt: null,
        syncEpoch: null,
        scopeHash: null,
        bootstrapStartSeq: null,
        bootstrapCursor: null,
        lastPullAt: null,
        lastPushAt: null,
        serverInstanceId: null,
        lastSeq: undefined,
        bootstrapPhase: "bogus",
      },
      DEFAULT_REPLICA_META,
    );
    expect(nulled).toBeNull();

    const validNulls = parseReplicaSyncMeta(
      {
        protocolVersion: null,
        workspaceSchemaVersion: null,
        lastSeq: 0,
        bootstrapComplete: false,
        syncEpoch: null,
        scopeHash: null,
        bootstrapStartSeq: null,
        bootstrapCursor: null,
        lastChecksumAt: null,
        lastPullAt: null,
        lastPushAt: null,
        serverInstanceId: null,
      },
      DEFAULT_REPLICA_META,
    );
    expect(validNulls?.protocolVersion).toBeNull();
    expect(validNulls?.workspaceSchemaVersion).toBeNull();
    expect(validNulls?.bootstrapPhase).toBe("idle");
  });

  test("parseReplicaSyncMetaPatch enforces strict allowlist, field types, and skips undefined", () => {
    expect(parseReplicaSyncMetaPatch(null).ok).toBe(false);
    expect(parseReplicaSyncMetaPatch({ evilKey: 1 }).ok).toBe(false);
    expect(parseReplicaSyncMetaPatch({ toString: () => "x" }).ok).toBe(false);
    expect(parseReplicaSyncMetaPatch({ lastSeq: -1 }).ok).toBe(false);
    expect(parseReplicaSyncMetaPatch({ protocolVersion: "3" }).ok).toBe(false);
    expect(parseReplicaSyncMetaPatch({ bootstrapPhase: "unknown" }).ok).toBe(false);
    expect(parseReplicaSyncMetaPatch({ lastPullAt: Number.POSITIVE_INFINITY }).ok).toBe(false);

    const ok = parseReplicaSyncMetaPatch({
      key: "primary",
      syncEpoch: "ep_2",
      lastSeq: 7,
      scopeHash: undefined,
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      workspaceSchemaVersion: null,
      lastChecksumAt: 50,
    });
    expect(ok).toEqual({
      ok: true,
      value: {
        key: "primary",
        syncEpoch: "ep_2",
        lastSeq: 7,
        protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
        workspaceSchemaVersion: null,
        lastChecksumAt: 50,
      },
    });
  });
});

describe("Stored entity, delete ref, outbox op, and conflict codecs (Red #5)", () => {
  test("parseOutboxMutationStatus checks exact closed status set", () => {
    for (const s of ["pending", "in_flight", "conflict", "blocked_by_dependency"]) {
      expect(parseOutboxMutationStatus(s)).toBe(true);
    }
    expect(parseOutboxMutationStatus("done")).toBe(false);
    expect(parseOutboxMutationStatus(42)).toBe(false);
  });

  test("parseStoredSyncEntityShape validates required and optional fields", () => {
    expect(parseStoredSyncEntityShape(VALID_ENTITY)).toEqual(VALID_ENTITY);
    const withExtras = {
      ...VALID_ENTITY,
      spaceId: null,
      scopeRootType: null,
      scopeRootId: null,
      version: null,
      oversize: true,
      contentSha256: "abc",
      byteSize: 128,
    };
    expect(parseStoredSyncEntityShape(withExtras)).toEqual(withExtras);

    const invalidCases: unknown[] = [
      null,
      { ...VALID_ENTITY, key: "" },
      { ...VALID_ENTITY, entityType: "not_a_type" },
      { ...VALID_ENTITY, entityId: "" },
      { ...VALID_ENTITY, entityId: "   " },
      { ...VALID_ENTITY, spaceId: "" },
      { ...VALID_ENTITY, spaceId: "   " },
      { ...VALID_ENTITY, spaceId: 123 },
      { ...VALID_ENTITY, scopeRootType: "bad_root" },
      { ...VALID_ENTITY, scopeRootId: 99 },
      { ...VALID_ENTITY, syncSeq: Number.NaN },
      { ...VALID_ENTITY, version: Number.POSITIVE_INFINITY },
      { ...VALID_ENTITY, updatedAt: 100 },
      (() => {
        const copy: Record<string, unknown> = { ...VALID_ENTITY };
        delete copy.data;
        return copy;
      })(),
      { ...VALID_ENTITY, oversize: "yes" },
      { ...VALID_ENTITY, contentSha256: 99 },
      { ...VALID_ENTITY, byteSize: Number.NaN },
    ];
    for (const bad of invalidCases) {
      expect(parseStoredSyncEntityShape(bad)).toBeNull();
    }
  });

  test("parseEntityDeleteRefShape validates entityType and entityId", () => {
    expect(parseEntityDeleteRefShape({ entityType: "document", entityId: "doc_1" })).toEqual({
      entityType: "document",
      entityId: "doc_1",
    });
    expect(parseEntityDeleteRefShape({ entityType: "custom:note", entityId: "obj_1" })).toEqual({
      entityType: "custom:note",
      entityId: "obj_1",
    });
    expect(parseEntityDeleteRefShape(null)).toBeNull();
    expect(parseEntityDeleteRefShape({ entityType: "bad", entityId: "doc_1" })).toBeNull();
    expect(parseEntityDeleteRefShape({ entityType: "document", entityId: "" })).toBeNull();
    expect(parseEntityDeleteRefShape({ entityType: "document", entityId: "   " })).toBeNull();
  });

  test("parseOutboxOpEnvelope and mappers preserve legacy { kind } ops and fail closed on corrupt rows", () => {
    const legacyOp = { kind: "legacy.v1", entityId: "doc_1" };
    expect<unknown>(parseOutboxOpEnvelope(legacyOp)).toEqual(legacyOp);
    expect(parseOutboxOpEnvelope({ op: "object.patch", entityType: "document" })).not.toBeNull();
    expect(parseOutboxOpEnvelope({})).toBeNull();
    expect(parseOutboxOpEnvelope({ op: "" })).toBeNull();
    expect(parseOutboxOpEnvelope({ kind: "" })).toBeNull();
    expect(parseOutboxOpEnvelope("str")).toBeNull();

    const mappedLegacy = mapOutboxMutationRow({
      mutation_id: "mut_legacy",
      client_id: "cli_1",
      client_seq: 1,
      partition_key: "doc:doc_1",
      group_id: null,
      depends_on_json: "[]",
      op_json: JSON.stringify(legacyOp),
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
    expect<unknown>(mappedLegacy.op).toEqual(legacyOp);

    expect(() =>
      mapOutboxMutationRow({
        mutation_id: "mut_bad_op",
        client_id: "cli_1",
        client_seq: 1,
        partition_key: "doc:doc_1",
        group_id: null,
        depends_on_json: "[]",
        op_json: "{}",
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
      }),
    ).toThrow(/Corrupt outbox mutation/);

    expect(() =>
      mapOutboxMutationRow({
        mutation_id: "mut_bad_conflict",
        client_id: "cli_1",
        client_seq: 2,
        partition_key: "doc:doc_1",
        group_id: null,
        depends_on_json: "[]",
        op_json: JSON.stringify({ op: "object.patch", entityType: "document", entityId: "doc_1", patch: {} }),
        status: "conflict",
        retry_count: 0,
        next_retry_at: 0,
        created_at: "2026-12-01T00:00:00.000Z",
        updated_at: "2026-12-01T00:00:00.000Z",
        derived_from_mutation_id: null,
        sent_content_snapshot: null,
        last_error_code: null,
        last_error_message: null,
        conflict_detail_json: JSON.stringify({ bogus: true }),
      }),
    ).toThrow(/conflict_detail_json/);

    let badJsonOpErr: unknown = null;
    try {
      mapOutboxMutationRow({
        mutation_id: "mut_bad_json_op",
        client_id: "cli_1",
        client_seq: 1,
        partition_key: "doc:doc_1",
        group_id: null,
        depends_on_json: "[]",
        op_json: "{bad",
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
    } catch (err) {
      badJsonOpErr = err;
    }
    expect(badJsonOpErr).toBeInstanceOf(Error);
    expect((badJsonOpErr as Error).message).toMatch(/mut_bad_json_op.*op_json.*invalid JSON/i);
    expect((badJsonOpErr as Error).cause).toBeDefined();

    let badJsonConflictErr: unknown = null;
    try {
      mapOutboxMutationRow({
        mutation_id: "mut_bad_json_cd",
        client_id: "cli_1",
        client_seq: 2,
        partition_key: "doc:doc_1",
        group_id: null,
        depends_on_json: "[]",
        op_json: JSON.stringify({ op: "object.patch", entityType: "document", entityId: "doc_1", patch: {} }),
        status: "conflict",
        retry_count: 0,
        next_retry_at: 0,
        created_at: "2026-12-01T00:00:00.000Z",
        updated_at: "2026-12-01T00:00:00.000Z",
        derived_from_mutation_id: null,
        sent_content_snapshot: null,
        last_error_code: null,
        last_error_message: null,
        conflict_detail_json: "{bad",
      });
    } catch (err) {
      badJsonConflictErr = err;
    }
    expect(badJsonConflictErr).toBeInstanceOf(Error);
    expect((badJsonConflictErr as Error).message).toMatch(/mut_bad_json_cd.*conflict_detail_json.*invalid JSON/i);
    expect((badJsonConflictErr as Error).cause).toBeDefined();

    let badJsonDlErr: unknown = null;
    try {
      mapDeadLetterRow({
        mutation_id: "dl_bad_json",
        client_id: "cli_1",
        client_seq: 1,
        partition_key: "doc:1",
        group_id: null,
        depends_on_json: "[]",
        derived_from_mutation_id: null,
        op_json: "{bad",
        error_code: "ERR",
        error_message: "bad",
        failed_at: "2026-12-01T00:00:00.000Z",
        retryable: 0,
      });
    } catch (err) {
      badJsonDlErr = err;
    }
    expect(badJsonDlErr).toBeInstanceOf(Error);
    expect((badJsonDlErr as Error).message).toMatch(/dl_bad_json.*op_json.*invalid JSON/i);
    expect((badJsonDlErr as Error).cause).toBeDefined();

    expect(() =>
      mapDeadLetterRow({
        mutation_id: "dl_bad",
        client_id: "cli_1",
        client_seq: 1,
        partition_key: "doc:1",
        group_id: null,
        depends_on_json: "[]",
        derived_from_mutation_id: null,
        op_json: "{}",
        error_code: "ERR",
        error_message: "bad",
        failed_at: "2026-12-01T00:00:00.000Z",
        retryable: 0,
      }),
    ).toThrow(/Corrupt dead letter/);
  });

  test("parseSyncConflictDetailShape validates required & optional fields", () => {
    const validBase = {
      entityId: asDocumentId("doc_1"),
      serverVersion: 3,
      serverContentMarkdown: "srv",
      localContentMarkdown: "loc",
      baseVersion: 2,
      reason: "version_conflict",
      detectedAt: "2026-12-01T00:00:00.000Z",
    };
    expect(parseSyncConflictDetailShape(validBase)).toEqual(validBase);
    const full = {
      ...validBase,
      nodeId: asOutlineNodeId("nod_1"),
      outline: {
        documentId: asDocumentId("doc_1"),
        nodeId: asOutlineNodeId("nod_1"),
        kind: "field_diverged" as const,
        fields: [],
        baseVersion: 1,
        serverVersion: 2,
        serverNode: { id: asOutlineNodeId("nod_1") },
        baseContentMarkdown: "",
        serverContentMarkdown: "s",
        localContentMarkdown: "l",
      },
      serverSyncSeq: 9,
      serverEntity: { id: "doc_1" },
    };
    expect<unknown>(parseSyncConflictDetailShape(full)).toEqual(full);
    expect(
      parseSyncConflictDetailShape({
        ...full,
        outline: { ...full.outline, kind: "unknown_kind" },
      }),
    ).toBeNull();
    expect(
      parseSyncConflictDetailShape({
        ...full,
        outline: { ...full.outline, serverNode: null },
      }),
    ).toBeNull();

    const invalidList: unknown[] = [
      null,
      { ...validBase, entityId: "" },
      { ...validBase, entityId: "   " },
      { ...validBase, nodeId: "" },
      { ...validBase, nodeId: "   " },
      { ...validBase, outline: { ...full.outline, documentId: "   " } },
      { ...validBase, outline: { ...full.outline, nodeId: "   " } },
      { ...validBase, serverVersion: Number.NaN },
      { ...validBase, serverContentMarkdown: 1 },
      { ...validBase, localContentMarkdown: null },
      { ...validBase, baseVersion: Number.POSITIVE_INFINITY },
      { ...validBase, reason: 42 },
      { ...validBase, detectedAt: null },
      { ...validBase, nodeId: 123 },
      { ...validBase, outline: "bad" },
      { ...validBase, serverSyncSeq: Number.NaN },
      { ...validBase, serverEntity: [] },
    ];
    for (const bad of invalidList) {
      expect(parseSyncConflictDetailShape(bad)).toBeNull();
    }
  });
});

describe("Worker RPC and Tab RPC strict codecs (Red #3a & #3b)", () => {
  test("isValidWorkerRequestShape validates all 17 kinds and rejects malformed frames", () => {
    const validRequests: readonly unknown[] = [
      { id: 0, kind: "prewarm" },
      { id: 1, kind: "prewarm", syncWasmUrl: "/w.wasm", locateSyncWasm: (f: string) => f },
      { id: 2, kind: "open", options: { namespace: "ns_1", sessionGeneration: 1 } },
      { id: 3, kind: "reopen" },
      { id: 4, kind: "reopen", options: { namespace: "ns_1" } },
      { id: 5, kind: "exec", sql: "SELECT 1" },
      { id: 6, kind: "exec", sql: "SELECT 1", txId: "tx_1" },
      { id: 7, kind: "run", sql: "INSERT INTO t VALUES (?)", params: [1], txId: "tx_1" },
      { id: 8, kind: "get", sql: "SELECT 1" },
      { id: 9, kind: "all", sql: "SELECT 1", params: [] },
      { id: 10, kind: "batch", statements: [{ sql: "SELECT 1", kind: "get", params: [] }] },
      { id: 11, kind: "batch", statements: [{ sql: "DELETE FROM t" }], txId: "tx_1" },
      { id: 12, kind: "tx_begin" },
      { id: 13, kind: "tx_commit", txId: "tx_1" },
      { id: 14, kind: "tx_rollback", txId: "tx_1" },
      { id: 15, kind: "tx_abort_active", reason: "timeout" },
      { id: 16, kind: "incremental_vacuum", pages: 100 },
      { id: 17, kind: "integrity_check" },
      { id: 18, kind: "inspect_diagnostics" },
      { id: 19, kind: "destroy_namespace", namespace: "ns_1", sessionGeneration: 2 },
      { id: 20, kind: "close" },
    ];
    for (const msg of validRequests) {
      expect(isValidWorkerRequestShape(msg)).toBe(true);
    }

    const invalidRequests: readonly unknown[] = [
      null,
      { id: -1, kind: "tx_begin" },
      { id: 1.5, kind: "tx_begin" },
      { id: 1, kind: "" },
      { id: 1, kind: "bogus" },
      { id: 1, kind: "toString" },
      { id: 1, kind: "prewarm", syncWasmUrl: 42 },
      { id: 1, kind: "prewarm", locateSyncWasm: "nope" },
      { id: 1, kind: "open" },
      { id: 1, kind: "open", options: { namespace: "" } },
      { id: 1, kind: "open", options: { namespace: "ns", sessionGeneration: -1 } },
      { id: 1, kind: "reopen", options: { namespace: "" } },
      { id: 1, kind: "exec" },
      { id: 1, kind: "exec", sql: "SELECT 1", txId: "" },
      { id: 1, kind: "run", sql: "SELECT 1", params: "nope" },
      { id: 1, kind: "get", sql: "" },
      { id: 1, kind: "all", sql: "SELECT 1", params: {} },
      { id: 1, kind: "batch", statements: "nope" },
      { id: 1, kind: "batch", statements: [null] },
      { id: 1, kind: "batch", statements: [{ sql: "" }] },
      { id: 1, kind: "batch", statements: [{ sql: "SELECT 1", kind: "invalid" }] },
      { id: 1, kind: "batch", statements: [{ sql: "SELECT 1", params: "bad" }] },
      { id: 1, kind: "batch", statements: [], txId: "" },
      { id: 1, kind: "tx_commit", txId: "" },
      { id: 1, kind: "tx_rollback" },
      { id: 1, kind: "tx_abort_active", reason: 123 },
      { id: 1, kind: "incremental_vacuum", pages: Number.NaN },
      { id: 1, kind: "destroy_namespace", namespace: "ns_1" },
      { id: 1, kind: "destroy_namespace", namespace: "", sessionGeneration: 1 },
    ];
    for (const bad of invalidRequests) {
      expect(isValidWorkerRequestShape(bad)).toBe(false);
    }
  });

  test("parseTabRpcRequest and isValidTabRpcResponseOrSignal validate all request/reply shapes", () => {
    expect(
      parseTabRpcRequest({
        kind: "rpc_mutation_request",
        requestId: "r1",
        sessionGeneration: 1,
        op: "sync.enqueue_mutation",
        sentAtMs: 100,
        payload: {},
        senderTabId: "tab_1",
      }),
    ).toMatchObject({ kind: "rpc_mutation_request", requestId: "r1", senderTabId: "tab_1" });
    expect(
      parseTabRpcRequest({
        kind: "rpc_query_ids_request",
        requestId: "r2",
        sessionGeneration: 0,
        ast: { entityTypes: ["document"] },
        scopeFilter: {},
      }),
    ).toMatchObject({ kind: "rpc_query_ids_request", senderTabId: "" });
    expect(
      parseTabRpcRequest({
        kind: "rpc_hydrate_entities_request",
        requestId: "r3",
        sessionGeneration: 0,
        entityKeys: ["a:b", "document:doc_1"],
        senderTabId: "tab_1",
      }),
    ).not.toBeNull();

    for (const bad of [
      null,
      { kind: "rpc_mutation_request", requestId: "", sessionGeneration: 1, op: "x", sentAtMs: 1 },
      { kind: "rpc_mutation_request", requestId: "r", sessionGeneration: -1, op: "x", sentAtMs: 1 },
      { kind: "rpc_mutation_request", requestId: "r", sessionGeneration: 1, op: "", sentAtMs: 1 },
      { kind: "rpc_mutation_request", requestId: "r", sessionGeneration: 1, op: "x", sentAtMs: Number.NaN },
      { kind: "rpc_query_ids_request", requestId: "r", sessionGeneration: 1, ast: "bad", scopeFilter: {} },
      { kind: "rpc_query_ids_request", requestId: "r", sessionGeneration: 1, ast: {}, scopeFilter: null },
      { kind: "rpc_hydrate_entities_request", requestId: "r", sessionGeneration: 1, entityKeys: [123] },
      { kind: "rpc_hydrate_entities_request", requestId: "r", sessionGeneration: 1, entityKeys: ["a:"] },
      { kind: "rpc_hydrate_entities_request", requestId: "r", sessionGeneration: 1, entityKeys: [":b"] },
      { kind: "rpc_hydrate_entities_request", requestId: "r", sessionGeneration: 1, entityKeys: ["ab"] },
      { kind: "rpc_hydrate_entities_request", requestId: "r", sessionGeneration: 1, entityKeys: ["abc"] },
      { kind: "rpc_hydrate_entities_request", requestId: "r", sessionGeneration: 1, entityKeys: "nope" },
      { kind: "unknown", requestId: "r", sessionGeneration: 1 },
    ]) {
      expect(parseTabRpcRequest(bad)).toBeNull();
    }

    const validReplies: readonly unknown[] = [
      { kind: "rpc_mutation_response", requestId: "r1", ok: true, replayed: false, result: null },
      {
        kind: "rpc_query_ids_response",
        requestId: "r2",
        ok: true,
        page: { entityKeys: ["document:doc_1"], totalCount: 1, hasMore: false, nextCursor: null },
      },
      {
        kind: "rpc_hydrate_entities_response",
        requestId: "r3",
        ok: true,
        entities: [VALID_ENTITY],
      },
      {
        kind: "rpc_error_response",
        requestId: "r4",
        ok: false,
        errorCode: "RPC_STALE_GENERATION",
        errorMessage: "stale",
      },
      { kind: "rpc_host_suspended", sessionGeneration: 1 },
      { kind: "rpc_host_resumed", sessionGeneration: 1 },
    ];
    for (const reply of validReplies) {
      expect(isValidTabRpcResponseOrSignal(reply)).toBe(true);
    }

    const invalidReplies: readonly unknown[] = [
      null,
      { kind: "toString" },
      { kind: "bogus" },
      { kind: "rpc_mutation_response" },
      { kind: "rpc_mutation_response", requestId: "r1", ok: true, replayed: "no", result: null },
      { kind: "rpc_mutation_response", requestId: "r1", ok: true, replayed: false },
      { kind: "rpc_query_ids_response", requestId: "r2", ok: true, page: null },
      {
        kind: "rpc_query_ids_response",
        requestId: "r2",
        ok: true,
        page: { entityKeys: [1], totalCount: 1, hasMore: false, nextCursor: null },
      },
      {
        kind: "rpc_query_ids_response",
        requestId: "r2",
        ok: true,
        page: { entityKeys: [], totalCount: Number.NaN, hasMore: false, nextCursor: null },
      },
      {
        kind: "rpc_query_ids_response",
        requestId: "r2",
        ok: true,
        page: { entityKeys: [], totalCount: 0, hasMore: false, nextCursor: 123 },
      },
      {
        kind: "rpc_hydrate_entities_response",
        requestId: "r3",
        ok: true,
        entities: [{ bogus: true }],
      },
      {
        kind: "rpc_error_response",
        requestId: "r4",
        ok: false,
        errorCode: "UNKNOWN_CODE",
        errorMessage: "bad",
      },
      {
        kind: "rpc_error_response",
        requestId: "r4",
        ok: false,
        errorCode: "RPC_INTERNAL_ERROR",
        errorMessage: 123,
      },
      { kind: "rpc_host_suspended", sessionGeneration: -1 },
      { kind: "rpc_host_resumed" },
    ];
    for (const reply of invalidReplies) {
      expect(isValidTabRpcResponseOrSignal(reply)).toBe(false);
    }
  });

  test("wa-sqlite-worker and BrowserTabRpcClient ignore malformed RPC messages end-to-end", async () => {
    const pair = createInMemoryWorkerPortPair();
    const replies: unknown[] = [];
    pair.clientPort.onmessage = (ev) => {
      replies.push(ev.data);
    };
    const detach = attachWaSqliteWorkerHost(pair.workerPort, {
      probeOpfsSync: () => Promise.resolve({ ok: true, reason: "ok" }),
    });
    try {
      pair.clientPort.postMessage({ id: 1, kind: "bogus" });
      pair.clientPort.postMessage({ id: 2, kind: "exec" });
      await new Promise((r) => setTimeout(r, 20));
      expect(replies).toEqual([]);
    } finally {
      detach();
    }

    let channel: {
      onmessage: ((ev: { readonly data: unknown }) => void) | null;
      postMessage: (m: unknown) => void;
      close: () => void;
    } | null = null;
    const client = new BrowserTabRpcClient({
      namespace: "ns_codec_tab",
      sessionGeneration: 1,
      requestTimeoutMs: 40,
      maxRetries: 0,
      lifecycleTarget: null,
      broadcastChannelFactory: () => {
        channel = {
          onmessage: null,
          postMessage: () => {
            queueMicrotask(() => {
              channel?.onmessage?.({ data: { kind: "rpc_mutation_response" } });
              channel?.onmessage?.({ data: { kind: "rpc_mutation_response", requestId: "r1" } });
            });
          },
          close: () => {
            if (channel) channel.onmessage = null;
          },
        };
        return channel;
      },
    });
    client.start();
    try {
      let caught: unknown = null;
      try {
        await client.mutate("sync.enqueue_mutation", {}, { requestId: "r1", sentAtMs: Date.now() });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toMatch(/timed out/i);
    } finally {
      await client.close();
    }
  });
});
