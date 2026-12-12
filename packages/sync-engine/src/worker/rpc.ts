import type { DocumentId, SpaceId } from "@inkade/core/worker-safe";
import type {
  SyncSearchDocInput,
  SyncSearchHit,
  SyncSearchIndex,
  SyncSearchQueryOptions,
} from "../types/index.ts";
import {
  createAbortError,
  createInProcessSearchIndex,
  type MiniSearchSyncIndexOptions,
} from "./minisearch-index.ts";

export interface SearchWorkerMessageEvent {
  readonly data: unknown;
}

export interface SearchWorkerPortLike {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: SearchWorkerMessageEvent) => void): void;
  removeEventListener(type: "message", listener: (event: SearchWorkerMessageEvent) => void): void;
  start?(): void;
  terminate?(): void;
}

export type SearchWorkerRequest =
  | {
      readonly requestId: string;
      readonly type: "upsert";
      readonly docs: readonly SyncSearchDocInput[];
    }
  | {
      readonly requestId: string;
      readonly type: "remove";
      readonly docIds: readonly DocumentId[];
    }
  | {
      readonly requestId: string;
      readonly type: "replaceAll";
      readonly docs: readonly SyncSearchDocInput[];
    }
  | {
      readonly requestId: string;
      readonly type: "search";
      readonly query: string;
      readonly limit?: number | undefined;
      readonly spaceIds?: readonly SpaceId[] | undefined;
    }
  | {
      readonly requestId: string;
      readonly type: "cancel";
    }
  | {
      readonly requestId: string;
      readonly type: "exportChunks";
      readonly maxChunkBytes?: number | undefined;
    }
  | {
      readonly requestId: string;
      readonly type: "importChunks";
      readonly chunks: readonly string[];
    }
  | {
      readonly requestId: string;
      readonly type: "clear";
    }
  | {
      readonly requestId: string;
      readonly type: "getStats";
    };

export type SearchWorkerResponse =
  | {
      readonly requestId: string;
      readonly ok: true;
      readonly result: unknown;
    }
  | {
      readonly requestId: string;
      readonly ok: false;
      readonly errorName: string;
      readonly errorMessage: string;
    };

interface PendingClientRequest {
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: unknown) => void;
  readonly cleanupAbort: (() => void) | null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSearchWorkerRequest(value: unknown): value is SearchWorkerRequest {
  if (!isPlainObject(value)) return false;
  return typeof value["requestId"] === "string" && typeof value["type"] === "string";
}

function isSearchWorkerResponse(value: unknown): value is SearchWorkerResponse {
  if (!isPlainObject(value)) return false;
  return typeof value["requestId"] === "string" && typeof value["ok"] === "boolean";
}

function createRequestId(counter: number): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `req_${Date.now().toString(36)}_${counter}`;
}

/**
 * Attaches a `SyncSearchIndex` (default: `MiniSearchSyncIndex`) to a Web Worker `self`
 * or `MessagePort`, serializing index operations while processing `{ type: "cancel", requestId }`
 * out-of-band so stale search requests abort immediately.
 */
export function attachSearchWorkerHost(
  port: SearchWorkerPortLike,
  options?: {
    readonly index?: SyncSearchIndex | undefined;
    readonly indexOptions?: MiniSearchSyncIndexOptions | undefined;
  },
): () => void {
  const index: SyncSearchIndex =
    options?.index ?? createInProcessSearchIndex(options?.indexOptions);
  const inFlightControllers = new Map<string, AbortController>();
  const cancelledRequestIds = new Set<string>();
  let queueTail: Promise<void> = Promise.resolve();
  let disposed = false;

  const executeRequest = async (req: SearchWorkerRequest): Promise<unknown> => {
    switch (req.type) {
      case "upsert":
        await index.upsertDocuments(req.docs);
        return undefined;
      case "remove":
        await index.removeDocuments(req.docIds);
        return undefined;
      case "replaceAll":
        await index.replaceAll(req.docs);
        return undefined;
      case "search": {
        if (cancelledRequestIds.has(req.requestId)) {
          cancelledRequestIds.delete(req.requestId);
          throw createAbortError();
        }
        const controller = new AbortController();
        inFlightControllers.set(req.requestId, controller);
        try {
          const searchOptions: SyncSearchQueryOptions = {
            signal: controller.signal,
            ...(req.limit !== undefined ? { limit: req.limit } : {}),
            ...(req.spaceIds !== undefined ? { spaceIds: req.spaceIds } : {}),
          };
          return await index.search(req.query, searchOptions);
        } finally {
          inFlightControllers.delete(req.requestId);
          cancelledRequestIds.delete(req.requestId);
        }
      }
      case "exportChunks":
        return await index.exportChunks(req.maxChunkBytes);
      case "importChunks":
        await index.importChunks(req.chunks);
        return undefined;
      case "clear":
        await index.clear();
        return undefined;
      case "getStats":
        return await index.getStats();
      case "cancel":
        return undefined;
    }
  };

  const onMessage = (event: SearchWorkerMessageEvent): void => {
    if (disposed || !isSearchWorkerRequest(event.data)) {
      return;
    }
    const req = event.data;

    if (req.type === "cancel") {
      cancelledRequestIds.add(req.requestId);
      const controller = inFlightControllers.get(req.requestId);
      if (controller) {
        controller.abort();
      }
      return;
    }

    queueTail = queueTail
      .then(async () => {
        if (disposed) return;
        try {
          const result = await executeRequest(req);
          const response: SearchWorkerResponse = {
            requestId: req.requestId,
            ok: true,
            result,
          };
          port.postMessage(response);
        } catch (err) {
          const errorName = err instanceof Error ? err.name : "Error";
          const errorMessage = err instanceof Error ? err.message : String(err);
          const response: SearchWorkerResponse = {
            requestId: req.requestId,
            ok: false,
            errorName,
            errorMessage,
          };
          port.postMessage(response);
        }
      })
      .catch(() => {
        /* Worker response postMessage failures after port shutdown are non-fatal */
      });
  };

  port.addEventListener("message", onMessage);
  port.start?.();

  return () => {
    disposed = true;
    port.removeEventListener("message", onMessage);
    for (const controller of inFlightControllers.values()) {
      controller.abort();
    }
    inFlightControllers.clear();
    cancelledRequestIds.clear();
  };
}

