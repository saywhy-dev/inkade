import { attachSearchWorkerHost, type SearchWorkerPortLike } from "@inkade/sync-engine/worker";

function isWorkerPort(value: unknown): value is SearchWorkerPortLike {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<SearchWorkerPortLike>;
  return (
    typeof candidate.postMessage === "function" &&
    typeof candidate.addEventListener === "function" &&
    typeof candidate.removeEventListener === "function"
  );
}

if (typeof self !== "undefined" && isWorkerPort(self)) {
  attachSearchWorkerHost(self);
}
