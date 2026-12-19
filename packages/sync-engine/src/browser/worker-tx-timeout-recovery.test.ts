import { Database } from "bun:sqlite";
import { afterEach, describe, expect, it } from "bun:test";
import type { SqliteBatchResult, SqliteBatchStatement, SqliteExecutor } from "../types/index.ts";
import { BrowserSqliteExecutor } from "./browser-sqlite-executor.ts";
import {
  finalizeBrowserSqliteBackend,
  getNamespaceSqliteFilename,
  type WaSqliteBackendDependencies,
} from "./wa-sqlite-backend.ts";
import { attachWaSqliteWorkerHost } from "./wa-sqlite-worker.ts";
import { createInMemoryWorkerPortPair, type BrowserSqliteOpenOptions } from "./worker-protocol.ts";

function makeBunSqliteExecutor(
  db: Database,
  hooks?: { readonly delayNextTxBeginMs?: () => number },
): SqliteExecutor {
  const execSql = (sql: string): void => {
    db.exec(sql);
  };
  const runSql = (sql: string, params?: readonly unknown[]) => {
    const stmt = db.query(sql);
    const res = params && params.length > 0 ? stmt.run(...(params as never[])) : stmt.run();
    return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
  };
  const getSql = <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => {
    const stmt = db.query<T, never[]>(sql);
    return (params && params.length > 0 ? stmt.get(...(params as never[])) : stmt.get()) ?? null;
  };
  const allSql = <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => {
    const stmt = db.query<T, never[]>(sql);
    return params && params.length > 0 ? stmt.all(...(params as never[])) : stmt.all();
  };
  const runBatch = (stmts: readonly SqliteBatchStatement[]): readonly SqliteBatchResult[] => {
    const out: SqliteBatchResult[] = [];
    for (const stmt of stmts) {
      const kind = stmt.kind ?? "run";
      if (kind === "exec") {
        execSql(stmt.sql);
        out.push({});
      } else if (kind === "run") {
        out.push(runSql(stmt.sql, stmt.params));
      } else if (kind === "get") {
        out.push({ row: getSql<Record<string, unknown>>(stmt.sql, stmt.params) });
      } else {
        out.push({ rows: allSql<Record<string, unknown>>(stmt.sql, stmt.params) });
      }
    }
    return out;
  };

  return {
    exec: execSql,
    run: runSql,
    get: getSql,
    all: allSql,
    batch: (stmts) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const res = runBatch(stmts);
        db.exec("COMMIT");
        return Promise.resolve(res);
      } catch (err) {
        db.exec("ROLLBACK");
        return Promise.reject(err instanceof Error ? err : new Error(String(err)));
      }
    },
    transaction: async <T>(fn: (tx: SqliteExecutor) => Promise<T> | T): Promise<T> => {
      const delayMs = hooks?.delayNextTxBeginMs?.() ?? 0;
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = await fn({
          exec: execSql,
          run: runSql,
          get: getSql,
          all: allSql,
          batch: (stmts) => Promise.resolve(runBatch(stmts)),
        });
        db.exec("COMMIT");
        return result;
      } catch (err) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // Ignore rollback failure when already closed.
        }
        throw err;
      }
    },
  };
}

