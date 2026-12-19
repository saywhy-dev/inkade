/// <reference types="vite/client" />
import syncWasmAssetUrl from "@journeyapps/wa-sqlite/dist/wa-sqlite.wasm?url";
import asyncWasmAssetUrl from "@journeyapps/wa-sqlite/dist/wa-sqlite-async.wasm?url";
import {
  attachWaSqliteWorkerHost,
  type BrowserSqliteOpenOptions,
  type WorkerRpcPortLike,
} from "@inkade/sync-engine/browser";

function resolveWorkerWasmAssetUrl(rawUrl: string): string {
  // Resolve relative Vite ?url strings against the worker's own script origin/path when needed,
  // avoiding a bare "./assets/..." doubling inside "/assets/sync-sqlite.worker-*.js".
  if (typeof self !== "undefined" && typeof self.location?.href === "string") {
    try {
      const workerUrl = new URL(self.location.href);
      if (rawUrl.startsWith("./assets/")) {
        const assetsIdx = workerUrl.pathname.lastIndexOf("/assets/");
        if (assetsIdx >= 0) {
          const appRootPath = workerUrl.pathname.slice(0, assetsIdx + 1);
          return new URL(rawUrl.slice(2), `${workerUrl.origin}${appRootPath}`).href;
        }
      }
      return new URL(rawUrl, workerUrl).href;
    } catch {
      return rawUrl;
    }
  }
  return rawUrl;
}

function enrichWorkerOpenOptions(options: BrowserSqliteOpenOptions): BrowserSqliteOpenOptions {
  const resolvedSyncWasmUrl = options.syncWasmUrl ?? resolveWorkerWasmAssetUrl(syncWasmAssetUrl);
  const resolvedAsyncWasmUrl = options.asyncWasmUrl ?? resolveWorkerWasmAssetUrl(asyncWasmAssetUrl);
  return {
    ...options,
    syncWasmUrl: resolvedSyncWasmUrl,
    asyncWasmUrl: resolvedAsyncWasmUrl,
    locateSyncWasm:
      options.locateSyncWasm ?? ((file: string) => (file.endsWith(".wasm") ? resolvedSyncWasmUrl : file)),
    locateAsyncWasm:
      options.locateAsyncWasm ?? ((file: string) => (file.endsWith(".wasm") ? resolvedAsyncWasmUrl : file)),
  };
}

function withWorkerWasmLocateOptions(rawMessage: unknown): unknown {
  if (typeof rawMessage !== "object" || rawMessage === null) {
    return rawMessage;
  }
  const msg = rawMessage as {
    readonly kind?: unknown;
    readonly options?: BrowserSqliteOpenOptions | undefined;
    readonly syncWasmUrl?: string | undefined;
  };
  if (msg.kind === "prewarm") {
    const resolvedSyncWasmUrl =
      typeof msg.syncWasmUrl === "string"
        ? msg.syncWasmUrl
        : resolveWorkerWasmAssetUrl(syncWasmAssetUrl);
    return { ...msg, syncWasmUrl: resolvedSyncWasmUrl };
  }
  if (msg.kind === "open" && msg.options) {
    return { ...msg, options: enrichWorkerOpenOptions(msg.options) };
  }
  if (msg.kind === "reopen" && msg.options) {
    return { ...msg, options: enrichWorkerOpenOptions(msg.options) };
  }
  return rawMessage;
}

if (
  typeof WorkerGlobalScope !== "undefined" &&
  typeof self !== "undefined" &&
  self instanceof WorkerGlobalScope
) {
  const postToHost: (message: unknown) => void = self.postMessage.bind(self);
  const workerPort: WorkerRpcPortLike = {
    get onmessage() {
      return null;
    },
    set onmessage(handler: ((event: { readonly data: unknown }) => void) | null) {
      self.onmessage = handler
        ? (ev: MessageEvent) => {
            handler({ data: withWorkerWasmLocateOptions(ev.data) });
          }
        : null;
    },
    postMessage(message: unknown) {
      postToHost(message);
    },
  };
  attachWaSqliteWorkerHost(workerPort);
}

export { attachWaSqliteWorkerHost };
