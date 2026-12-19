import { afterEach, describe, expect, it } from "bun:test";
import { fileURLToPath } from "node:url";
import {
  createInMemoryWorkerPortPair,
  createSyncWasmPrewarmCache,
  type BrowserSqliteDriverInfo,
  type WorkerResponseMessage,
} from "./worker-protocol.ts";
import {
  openBrowserSqliteBackend,
  prewarmSyncWaSqliteWasm,
  type WaSqliteBackendDependencies,
} from "./wa-sqlite-backend.ts";
import { attachWaSqliteWorkerHost } from "./wa-sqlite-worker.ts";
import type { OpfsDirectoryHandleLike, OpfsFileHandleLike } from "./opfs-blob-storage.ts";

interface MockSyncOpfsDirectory extends OpfsDirectoryHandleLike {
  readonly kind: "directory";
  readonly name: string;
  resolve(target: { readonly name?: string }): Promise<string[] | null>;
  values(): AsyncIterableIterator<{ readonly kind: "directory" | "file"; readonly name: string }>;
}

function createSyncOpfsMockRoot(): MockSyncOpfsDirectory {
  const subdirs = new Map<string, MockSyncOpfsDirectory>();
  const files = new Map<string, Uint8Array>();
  return {
    kind: "directory",
    name: "root",
    resolve: (target: { readonly name?: string }) => {
      if (!target.name) return Promise.resolve(null);
      if (files.has(target.name) || subdirs.has(target.name)) {
        return Promise.resolve([target.name]);
      }
      return Promise.resolve(null);
    },
    getDirectoryHandle: (name: string, options?: { readonly create?: boolean }) => {
      const existing = subdirs.get(name);
      if (existing) return Promise.resolve(existing);
      if (!options?.create) {
        const err = new Error(`Directory not found: ${name}`);
        err.name = "NotFoundError";
        return Promise.reject(err);
      }
      const created = createSyncOpfsMockRoot();
      subdirs.set(name, created);
      return Promise.resolve(created);
    },
    getFileHandle: (name: string, options?: { readonly create?: boolean }): Promise<OpfsFileHandleLike> => {
      if (!files.has(name) && !options?.create) {
        const err = new Error(`File not found: ${name}`);
        err.name = "NotFoundError";
        return Promise.reject(err);
      }
      if (!files.has(name)) files.set(name, new Uint8Array(0));
      return Promise.resolve({
        name,
        getFile: () =>
          Promise.resolve({
            arrayBuffer: () => Promise.resolve((files.get(name) ?? new Uint8Array(0)).slice().buffer),
          }),
        createWritable: () =>
          Promise.resolve({
            write: (chunk) => {
              files.set(name, new Uint8Array(chunk instanceof ArrayBuffer ? chunk : chunk));
              return Promise.resolve();
            },
            close: () => Promise.resolve(),
          }),
        createSyncAccessHandle: () => {
          let closed = false;
          return Promise.resolve({
            getSize: () => (files.get(name) ?? new Uint8Array(0)).byteLength,
            read: (buffer: ArrayBufferView, opts?: { readonly at?: number }) => {
              const data = files.get(name) ?? new Uint8Array(0);
              const at = opts?.at ?? 0;
              const dst = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
              const n = Math.max(0, Math.min(dst.byteLength, data.byteLength - at));
              if (n > 0) dst.set(data.subarray(at, at + n), 0);
              return n;
            },
            write: (buffer: AllowSharedBufferSource, opts?: { readonly at?: number }) => {
              const src = ArrayBuffer.isView(buffer)
                ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
                : new Uint8Array(buffer);
              const at = opts?.at ?? 0;
              const cur = files.get(name) ?? new Uint8Array(0);
              const next = new Uint8Array(Math.max(cur.byteLength, at + src.byteLength));
              next.set(cur, 0);
              next.set(src, at);
              files.set(name, next);
              return src.byteLength;
            },
            truncate: (size: number) => {
              const cur = files.get(name) ?? new Uint8Array(0);
              const next = new Uint8Array(size);
              next.set(cur.subarray(0, Math.min(cur.byteLength, size)));
              files.set(name, next);
            },
            flush: () => undefined,
            close: () => {
              closed = true;
            },
            get closed() {
              return closed;
            },
          });
        },
      });
    },
    removeEntry: (name: string) => {
      files.delete(name);
      return Promise.resolve();
    },
    async *values() {
      await Promise.resolve();
      for (const name of files.keys()) yield { kind: "file" as const, name };
    },
  };
}