describe("wa-sqlite-worker activeTx abort on open/reopen/close and RPC timeout", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) await fn();
  });

  it("recovers transaction() and batch() after delayed tx_begin times out (40ms) -> close() -> reopen()", async () => {
    const db = new Database(":memory:");
    cleanups.push(() => db.close());
    db.exec("CREATE TABLE kv_probe (id TEXT PRIMARY KEY, val TEXT)");

    let delayOnce = 90;
    const rawExec = makeBunSqliteExecutor(db, {
      delayNextTxBeginMs: () => {
        const d = delayOnce;
        delayOnce = 0;
        return d;
      },
    });

    const deps: WaSqliteBackendDependencies = {
      idbFactory: null,
      openAsyncIdbBackend: (options: BrowserSqliteOpenOptions, reason: string) =>
        finalizeBrowserSqliteBackend(
          rawExec,
          {
            namespace: options.namespace,
            sessionGeneration: options.sessionGeneration ?? 1,
            vfsKind: "idb",
            wasmKind: "async",
            fallbackReason: reason,
            sqliteVersion: "bun:sqlite",
            sqliteFilename: getNamespaceSqliteFilename(options.namespace),
            closeHandle: () => Promise.resolve(),
          },
          options,
        ),
      openSyncOpfsBackend: (options: BrowserSqliteOpenOptions) =>
        finalizeBrowserSqliteBackend(
          rawExec,
          {
            namespace: options.namespace,
            sessionGeneration: options.sessionGeneration ?? 1,
            vfsKind: "opfs",
            wasmKind: "sync",
            fallbackReason: null,
            sqliteVersion: "bun:sqlite",
            sqliteFilename: getNamespaceSqliteFilename(options.namespace),
            closeHandle: () => Promise.resolve(),
          },
          options,
        ),
    };

    const pair = createInMemoryWorkerPortPair();
    const detach = attachWaSqliteWorkerHost(pair.workerPort, deps);
    cleanups.push(() => {
      detach();
      pair.clientPort.close?.();
      pair.workerPort.close?.();
    });

    const executor = new BrowserSqliteExecutor({
      port: pair.clientPort,
      openOptions: { namespace: "ns_timeout_recover", sessionGeneration: 1 },
      requestTimeoutMs: 40,
    });
    cleanups.push(() => executor.dispose());

    await executor.open();

    // Delayed tx_begin exceeds 40ms timeout
    let beginTimeoutErr: unknown = null;
    try {
      await executor.transaction(async (tx) => {
        await tx.run("INSERT INTO kv_probe (id, val) VALUES (?, ?)", ["k_stale", "bad"]);
      });
    } catch (err) {
      beginTimeoutErr = err;
    }
    expect(beginTimeoutErr).toBeInstanceOf(Error);
    expect((beginTimeoutErr as Error).message).toMatch(/timed out/i);

    // Wait long enough for the delayed tx_begin to finish entering the worker if not aborted
    await new Promise((resolve) => setTimeout(resolve, 110));

    await executor.close();
    await executor.reopen();

    await executor.transaction(async (tx) => {
      await tx.run("INSERT INTO kv_probe (id, val) VALUES (?, ?)", ["k_tx", "ok"]);
    });

    const batchRes = await executor.batch([
      { kind: "run", sql: "INSERT INTO kv_probe (id, val) VALUES (?, ?)", params: ["k_batch", "ok"] },
      { kind: "all", sql: "SELECT id, val FROM kv_probe ORDER BY id ASC" },
    ]);
    expect(batchRes[1]?.rows).toEqual([
      { id: "k_batch", val: "ok" },
      { id: "k_tx", val: "ok" },
    ]);
  });

  it("sends async tx_rollback when an in-tx RPC times out so subsequent transactions do not deadlock", async () => {
    const db = new Database(":memory:");
    cleanups.push(() => db.close());
    db.exec("CREATE TABLE kv_probe (id TEXT PRIMARY KEY, val TEXT)");

    const rawExec = makeBunSqliteExecutor(db);
    let slowRunOnce = true;
    const slowExec: SqliteExecutor = {
      exec: (sql) => rawExec.exec(sql),
      run: (sql, params) => rawExec.run(sql, params),
      get: (sql, params) => rawExec.get(sql, params),
      all: (sql, params) => rawExec.all(sql, params),
      batch: (stmts) => rawExec.batch!(stmts),
      transaction: (fn) =>
        rawExec.transaction!((tx) =>
          fn({
            exec: (sql) => tx.exec(sql),
            get: (sql, params) => tx.get(sql, params),
            all: (sql, params) => tx.all(sql, params),
            batch: (stmts) => tx.batch!(stmts),
            run: async (sql, params) => {
              if (slowRunOnce) {
                slowRunOnce = false;
                await new Promise((resolve) => setTimeout(resolve, 90));
              }
              return tx.run(sql, params);
            },
          }),
        ),
    };

    const deps: WaSqliteBackendDependencies = {
      idbFactory: null,
      openAsyncIdbBackend: (options: BrowserSqliteOpenOptions, reason: string) =>
        finalizeBrowserSqliteBackend(
          slowExec,
          {
            namespace: options.namespace,
            sessionGeneration: options.sessionGeneration ?? 1,
            vfsKind: "idb",
            wasmKind: "async",
            fallbackReason: reason,
            sqliteVersion: "bun:sqlite",
            sqliteFilename: getNamespaceSqliteFilename(options.namespace),
            closeHandle: () => Promise.resolve(),
          },
          options,
        ),
      openSyncOpfsBackend: (options: BrowserSqliteOpenOptions) =>
        finalizeBrowserSqliteBackend(
          slowExec,
          {
            namespace: options.namespace,
            sessionGeneration: options.sessionGeneration ?? 1,
            vfsKind: "opfs",
            wasmKind: "sync",
            fallbackReason: null,
            sqliteVersion: "bun:sqlite",
            sqliteFilename: getNamespaceSqliteFilename(options.namespace),
            closeHandle: () => Promise.resolve(),
          },
          options,
        ),
    };

    const pair = createInMemoryWorkerPortPair();
    const detach = attachWaSqliteWorkerHost(pair.workerPort, deps);
    cleanups.push(() => {
      detach();
      pair.clientPort.close?.();
      pair.workerPort.close?.();
    });

    const executor = new BrowserSqliteExecutor({
      port: pair.clientPort,
      openOptions: { namespace: "ns_in_tx_timeout", sessionGeneration: 1 },
      requestTimeoutMs: 40,
    });
    cleanups.push(() => executor.dispose());

    await executor.open();
    let runTimeoutErr: unknown = null;
    try {
      await executor.transaction(async (tx) => {
        await tx.run("INSERT INTO kv_probe (id, val) VALUES (?, ?)", ["k_timeout", "slow"]);
      });
    } catch (err) {
      runTimeoutErr = err;
    }
    expect(runTimeoutErr).toBeInstanceOf(Error);
    expect((runTimeoutErr as Error).message).toMatch(/timed out/i);

    // Wait for rollback & late run to settle
    await new Promise((resolve) => setTimeout(resolve, 110));

    // Even without close()/reopen(), next transaction must succeed cleanly
    await executor.transaction(async (tx) => {
      await tx.run("INSERT INTO kv_probe (id, val) VALUES (?, ?)", ["k_after", "ok"]);
    });
    const rows = await executor.all<{ readonly id: string; readonly val: string }>(
      "SELECT id, val FROM kv_probe ORDER BY id ASC",
    );
    expect(rows).toEqual([{ id: "k_after", val: "ok" }]);
  });

  it("recovers immediate batch() and transaction() right after tx_begin timeout without close()/reopen()", async () => {
    const db = new Database(":memory:");
    cleanups.push(() => db.close());
    db.exec("CREATE TABLE kv_probe (id TEXT PRIMARY KEY, val TEXT)");

    let delayOnce = 90;
    const rawExec = makeBunSqliteExecutor(db, {
      delayNextTxBeginMs: () => {
        const d = delayOnce;
        delayOnce = 0;
        return d;
      },
    });
    const deps: WaSqliteBackendDependencies = {
      idbFactory: null,
      openAsyncIdbBackend: (options: BrowserSqliteOpenOptions, reason: string) =>
        finalizeBrowserSqliteBackend(
          rawExec,
          {
            namespace: options.namespace,
            sessionGeneration: options.sessionGeneration ?? 1,
            vfsKind: "idb",
            wasmKind: "async",
            fallbackReason: reason,
            sqliteVersion: "bun:sqlite",
            sqliteFilename: getNamespaceSqliteFilename(options.namespace),
            closeHandle: () => Promise.resolve(),
          },
          options,
        ),
      openSyncOpfsBackend: (options: BrowserSqliteOpenOptions) =>
        finalizeBrowserSqliteBackend(
          rawExec,
          {
            namespace: options.namespace,
            sessionGeneration: options.sessionGeneration ?? 1,
            vfsKind: "opfs",
            wasmKind: "sync",
            fallbackReason: null,
            sqliteVersion: "bun:sqlite",
            sqliteFilename: getNamespaceSqliteFilename(options.namespace),
            closeHandle: () => Promise.resolve(),
          },
          options,
        ),
    };

    const pair = createInMemoryWorkerPortPair();
    const detach = attachWaSqliteWorkerHost(pair.workerPort, deps);
    cleanups.push(() => {
      detach();
      pair.clientPort.close?.();
      pair.workerPort.close?.();
    });

    const executor = new BrowserSqliteExecutor({
      port: pair.clientPort,
      openOptions: { namespace: "ns_immediate_barrier", sessionGeneration: 1 },
      requestTimeoutMs: 40,
    });
    cleanups.push(() => executor.dispose());
    await executor.open();

    let timeoutErr: unknown = null;
    try {
      await executor.transaction(async (tx) => {
        await tx.run("INSERT INTO kv_probe (id, val) VALUES (?, ?)", ["k_stale", "bad"]);
      });
    } catch (err) {
      timeoutErr = err;
    }
    expect(timeoutErr).toBeInstanceOf(Error);
    expect((timeoutErr as Error).message).toMatch(/timed out/i);

    // Immediately run batch() and transaction() with NO close(), reopen(), or sleep.
    const batchRes = await executor.batch([
      { kind: "run", sql: "INSERT INTO kv_probe (id, val) VALUES (?, ?)", params: ["k_batch", "ok"] },
    ]);
    expect(batchRes[0]?.changes).toBe(1);

    await executor.transaction(async (tx) => {
      await tx.run("INSERT INTO kv_probe (id, val) VALUES (?, ?)", ["k_tx", "ok"]);
    });

    // Give the delayed tx_begin time to finish its delay and confirm it stayed aborted.
    await new Promise((resolve) => setTimeout(resolve, 110));

    const rows = await executor.all<{ readonly id: string; readonly val: string }>(
      "SELECT id, val FROM kv_probe ORDER BY id ASC",
    );
    expect(rows).toEqual([
      { id: "k_batch", val: "ok" },
      { id: "k_tx", val: "ok" },
    ]);
  });

  it("remembers timed-out tx_begin IDs across close() and reopen() on a reordered port", async () => {
    const db = new Database(":memory:");
    cleanups.push(() => db.close());
    db.exec("CREATE TABLE kv_probe (id TEXT PRIMARY KEY, val TEXT)");

    const rawExec = makeBunSqliteExecutor(db);
    const deps: WaSqliteBackendDependencies = {
      idbFactory: null,
      openAsyncIdbBackend: (options: BrowserSqliteOpenOptions, reason: string) =>
        finalizeBrowserSqliteBackend(
          rawExec,
          {
            namespace: options.namespace,
            sessionGeneration: options.sessionGeneration ?? 1,
            vfsKind: "idb",
            wasmKind: "async",
            fallbackReason: reason,
            sqliteVersion: "bun:sqlite",
            sqliteFilename: getNamespaceSqliteFilename(options.namespace),
            closeHandle: () => Promise.resolve(),
          },
          options,
        ),
      openSyncOpfsBackend: (options: BrowserSqliteOpenOptions) =>
        finalizeBrowserSqliteBackend(
          rawExec,
          {
            namespace: options.namespace,
            sessionGeneration: options.sessionGeneration ?? 1,
            vfsKind: "opfs",
            wasmKind: "sync",
            fallbackReason: null,
            sqliteVersion: "bun:sqlite",
            sqliteFilename: getNamespaceSqliteFilename(options.namespace),
            closeHandle: () => Promise.resolve(),
          },
          options,
        ),
    };

    const pair = createInMemoryWorkerPortPair();
    const detach = attachWaSqliteWorkerHost(pair.workerPort, deps);
    cleanups.push(() => {
      detach();
      pair.clientPort.close?.();
      pair.workerPort.close?.();
    });

    // Delay the very first tx_begin message in transit so tx_abort_active, close(), and reopen()
    // all reach the worker before the stale tx_begin executes and replies with tx_1.
    const origPostToWorker = pair.clientPort.postMessage.bind(pair.clientPort);
    let heldTxBegin: unknown = null;
    pair.clientPort.postMessage = (message: unknown) => {
      if (
        heldTxBegin === null &&
        typeof message === "object" &&
        message !== null &&
        (message as { kind?: unknown }).kind === "tx_begin"
      ) {
        heldTxBegin = message;
        return;
      }
      origPostToWorker(message);
    };

    const executor = new BrowserSqliteExecutor({
      port: pair.clientPort,
      openOptions: { namespace: "ns_reordered_port", sessionGeneration: 1 },
      requestTimeoutMs: 40,
    });
    cleanups.push(() => executor.dispose());
    await executor.open();

    let beginTimeoutErr: unknown = null;
    try {
      await executor.transaction(async (tx) => {
        await tx.run("INSERT INTO kv_probe (id, val) VALUES (?, ?)", ["k_stale", "bad"]);
      });
    } catch (err) {
      beginTimeoutErr = err;
    }
    expect(beginTimeoutErr).toBeInstanceOf(Error);
    expect((beginTimeoutErr as Error).message).toMatch(/timed out/i);
    expect(heldTxBegin).not.toBeNull();

    await executor.close();
    await executor.reopen();

    // Release the reordered tx_begin so the worker allocates tx_1 and replies after reopen().
    origPostToWorker(heldTxBegin);
    await new Promise((resolve) => setTimeout(resolve, 40));

    await executor.transaction(async (tx) => {
      await tx.run("INSERT INTO kv_probe (id, val) VALUES (?, ?)", ["k_after", "ok"]);
    });
    const batchRes = await executor.batch([
      { kind: "run", sql: "INSERT INTO kv_probe (id, val) VALUES (?, ?)", params: ["k_batch", "ok"] },
      { kind: "all", sql: "SELECT id, val FROM kv_probe ORDER BY id ASC" },
    ]);
    expect(batchRes[1]?.rows).toEqual([
      { id: "k_after", val: "ok" },
      { id: "k_batch", val: "ok" },
    ]);
  });

  it("close() and reopen() wait for an in-flight tx_abort_active barrier before closing the backend", async () => {
    const db = new Database(":memory:");
    cleanups.push(() => db.close());
    db.exec("CREATE TABLE kv_probe (id TEXT PRIMARY KEY, val TEXT)");

    const events: string[] = [];
    let releaseStmt!: () => void;
    const stmtGate = new Promise<void>((resolve) => {
      releaseStmt = resolve;
    });
    let markStmtEntered!: () => void;
    const stmtEntered = new Promise<void>((resolve) => {
      markStmtEntered = resolve;
    });

    const rawExec = makeBunSqliteExecutor(db);
    const gatedExec: SqliteExecutor = {
      exec: (sql) => rawExec.exec(sql),
      run: (sql, params) => rawExec.run(sql, params),
      get: (sql, params) => rawExec.get(sql, params),
      all: (sql, params) => rawExec.all(sql, params),
      batch: (stmts) => rawExec.batch!(stmts),
      transaction: (fn) =>
        rawExec
          .transaction!((tx) =>
            fn({
              exec: (sql) => tx.exec(sql),
              get: (sql, params) => tx.get(sql, params),
              all: (sql, params) => tx.all(sql, params),
              batch: (stmts) => tx.batch!(stmts),
              run: async (sql, params) => {
                markStmtEntered();
                await stmtGate;
                events.push("stmt_finished");
                return tx.run(sql, params);
              },
            }),
          )
          .catch((err) => {
            events.push("tx_rolled_back");
            throw err;
          }),
    };

    const deps: WaSqliteBackendDependencies = {
      idbFactory: null,
      openAsyncIdbBackend: (options: BrowserSqliteOpenOptions, reason: string) =>
        finalizeBrowserSqliteBackend(
          gatedExec,
          {
            namespace: options.namespace,
            sessionGeneration: options.sessionGeneration ?? 1,
            vfsKind: "idb",
            wasmKind: "async",
            fallbackReason: reason,
            sqliteVersion: "bun:sqlite",
            sqliteFilename: getNamespaceSqliteFilename(options.namespace),
            closeHandle: () => {
              events.push("backend_closed");
              return Promise.resolve();
            },
          },
          options,
        ),
      openSyncOpfsBackend: (options: BrowserSqliteOpenOptions) =>
        finalizeBrowserSqliteBackend(
          gatedExec,
          {
            namespace: options.namespace,
            sessionGeneration: options.sessionGeneration ?? 1,
            vfsKind: "opfs",
            wasmKind: "sync",
            fallbackReason: null,
            sqliteVersion: "bun:sqlite",
            sqliteFilename: getNamespaceSqliteFilename(options.namespace),
            closeHandle: () => {
              events.push("backend_closed");
              return Promise.resolve();
            },
          },
          options,
        ),
    };

    const pair = createInMemoryWorkerPortPair();
    const detach = attachWaSqliteWorkerHost(pair.workerPort, deps);
    cleanups.push(() => {
      detach();
      pair.clientPort.close?.();
      pair.workerPort.close?.();
    });

    const replies = new Map<number, (msg: unknown) => void>();
    pair.clientPort.onmessage = (event) => {
      const data = event.data as { readonly id?: number };
      if (typeof data.id === "number") {
        replies.get(data.id)?.(data);
        replies.delete(data.id);
      }
    };
    const rpc = <T>(id: number, payload: Record<string, unknown>): Promise<T> =>
      new Promise<T>((resolve) => {
        replies.set(id, (msg) => resolve(msg as T));
        pair.clientPort.postMessage({ id, ...payload });
      });

    await rpc(1, {
      kind: "open",
      options: { namespace: "ns_barrier_order", sessionGeneration: 1 },
    });
    const txRes = await rpc<{ readonly result: { readonly txId: string } }>(2, { kind: "tx_begin" });
    const runPromise = rpc(3, {
      kind: "run",
      txId: txRes.result.txId,
      sql: "INSERT INTO kv_probe (id, val) VALUES (?, ?)",
      params: ["k_held", "v"],
    });
    await stmtEntered;

    const abortPromise = rpc(4, { kind: "tx_abort_active", reason: "timeout" });
    // Let tx_abort_active enter state.abortBarrier, clear state.activeTx, and await drainStmts().
    await new Promise((resolve) => setTimeout(resolve, 10));
    const closePromise = rpc(5, { kind: "close" });

    // Yield to the worker dispatcher while stmtGate is still closed.
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(events).not.toContain("backend_closed");

    releaseStmt();
    await Promise.all([runPromise, abortPromise, closePromise]);
    expect(events).toEqual(["stmt_finished", "tx_rolled_back", "backend_closed"]);
  });
});
