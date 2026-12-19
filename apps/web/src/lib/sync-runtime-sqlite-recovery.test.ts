import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import type { WorkerRpcPortLike } from "@inkade/sync-engine/browser";
import { createTestInkadeClient } from "../test-utils/factories.ts";
import {
  createInMemorySqliteWorkerPortFactory,
} from "../test-utils/sqlite-test-harness.ts";
import { createWebSqliteBackendHandle } from "./sync-runtime/sqlite-backend.ts";

describe("web SQLite backend worker open failure recovery", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) await fn();
  });

  it("disposes a failed/timed-out worker and lets ensureOpen spawn a fresh worker on retry", async () => {
    const factory = createInMemorySqliteWorkerPortFactory();
    cleanups.push(() => factory.disposeAll());
    let portFactoryCalls = 0;
    let failedPortClosed = false;
    const failingPort: WorkerRpcPortLike = {
      onmessage: null,
      postMessage(message: unknown) {
        const msg = message as { readonly id?: number; readonly kind?: string };
        if (msg.kind === "open" && typeof msg.id === "number") {
          queueMicrotask(() => {
            failingPort.onmessage?.({
              data: {
                id: msg.id,
                ok: false,
                error: { name: "Error", message: 'SQLite Worker RPC "open" timed out' },
              },
            });
          });
        }
      },
      close() {
        failedPortClosed = true;
      },
    };
    const handle = createWebSqliteBackendHandle({
      namespace: "ns_worker_retry",
      writerGeneration: 1,
      options: {
        client: createTestInkadeClient(),
        embed: false,
        workerPortFactory: () => {
          portFactoryCalls += 1;
          return portFactoryCalls === 1 ? failingPort : factory.createPort();
        },
      },
    });
    cleanups.push(() => handle.closeAndDispose());

    let openError: unknown = null;
    try {
      await handle.open();
    } catch (error) {
      openError = error;
    }
    expect(openError).toBeInstanceOf(Error);
    expect((openError as Error).message).toContain("timed out");
    expect(portFactoryCalls).toBe(1);
    expect(failedPortClosed).toBe(true);

    // ensureOpen state was fully reset: the retry spawns a brand-new worker instead of reusing
    // the dead executor (which previously returned a null driver forever).
    const info = await handle.open();
    expect(portFactoryCalls).toBe(2);
    expect(info?.namespace).toBe("ns_worker_retry");
    void handle.executor.exec("SELECT 1");
  });

  it("wraps lazyExecutor.transaction in BEGIN IMMEDIATE and ROLLBACK when target lacks .transaction", async () => {
    const sqlLog: string[] = [];
    const bareExecutor = {
      exec(sql: string) {
        sqlLog.push(sql);
      },
      run(sql: string) {
        sqlLog.push(sql);
        return { changes: 1 };
      },
      get() {
        return null;
      },
      all() {
        return [];
      },
    };
    const handle = createWebSqliteBackendHandle({
      namespace: "ns_no_tx_fallback",
      writerGeneration: 1,
      options: {
        client: createTestInkadeClient(),
        embed: false,
        sqliteExecutor: bareExecutor,
      },
    });
    cleanups.push(() => handle.closeAndDispose());

    let txError: unknown = null;
    try {
      await handle.executor.transaction!(async (tx) => {
        await tx.run("INSERT INTO demo (id) VALUES (?)", ["row_1"]);
        throw new Error("boom inside tx");
      });
    } catch (err) {
      txError = err;
    }
    expect(txError).toBeInstanceOf(Error);
    expect((txError as Error).message).toContain("boom inside tx");

    expect(sqlLog).toEqual([
      "BEGIN IMMEDIATE",
      "INSERT INTO demo (id) VALUES (?)",
      "ROLLBACK",
    ]);
  });
});