/**
 * RPC client implementing `SyncSearchIndex` over a Web Worker or `MessagePort`,
 * forwarding `AbortSignal` cancellations as `{ type: "cancel", requestId }` and
 * rejecting immediately upon abort.
 */
export class SearchWorkerClient implements SyncSearchIndex {
  private readonly pending = new Map<string, PendingClientRequest>();
  private requestCounter = 0;
  private disposed = false;
  private readonly onMessageListener: (event: SearchWorkerMessageEvent) => void;

  constructor(private readonly port: SearchWorkerPortLike) {
    this.onMessageListener = (event) => {
      if (!isSearchWorkerResponse(event.data)) return;
      const msg = event.data;
      const entry = this.pending.get(msg.requestId);
      if (!entry) return;
      this.pending.delete(msg.requestId);
      entry.cleanupAbort?.();

      if (msg.ok) {
        entry.resolve(msg.result);
        return;
      }

      if (msg.errorName === "AbortError") {
        entry.reject(createAbortError(msg.errorMessage));
        return;
      }
      const err = new Error(msg.errorMessage);
      err.name = msg.errorName;
      entry.reject(err);
    };

    this.port.addEventListener("message", this.onMessageListener);
    this.port.start?.();
  }

  private invoke<T>(
    buildRequest: (requestId: string) => SearchWorkerRequest,
    signal?: AbortSignal,
  ): Promise<T> {
    if (this.disposed) {
      return Promise.reject(new Error("SearchWorkerClient has been disposed"));
    }
    if (signal?.aborted) {
      return Promise.reject(createAbortError());
    }

    this.requestCounter += 1;
    const requestId = createRequestId(this.requestCounter);
    const request = buildRequest(requestId);

    return new Promise<T>((resolve, reject) => {
      let cleanupAbort: (() => void) | null = null;
      if (signal) {
        const onAbort = (): void => {
          const entry = this.pending.get(requestId);
          if (!entry) return;
          this.pending.delete(requestId);
          cleanupAbort?.();
          this.port.postMessage({ type: "cancel", requestId });
          reject(createAbortError());
        };
        signal.addEventListener("abort", onAbort, { once: true });
        cleanupAbort = () => signal.removeEventListener("abort", onAbort);
      }

      this.pending.set(requestId, {
        resolve: (value) => resolve(value as T),
        reject,
        cleanupAbort,
      });

      this.port.postMessage(request);
    });
  }

  upsertDocuments(docs: readonly SyncSearchDocInput[]): Promise<void> {
    return this.invoke<void>((requestId) => ({ requestId, type: "upsert", docs }));
  }

  removeDocuments(docIds: readonly DocumentId[]): Promise<void> {
    return this.invoke<void>((requestId) => ({ requestId, type: "remove", docIds }));
  }

  replaceAll(docs: readonly SyncSearchDocInput[]): Promise<void> {
    return this.invoke<void>((requestId) => ({ requestId, type: "replaceAll", docs }));
  }

  search(query: string, options?: SyncSearchQueryOptions): Promise<SyncSearchHit[]> {
    return this.invoke<SyncSearchHit[]>(
      (requestId) => ({
        requestId,
        type: "search",
        query,
        ...(options?.limit !== undefined ? { limit: options.limit } : {}),
        ...(options?.spaceIds !== undefined ? { spaceIds: options.spaceIds } : {}),
      }),
      options?.signal,
    );
  }

  exportChunks(maxChunkBytes?: number): Promise<readonly string[]> {
    return this.invoke<readonly string[]>((requestId) => ({
      requestId,
      type: "exportChunks",
      ...(maxChunkBytes !== undefined ? { maxChunkBytes } : {}),
    }));
  }

  importChunks(chunks: readonly string[]): Promise<void> {
    return this.invoke<void>((requestId) => ({ requestId, type: "importChunks", chunks }));
  }

  clear(): Promise<void> {
    return this.invoke<void>((requestId) => ({ requestId, type: "clear" }));
  }

  getStats(): Promise<{ readonly docCount: number; readonly estimatedBytes: number }> {
    return this.invoke<{ readonly docCount: number; readonly estimatedBytes: number }>(
      (requestId) => ({ requestId, type: "getStats" }),
    );
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.port.removeEventListener("message", this.onMessageListener);
    for (const entry of this.pending.values()) {
      entry.cleanupAbort?.();
      entry.reject(new Error("SearchWorkerClient disposed"));
    }
    this.pending.clear();
    this.port.terminate?.();
  }
}
