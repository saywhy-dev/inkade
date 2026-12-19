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

    // Valid outbox.enqueue with optional dependsOn omitted and nextRetryAt: null normalizes cleanly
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
});
