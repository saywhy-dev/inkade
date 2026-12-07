import {
  asAttachmentId,
  isPrefixedId,
  type AttachmentId,
  type DocumentId,
} from "@inkade/core";
import type { FetchLike } from "@inkade/sdk";
import type {
  AttachmentResolver,
  AttachmentResolveResult,
  LocalOutboxStore,
  SyncEngine,
} from "@inkade/sync-engine";
import type React from "react";
import { useEffect, useState } from "react";
import {
  getEffectiveServerBaseUrl,
  getSidecarSecret,
  getStoredBearerToken,
  SIDECAR_SECRET_HEADER,
} from "./api.ts";

export type AttachmentReadyListener = (attachmentId: AttachmentId) => void;

export interface CreateInkadeAttachmentResolverOptions {
  readonly outboxStore?: LocalOutboxStore | null | undefined;
  readonly getBaseUrl?: (() => string) | undefined;
  readonly getBearerToken?: (() => string | undefined) | undefined;
  readonly getSidecarSecret?: (() => string | null) | undefined;
  readonly fetchImpl?: FetchLike | undefined;
  readonly createObjectUrl?: ((blob: Blob) => string) | undefined;
  readonly revokeObjectUrl?: ((url: string) => void) | undefined;
  readonly subscribeAttachmentReady?: ((listener: AttachmentReadyListener) => () => void) | undefined;
}

export interface InkadeAttachmentResolver extends AttachmentResolver {
  subscribeReady(listener: AttachmentReadyListener): () => void;
}

export interface StageOfflineImageAttachmentInput {
  readonly documentId: DocumentId | null;
  readonly file: { readonly name: string; readonly type: string; arrayBuffer(): Promise<ArrayBuffer> };
}

export interface StageOfflineImageAttachmentResult {
  readonly attachmentId: AttachmentId;
  readonly url: string;
  readonly filename: string;
  readonly sha256: string;
}

export type ResolvedAttachmentState =
  | { readonly status: "idle"; readonly url: null }
  | { readonly status: "loading"; readonly url: null }
  | { readonly status: "ready"; readonly url: string }
  | { readonly status: "uploading"; readonly url: null }
  | { readonly status: "unavailable"; readonly url: null; readonly reason: string };

interface CachedBlobEntry {
  readonly attachmentId: AttachmentId;
  readonly url: string;
  refCount: number;
  revoked: boolean;
}

type LoadedOutcome =
  | { readonly status: "ready"; readonly blob: Blob }
  | { readonly status: "cached"; readonly entry: CachedBlobEntry }
  | { readonly status: "uploading" }
  | { readonly status: "unavailable"; readonly reason: string };

interface InFlightTask {
  readonly promise: Promise<LoadedOutcome>;
  readonly controller: AbortController;
  readonly isSettled: () => boolean;
  waiters: number;
}

interface AttachmentFetchDeps {
  readonly outboxStore: LocalOutboxStore | null;
  readonly activeCache: Map<AttachmentId, CachedBlobEntry>;
  readonly getBaseUrl: () => string;
  readonly getBearerToken: () => string | undefined;
  readonly getSidecarSecret: () => string | null;
  readonly fetchFn: FetchLike;
}

interface ResolverState {
  readonly activeCache: Map<AttachmentId, CachedBlobEntry>;
  readonly liveEntries: Set<CachedBlobEntry>;
  readonly inFlight: Map<AttachmentId, InFlightTask>;
  readonly idEpochs: Map<AttachmentId, number>;
  readonly fetchDeps: AttachmentFetchDeps;
  readonly createObjectUrl: (blob: Blob) => string;
  readonly revokeObjectUrl: (url: string) => void;
  globalEpoch: number;
  disposed: boolean;
}

const MAX_INVALIDATION_RETRIES = 3;
const attachmentMetaReadyListeners = new Set<AttachmentReadyListener>();

/** Subscribes to `attachment_meta` readiness events for hot-reloading `"uploading"` attachments. */
export function subscribeAttachmentMetaReady(listener: AttachmentReadyListener): () => void {
  attachmentMetaReadyListeners.add(listener);
  return () => {
    attachmentMetaReadyListeners.delete(listener);
  };
}

/** Broadcasts that `attachmentId` metadata/bytes are ready on the server (e.g. Sync Pull `attachment_meta put`). */
export function notifyAttachmentMetaReady(attachmentId: AttachmentId): void {
  for (const listener of [...attachmentMetaReadyListeners]) listener(attachmentId);
}

