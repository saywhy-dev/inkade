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

  it("auto-prunes expired local_rpc_dedup rows on start and throttled mutation commits with zero dangling callbacks after stop/suspend", async () => {
    const db = new Database(":memory:");
    cleanups.push(() => db.close());
    const exec = createBunExecutor(db);
    await initializeSqliteSyncSchema(exec);

    // Seed an expired row created well before the retention window.
    let nowMs = 1_000_000;
    const retentionMs = 60_000;
    await exec.run(
      `INSERT INTO local_rpc_dedup (request_id, session_generation, result_json, created_at)
       VALUES (?, ?, ?, ?)`,
      ["req_old_seed", 1, JSON.stringify({ ok: true }), nowMs - retentionMs - 5_000],
    );

    const bus = createInMemoryBus();
    const errors: unknown[] = [];
    const host = new BrowserTabRpcHost({
      namespace: "ns_rpc_autoprune",
      executor: exec,
      replicaStore: {
        queryEntityIdsByAst: () =>
          Promise.resolve({ entityKeys: [], totalCount: 0, hasMore: false, nextCursor: null }),
        getEntitiesByKeys: () => Promise.resolve([]),
      },
      sessionGeneration: 1,
      dedupRetentionMs: retentionMs,
      dedupPruneIntervalMs: 30_000,
      now: () => nowMs,
      broadcastChannelFactory: bus.factory,
      lifecycleTarget: null,
      handleMutation: () => ({ ok: true }),
      onError: (err) => errors.push(err),
    });

    const probe = bus.factory(host.channelName);
    host.start();
    cleanups.push(async () => {
      probe.close();
      await host.stop();
    });

    // Wait for initial start() microtask/async prune to complete.
    await new Promise((resolve) => setTimeout(resolve, 25));

    const afterStartOld = await exec.get<{ readonly request_id: string }>(
      "SELECT request_id FROM local_rpc_dedup WHERE request_id = ?",
      ["req_old_seed"],
    );
    const metaAfterStart = await exec.get<{ readonly value_text: string }>(
      "SELECT value_text FROM local_outbox_meta WHERE key = 'rpc_dedup_pruned_before_ms'",
    );
    expect(afterStartOld).toBeNull();
    expect(Number(metaAfterStart?.value_text)).toBe(nowMs - retentionMs);

    // Seed another row that will expire once clock advances past dedupPruneIntervalMs.
    await exec.run(
      `INSERT INTO local_rpc_dedup (request_id, session_generation, result_json, created_at)
       VALUES (?, ?, ?, ?)`,
      ["req_mid_expired", 1, JSON.stringify({ ok: true }), nowMs - 40_000],
    );

    // Before throttle interval (only +10s), mutation commit must NOT prune yet.
    nowMs += 10_000;
    probe.postMessage({
      kind: "rpc_mutation_request",
      requestId: "req_mut_1",
      sessionGeneration: 1,
      op: "sync.enqueue_mutation",
      sentAtMs: nowMs,
      payload: {},
      senderTabId: "tab_1",
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(
      await exec.get("SELECT request_id FROM local_rpc_dedup WHERE request_id = ?", [
        "req_mid_expired",
      ]),
    ).not.toBeNull();

    // After throttle interval (+35s total from start), mutation commit triggers auto-prune.
    nowMs += 25_000;
    probe.postMessage({
      kind: "rpc_mutation_request",
      requestId: "req_mut_2",
      sessionGeneration: 1,
      op: "sync.enqueue_mutation",
      sentAtMs: nowMs,
      payload: {},
      senderTabId: "tab_1",
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(
      await exec.get("SELECT request_id FROM local_rpc_dedup WHERE request_id = ?", [
        "req_mid_expired",
      ]),
    ).toBeNull();
    const metaAfterThrottled = await exec.get<{ readonly value_text: string }>(
      "SELECT value_text FROM local_outbox_meta WHERE key = 'rpc_dedup_pruned_before_ms'",
    );
    expect(Number(metaAfterThrottled?.value_text)).toBe(nowMs - retentionMs);

    // stop() drains any in-flight prune and leaves zero errors / dangling callbacks.
    await host.stop();
    nowMs += 120_000;
    probe.postMessage({
      kind: "rpc_mutation_request",
      requestId: "req_after_stop",
      sessionGeneration: 1,
      op: "sync.enqueue_mutation",
      sentAtMs: nowMs,
      payload: {},
      senderTabId: "tab_1",
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(
      await exec.get("SELECT request_id FROM local_rpc_dedup WHERE request_id = ?", [
        "req_after_stop",
      ]),
    ).toBeNull();
    expect(errors).toEqual([]);
  });

  it("defers startup prune while follower and runs immediately when notifyLeaderPromoted() fires", async () => {
    const db = new Database(":memory:");
    cleanups.push(() => db.close());
    const exec = createBunExecutor(db);
    await initializeSqliteSyncSchema(exec);

    const nowMs = 2_000_000;
    const retentionMs = 60_000;
    await exec.run(
      `INSERT INTO local_rpc_dedup (request_id, session_generation, result_json, created_at)
       VALUES (?, ?, ?, ?)`,
      ["req_promoted_old", 1, JSON.stringify({ ok: true }), nowMs - retentionMs - 1_000],
    );

    let isLeader = false;
    const bus = createInMemoryBus();
    const host = new BrowserTabRpcHost({
      namespace: "ns_rpc_promote_prune",
      executor: exec,
      replicaStore: {
        queryEntityIdsByAst: () =>
          Promise.resolve({ entityKeys: [], totalCount: 0, hasMore: false, nextCursor: null }),
        getEntitiesByKeys: () => Promise.resolve([]),
      },
      sessionGeneration: 1,
      isLeader: () => isLeader,
      dedupRetentionMs: retentionMs,
      now: () => nowMs,
      broadcastChannelFactory: bus.factory,
      lifecycleTarget: null,
      handleMutation: () => ({ ok: true }),
    });
    host.start();
    cleanups.push(() => host.stop());

    await new Promise((resolve) => setTimeout(resolve, 25));
    // While not yet leader, start() must have skipped pruning.
    expect(
      await exec.get("SELECT request_id FROM local_rpc_dedup WHERE request_id = ?", [
        "req_promoted_old",
      ]),
    ).not.toBeNull();
    expect(
      await exec.get(
        "SELECT value_text FROM local_outbox_meta WHERE key = 'rpc_dedup_pruned_before_ms'",
      ),
    ).toBeNull();

    // Leadership acquired later: notifyLeaderPromoted() must prune immediately.
    isLeader = true;
    host.notifyLeaderPromoted();
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(
      await exec.get("SELECT request_id FROM local_rpc_dedup WHERE request_id = ?", [
        "req_promoted_old",
      ]),
    ).toBeNull();
    const meta = await exec.get<{ readonly value_text: string }>(
      "SELECT value_text FROM local_outbox_meta WHERE key = 'rpc_dedup_pruned_before_ms'",
    );
    expect(Number(meta?.value_text)).toBe(nowMs - retentionMs);
  });

  it("drains in-flight mutations on stop() and rejects new inbound requests during shutdown", async () => {
    const db = new Database(":memory:");
    cleanups.push(() => db.close());
    const exec = createBunExecutor(db);
    await initializeSqliteSyncSchema(exec);

    let releaseMutation!: () => void;
    let mutationStarted!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      mutationStarted = resolve;
    });
    const gatePromise = new Promise<void>((resolve) => {
      releaseMutation = resolve;
    });
    const calls: string[] = [];
    const replies: Array<{ readonly requestId?: string; readonly ok?: boolean; readonly errorCode?: string }> = [];

    const bus = createInMemoryBus();
    const host = new BrowserTabRpcHost({
      namespace: "ns_rpc_drain",
      executor: exec,
      replicaStore: {
        queryEntityIdsByAst: () =>
          Promise.resolve({ entityKeys: [], totalCount: 0, hasMore: false, nextCursor: null }),
        getEntitiesByKeys: () => Promise.resolve([]),
      },
      sessionGeneration: 1,
      broadcastChannelFactory: bus.factory,
      lifecycleTarget: null,
      handleMutation: (_tx, req) => {
        calls.push(req.requestId);
        if (req.requestId === "req_inflight") {
          mutationStarted();
          return gatePromise.then(() => ({ ok: true }));
        }
        return { ok: true };
      },
    });
    const probe = bus.factory(host.channelName);
    probe.onmessage = (ev) => {
      replies.push(ev.data as { readonly requestId?: string; readonly ok?: boolean; readonly errorCode?: string });
    };
    host.start();
    cleanups.push(() => {
      probe.close();
    });

    probe.postMessage({
      kind: "rpc_mutation_request",
      requestId: "req_inflight",
      sessionGeneration: 1,
      op: "sync.enqueue_mutation",
      sentAtMs: Date.now(),
      payload: {},
      senderTabId: "tab_1",
    });
    await startedPromise;

    let stopResolved = false;
    const stopPromise = host.stop().then(() => {
      stopResolved = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(stopResolved).toBe(false);

    // Inbound request arriving while stop() is draining must be rejected without running handleMutation.
    probe.postMessage({
      kind: "rpc_mutation_request",
      requestId: "req_during_stop",
      sessionGeneration: 1,
      op: "sync.enqueue_mutation",
      sentAtMs: Date.now(),
      payload: {},
      senderTabId: "tab_2",
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(stopResolved).toBe(false);
    expect(calls).toEqual(["req_inflight"]);
    expect(
      replies.find((r) => r.requestId === "req_during_stop"),
    ).toMatchObject({ ok: false, errorCode: "RPC_HOST_UNAVAILABLE" });

    releaseMutation();
    await stopPromise;
    expect(stopResolved).toBe(true);
    expect(replies.find((r) => r.requestId === "req_inflight")).toMatchObject({ ok: true });
  });
});
