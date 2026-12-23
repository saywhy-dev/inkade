import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { asDocumentId, asSpaceId } from "@inkade/core";
import { SqliteOutboxStore } from "@inkade/sync-engine/sqlite-adapter";
import {
  createWebTabRpcForwarder,
  executeDefaultWebTabRpcMutationInTx,
} from "./tab-rpc.ts";

async function captureRejection(run: () => Promise<unknown>): Promise<Error> {
  try {
    await run();
  } catch (err) {
    return err instanceof Error ? err : new Error(String(err));
  }
  throw new Error("Expected promise to reject");
}

describe("tab-rpc self-promotion fence & payload validation", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) await fn();
  });

  it("rejects malformed BroadcastChannel payloads in executeDefaultWebTabRpcMutationInTx", async () => {
    const db = new Database(":memory:");
    cleanups.push(() => db.close());
    const exec = {
      exec: (sql: string) => void db.exec(sql),
      run: (sql: string, params?: readonly unknown[]) => {
        const res = db.query(sql).run(...((params ?? []) as never[]));
        return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
      },
      get: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
        (db.query<T, never[]>(sql).get(...((params ?? []) as never[])) ?? null) as T | null,
      all: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
        db.query<T, never[]>(sql).all(...((params ?? []) as never[])),
    };
    // Warm schema so failures strictly come from payload validation, not missing tables.
    await new SqliteOutboxStore(exec).listMutations();

    const badOpErr = await captureRejection(() =>
      executeDefaultWebTabRpcMutationInTx(exec, {
        kind: "rpc_mutation_request",
        requestId: "req_bad_op",
        sessionGeneration: 1,
        op: "sync.enqueue_mutation",
        sentAtMs: Date.now(),
        senderTabId: "tab_bad",
        payload: {
          clientId: "cli_1",
          op: { op: "object.upsert" },
          nowIso: new Date().toISOString(),
          nowMs: Date.now(),
        },
      }),
    );
    expect(badOpErr.message).toMatch(/Invalid/i);

    const badPutErr = await captureRejection(() =>
      executeDefaultWebTabRpcMutationInTx(exec, {
        kind: "rpc_mutation_request",
        requestId: "req_bad_put",
        sessionGeneration: 1,
        op: "sync.enqueue_with_projection",
        sentAtMs: Date.now(),
        senderTabId: "tab_bad",
        payload: {
          clientId: "cli_1",
          op: {
            op: "object.patch",
            entityType: "document",
            entityId: asDocumentId("doc_valid_1"),
            patch: { title: "ok" },
          },
          projection: {
            puts: [{ bogus: true }],
          },
          nowIso: new Date().toISOString(),
          nowMs: Date.now(),
        },
      }),
    );
    expect(badPutErr.message).toMatch(/Invalid/i);

    const badDelErr = await captureRejection(() =>
      executeDefaultWebTabRpcMutationInTx(exec, {
        kind: "rpc_mutation_request",
        requestId: "req_bad_del",
        sessionGeneration: 1,
        op: "sync.enqueue_with_projection",
        sentAtMs: Date.now(),
        senderTabId: "tab_bad",
        payload: {
          clientId: "cli_1",
          op: {
            op: "object.patch",
            entityType: "document",
            entityId: asDocumentId("doc_valid_2"),
            patch: { title: "ok" },
          },
          projection: {
            deletes: [{ entityType: "document" }],
          },
          nowIso: new Date().toISOString(),
          nowMs: Date.now(),
        },
      }),
    );
    expect(badDelErr.message).toMatch(/Invalid/i);

    const bogusOpErr = await captureRejection(() =>
      executeDefaultWebTabRpcMutationInTx(exec, {
        kind: "rpc_mutation_request",
        requestId: "req_bogus_op",
        sessionGeneration: 1,
        op: "sync.enqueue_mutation",
        sentAtMs: Date.now(),
        senderTabId: "tab_bad",
        payload: {
          clientId: "cli_1",
          op: { totallyBogus: true },
          nowIso: new Date().toISOString(),
          nowMs: Date.now(),
        },
      }),
    );
    expect(bogusOpErr.message).toMatch(/Invalid/i);

    const nanNowMsErr = await captureRejection(() =>
      executeDefaultWebTabRpcMutationInTx(exec, {
        kind: "rpc_mutation_request",
        requestId: "req_nan_now_ms",
        sessionGeneration: 1,
        op: "sync.enqueue_with_projection",
        sentAtMs: Date.now(),
        senderTabId: "tab_bad",
        payload: {
          clientId: "cli_1",
          op: {
            op: "object.patch",
            entityType: "document",
            entityId: asDocumentId("doc_nan_ms"),
            patch: { title: "ok" },
          },
          nowIso: new Date().toISOString(),
          nowMs: Number.NaN,
        },
      }),
    );
    expect(nanNowMsErr.message).toMatch(/Invalid/i);

    const groupNanNowMsErr = await captureRejection(() =>
      executeDefaultWebTabRpcMutationInTx(exec, {
        kind: "rpc_mutation_request",
        requestId: "req_group_nan_now_ms",
        sessionGeneration: 1,
        op: "sync.enqueue_group_with_projection",
        sentAtMs: Date.now(),
        senderTabId: "tab_bad",
        payload: {
          clientId: "cli_1",
          atomicity: "atomic",
          ops: [
            {
              op: "object.patch",
              entityType: "document",
              entityId: asDocumentId("doc_group_nan_ms"),
              patch: { title: "ok" },
            },
          ],
          nowIso: new Date().toISOString(),
          nowMs: Number.NaN,
        },
      }),
    );
    expect(groupNanNowMsErr.message).toMatch(/Invalid/i);

    const evilMetaErr = await captureRejection(() =>
      executeDefaultWebTabRpcMutationInTx(exec, {
        kind: "rpc_mutation_request",
        requestId: "req_evil_meta",
        sessionGeneration: 1,
        op: "sync.enqueue_with_projection",
        sentAtMs: Date.now(),
        senderTabId: "tab_bad",
        payload: {
          clientId: "cli_1",
          op: {
            op: "object.patch",
            entityType: "document",
            entityId: asDocumentId("doc_evil_meta"),
            patch: { title: "ok" },
          },
          projection: {
            metaUpdate: { arbitraryEvil: 999 },
          },
          nowIso: new Date().toISOString(),
          nowMs: Date.now(),
        },
      }),
    );
    expect(evilMetaErr.message).toMatch(/metaUpdate/i);

    const badMetaTypeErr = await captureRejection(() =>
      executeDefaultWebTabRpcMutationInTx(exec, {
        kind: "rpc_mutation_request",
        requestId: "req_bad_meta_type",
        sessionGeneration: 1,
        op: "sync.enqueue_group_with_projection",
        sentAtMs: Date.now(),
        senderTabId: "tab_bad",
        payload: {
          clientId: "cli_1",
          atomicity: "atomic",
          ops: [
            {
              op: "object.patch",
              entityType: "document",
              entityId: asDocumentId("doc_bad_meta_type"),
              patch: { title: "ok" },
            },
          ],
          projection: {
            metaUpdate: { lastSeq: -5 },
          },
          nowIso: new Date().toISOString(),
          nowMs: Date.now(),
        },
      }),
    );
    expect(badMetaTypeErr.message).toMatch(/metaUpdate/i);

    const missingAtomicityErr = await captureRejection(() =>
      executeDefaultWebTabRpcMutationInTx(exec, {
        kind: "rpc_mutation_request",
        requestId: "req_missing_atomicity",
        sessionGeneration: 1,
        op: "sync.enqueue_group_with_projection",
        sentAtMs: Date.now(),
        senderTabId: "tab_bad",
        payload: {
          clientId: "cli_1",
          ops: [
            {
              op: "object.patch",
              entityType: "document",
              entityId: asDocumentId("doc_missing_atom"),
              patch: { title: "ok" },
            },
          ],
          nowIso: new Date().toISOString(),
          nowMs: Date.now(),
        },
      }),
    );
    expect(missingAtomicityErr.message).toMatch(/atomicity/i);

    const independentWithGroupErr = await captureRejection(() =>
      executeDefaultWebTabRpcMutationInTx(exec, {
        kind: "rpc_mutation_request",
        requestId: "req_indep_with_grp",
        sessionGeneration: 1,
        op: "sync.enqueue_group_with_projection",
        sentAtMs: Date.now(),
        senderTabId: "tab_bad",
        payload: {
          clientId: "cli_1",
          atomicity: "independent",
          groupId: "grp_illegal",
          ops: [
            {
              op: "object.patch",
              entityType: "document",
              entityId: asDocumentId("doc_indep_grp"),
              patch: { title: "ok" },
            },
          ],
          nowIso: new Date().toISOString(),
          nowMs: Date.now(),
        },
      }),
    );
    expect(independentWithGroupErr.message).toMatch(/independent batch cannot specify groupId/i);

    const emptyGroupErr = await captureRejection(() =>
      executeDefaultWebTabRpcMutationInTx(exec, {
        kind: "rpc_mutation_request",
        requestId: "req_empty_grp",
        sessionGeneration: 1,
        op: "sync.enqueue_mutation",
        sentAtMs: Date.now(),
        senderTabId: "tab_bad",
        payload: {
          clientId: "cli_1",
          groupId: "   ",
          op: {
            op: "object.patch",
            entityType: "document",
            entityId: asDocumentId("doc_empty_grp"),
            patch: { title: "ok" },
          },
          nowIso: new Date().toISOString(),
          nowMs: Date.now(),
        },
      }),
    );
    expect(emptyGroupErr.message).toMatch(/groupId/i);

    const independentBatch = (await executeDefaultWebTabRpcMutationInTx(exec, {
      kind: "rpc_mutation_request",
      requestId: "req_valid_indep",
      sessionGeneration: 1,
      op: "sync.enqueue_group_with_projection",
      sentAtMs: Date.now(),
      senderTabId: "tab_ok",
      payload: {
        clientId: "cli_1",
        atomicity: "independent",
        ops: [
          {
            op: "object.patch",
            entityType: "document",
            entityId: asDocumentId("doc_indep_1"),
            patch: { title: "1" },
          },
          {
            op: "object.patch",
            entityType: "document",
            entityId: asDocumentId("doc_indep_2"),
            patch: { title: "2" },
          },
        ],
        nowIso: new Date().toISOString(),
        nowMs: Date.now(),
      },
    })) as { readonly records: readonly { readonly groupId?: string | null }[] };
    expect(independentBatch.records).toHaveLength(2);
    expect(independentBatch.records.filter((r) => r.groupId)).toHaveLength(0);

    const outlineDoc = asDocumentId("doc_ordered");
    await executeDefaultWebTabRpcMutationInTx(exec, {
      kind: "rpc_mutation_request", requestId: "req_outline", sessionGeneration: 1,
      op: "sync.enqueue_group_with_projection", sentAtMs: Date.now(), senderTabId: "tab_ok",
      payload: {
        clientId: "cli_1", atomicity: "outline_sequence", nowIso: new Date().toISOString(), nowMs: Date.now(),
        ops: ["nod_first", "nod_second"].map((id) => ({
          op: "outline.batch", entityId: outlineDoc, operations: [{ op: "create", id, contentMarkdown: id }],
        })),
      },
    });
    const outline = (await new SqliteOutboxStore(exec).listMutations()).filter((m) => m.op.op === "outline.batch");
    expect(outline).toHaveLength(2);
    if (!outline[0]) throw new Error("Missing first RPC page");
    expect(outline[1]?.dependsOn).toEqual([outline[0].mutationId]);
    expect(outline[1]?.groupId).toBeNull();

    const badOutboxRecords: unknown[] = [
      {
        mutationId: "mut_bad_op",
        clientId: "cli_1",
        clientSeq: 1,
        partitionKey: "doc:d1",
        dependsOn: [],
        op: { totallyBogus: true },
        status: "pending",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        mutationId: "mut_bad_status",
        clientId: "cli_1",
        clientSeq: 1,
        partitionKey: "doc:d1",
        dependsOn: [],
        op: { op: "object.patch", entityType: "document", entityId: asDocumentId("doc_1"), patch: { title: "ok" } },
        status: "not_a_status",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        mutationId: "mut_bad_retry",
        clientId: "cli_1",
        clientSeq: 1,
        partitionKey: "doc:d1",
        dependsOn: [],
        op: { op: "object.patch", entityType: "document", entityId: asDocumentId("doc_1"), patch: { title: "ok" } },
        status: "pending",
        retryCount: -1,
        nextRetryAt: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        mutationId: "mut_bad_seq",
        clientId: "cli_1",
        clientSeq: Number.NaN,
        partitionKey: "doc:d1",
        dependsOn: [],
        op: { op: "object.patch", entityType: "document", entityId: asDocumentId("doc_1"), patch: { title: "ok" } },
        status: "pending",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        mutationId: "mut_bad_next_retry",
        clientId: "cli_1",
        clientSeq: 1,
        partitionKey: "doc:d1",
        dependsOn: [],
        op: { op: "object.patch", entityType: "document", entityId: asDocumentId("doc_1"), patch: { title: "ok" } },
        status: "pending",
        retryCount: 0,
        nextRetryAt: Number.POSITIVE_INFINITY,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        mutationId: "mut_bad_depends",
        clientId: "cli_1",
        clientSeq: 1,
        partitionKey: "doc:d1",
        dependsOn: [123],
        op: { op: "object.patch", entityType: "document", entityId: asDocumentId("doc_1"), patch: { title: "ok" } },
        status: "pending",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];
    for (const [idx, rec] of badOutboxRecords.entries()) {
      const err = await captureRejection(() =>
        executeDefaultWebTabRpcMutationInTx(exec, {
          kind: "rpc_mutation_request",
          requestId: `req_bad_outbox_${idx}`,
          sessionGeneration: 1,
          op: "outbox.enqueue",
          sentAtMs: Date.now(),
          senderTabId: "tab_bad",
          payload: { record: rec },
        }),
      );
      expect(err.message).toMatch(/Invalid outbox\.enqueue/i);
    }

    // Valid outbox.enqueue with explicit nullable fields, optional dependsOn omitted and nextRetryAt: null normalizes cleanly
    const normalized = (await executeDefaultWebTabRpcMutationInTx(exec, {
      kind: "rpc_mutation_request",
      requestId: "req_valid_outbox_null_retry",
      sessionGeneration: 1,
      op: "outbox.enqueue",
      sentAtMs: Date.now(),
      senderTabId: "tab_ok",
      payload: {
        record: {
          mutationId: "mut_valid_null_retry",
          clientId: "cli_1",
          clientSeq: 0,
          partitionKey: "doc:doc_ok_1",
          groupId: null,
          derivedFromMutationId: null,
          sentContentSnapshot: null,
          lastErrorCode: null,
          lastErrorMessage: null,
          conflictDetail: null,
          op: {
            op: "object.patch",
            entityType: "document",
            entityId: asDocumentId("doc_ok_1"),
            patch: { title: "ok" },
          },
          status: "pending",
          retryCount: 0,
          nextRetryAt: null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      },
    })) as { readonly dependsOn: readonly string[]; readonly nextRetryAt: number; readonly clientSeq: number };
    expect(normalized.dependsOn).toEqual([]);
    expect(normalized.nextRetryAt).toBe(0);
    expect(normalized.clientSeq).toBeGreaterThan(0);
  });

  it("blocks self-promotion fallback before touching SQLite when session generation has advanced", async () => {
    let executorTouched = false;
    let assertCalls = 0;
    let activeGeneration = 1;
    let allowWrite = true;

    const fakeExecutor = {
      exec: () => {
        executorTouched = true;
      },
      run: () => {
        executorTouched = true;
        return { changes: 0 };
      },
      get: () => {
        executorTouched = true;
        return null;
      },
      all: () => {
        executorTouched = true;
        return [];
      },
    };

    const fakeClient = {
      mutate: () => Promise.reject(new Error("Tab promoted to sync leader while awaiting RPC")),
    } as unknown as Parameters<typeof createWebTabRpcForwarder>[0]["tabRpcClient"];

    const forwarder = createWebTabRpcForwarder({
      tabRpcClient: fakeClient,
      executor: fakeExecutor,
      writerGeneration: 1,
      getActiveSessionGeneration: () => activeGeneration,
      assertWriteAllowed: () => {
        assertCalls += 1;
        if (!allowWrite) {
          throw new Error("STALE_SESSION_FENCE_BLOCKED");
        }
      },
      isSelfLeader: () => true,
    });

    // 1. assertWriteAllowed() blocks fallback before touching bare SQLite executor
    allowWrite = false;
    const fenceErr = await captureRejection(() =>
      forwarder.enqueueMutation({
        clientId: "cli_1",
        op: {
          op: "object.upsert",
          entityType: "document",
          entityId: asDocumentId("doc_stale_fallback_1"),
          payload: {
            spaceId: asSpaceId("spc_fence"),
            kind: "article",
            title: "Blocked by assertWriteAllowed",
            contentMarkdown: "Must not touch SQLite",
          },
        },
        nowIso: new Date().toISOString(),
        nowMs: Date.now(),
        requestId: "req_stale_fence_1",
      }),
    );
    expect(fenceErr.message).toContain("STALE_SESSION_FENCE_BLOCKED");
    expect(assertCalls).toBe(1);
    expect(executorTouched).toBe(false);

    // 2. Even if assertWriteAllowed passes, dynamic activeSessionGeneration rejects stale writer via runWithRpcDedup
    allowWrite = true;
    activeGeneration = 2;
    const db = new Database(":memory:");
    cleanups.push(() => db.close());
    let sqlWriteOrReadCalls = 0;
    const guardedExec = {
      exec: (sql: string) => {
        if (!sql.startsWith("BEGIN") && !sql.startsWith("ROLLBACK")) {
          sqlWriteOrReadCalls += 1;
        }
        db.exec(sql);
      },
      run: () => {
        sqlWriteOrReadCalls += 1;
        return { changes: 0 };
      },
      get: () => {
        sqlWriteOrReadCalls += 1;
        return null;
      },
      all: () => {
        sqlWriteOrReadCalls += 1;
        return [];
      },
    };
    const forwarderGenCheck = createWebTabRpcForwarder({
      tabRpcClient: fakeClient,
      executor: guardedExec,
      writerGeneration: 1,
      getActiveSessionGeneration: () => activeGeneration,
      assertWriteAllowed: () => {
        assertCalls += 1;
      },
      isSelfLeader: () => true,
    });
    const genErr = await captureRejection(() =>
      forwarderGenCheck.enqueueMutation({
        clientId: "cli_1",
        op: {
          op: "object.upsert",
          entityType: "document",
          entityId: asDocumentId("doc_stale_fallback_2"),
          payload: {
            spaceId: asSpaceId("spc_fence"),
            kind: "article",
            title: "Blocked by dynamic generation",
            contentMarkdown: "Must not touch SQLite",
          },
        },
        nowIso: new Date().toISOString(),
        nowMs: Date.now(),
        requestId: "req_stale_fence_2",
      }),
    );
    expect(genErr.message).toMatch(/Rejected stale RPC generation 1 \(< active 2\)/);
    expect(assertCalls).toBe(2);
    expect(sqlWriteOrReadCalls).toBe(0);
  });

  it("rejects empty, whitespace-padded, >128-char, and non-string groupId identically across RPC decode and forwarder", async () => {
    const db = new Database(":memory:");
    cleanups.push(() => db.close());
    const exec = {
      exec: (sql: string) => void db.exec(sql),
      run: (sql: string, params?: readonly unknown[]) => {
        const res = db.query(sql).run(...((params ?? []) as never[]));
        return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
      },
      get: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
        (db.query<T, never[]>(sql).get(...((params ?? []) as never[])) ?? null) as T | null,
      all: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
        db.query<T, never[]>(sql).all(...((params ?? []) as never[])),
    };
    await new SqliteOutboxStore(exec).listMutations();

    const badGroupIds: unknown[] = ["", " grp_pad", "grp_pad ", "g".repeat(129), 42, null];
    for (const [idx, badGroupId] of badGroupIds.entries()) {
      const err = await captureRejection(() =>
        executeDefaultWebTabRpcMutationInTx(exec, {
          kind: "rpc_mutation_request",
          requestId: `req_bad_grp_${idx}`,
          sessionGeneration: 1,
          op: "sync.enqueue_mutation_group",
          sentAtMs: Date.now(),
          senderTabId: "tab_bad_grp",
          payload: {
            clientId: "cli_1",
            atomicity: "atomic",
            groupId: badGroupId,
            ops: [],
            nowIso: new Date().toISOString(),
            nowMs: Date.now(),
          },
        }),
      );
      expect(err.message).toMatch(/groupId must be a non-empty trimmed string/i);
    }

    const independentWithGroupErr = await captureRejection(() =>
      executeDefaultWebTabRpcMutationInTx(exec, {
        kind: "rpc_mutation_request",
        requestId: "req_ind_grp",
        sessionGeneration: 1,
        op: "sync.enqueue_mutation_group",
        sentAtMs: Date.now(),
        senderTabId: "tab_bad_grp",
        payload: {
          clientId: "cli_1",
          atomicity: "independent",
          groupId: "grp_illegal",
          ops: [],
          nowIso: new Date().toISOString(),
          nowMs: Date.now(),
        },
      }),
    );
    expect(independentWithGroupErr.message).toMatch(/independent batch cannot specify groupId/i);
  });

  it("validates cached dedup replay via concrete decoders on self-promotion fallback", async () => {
    const db = new Database(":memory:");
    cleanups.push(() => db.close());
    const exec = {
      exec: (sql: string) => void db.exec(sql),
      run: (sql: string, params?: readonly unknown[]) => {
        const res = db.query(sql).run(...((params ?? []) as never[]));
        return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
      },
      get: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
        (db.query<T, never[]>(sql).get(...((params ?? []) as never[])) ?? null) as T | null,
      all: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
        db.query<T, never[]>(sql).all(...((params ?? []) as never[])),
    };
    await new SqliteOutboxStore(exec).listMutations();

    const nowMs = Date.now();
    exec.run(
      "INSERT INTO local_rpc_dedup (request_id, session_generation, result_json, created_at) VALUES (?, ?, ?, ?)",
      ["req_corrupt_replay", 1, JSON.stringify({ bogus: true }), nowMs],
    );
    const fakeClient = {
      mutate: () => Promise.reject(new Error("Tab promoted to sync leader while awaiting RPC")),
    } as unknown as Parameters<typeof createWebTabRpcForwarder>[0]["tabRpcClient"];
    const forwarder = createWebTabRpcForwarder({
      tabRpcClient: fakeClient,
      executor: exec,
      writerGeneration: 1,
      getActiveSessionGeneration: () => 1,
      assertWriteAllowed: () => undefined,
      isSelfLeader: () => true,
    });
    const corruptErr = await captureRejection(() =>
      forwarder.enqueueMutation({
        clientId: "cli_1",
        op: {
          op: "object.patch",
          entityType: "document",
          entityId: asDocumentId("doc_replay_1"),
          patch: { title: "x" },
        },
        nowIso: new Date(nowMs).toISOString(),
        nowMs,
        requestId: "req_corrupt_replay",
      }),
    );
    expect(corruptErr.message).toMatch(
      /Invalid cached OutboxMutationRecord|Invalid RPC dedup cache payload/i,
    );

    // Strict v4 cutover: legacy outbox.enqueue payloads and cached dedup entries missing any of
    // the 6 explicit nullable metadata fields must fail closed rather than silently defaulting to null.
    const legacyPayloadRecord = {
      mutationId: "mut_legacy_rpc_enqueue",
      clientId: "cli_1",
      clientSeq: 1,
      partitionKey: "doc:doc_legacy_rpc",
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: asDocumentId("doc_legacy_rpc"),
        patch: { title: "legacy" },
      },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: new Date(nowMs).toISOString(),
      updatedAt: new Date(nowMs).toISOString(),
    };
    const legacyEnqueueErr = await captureRejection(() =>
      executeDefaultWebTabRpcMutationInTx(exec, {
        kind: "rpc_mutation_request",
        requestId: "req_legacy_enqueue",
        sessionGeneration: 1,
        op: "outbox.enqueue",
        sentAtMs: nowMs,
        senderTabId: "tab_legacy",
        payload: { record: legacyPayloadRecord },
      }),
    );
    expect(legacyEnqueueErr.message).toMatch(/Invalid outbox\.enqueue/i);

    const validExplicitRecord = {
      ...legacyPayloadRecord,
      mutationId: "mut_explicit_rpc_enqueue",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    };
    const enqueuedExplicit = (await executeDefaultWebTabRpcMutationInTx(exec, {
      kind: "rpc_mutation_request",
      requestId: "req_explicit_enqueue",
      sessionGeneration: 1,
      op: "outbox.enqueue",
      sentAtMs: nowMs,
      senderTabId: "tab_ok",
      payload: { record: validExplicitRecord },
    })) as Record<string, unknown>;
    for (const key of [
      "groupId",
      "derivedFromMutationId",
      "sentContentSnapshot",
      "lastErrorCode",
      "lastErrorMessage",
      "conflictDetail",
    ] as const) {
      expect(enqueuedExplicit[key]).toBeNull();
    }

    exec.run(
      "INSERT INTO local_rpc_dedup (request_id, session_generation, result_json, created_at) VALUES (?, ?, ?, ?)",
      [
        "req_legacy_replay",
        1,
        JSON.stringify({ ...legacyPayloadRecord, mutationId: "mut_legacy_rpc_replay" }),
        nowMs,
      ],
    );
    const legacyReplayErr = await captureRejection(() =>
      forwarder.enqueueMutation({
        clientId: "cli_1",
        op: {
          op: "object.patch",
          entityType: "document",
          entityId: asDocumentId("doc_legacy_rpc"),
          patch: { title: "legacy" },
        },
        nowIso: new Date(nowMs).toISOString(),
        nowMs,
        requestId: "req_legacy_replay",
      }),
    );
    expect(legacyReplayErr.message).toMatch(
      /Invalid cached OutboxMutationRecord|Invalid RPC dedup cache payload/i,
    );

    exec.run(
      "INSERT INTO local_rpc_dedup (request_id, session_generation, result_json, created_at) VALUES (?, ?, ?, ?)",
      [
        "req_explicit_replay",
        1,
        JSON.stringify({ ...validExplicitRecord, mutationId: "mut_explicit_rpc_replay" }),
        nowMs,
      ],
    );
    const replayedExplicit = (await forwarder.enqueueMutation({
      clientId: "cli_1",
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: asDocumentId("doc_legacy_rpc"),
        patch: { title: "explicit" },
      },
      nowIso: new Date(nowMs).toISOString(),
      nowMs,
      requestId: "req_explicit_replay",
    })) as unknown as Record<string, unknown>;
    for (const key of [
      "groupId",
      "derivedFromMutationId",
      "sentContentSnapshot",
      "lastErrorCode",
      "lastErrorMessage",
      "conflictDetail",
    ] as const) {
      expect(replayedExplicit[key]).toBeNull();
    }
  });

  it("validates and rebases followUpMutationId on leader RPC and self-promotion fallback", async () => {
    const db = new Database(":memory:");
    cleanups.push(() => db.close());
    const exec = {
      exec: (sql: string) => void db.exec(sql),
      run: (sql: string, params?: readonly unknown[]) => {
        const res = db.query(sql).run(...((params ?? []) as never[]));
        return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
      },
      get: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
        (db.query<T, never[]>(sql).get(...((params ?? []) as never[])) ?? null) as T | null,
      all: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
        db.query<T, never[]>(sql).all(...((params ?? []) as never[])),
    };
    const outbox = new SqliteOutboxStore(exec);
    await outbox.listMutations();

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const docId = asDocumentId("doc_tab_rpc_followup");
    const spaceId = asSpaceId("spc_tab_rpc_followup");
    const settledLookup = (entityType: string, entityId: string, mutationId: string) =>
      entityType === "document" && entityId === docId && mutationId === "mut_settled_leader"
        ? 7
        : undefined;

    for (const badFollowUp of ["", "   ", 42]) {
      const err = await captureRejection(() =>
        executeDefaultWebTabRpcMutationInTx(exec, {
          kind: "rpc_mutation_request",
          requestId: `req_bad_fu_${String(badFollowUp)}`,
          sessionGeneration: 1,
          op: "sync.enqueue_with_projection",
          sentAtMs: nowMs,
          senderTabId: "tab_follower",
          payload: {
            clientId: "cli_1",
            op: {
              op: "object.patch",
              entityType: "document",
              entityId: docId,
              expectedVersion: 3,
              patch: { title: "Bad" },
            },
            followUpMutationId: badFollowUp,
            nowIso,
            nowMs,
          },
        }),
      );
      expect(err.message).toMatch(/followUpMutationId/i);
    }

    const leaderRes = (await executeDefaultWebTabRpcMutationInTx(
      exec,
      {
        kind: "rpc_mutation_request",
        requestId: "req_leader_followup_ok",
        sessionGeneration: 1,
        op: "sync.enqueue_with_projection",
        sentAtMs: nowMs,
        senderTabId: "tab_follower",
        payload: {
          clientId: "cli_1",
          op: {
            op: "object.patch",
            entityType: "document",
            entityId: docId,
            expectedVersion: 3,
            patch: { title: "Rebased on leader" },
          },
          projection: {
            puts: [
              {
                key: `document:${docId}`,
                entityType: "document",
                entityId: docId,
                spaceId,
                scopeRootType: "document",
                scopeRootId: docId,
                syncSeq: 0,
                version: 3,
                updatedAt: nowIso,
                data: { id: docId, version: 3, title: "Rebased on leader" },
              },
            ],
          },
          followUpMutationId: "mut_settled_leader",
          nowIso,
          nowMs,
        },
      },
      { getSettledMutationVersionForEntity: settledLookup },
    )) as { readonly record: { readonly op: { readonly expectedVersion?: number } } };
    expect(leaderRes.record.op.expectedVersion).toBe(7);

    const projectedRow = exec.get<{ version: number; data_json: string }>(
      "SELECT version, data_json FROM local_replica_entities WHERE entity_type = ? AND entity_id = ?",
      ["document", docId],
    );
    expect(projectedRow?.version).toBe(7);
    expect((JSON.parse(projectedRow?.data_json ?? "{}") as { version?: number }).version).toBe(7);

    const fallbackDocId = asDocumentId("doc_tab_rpc_fallback_fu");
    const fallbackForwarder = createWebTabRpcForwarder({
      tabRpcClient: {
        mutate: () => Promise.reject(new Error("leader stepped down")),
      } as unknown as Parameters<typeof createWebTabRpcForwarder>[0]["tabRpcClient"],
      executor: exec,
      writerGeneration: 1,
      getActiveSessionGeneration: () => 1,
      assertWriteAllowed: () => undefined,
      isSelfLeader: () => true,
      getSettledMutationVersionForEntity: (entityType, entityId, mutationId) =>
        entityType === "document" && entityId === fallbackDocId && mutationId === "mut_settled_fb"
          ? 9
          : undefined,
    });
    const fbRes = await fallbackForwarder.enqueueMutationWithProjection({
      clientId: "cli_1",
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: fallbackDocId,
        expectedVersion: 4,
        patch: { title: "Rebased on fallback" },
      },
      projection: {
        puts: [
          {
            key: `document:${fallbackDocId}`,
            entityType: "document",
            entityId: fallbackDocId,
            spaceId,
            scopeRootType: "document",
            scopeRootId: fallbackDocId,
            syncSeq: 0,
            version: 4,
            updatedAt: nowIso,
            data: { id: fallbackDocId, version: 4, title: "Rebased on fallback" },
          },
        ],
      },
      followUpMutationId: "mut_settled_fb",
      nowIso,
      nowMs,
      requestId: "req_fallback_fu_ok",
    });
    expect(fbRes.record.op.op).toBe("object.patch");
    if (fbRes.record.op.op === "object.patch") {
      expect(fbRes.record.op.expectedVersion).toBe(9);
    }
    const fbRow = exec.get<{ version: number }>(
      "SELECT version FROM local_replica_entities WHERE entity_type = ? AND entity_id = ?",
      ["document", fallbackDocId],
    );
    expect(fbRow?.version).toBe(9);
  });
});
