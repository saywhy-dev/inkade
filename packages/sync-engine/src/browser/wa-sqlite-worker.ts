import {
  createSqliteAbortError,
  executeSqliteBatchStatementsSequentially,
  runInSqliteTransaction,
} from "../sqlite/tx.ts";
import type {
  SqliteBatchResult,
  SqliteBatchStatement,
  SqliteExecutor,
} from "../types/index.ts";
import {
  destroyBrowserNamespaceStorage,
  formatSqliteWorkerErrorText,
  openBrowserSqliteBackend,
  prewarmSyncWaSqliteWasm,
  type BrowserSqliteBackend,
  type WaSqliteBackendDependencies,
} from "./wa-sqlite-backend.ts";
import {
  createSyncWasmPrewarmCache,
  type BrowserSqliteOpenOptions,
  type DestroyNamespaceResult,
  type SerializedRpcError,
  type WorkerRequestMessage,
  type WorkerResponseMessage,
  type WorkerRpcPortLike,
} from "./worker-protocol.ts";

function serializeWorkerError(err: unknown): SerializedRpcError {
  if (err instanceof Error) {
    const code =
      "code" in err && (typeof err.code === "string" || typeof err.code === "number")
        ? String(err.code)
        : undefined;
    return {
      name: err.name,
      message: err.message,
      ...(code !== undefined ? { code } : {}),
    };
  }
  return {
    name: "Error",
    message: String(err),
  };
}

interface ActiveWorkerTx {
  readonly txId: string;
  readonly resolve: () => void;
  readonly reject: (reason: unknown) => void;
  readonly getDone: () => Promise<void>;
  readonly enqueueStmt: <T>(fn: (txExec: SqliteExecutor) => Promise<T> | T) => Promise<T>;
  readonly drainStmts: () => Promise<void>;
  readonly markClosed: () => void;
}

interface WorkerHostState {
  backend: BrowserSqliteBackend | null;
  lastOpenOptions: BrowserSqliteOpenOptions | null;
  activeGeneration: number;
  destroyed: boolean;
  txEpoch: number;
  abortBarrier: Promise<void>;
  inFlightOps: Set<Promise<void>>;
  abortController: AbortController;
  activeTx: ActiveWorkerTx | null;
}

async function abortAndAwaitActiveTx(state: WorkerHostState, reason: string): Promise<void> {
  const txRef = state.activeTx;
  if (!txRef) return;
  state.activeTx = null;
  txRef.markClosed();
  await txRef.drainStmts();
  txRef.reject(createSqliteAbortError(reason));
  await txRef.getDone().catch(() => undefined);
}

async function abortActiveTxSerialized(state: WorkerHostState, reason: string): Promise<void> {
  // Bump txEpoch synchronously before awaiting so any in-flight delayed tx_begin
  // aborts itself on entry instead of resurrecting state.activeTx later.
  state.txEpoch += 1;
  const abortTask = state.abortBarrier.then(() => abortAndAwaitActiveTx(state, reason));
  state.abortBarrier = abortTask.catch(() => undefined);
  await abortTask;
}