const portPendingMap = new WeakMap<
  ReturnType<typeof createInMemoryWorkerPortPair>["clientPort"],
  Map<number, (msg: WorkerResponseMessage) => void>
>();

function sendRpc(
  port: ReturnType<typeof createInMemoryWorkerPortPair>["clientPort"],
  message: Record<string, unknown>,
): Promise<WorkerResponseMessage> {
  let pending = portPendingMap.get(port);
  if (!pending) {
    pending = new Map();
    portPendingMap.set(port, pending);
    port.onmessage = (event) => {
      const data = event.data as WorkerResponseMessage;
      const resolver = pending?.get(data.id);
      if (resolver) {
        pending?.delete(data.id);
        resolver(data);
      }
    };
  }
  const reqId = message.id as number;
  return new Promise((resolve) => {
    pending.set(reqId, resolve);
    port.postMessage(message);
  });
}

function patchRealOpfsGlobals(opfsRoot: OpfsDirectoryHandleLike): () => void {
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const prevBcDesc = Object.getOwnPropertyDescriptor(globalThis, "BroadcastChannel");
  const channels = new Map<string, Set<{ onmessage: ((ev: { readonly data: unknown }) => void) | null }>>();

  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    writable: true,
    value: {
      locks: {
        request: async <T>(
          _name: string,
          optionsOrCallback: unknown,
          maybeCallback?: (lock: object) => Promise<T> | T,
        ): Promise<T> => {
          const cb = (typeof optionsOrCallback === "function" ? optionsOrCallback : maybeCallback) as (
            lock: object,
          ) => Promise<T> | T;
          return cb({});
        },
      },
      storage: { getDirectory: () => Promise.resolve(opfsRoot) },
    },
  });
  Object.defineProperty(globalThis, "BroadcastChannel", {
    configurable: true,
    writable: true,
    value: class MockBroadcastChannel {
      onmessage: ((ev: { readonly data: unknown }) => void) | null = null;
      private readonly peers: Set<{ onmessage: ((ev: { readonly data: unknown }) => void) | null }>;
      constructor(name: string) {
        let set = channels.get(name);
        if (!set) {
          set = new Set();
          channels.set(name, set);
        }
        this.peers = set;
        this.peers.add(this);
      }
      postMessage(data: unknown) {
        for (const peer of this.peers) {
          if (peer !== this) peer.onmessage?.({ data });
        }
      }
      close() {
        this.peers.delete(this);
      }
    },
  });
  return () => {
    if (prevNavDesc) Object.defineProperty(globalThis, "navigator", prevNavDesc);
    else Reflect.deleteProperty(globalThis, "navigator");
    if (prevBcDesc) Object.defineProperty(globalThis, "BroadcastChannel", prevBcDesc);
    else Reflect.deleteProperty(globalThis, "BroadcastChannel");
  };
}

