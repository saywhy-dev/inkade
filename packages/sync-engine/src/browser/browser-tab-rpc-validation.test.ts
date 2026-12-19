import { Database } from "bun:sqlite";
import { afterEach, describe, expect, it } from "bun:test";
import { initializeSqliteSyncSchema } from "../sqlite/schema.ts";
import { SqliteRpcError, runWithRpcDedup } from "../sqlite/outbox-dedup.ts";
import type { SqliteExecutor } from "../types/index.ts";
import { BrowserTabRpcHost } from "./browser-tab-rpc.ts";
import type { BroadcastChannelLike } from "./leader-elector.ts";

function createInMemoryBus() {
  const channels = new Map<string, Set<BroadcastChannelLike>>();
  const factory = (name: string): BroadcastChannelLike => {
    let set = channels.get(name);
    if (!set) {
      set = new Set();
      channels.set(name, set);
    }
    const ch: BroadcastChannelLike = {
      onmessage: null,
      postMessage(message: unknown) {
        const peers = channels.get(name);
        if (!peers) return;
        for (const peer of peers) {
          if (peer !== ch) {
            queueMicrotask(() => peer.onmessage?.({ data: message }));
          }
        }
      },
      close() {
        ch.onmessage = null;
        channels.get(name)?.delete(ch);
      },
    };
    set.add(ch);
    return ch;
  };
  return { factory };
}

function createBunExecutor(db: Database): SqliteExecutor {
  return {
    exec: (sql) => void db.exec(sql),
    run: (sql, params) => {
      const res = db.query(sql).run(...((params ?? []) as never[]));
      return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
    },
    get: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
      (db.query<T, never[]>(sql).get(...((params ?? []) as never[])) ?? null) as T | null,
    all: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
      db.query<T, never[]>(sql).all(...((params ?? []) as never[])),
  };
}

describe("BrowserTabRpcHost & outbox-dedup fail-closed validation", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) await fn();
  });

  it("drops malformed BroadcastChannel requests and sessionGeneration: NaN without invoking handlers", async () => {
    const db = new Database(":memory:");
    cleanups.push(() => db.close());
    const exec = createBunExecutor(db);
    await initializeSqliteSyncSchema(exec);

    let mutationCalls = 0;
    let queryCalls = 0;
    let hydrateCalls = 0;
    const replies: unknown[] = [];

    const bus = createInMemoryBus();
    const host = new BrowserTabRpcHost({
      namespace: "ns_rpc_validate",
      executor: exec,
      replicaStore: {
        queryEntityIdsByAst: () => {
          queryCalls += 1;
          return Promise.resolve({ entityKeys: [], totalCount: 0, hasMore: false, nextCursor: null });
        },
        getEntitiesByKeys: () => {
          hydrateCalls += 1;
          return Promise.resolve([]);
        },
      },
      sessionGeneration: 2,
      broadcastChannelFactory: bus.factory,
      lifecycleTarget: null,
      handleMutation: () => {
        mutationCalls += 1;
        return { ok: true };
      },
    });
    const probe = bus.factory(host.channelName);
    probe.onmessage = (ev) => {
      replies.push(ev.data);
    };
    host.start();
    cleanups.push(async () => {
      probe.close();
      await host.stop();
    });

    const malformedMessages: unknown[] = [
      null,
      "not_an_object",
      {
        kind: "rpc_mutation_request",
        requestId: "req_nan",
        sessionGeneration: Number.NaN,
        op: "sync.enqueue_mutation",
        sentAtMs: Date.now(),
        payload: {},
        senderTabId: "tab_evil",
      },
      {
        kind: "rpc_mutation_request",
        requestId: "req_str_gen",
        sessionGeneration: "2",
        op: "sync.enqueue_mutation",
        sentAtMs: Date.now(),
        payload: {},
        senderTabId: "tab_evil",
      },
      {
        kind: "rpc_mutation_request",
        requestId: "req_neg_gen",
        sessionGeneration: -1,
        op: "sync.enqueue_mutation",
        sentAtMs: Date.now(),
        payload: {},
        senderTabId: "tab_evil",
      },
      {
        kind: "rpc_mutation_request",
        requestId: "req_empty_op",
        sessionGeneration: 2,
        op: "",
        sentAtMs: Date.now(),
        payload: {},
        senderTabId: "tab_evil",
      },
      {
        kind: "rpc_mutation_request",
        requestId: "req_nan_sent_at",
        sessionGeneration: 2,
        op: "sync.enqueue_mutation",
        sentAtMs: Number.NaN,
        payload: {},
        senderTabId: "tab_evil",
      },
      {
        kind: "rpc_mutation_request",
        requestId: "",
        sessionGeneration: 2,
        op: "sync.enqueue_mutation",
        sentAtMs: Date.now(),
        payload: {},
        senderTabId: "tab_evil",
      },
      {
        kind: "rpc_query_ids_request",
        requestId: "req_bad_ast",
        sessionGeneration: 2,
        ast: "NOT_AN_AST",
        scopeFilter: {},
        senderTabId: "tab_evil",
      },
      {
        kind: "rpc_query_ids_request",
        requestId: "req_bad_scope",
        sessionGeneration: 2,
        ast: { entityTypes: ["document"] },
        scopeFilter: null,
        senderTabId: "tab_evil",
      },
      {
        kind: "rpc_hydrate_entities_request",
        requestId: "req_bad_keys",
        sessionGeneration: 2,
        entityKeys: [123, null],
        senderTabId: "tab_evil",
      },
      {
        kind: "rpc_hydrate_entities_request",
        requestId: "req_bad_key_format",
        sessionGeneration: 2,
        entityKeys: ["missing_colon"],
        senderTabId: "tab_evil",
      },
    ];

    for (const msg of malformedMessages) {
      probe.postMessage(msg);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(mutationCalls).toBe(0);
    expect(queryCalls).toBe(0);
    expect(hydrateCalls).toBe(0);
    expect(replies).toEqual([]);

    // Sanity check: valid messages still succeed
    probe.postMessage({
      kind: "rpc_hydrate_entities_request",
      requestId: "req_valid_hyd",
      sessionGeneration: 2,
      entityKeys: ["document:doc_1"],
      senderTabId: "tab_ok",
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(hydrateCalls).toBe(1);
    expect(replies).toHaveLength(1);
  });

  it("fails closed in runWithRpcDedup on NaN, string, negative, float, or invalid activeSessionGeneration", async () => {
    const db = new Database(":memory:");
    cleanups.push(() => db.close());
    const exec = createBunExecutor(db);
    await initializeSqliteSyncSchema(exec);

    let executed = 0;
    const cases: ReadonlyArray<{ readonly gen: unknown; readonly active?: unknown }> = [
      { gen: Number.NaN, active: 1 },
      { gen: "5", active: 1 },
      { gen: -1, active: 0 },
      { gen: 1.5, active: 1 },
      { gen: 2, active: Number.NaN },
      { gen: Number.NaN, active: undefined },
    ];

    for (const [idx, c] of cases.entries()) {
      let caught: unknown = null;
      try {
        await runWithRpcDedup(exec, {
          requestId: `req_fail_closed_${idx}`,
          sessionGeneration: c.gen as number,
          activeSessionGeneration: c.active as number | undefined,
          sentAtMs: Date.now(),
          execute: () => {
            executed += 1;
            return { ok: true };
          },
        });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(SqliteRpcError);
      expect((caught as SqliteRpcError).code).toBe("RPC_STALE_GENERATION");
    }
    expect(executed).toBe(0);
  });
});