function invokeUrlMethod(method: "createObjectURL", arg: Blob): string;
function invokeUrlMethod(method: "revokeObjectURL", arg: string): void;
function invokeUrlMethod(method: "createObjectURL" | "revokeObjectURL", arg: Blob | string): string | void {
  const urlApi = typeof URL !== "undefined" ? URL : undefined;
  const fn = urlApi ? (Reflect.get(urlApi, method) as ((v: Blob | string) => string | void) | undefined) : undefined;
  if (!urlApi || typeof fn !== "function") {
    if (method === "createObjectURL") throw new Error("URL.createObjectURL is unavailable");
    return;
  }
  return Reflect.apply(fn, urlApi, [arg]);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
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
        return { status: "ready", blob: new Blob([copy], { type: pending.mimeType || "application/octet-stream" }) };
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
    return { status: "unavailable", reason: errorMessage(err) };
  }
  if (response.status === 404 && response.headers.get("x-inkade-attachment-status")?.toLowerCase() === "uploading") {
    return { status: "uploading" };
  }
  if (!response.ok) return { status: "unavailable", reason: `HTTP ${response.status}` };
  try {
    return { status: "ready", blob: await response.blob() };
  } catch (err) {
    return { status: "unavailable", reason: errorMessage(err) };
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
      (err) => finish({ aborted: false, outcome: { status: "unavailable", reason: errorMessage(err) } }),
    );
  });
}

function revokeEntry(state: ResolverState, entry: CachedBlobEntry): void {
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
        if (state.activeCache.get(entry.attachmentId) === entry) state.activeCache.delete(entry.attachmentId);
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
  if (outcome.status === "cached") return outcome.entry.revoked ? "retry" : acquireEntry(state, outcome.entry);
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
    return { status: "unavailable", reason: errorMessage(err) };
  }
}

function getOrStartTask(state: ResolverState, attachmentId: AttachmentId): InFlightTask {
  const existing = state.inFlight.get(attachmentId);
  if (existing) return existing;
  const controller = new AbortController();
  let settled = false;
  const promise = loadAttachmentOutcome(attachmentId, state.fetchDeps, controller.signal).finally(() => {
    settled = true;
    if (state.inFlight.get(attachmentId)?.controller === controller) state.inFlight.delete(attachmentId);
  });
  const task: InFlightTask = { promise, controller, waiters: 0, isSettled: () => settled };
  state.inFlight.set(attachmentId, task);
  return task;
}

async function resolveWithRetries(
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
    if (waitResult.aborted || callerSignal?.aborted) return { status: "unavailable", reason: "Aborted" };
    if (state.globalEpoch + (state.idEpochs.get(attachmentId) ?? 0) !== startEpoch) continue;
    if (!waitResult.outcome) return { status: "unavailable", reason: "Attachment resolution failed" };
    const committed = commitOutcome(state, attachmentId, waitResult.outcome);
    if (committed !== "retry") return committed;
  }
  return { status: "unavailable", reason: "Attachment invalidated during resolution" };
}

/** Creates a unified ref-counted `AttachmentResolver` for Web and Desktop (Tauri v2). */
export function createInkadeAttachmentResolver(
  options: CreateInkadeAttachmentResolverOptions = {},
): InkadeAttachmentResolver {
  const subscribeReadyFn = options.subscribeAttachmentReady ?? subscribeAttachmentMetaReady;
  const activeCache = new Map<AttachmentId, CachedBlobEntry>();
  const state: ResolverState = {
    activeCache,
    liveEntries: new Set<CachedBlobEntry>(),
    inFlight: new Map<AttachmentId, InFlightTask>(),
    idEpochs: new Map<AttachmentId, number>(),
    createObjectUrl: options.createObjectUrl ?? ((blob) => invokeUrlMethod("createObjectURL", blob)),
    revokeObjectUrl: options.revokeObjectUrl ?? ((url) => invokeUrlMethod("revokeObjectURL", url)),
    fetchDeps: {
      outboxStore: options.outboxStore ?? null,
      activeCache,
      getBaseUrl: options.getBaseUrl ?? getEffectiveServerBaseUrl,
      getBearerToken: options.getBearerToken ?? getStoredBearerToken,
      getSidecarSecret: options.getSidecarSecret ?? getSidecarSecret,
      fetchFn: options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init)),
    },
    globalEpoch: 0,
    disposed: false,
  };

  const invalidate = (attachmentId?: AttachmentId): void => {
    if (attachmentId === undefined) {
      state.globalEpoch += 1;
      for (const task of state.inFlight.values()) task.controller.abort();
      state.inFlight.clear();
      for (const entry of state.activeCache.values()) if (entry.refCount <= 0) revokeEntry(state, entry);
      state.activeCache.clear();
      return;
    }
    state.idEpochs.set(attachmentId, (state.idEpochs.get(attachmentId) ?? 0) + 1);
    const task = state.inFlight.get(attachmentId);
    if (task) { state.inFlight.delete(attachmentId); task.controller.abort(); }
    const entry = state.activeCache.get(attachmentId);
    if (entry) { state.activeCache.delete(attachmentId); if (entry.refCount <= 0) revokeEntry(state, entry); }
  };

  const unsubReady = subscribeReadyFn((id) => { if (!state.disposed) invalidate(id); });

  return {
    resolve: (id, resolveOptions) => resolveWithRetries(state, id, resolveOptions?.signal),
    invalidate,
    dispose(): void {
      if (state.disposed) return;
      state.disposed = true;
      unsubReady();
      state.globalEpoch += 1;
      for (const task of state.inFlight.values()) task.controller.abort();
      state.inFlight.clear();
      state.activeCache.clear();
      for (const entry of [...state.liveEntries]) revokeEntry(state, entry);
      state.liveEntries.clear();
    },
    subscribeReady: (listener) => subscribeReadyFn(listener),
  };
}

