import type { AttachmentId } from "@inkade/core";
import type { AttachmentResolveResult } from "@inkade/sync-engine";
import {
  attachmentErrorMessage,
  type AttachmentFetchDeps,
  type CachedBlobEntry,
  type InFlightTask,
  type LoadedOutcome,
  type ResolverState,
} from "./types-and-events.ts";
import { SIDECAR_SECRET_HEADER } from "../api.ts";

const MAX_INVALIDATION_RETRIES = 3;

export function invokeUrlMethod(method: "createObjectURL", arg: Blob): string;
export function invokeUrlMethod(method: "revokeObjectURL", arg: string): void;
export function invokeUrlMethod(
  method: "createObjectURL" | "revokeObjectURL",
  arg: Blob | string,
): string | void {
  const urlApi = typeof URL !== "undefined" ? URL : undefined;
  const fn = urlApi
    ? (Reflect.get(urlApi, method) as ((v: Blob | string) => string | void) | undefined)
    : undefined;
  if (!urlApi || typeof fn !== "function") {
    if (method === "createObjectURL") throw new Error("URL.createObjectURL is unavailable");
    return;
  }
  return Reflect.apply(fn, urlApi, [arg]);
}

async function loadAttachmentOutcome(
  attachmentId: AttachmentId,
  deps: AttachmentFetchDeps,
  signal: AbortSignal,
): Promise<LoadedOutcome> {
  if (deps.outboxStore) {
    try {
      const pending = await deps.outboxStore.getPendingBlob(attachmentId);
      if (signal.aborted) return { status: "unavailable", reason: "Aborted" };
      if (pending) {
        const cached = deps.activeCache.get(attachmentId);
        if (cached && !cached.revoked) return { status: "cached", entry: cached };
        const copy = new Uint8Array(pending.bytes.byteLength);
        copy.set(pending.bytes);
        return {
          status: "ready",
          blob: new Blob([copy], { type: pending.mimeType || "application/octet-stream" }),
        };
      }
    } catch {
      // Pending blob lookup failure falls back cleanly to active cache and network fetch.
    }
  }
  const cached = deps.activeCache.get(attachmentId);
  if (cached && !cached.revoked) return { status: "cached", entry: cached };

  const base = deps.getBaseUrl().trim().replace(/\/+$/, "");
  const headers = new Headers();
  const token = deps.getBearerToken()?.trim();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const secret = deps.getSidecarSecret()?.trim();
  if (secret) headers.set(SIDECAR_SECRET_HEADER, secret);

  let response: Response;
  try {
    const url = `${base}/api/v1/attachments/${encodeURIComponent(attachmentId)}/download`;
    response = await deps.fetchFn(url, { method: "GET", credentials: "include", headers, signal });
  } catch (err) {
    // intentional-fallback: best-effort operation failed; return structured fallback result
    return { status: "unavailable", reason: attachmentErrorMessage(err) };
  }
  if (
    response.status === 404 &&
    response.headers.get("x-inkade-attachment-status")?.toLowerCase() === "uploading"
  ) {
    return { status: "uploading" };
  }
  if (!response.ok) return { status: "unavailable", reason: `HTTP ${response.status}` };
  try {
    return { status: "ready", blob: await response.blob() };
  } catch (err) {
    // intentional-fallback: best-effort operation failed; return structured fallback result
    return { status: "unavailable", reason: attachmentErrorMessage(err) };
  }
}

async function awaitTaskWithOptionalSignal(
  task: InFlightTask,
  callerSignal: AbortSignal | undefined,
): Promise<{ readonly aborted: boolean; readonly outcome?: LoadedOutcome }> {
  if (!callerSignal) return { aborted: false, outcome: await task.promise };
  if (callerSignal.aborted) return { aborted: true };
  return new Promise((resolvePromise) => {
    let done = false;
    const finish = (res: { readonly aborted: boolean; readonly outcome?: LoadedOutcome }) => {
      if (done) return;
      done = true;
      callerSignal.removeEventListener("abort", onAbort);
      resolvePromise(res);
    };
    const onAbort = (): void => finish({ aborted: true });
    callerSignal.addEventListener("abort", onAbort, { once: true });
    void task.promise.then(
      (outcome) => finish({ aborted: false, outcome }),
      (err) =>
        finish({
          aborted: false,
          outcome: { status: "unavailable", reason: attachmentErrorMessage(err) },
        }),
    );
  });
}

