import { attachWaSqliteWorkerHost, type WorkerRpcPortLike } from "@inkade/sync-engine/browser";

if (
  typeof WorkerGlobalScope !== "undefined" &&
  typeof self !== "undefined" &&
  self instanceof WorkerGlobalScope &&
  self.onmessage === null
) {
  const postToHost: (message: unknown) => void = self.postMessage.bind(self);
  const workerPort: WorkerRpcPortLike = {
    get onmessage() {
      return null;
    },
    set onmessage(handler: ((event: { readonly data: unknown }) => void) | null) {
      self.onmessage = handler
        ? (ev: MessageEvent) => {
            handler({ data: ev.data });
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