function createHostRequestDispatcher(
  state: WorkerHostState,
  deps?: WaSqliteBackendDependencies,
): (msg: WorkerRequestMessage) => Promise<unknown> {
  let txCounter = 0;

  function requireBackend(): BrowserSqliteBackend {
    if (state.destroyed) {
      throw new Error("Worker SQLite namespace has been destroyed");
    }
    if (!state.backend) {
      throw new Error("Worker SQLite database is not open");
    }
    return state.backend;
  }

  async function executeTopLevelBatch(
    executor: SqliteExecutor,
    statements: readonly SqliteBatchStatement[],
  ): Promise<readonly SqliteBatchResult[]> {
    if (statements.length === 0) return [];
    await state.abortBarrier;
    if (state.activeTx) {
      throw new Error(
        `Top-level batch cannot run while worker transaction "${state.activeTx.txId}" is active`,
      );
    }
    if (typeof executor.batch === "function") {
      return executor.batch(statements);
    }
    return runInSqliteTransaction(executor, (tx) =>
      executeSqliteBatchStatementsSequentially(tx, statements),
    );
  }

  async function executeStatement<T>(
    txId: string | undefined,
    fn: (exec: SqliteExecutor) => Promise<T> | T,
  ): Promise<T> {
    if (txId !== undefined) {
      const active = state.activeTx;
      if (!active || active.txId !== txId) {
        throw new Error(`Invalid or expired worker transaction id "${txId}"`);
      }
      return active.enqueueStmt(fn);
    }
    await state.abortBarrier;
    return fn(requireBackend().executor);
  }

  async function handleDestroy(
    namespace: string,
    sessionGeneration: number,
  ): Promise<DestroyNamespaceResult> {
    if (sessionGeneration < state.activeGeneration) {
      return {
        ok: false,
        namespace,
        sessionGeneration,
        deletedOpfsFiles: [],
        deletedExternalBlobDir: false,
        deletedIdbDatabases: [],
        deletedAttachmentCache: false,
        errors: [
          `RPC_STALE_GENERATION: destroy requested with generation ${sessionGeneration} < active ${state.activeGeneration}`,
        ],
      };
    }

    state.destroyed = true;
    state.txEpoch += 1;
    state.abortController.abort(
      createSqliteAbortError("Namespace destruction aborted in-flight operations"),
    );
    await abortAndAwaitActiveTx(state, "Namespace destruction rolled back active tx");
    await Promise.allSettled(Array.from(state.inFlightOps));
    await abortAndAwaitActiveTx(state, "Namespace destruction rolled back active tx");

    const errors: string[] = [];
    if (state.backend) {
      const backendRef = state.backend;
      state.backend = null;
      try {
        await backendRef.close();
      } catch (err) {
        errors.push(`Failed closing active SQLite handle: ${formatSqliteWorkerErrorText(err)}`);
      }
    }

    const storageResult = await destroyBrowserNamespaceStorage(namespace, sessionGeneration, deps);
    const allErrors = [...errors, ...storageResult.errors];
    return {
      ...storageResult,
      ok: allErrors.length === 0,
      errors: allErrors,
    };
  }

  async function handleTxBegin(): Promise<{ readonly txId: string }> {
    await state.abortBarrier;
    const backend = requireBackend();
    if (typeof backend.executor.transaction !== "function") {
      throw new Error("Worker backend executor does not support transactions");
    }
    if (state.activeTx) {
      throw new Error(
        `Nested worker transaction unsupported while "${state.activeTx.txId}" is active`,
      );
    }
    const startEpoch = state.txEpoch;
    const txId = `tx_${++txCounter}`;
    let txExecutorReadyResolve!: () => void;
    let txExecutorReadyReject!: (err: unknown) => void;
    const txReady = new Promise<void>((res, rej) => {
      txExecutorReadyResolve = res;
      txExecutorReadyReject = rej;
    });

    let txDone: Promise<void> = Promise.resolve();
    txDone = backend.executor
      .transaction(async (rawTx) => {
        if (state.destroyed || state.txEpoch !== startEpoch || state.backend !== backend) {
          throw createSqliteAbortError("Worker transaction aborted before entering active state");
        }
        let txEndResolve!: () => void;
        let txEndReject!: (err: unknown) => void;
        const holdPromise = new Promise<void>((res, rej) => {
          txEndResolve = res;
          txEndReject = rej;
        });
        let stmtTail: Promise<void> = Promise.resolve();
        let closed = false;
        state.activeTx = {
          txId,
          resolve: txEndResolve,
          reject: txEndReject,
          getDone: () => txDone,
          markClosed: () => {
            closed = true;
          },
          drainStmts: () => stmtTail,
          enqueueStmt: <T>(fn: (txExec: SqliteExecutor) => Promise<T> | T): Promise<T> => {
            const next = stmtTail.then(async () => {
              if (closed || !state.activeTx || state.activeTx.txId !== txId) {
                throw new Error(`Invalid or expired worker transaction id "${txId}"`);
              }
              return fn(rawTx);
            });
            stmtTail = next.then(
              () => undefined,
              () => undefined,
            );
            return next;
          },
        };
        txExecutorReadyResolve();
        await holdPromise;
      })
      .catch((err) => {
        if (state.activeTx?.txId === txId) {
          state.activeTx = null;
        }
        txExecutorReadyReject(err);
        throw err;
      });

    try {
      await txReady;
    } catch (err) {
      try {
        await txDone;
      } catch (doneErr) {
        if (doneErr !== err) {
          console.warn("[sync-engine] Worker transaction teardown error:", doneErr);
        }
      }
      throw err;
    }
    return { txId };
  }

  return async (msg: WorkerRequestMessage): Promise<unknown> => {
    switch (msg.kind) {
      case "prewarm": {
        if (state.destroyed) {
          throw new Error("Worker SQLite namespace has been destroyed");
        }
        return prewarmSyncWaSqliteWasm(
          { syncWasmUrl: msg.syncWasmUrl, locateSyncWasm: msg.locateSyncWasm },
          deps,
        );
      }
      case "open": {
        const nextGen = msg.options.sessionGeneration ?? 1;
        if (nextGen < state.activeGeneration) {
          throw new Error(
            `RPC_STALE_GENERATION: open generation ${nextGen} < active ${state.activeGeneration}`,
          );
        }
        await abortActiveTxSerialized(state, "Worker open aborted active tx");
        if (state.backend) {
          await state.backend.close();
          state.backend = null;
        }
        state.destroyed = false;
        state.activeGeneration = nextGen;
        state.lastOpenOptions = msg.options;
        state.backend = await openBrowserSqliteBackend(msg.options, deps);
        return state.backend.info;
      }
      case "reopen": {
        const openOpts = msg.options ?? state.lastOpenOptions;
        if (!openOpts) {
          throw new Error("Cannot reopen worker SQLite backend before initial open");
        }
        const nextGen = openOpts.sessionGeneration ?? state.activeGeneration;
        if (nextGen < state.activeGeneration) {
          throw new Error(
            `RPC_STALE_GENERATION: reopen generation ${nextGen} < active ${state.activeGeneration}`,
          );
        }
        await abortActiveTxSerialized(state, "Worker reopen aborted active tx");
        if (state.backend) {
          await state.backend.close();
          state.backend = null;
        }
        state.destroyed = false;
        state.activeGeneration = nextGen;
        state.lastOpenOptions = openOpts;
        state.backend = await openBrowserSqliteBackend(openOpts, deps);
        return state.backend.info;
      }
      case "exec":
        await executeStatement(msg.txId, (exec) => exec.exec(msg.sql));
        return null;
      case "run":
        return executeStatement(msg.txId, (exec) => exec.run(msg.sql, msg.params));
      case "get":
        return (await executeStatement(msg.txId, (exec) => exec.get(msg.sql, msg.params))) ?? null;
      case "all":
        return executeStatement(msg.txId, (exec) => exec.all(msg.sql, msg.params));
      case "batch":
        if (msg.txId !== undefined) {
          return executeStatement(msg.txId, (txExec) =>
            typeof txExec.batch === "function"
              ? txExec.batch(msg.statements)
              : executeSqliteBatchStatementsSequentially(txExec, msg.statements),
          );
        }
        return executeTopLevelBatch(requireBackend().executor, msg.statements);
      case "tx_begin":
        return handleTxBegin();
      case "tx_commit": {
        if (!state.activeTx || state.activeTx.txId !== msg.txId) {
          throw new Error(`Cannot commit unknown transaction "${msg.txId}"`);
        }
        const txRef = state.activeTx;
        txRef.markClosed();
        await txRef.drainStmts();
        if (state.activeTx === txRef) {
          state.activeTx = null;
          txRef.resolve();
        }
        await txRef.getDone();
        return null;
      }
      case "tx_rollback": {
        if (!state.activeTx || state.activeTx.txId !== msg.txId) {
          return null;
        }
        const txRef = state.activeTx;
        state.activeTx = null;
        txRef.markClosed();
        await txRef.drainStmts();
        txRef.reject(createSqliteAbortError("Transaction rolled back by client"));
        try {
          await txRef.getDone();
        } catch (err) {
          if (!(err instanceof Error && err.name === "AbortError")) {
            throw err;
          }
        }
        return null;
      }
      case "tx_abort_active": {
        await abortActiveTxSerialized(state, msg.reason ?? "RPC timeout");
        return null;
      }
      case "incremental_vacuum":
        await requireBackend().incrementalVacuum(msg.pages);
        return null;
      case "integrity_check":
        return requireBackend().integrityCheck();
      case "inspect_diagnostics":
        return requireBackend().inspectDiagnostics();
      case "destroy_namespace":
        return handleDestroy(msg.namespace, msg.sessionGeneration);
      case "close": {
        await abortActiveTxSerialized(state, "Worker close aborted active tx");
        if (state.backend) {
          await state.backend.close();
          state.backend = null;
        }
        return null;
      }
    }
  };
}

