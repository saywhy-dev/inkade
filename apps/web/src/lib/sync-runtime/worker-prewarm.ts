import { ignoreExpectedError } from "@inkade/core";
import type { WorkerRpcPortLike } from "@inkade/sync-engine/browser";

export interface PrewarmedSyncSqliteWorkerHandle {
  readonly port: WorkerRpcPortLike;
  readonly terminate: () => void;
}

export interface PrewarmSyncSqliteWorkerOptions {
  readonly workerFactory?: (() => PrewarmedSyncSqliteWorkerHandle) | undefined;
}

let warmHandle: PrewarmedSyncSqliteWorkerHandle | null = null;
let activeAttemptId = 0;
let bootedAttempt = false;

function terminateHandleSafely(handle: PrewarmedSyncSqliteWorkerHandle): void {
  try {
    handle.port.onmessage = null;
    handle.terminate();
  } catch (err) {
    ignoreExpectedError(err, "cleanup_best_effort");
  }
}

function createDefaultSyncSqliteWorkerHandle(): PrewarmedSyncSqliteWorkerHandle {
  const worker = new window.Worker(new URL("../sync-sqlite.worker.ts", import.meta.url), {
    type: "module",
    name: "inkade-sqlite-prewarm",
  });
  const port: WorkerRpcPortLike = {
    onmessage: null,
    postMessage: (message) => worker.postMessage(message),
    close: () => worker.terminate(),
  };
  worker.onmessage = (event) => {
    port.onmessage?.({ data: event.data });
  };
  return {
    port,
    terminate: () => worker.terminate(),
  };
}

/**
 * Spawns `sync-sqlite.worker.ts` once per boot and dispatches `{ id: 0, kind: "prewarm" }`
 * so sync `wa-sqlite.wasm` compiles without touching OPFS or IDB. Request id `0` never
 * collides with `BrowserSqliteExecutor` (which starts at `1`).
 */
export function prewarmSyncSqliteWorker(
  options?: PrewarmSyncSqliteWorkerOptions,
): PrewarmedSyncSqliteWorkerHandle | null {
  if (bootedAttempt) {
    return warmHandle;
  }
  if (
    !options?.workerFactory &&
    (typeof window === "undefined" || typeof window.Worker !== "function")
  ) {
    return null;
  }

  bootedAttempt = true;
  const attemptId = ++activeAttemptId;
  let handle: PrewarmedSyncSqliteWorkerHandle;
  try {
    handle = options?.workerFactory
      ? options.workerFactory()
      : createDefaultSyncSqliteWorkerHandle();
  } catch (err) {
    ignoreExpectedError(err, "unsupported_platform");
    return null;
  }

  warmHandle = handle;
  const prewarmListener = (event: { readonly data: unknown }): void => {
    const data = event.data;
    if (typeof data !== "object" || data === null || !("id" in data) || data.id !== 0) {
      return;
    }
    if (handle.port.onmessage === prewarmListener) {
      handle.port.onmessage = null;
    }
    if ("ok" in data && data.ok === false && warmHandle === handle && activeAttemptId === attemptId) {
      warmHandle = null;
      terminateHandleSafely(handle);
    }
  };
  handle.port.onmessage = prewarmListener;

  try {
    handle.port.postMessage({ id: 0, kind: "prewarm" });
  } catch (err) {
    ignoreExpectedError(err, "optimistic_secondary");
    if (warmHandle === handle) {
      warmHandle = null;
    }
    terminateHandleSafely(handle);
    return null;
  }
  return handle;
}

/**
 * Transfers one-shot ownership of the warm worker handle (and its `terminate` callback)
 * to `createWebSqliteBackendHandle`. Returns `null` if none exists or it was already consumed.
 */
export function consumePrewarmedSyncSqliteWorker(): PrewarmedSyncSqliteWorkerHandle | null {
  const handle = warmHandle;
  if (!handle) {
    return null;
  }
  warmHandle = null;
  handle.port.onmessage = null;
  return handle;
}

/**
 * Terminates and clears any unconsumed warm worker handle (e.g. on auth failure, revocation,
 * onboarding fallback, or unmount), allowing a subsequent login/retry to prewarm cleanly.
 */
export function disposePrewarmedSyncSqliteWorker(): void {
  activeAttemptId += 1;
  bootedAttempt = false;
  const handle = warmHandle;
  warmHandle = null;
  if (handle) {
    terminateHandleSafely(handle);
  }
}