/** Stages an offline-pasted image/file in `SyncEngine` and returns its canonical attachment URL. */
export async function stageOfflineImageAttachment(
  engine: SyncEngine,
  input: StageOfflineImageAttachmentInput,
): Promise<StageOfflineImageAttachmentResult> {
  const filename = input.file.name.trim() || "image.png";
  const mimeType = input.file.type.trim() || "application/octet-stream";
  const bytes = new Uint8Array(await input.file.arrayBuffer());
  const staged = await engine.stageOfflineAttachment({
    documentId: input.documentId,
    filename,
    mimeType,
    bytes,
  });
  return { attachmentId: staged.attachmentId, url: staged.downloadUrl, filename, sha256: staged.sha256 };
}

/**
 * React hook resolving an attachment ID through `AttachmentResolver`, hot-reloading on
 * `attachment_meta` ready notifications, and releasing ref-counts cleanly on unmount.
 */
export function useResolvedAttachmentUrl(
  resolver: AttachmentResolver | null | undefined,
  attachmentId: AttachmentId | null | undefined,
): ResolvedAttachmentState {
  const [reloadNonce, setReloadNonce] = useState(0);
  const [state, setState] = useState<ResolvedAttachmentState>(() =>
    resolver && attachmentId ? { status: "loading", url: null } : { status: "idle", url: null },
  );

  useEffect(() => {
    if (!resolver || !attachmentId) return;
    const maybeSub = (resolver as Partial<InkadeAttachmentResolver>).subscribeReady;
    const sub = typeof maybeSub === "function" ? maybeSub : subscribeAttachmentMetaReady;
    return sub((readyId) => { if (readyId === attachmentId) setReloadNonce((n) => n + 1); });
  }, [attachmentId, resolver]);

  useEffect(() => {
    if (!resolver || !attachmentId) { setState({ status: "idle", url: null }); return; }
    let cancelled = false;
    let activeRelease: (() => void) | null = null;
    const controller = new AbortController();
    setState({ status: "loading", url: null });
    void resolver
      .resolve(attachmentId, { signal: controller.signal })
      .then((result) => {
        if (cancelled) { if (result.status === "ready") result.release(); return; }
        if (result.status === "ready") {
          activeRelease = result.release;
          setState({ status: "ready", url: result.url });
        } else if (result.status === "uploading") {
          setState({ status: "uploading", url: null });
        } else {
          setState({ status: "unavailable", url: null, reason: result.reason });
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setState({ status: "unavailable", url: null, reason: errorMessage(err) });
      });
    return () => {
      cancelled = true;
      controller.abort();
      if (activeRelease) { const rel = activeRelease; activeRelease = null; rel(); }
    };
  }, [attachmentId, reloadNonce, resolver]);

  return state;
}

const ATTACHMENT_DOWNLOAD_RE = /\/api\/v1\/attachments\/(att_[A-Za-z0-9_-]+)\/download(?:[?#]|$)/;

/** Extracts canonical `att_<id>` from an Inkade attachment download URL, or returns `null`. */
export function extractAttachmentIdFromDownloadUrl(rawUrl: string | null | undefined): AttachmentId | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith("blob:") || trimmed.startsWith("data:")) return null;
  const match = ATTACHMENT_DOWNLOAD_RE.exec(trimmed);
  const candidate = match?.[1];
  if (!candidate || !isPrefixedId("att", candidate)) return null;
  return asAttachmentId(candidate);
}

/**
 * Observes `<img>` elements within `containerRef` referencing `/api/v1/attachments/<id>/download`
 * and resolves them through `AttachmentResolver` (0ms local outbox blobs, `"uploading"` half-state
 * hot-reload on `notifyAttachmentMetaReady`, and automatic ref-count release on detach/unmount).
 */
export function useResolveDomAttachmentImages(
  containerRef: React.RefObject<HTMLElement | null>,
  resolver: AttachmentResolver | null | undefined,
  contentSignal?: unknown,
): void {
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !resolver) return;

    let disposed = false;
    const handles = new Map<
      HTMLImageElement,
      { readonly attachmentId: AttachmentId; release?: (() => void) | undefined; status: string }
    >();

    const releaseElement = (img: HTMLImageElement): void => {
      const entry = handles.get(img);
      if (!entry) return;
      handles.delete(img);
      entry.release?.();
    };

    const resolveImg = (img: HTMLImageElement, forceRetry = false): void => {
      const canonicalUrl = img.dataset.inkadeAttachmentSrc ?? img.getAttribute("src");
      const attachmentId = extractAttachmentIdFromDownloadUrl(canonicalUrl);
      if (!attachmentId) return;
      if (canonicalUrl && img.dataset.inkadeAttachmentSrc !== canonicalUrl) {
        img.dataset.inkadeAttachmentSrc = canonicalUrl;
      }
      img.dataset.inkadeAttachmentId = attachmentId;

      const existing = handles.get(img);
      if (!forceRetry && existing && existing.attachmentId === attachmentId && existing.status === "ready") {
        return;
      }
      if (existing && (existing.attachmentId !== attachmentId || forceRetry)) {
        releaseElement(img);
      }

      const controller = new AbortController();
      const pendingEntry: {
        readonly attachmentId: AttachmentId;
        release?: (() => void) | undefined;
        status: string;
      } = {
        attachmentId,
        status: "loading",
        release: () => controller.abort(),
      };
      handles.set(img, pendingEntry);
      img.dataset.inkadeAttachmentStatus = "loading";

      void resolver
        .resolve(attachmentId, { signal: controller.signal })
        .then((res) => {
          if (disposed || handles.get(img) !== pendingEntry) {
            if (res.status === "ready") res.release();
            return;
          }
          if (res.status === "ready") {
            pendingEntry.status = "ready";
            pendingEntry.release = () => {
              controller.abort();
              res.release();
            };
            img.dataset.inkadeAttachmentStatus = "ready";
            if (img.getAttribute("src") !== res.url) {
              img.src = res.url;
            }
          } else if (res.status === "uploading") {
            pendingEntry.status = "uploading";
            pendingEntry.release = undefined;
            img.dataset.inkadeAttachmentStatus = "uploading";
          } else {
            pendingEntry.status = "unavailable";
            pendingEntry.release = undefined;
            img.dataset.inkadeAttachmentStatus = "unavailable";
          }
        })
        .catch(() => {
          if (!disposed && handles.get(img) === pendingEntry) {
            pendingEntry.status = "unavailable";
            pendingEntry.release = undefined;
            img.dataset.inkadeAttachmentStatus = "unavailable";
          }
        });
    };

    const syncContainerImages = (): void => {
      const currentImgs = new Set(container.querySelectorAll("img"));
      for (const img of [...handles.keys()]) {
        if (!currentImgs.has(img)) {
          releaseElement(img);
        }
      }
      for (const img of currentImgs) {
        resolveImg(img);
      }
    };

    syncContainerImages();

    const maybeSub = (resolver as Partial<InkadeAttachmentResolver>).subscribeReady;
    const sub = typeof maybeSub === "function" ? maybeSub : subscribeAttachmentMetaReady;
    const unsubReady = sub((readyId) => {
      if (disposed) return;
      for (const img of container.querySelectorAll("img")) {
        const mappedId =
          img.dataset.inkadeAttachmentId ??
          extractAttachmentIdFromDownloadUrl(img.dataset.inkadeAttachmentSrc ?? img.getAttribute("src"));
        if (mappedId === readyId) {
          resolveImg(img, true);
        }
      }
    });

    const mo =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(() => syncContainerImages())
        : null;
    mo?.observe(container, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["src"],
    });

    return () => {
      disposed = true;
      mo?.disconnect();
      unsubReady();
      for (const img of [...handles.keys()]) {
        releaseElement(img);
      }
    };
  }, [containerRef, contentSignal, resolver]);
}