function isWorkerRequestMessage(value: unknown): value is WorkerRequestMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "number" &&
    "kind" in value &&
    typeof value.kind === "string"
  );
}

/**
 * Attaches the SQLite Dedicated Worker RPC host onto a `WorkerGlobalScope`, `MessagePort`,
 * or in-memory test `WorkerRpcPortLike`.
 */
export function attachWaSqliteWorkerHost(
  port: WorkerRpcPortLike,
  deps?: WaSqliteBackendDependencies,
): () => void {
  const state: WorkerHostState = {
    backend: null,
    lastOpenOptions: null,
    activeGeneration: 0,
    destroyed: false,
    txEpoch: 0,
    abortBarrier: Promise.resolve(),
    inFlightOps: new Set(),
    abortController: new AbortController(),
    activeTx: null,
  };

  const syncWasmCache = deps?.syncWasmCache ?? createSyncWasmPrewarmCache();
  const effectiveDeps: WaSqliteBackendDependencies = {
    ...deps,
    syncWasmCache,
  };
  const dispatch = createHostRequestDispatcher(state, effectiveDeps);

  port.onmessage = (event) => {
    const raw = event.data;
    if (!isWorkerRequestMessage(raw)) {
      return;
    }

    const opPromise = (async () => {
      try {
        const result = await dispatch(raw);
        const reply: WorkerResponseMessage = { id: raw.id, ok: true, result };
        port.postMessage(reply);
      } catch (err) {
        const reply: WorkerResponseMessage = {
          id: raw.id,
          ok: false,
          error: serializeWorkerError(err),
        };
        port.postMessage(reply);
      }
    })();

    if (raw.kind !== "destroy_namespace") {
      state.inFlightOps.add(opPromise);
      void opPromise.finally(() => {
        state.inFlightOps.delete(opPromise);
      });
    }
  };
  port.start?.();

  return () => {
    port.onmessage = null;
    state.destroyed = true;
    state.txEpoch += 1;
    syncWasmCache.syncWasmUrl = null;
    syncWasmCache.modulePromise = null;
    const detachAsync = async (): Promise<void> => {
      await abortAndAwaitActiveTx(state, "Worker host detached");
      await Promise.allSettled(Array.from(state.inFlightOps));
      await abortAndAwaitActiveTx(state, "Worker host detached");
      if (state.backend) {
        const backendRef = state.backend;
        state.backend = null;
        await backendRef.close();
      }
    };
    void detachAsync().catch((err) => {
      console.warn("[sync-engine] Failed closing SQLite backend on host detach:", err);
    });
  };
}

if (
  typeof WorkerGlobalScope !== "undefined" &&
  typeof self !== "undefined" &&
  self instanceof WorkerGlobalScope
) {
  const workerSelf = self;
  const workerPort: WorkerRpcPortLike = {
    get onmessage() {
      return null;
    },
    set onmessage(handler: ((event: { readonly data: unknown }) => void) | null) {
      workerSelf.onmessage = handler
        ? (ev: MessageEvent) => {
            handler({ data: ev.data });
          }
        : null;
    },
    postMessage(message: unknown) {
      workerSelf.postMessage(message);
    },
  };
  attachWaSqliteWorkerHost(workerPort);
}
