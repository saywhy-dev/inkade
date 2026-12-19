import { afterEach, describe, expect, it } from "bun:test";
import type { WorkerRpcPortLike } from "@inkade/sync-engine/browser";
import { createInkadeClient } from "@inkade/sdk";
import { createWebSqliteBackendHandle } from "./sqlite-backend.ts";
import {
  consumePrewarmedSyncSqliteWorker,
  disposePrewarmedSyncSqliteWorker,
  prewarmSyncSqliteWorker,
  type PrewarmedSyncSqliteWorkerHandle,
} from "./worker-prewarm.ts";

function makeFakeWorkerHandle(): {
  readonly handle: PrewarmedSyncSqliteWorkerHandle;
  readonly posted: unknown[];
  readonly getTerminateCount: () => number;
  readonly deliver: (data: unknown) => void;
} {
  const posted: unknown[] = [];
  let terminateCount = 0;
  const port: WorkerRpcPortLike = {
    onmessage: null,
    postMessage: (message) => posted.push(message),
    close: () => {
      terminateCount += 1;
    },
  };
  return {
    handle: {
      port,
      terminate: () => {
        terminateCount += 1;
      },
    },
    posted,
    getTerminateCount: () => terminateCount,
    deliver: (data) => {
      port.onmessage?.({ data });
    },
  };
}

describe("worker-prewarm", () => {
  afterEach(() => {
    disposePrewarmedSyncSqliteWorker();
  });

  it("sends { id: 0, kind: 'prewarm' } once per boot, consumes once, and transfers terminate ownership", async () => {
    let createdCount = 0;
    const fake = makeFakeWorkerHandle();
    const factory = () => {
      createdCount += 1;
      return fake.handle;
    };

    const first = prewarmSyncSqliteWorker({ workerFactory: factory });
    const second = prewarmSyncSqliteWorker({ workerFactory: factory });
    expect(first).toBe(fake.handle);
    expect(second).toBe(fake.handle);
    expect(createdCount).toBe(1);
    expect(fake.posted).toEqual([{ id: 0, kind: "prewarm" }]);

    // Hand off once to createWebSqliteBackendHandle and verify terminate ownership.
    const backendHandle = createWebSqliteBackendHandle({
      namespace: "ns_warm_handoff",
      writerGeneration: 1,
      options: {
        client: createInkadeClient({ baseUrl: "http://localhost:3456" }),
        embed: false,
        consumePrewarmedWorker: consumePrewarmedSyncSqliteWorker,
      },
    });
    const openPromise = backendHandle.open();
    // Reply to prewarm (id: 0) and open (id: 1) after Executor takes over port.onmessage.
    await new Promise((r) => setTimeout(r, 10));
    expect(consumePrewarmedSyncSqliteWorker()).toBeNull();
    expect(fake.posted[1]).toMatchObject({ id: 1, kind: "open" });
    fake.deliver({ id: 0, ok: true, result: { prewarmed: true, wasmKind: "sync" } });
    fake.deliver({
      id: 1,
      ok: true,
      result: {
        namespace: "ns_warm_handoff",
        sessionGeneration: 1,
        vfsKind: "opfs",
        wasmKind: "sync",
        journalMode: "DELETE",
        pragmas: {
          journalMode: "DELETE",
          cacheSize: -8000,
          tempStore: 2,
          foreignKeys: 1,
          synchronous: 1,
          autoVacuum: 2,
        },
        fallbackReason: null,
        sqliteVersion: "3.53.0",
        sqliteFilename: "inkade-sync-ns_warm_handoff.sqlite",
      },
    });
    const info = await openPromise;
    expect(info?.vfsKind).toBe("opfs");
    expect(fake.getTerminateCount()).toBe(0);

    // Calling disposePrewarmedSyncSqliteWorker must not touch the already-consumed live worker.
    disposePrewarmedSyncSqliteWorker();
    expect(fake.getTerminateCount()).toBe(0);

    // Disposing the backend handle terminates the handed-off warm worker cleanly.
    const closePromise = backendHandle.closeAndDispose();
    await new Promise((r) => setTimeout(r, 5));
    const closeReq = fake.posted.find(
      (msg): msg is { readonly id: number; readonly kind: string } =>
        typeof msg === "object" && msg !== null && (msg as { kind?: unknown }).kind === "close",
    );
    if (closeReq) {
      fake.deliver({ id: closeReq.id, ok: true, result: null });
    }
    await closePromise;
    expect(fake.getTerminateCount()).toBeGreaterThanOrEqual(1);
  });

  it("terminates warm handle on prewarm error reply and allows clean retry after dispose", () => {
    const fake1 = makeFakeWorkerHandle();
    prewarmSyncSqliteWorker({ workerFactory: () => fake1.handle });
    fake1.deliver({
      id: 0,
      ok: false,
      error: { name: "Error", message: "wasm compile failed" },
    });
    expect(fake1.getTerminateCount()).toBe(1);
    expect(consumePrewarmedSyncSqliteWorker()).toBeNull();

    disposePrewarmedSyncSqliteWorker();
    const fake2 = makeFakeWorkerHandle();
    const retried = prewarmSyncSqliteWorker({ workerFactory: () => fake2.handle });
    expect(retried).toBe(fake2.handle);
    disposePrewarmedSyncSqliteWorker();
    expect(fake2.getTerminateCount()).toBe(1);
  });

  it("fails open when workerFactory or postMessage throws", () => {
    expect(
      prewarmSyncSqliteWorker({
        workerFactory: () => {
          throw new Error("worker unsupported");
        },
      }),
    ).toBeNull();
    disposePrewarmedSyncSqliteWorker();

    let terminated = 0;
    expect(
      prewarmSyncSqliteWorker({
        workerFactory: () => ({
          port: {
            onmessage: null,
            postMessage: () => {
              throw new Error("post failed");
            },
          },
          terminate: () => {
            terminated += 1;
          },
        }),
      }),
    ).toBeNull();
    expect(terminated).toBe(1);
  });
});