describe("wa-sqlite sync WASM prewarm", () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  const origFetch = globalThis.fetch;

  afterEach(async () => {
    globalThis.fetch = origFetch;
    for (const fn of cleanups.splice(0).reverse()) await fn();
  });

  it("prewarm compiles sync WASM without probing/opening OPFS or IDB and deduplicates concurrent requests", async () => {
    let opfsProbeCalls = 0;
    let getOpfsRootCalls = 0;
    let idbOpenCalls = 0;
    let asyncOpenCalls = 0;
    let compileCalls = 0;
    const seenUrls: string[] = [];

    const minimalWasmBytes = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    const fakeModule = await WebAssembly.compile(minimalWasmBytes);
    let resolveCompile!: (m: WebAssembly.Module) => void;
    const compilePromise = new Promise<WebAssembly.Module>((resolve) => {
      resolveCompile = resolve;
    });

    const deps: WaSqliteBackendDependencies = {
      probeOpfsSync: () => {
        opfsProbeCalls += 1;
        return Promise.resolve({ ok: true, reason: "mock" });
      },
      getOpfsRoot: () => {
        getOpfsRootCalls += 1;
        return Promise.reject(new Error("OPFS must not be opened during prewarm"));
      },
      idbFactory: {
        open: () => {
          idbOpenCalls += 1;
          throw new Error("IDB must not be opened during prewarm");
        },
      } as unknown as IDBFactory,
      openAsyncIdbBackend: () => {
        asyncOpenCalls += 1;
        return Promise.reject(new Error("async IDB backend must never run during prewarm"));
      },
      compileSyncWasm: (url) => {
        compileCalls += 1;
        seenUrls.push(url);
        return compilePromise;
      },
    };

    const pair = createInMemoryWorkerPortPair();
    const detach = attachWaSqliteWorkerHost(pair.workerPort, deps);
    cleanups.push(() => {
      detach();
      pair.clientPort.close?.();
      pair.workerPort.close?.();
    });

    const p1 = sendRpc(pair.clientPort, {
      id: 0,
      kind: "prewarm",
      syncWasmUrl: "https://app.inkade.test/assets/wa-sqlite-sync.wasm",
    });
    const p2 = sendRpc(pair.clientPort, {
      id: 1,
      kind: "prewarm",
      syncWasmUrl: "https://app.inkade.test/assets/wa-sqlite-sync.wasm",
    });

    await Promise.resolve();
    resolveCompile(fakeModule);
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(r1).toEqual({ id: 0, ok: true, result: { prewarmed: true, wasmKind: "sync" } });
    expect(r2).toEqual({ id: 1, ok: true, result: { prewarmed: true, wasmKind: "sync" } });
    expect(compileCalls).toBe(1);
    expect(seenUrls).toEqual(["https://app.inkade.test/assets/wa-sqlite-sync.wasm"]);
    expect(opfsProbeCalls).toBe(0);
    expect(getOpfsRootCalls).toBe(0);
    expect(idbOpenCalls).toBe(0);
    expect(asyncOpenCalls).toBe(0);
  });

  it("consumes the prewarmed real wa-sqlite.wasm module once on first open and falls back cleanly on subsequent open", async () => {
    const syncWasmFilePath = fileURLToPath(
      new URL(import.meta.resolve("@journeyapps/wa-sqlite/dist/wa-sqlite.wasm")),
    );
    const syncWasmBytes = await Bun.file(syncWasmFilePath).arrayBuffer();
    const syncWasmUrl = "https://app.inkade.test/assets/wa-sqlite-test.wasm";
    const fetchedUrls: string[] = [];

    globalThis.fetch = Object.assign(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url === syncWasmUrl) {
          fetchedUrls.push(url);
          return Promise.resolve(
            new Response(syncWasmBytes.slice(0), {
              status: 200,
              headers: { "content-type": "application/wasm" },
            }),
          );
        }
        return origFetch(input, init);
      },
      { preconnect: origFetch.preconnect },
    );

    const opfsRoot = createSyncOpfsMockRoot();
    cleanups.push(patchRealOpfsGlobals(opfsRoot));
    let getRootCalls = 0;
    const deps: WaSqliteBackendDependencies = {
      getOpfsRoot: () => {
        getRootCalls += 1;
        return Promise.resolve(opfsRoot);
      },
    };

    const pair = createInMemoryWorkerPortPair();
    const detach = attachWaSqliteWorkerHost(pair.workerPort, deps);
    cleanups.push(() => {
      detach();
      pair.clientPort.close?.();
      pair.workerPort.close?.();
    });

    const prewarmRes = await sendRpc(pair.clientPort, {
      id: 0,
      kind: "prewarm",
      syncWasmUrl,
    });
    expect(prewarmRes).toEqual({ id: 0, ok: true, result: { prewarmed: true, wasmKind: "sync" } });
    expect(fetchedUrls).toEqual([syncWasmUrl]);
    expect(getRootCalls).toBe(0);

    // First open consumes the prewarmed compiled module (no extra fetch for wa-sqlite.wasm).
    const firstOpen = await sendRpc(pair.clientPort, {
      id: 1,
      kind: "open",
      options: { namespace: "ns_prewarm_once_1", sessionGeneration: 1, syncWasmUrl },
    });
    expect(firstOpen.ok).toBe(true);
    if (firstOpen.ok) {
      const info = firstOpen.result as BrowserSqliteDriverInfo;
      expect(info.vfsKind).toBe("opfs");
      expect(info.wasmKind).toBe("sync");
    }
    expect(fetchedUrls).toHaveLength(1);

    // Second open (after close) must NOT reuse the consumed module, so it fetches cleanly once more.
    await sendRpc(pair.clientPort, { id: 2, kind: "close" });
    const secondOpen = await sendRpc(pair.clientPort, {
      id: 3,
      kind: "open",
      options: { namespace: "ns_prewarm_once_2", sessionGeneration: 1, syncWasmUrl },
    });
    expect(secondOpen.ok).toBe(true);
    expect(fetchedUrls).toHaveLength(2);
  });

  it("evicts cached prewarm module on compile failure and on mismatched URL so open falls back cleanly", async () => {
    const syncWasmFilePath = fileURLToPath(
      new URL(import.meta.resolve("@journeyapps/wa-sqlite/dist/wa-sqlite.wasm")),
    );
    const syncWasmBytes = await Bun.file(syncWasmFilePath).arrayBuffer();
    const syncWasmUrl = "https://app.inkade.test/assets/wa-sqlite-recover.wasm";
    const fetchedUrls: string[] = [];

    globalThis.fetch = Object.assign(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url === syncWasmUrl) {
          fetchedUrls.push(url);
          return Promise.resolve(
            new Response(syncWasmBytes.slice(0), {
              status: 200,
              headers: { "content-type": "application/wasm" },
            }),
          );
        }
        return origFetch(input, init);
      },
      { preconnect: origFetch.preconnect },
    );

    const cache = createSyncWasmPrewarmCache();
    let failCompile = true;
    let compileErr: unknown = null;
    try {
      await prewarmSyncWaSqliteWasm(
        { syncWasmUrl },
        {
          syncWasmCache: cache,
          compileSyncWasm: () =>
            failCompile
              ? Promise.reject(new Error("compile boom"))
              : WebAssembly.compile(syncWasmBytes.slice(0)),
        },
      );
    } catch (err) {
      compileErr = err;
    }
    expect(compileErr).toBeInstanceOf(Error);
    expect((compileErr as Error).message).toContain("compile boom");
    expect(cache.modulePromise).toBeNull();
    expect(cache.syncWasmUrl).toBeNull();

    // Populate with a different URL, then open with syncWasmUrl: cache must be discarded & fetched cleanly.
    failCompile = false;
    await prewarmSyncWaSqliteWasm(
      { syncWasmUrl: "https://app.inkade.test/assets/other.wasm" },
      {
        syncWasmCache: cache,
        compileSyncWasm: () => WebAssembly.compile(syncWasmBytes.slice(0)),
      },
    );
    expect(cache.modulePromise).not.toBeNull();

    const opfsRoot = createSyncOpfsMockRoot();
    cleanups.push(patchRealOpfsGlobals(opfsRoot));
    const backend = await openBrowserSqliteBackend(
      { namespace: "ns_prewarm_mismatch", syncWasmUrl },
      { getOpfsRoot: () => Promise.resolve(opfsRoot), syncWasmCache: cache },
    );
    cleanups.push(() => backend.close());
    expect(backend.info.vfsKind).toBe("opfs");
    expect(backend.info.wasmKind).toBe("sync");
    expect(cache.modulePromise).toBeNull();
    expect(fetchedUrls).toEqual([syncWasmUrl]);
  });

  it("rejects prewarm cleanly after worker host detach and clears cache", async () => {
    const cache = createSyncWasmPrewarmCache();
    const minimalWasmBytes = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    const fakeModule = await WebAssembly.compile(minimalWasmBytes);
    cache.syncWasmUrl = "https://app.inkade.test/assets/wa-sqlite.wasm";
    cache.modulePromise = Promise.resolve(fakeModule);

    const pair = createInMemoryWorkerPortPair();
    const detach = attachWaSqliteWorkerHost(pair.workerPort, { syncWasmCache: cache });
    detach();
    expect(cache.modulePromise).toBeNull();
    expect(cache.syncWasmUrl).toBeNull();
    pair.clientPort.close?.();
    pair.workerPort.close?.();
  });
});