export function revokeEntry(state: ResolverState, entry: CachedBlobEntry): void {
  if (entry.revoked) return;
  entry.revoked = true;
  state.liveEntries.delete(entry);
  state.revokeObjectUrl(entry.url);
}

function acquireEntry(state: ResolverState, entry: CachedBlobEntry): AttachmentResolveResult {
  entry.refCount += 1;
  let released = false;
  return {
    status: "ready",
    url: entry.url,
    release: () => {
      if (released) return;
      released = true;
      entry.refCount = Math.max(0, entry.refCount - 1);
      if (entry.refCount === 0) {
        if (state.activeCache.get(entry.attachmentId) === entry) {
          state.activeCache.delete(entry.attachmentId);
        }
        revokeEntry(state, entry);
      }
    },
  };
}

function commitOutcome(
  state: ResolverState,
  attachmentId: AttachmentId,
  outcome: LoadedOutcome,
): AttachmentResolveResult | "retry" {
  if (outcome.status === "uploading") return { status: "uploading" };
  if (outcome.status === "unavailable") return { status: "unavailable", reason: outcome.reason };
  if (outcome.status === "cached") {
    return outcome.entry.revoked ? "retry" : acquireEntry(state, outcome.entry);
  }
  const existing = state.activeCache.get(attachmentId);
  if (existing && !existing.revoked) return acquireEntry(state, existing);
  try {
    const entry: CachedBlobEntry = {
      attachmentId,
      url: state.createObjectUrl(outcome.blob),
      refCount: 0,
      revoked: false,
    };
    state.activeCache.set(attachmentId, entry);
    state.liveEntries.add(entry);
    return acquireEntry(state, entry);
  } catch (err) {
    // intentional-fallback: best-effort operation failed; return structured fallback result
    return { status: "unavailable", reason: attachmentErrorMessage(err) };
  }
}

function getOrStartTask(state: ResolverState, attachmentId: AttachmentId): InFlightTask {
  const existing = state.inFlight.get(attachmentId);
  if (existing) return existing;
  const controller = new AbortController();
  let settled = false;
  const promise = loadAttachmentOutcome(attachmentId, state.fetchDeps, controller.signal).finally(
    () => {
      settled = true;
      if (state.inFlight.get(attachmentId)?.controller === controller) {
        state.inFlight.delete(attachmentId);
      }
    },
  );
  const task: InFlightTask = { promise, controller, waiters: 0, isSettled: () => settled };
  state.inFlight.set(attachmentId, task);
  return task;
}

export async function resolveWithRetries(
  state: ResolverState,
  attachmentId: AttachmentId,
  callerSignal: AbortSignal | undefined,
): Promise<AttachmentResolveResult> {
  for (let attempt = 0; attempt <= MAX_INVALIDATION_RETRIES; attempt += 1) {
    if (state.disposed) return { status: "unavailable", reason: "AttachmentResolver disposed" };
    if (callerSignal?.aborted) return { status: "unavailable", reason: "Aborted" };
    const startEpoch = state.globalEpoch + (state.idEpochs.get(attachmentId) ?? 0);
    const task = getOrStartTask(state, attachmentId);
    task.waiters += 1;
    let waitResult: { readonly aborted: boolean; readonly outcome?: LoadedOutcome };
    try {
      waitResult = await awaitTaskWithOptionalSignal(task, callerSignal);
    } finally {
      task.waiters -= 1;
      if (task.waiters <= 0 && state.inFlight.get(attachmentId) === task && !task.isSettled()) {
        state.inFlight.delete(attachmentId);
        task.controller.abort();
      }
    }
    if (state.disposed) return { status: "unavailable", reason: "AttachmentResolver disposed" };
    if (waitResult.aborted || callerSignal?.aborted) {
      return { status: "unavailable", reason: "Aborted" };
    }
    if (state.globalEpoch + (state.idEpochs.get(attachmentId) ?? 0) !== startEpoch) continue;
    if (!waitResult.outcome) {
      return { status: "unavailable", reason: "Attachment resolution failed" };
    }
    const committed = commitOutcome(state, attachmentId, waitResult.outcome);
    if (committed !== "retry") return committed;
  }
  return { status: "unavailable", reason: "Attachment invalidated during resolution" };
}
