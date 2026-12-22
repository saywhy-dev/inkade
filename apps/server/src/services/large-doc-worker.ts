import {
  chunkEntityContent,
  isPlainProseWithoutMarkdownSyntax,
  parseDocumentOnce,
  parseDocumentOnceCached,
  tokenizeForFtsIndex,
  type ChunkEntityInput,
  type ChunkingOptions,
  type ParsedMarkdownDocument,
} from "@inkade/core";
import { computeLocalTextEmbedding } from "../lib/rag.ts";
import type { ServerLogger } from "../logger.ts";
import { MAX_PDF_BYTES } from "./blob/blob-limits.ts";
import {
  assertWorkerTaskResultWithinBudget,
  WORKER_TASK_SPECS,
  type PdfExtractionTaskResult,
} from "./worker/task-specs.ts";
import type {
  LargeDocChunkAndEmbedResult,
  LargeDocChunkAndEmbedWireResult,
  LargeDocWorkerRequest,
  LargeDocWorkerResponse,
} from "./large-doc-worker-entry.ts";

function unpackLocalVectors(
  result: LargeDocChunkAndEmbedWireResult,
): readonly (readonly number[])[] | null {
  const buf = result.localVectorsBuffer;
  const dim = result.localVectorDimensions;
  if (buf && dim !== undefined && dim > 0) {
    const count = Math.floor(buf.length / dim);
    const out: number[][] = [];
    for (let i = 0; i < count; i += 1) {
      out.push(Array.from(buf.subarray(i * dim, (i + 1) * dim)));
    }
    return out;
  }
  return result.localVectors;
}

class WorkerUnavailableError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = "WorkerUnavailableError";
  }
}

function yieldMacrotask(): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/** Documents at or above this UTF-16 length run Markdown parsing/chunking off the main event loop. */
export const LARGE_DOC_WORKER_THRESHOLD_CHARS = 128 * 1024;
const DEFAULT_TASK_TIMEOUT_MS = 30_000;
const DEFAULT_IDLE_TERMINATE_MS = 15_000;
const DEFAULT_MAX_QUEUE_LENGTH = 64;

type LargeDocWorkerSuccessResponse = Extract<LargeDocWorkerResponse, { readonly ok: true }>;

type LargeDocTaskRequest = Exclude<LargeDocWorkerRequest, { readonly kind: "shutdown" }>;

interface QueuedTask {
  readonly req: LargeDocTaskRequest;
  readonly resolve: (value: LargeDocWorkerSuccessResponse) => void;
  readonly reject: (reason: unknown) => void;
  /** Transferables handed to `postMessage` exactly once when this task is dispatched. */
  readonly transfer?: readonly Transferable[] | undefined;
}

export interface LargeDocWorkerServiceOptions {
  readonly logger?: ServerLogger | undefined;
  readonly thresholdChars?: number | undefined;
  readonly taskTimeoutMs?: number | undefined;
  /** Budget for one `blob_extract_pdf` task; defaults to the task spec (15s). */
  readonly pdfTaskTimeoutMs?: number | undefined;
  readonly idleTerminateMs?: number | undefined;
  readonly maxQueueLength?: number | undefined;
  /** Test seam: lets a suite force worker boot failures or inject a deterministic stand-in. */
  readonly workerFactory?: ((url: URL) => LargeDocWorkerHandle) | undefined;
}

function estimateChunkInputSize(input: ChunkEntityInput): number {
  let total = input.contentMarkdown.length + (input.contentText?.length ?? 0);
  if (input.outlineNodes) {
    for (const node of input.outlineNodes) {
      total += node.contentMarkdown.length + (node.noteMarkdown?.length ?? 0);
    }
  }
  if (input.pdfPages) {
    for (const page of input.pdfPages) {
      total += page.text.length;
    }
  }
  return total;
}

function resolveLargeDocWorkerUrl(): URL {
  // In `bun build --compile`, `index.ts` and `services/large-doc-worker-entry.ts` are bundled
  // under `/$bunfs/root/` with `.js` extensions and `import.meta.url` points at `index.js`.
  if (import.meta.url.includes("/$bunfs/")) {
    return new URL("./services/large-doc-worker-entry.js", import.meta.url);
  }
  return new URL("./large-doc-worker-entry.ts", import.meta.url);
}

/**
 * Structural worker handle the lanes drive. Declared explicitly (instead of `Worker`) so tests can
 * inject a deterministic stand-in through `workerFactory` without a single type cast.
 */
export interface LargeDocWorkerHandle {
  onmessage: ((event: MessageEvent<LargeDocWorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: "close", listener: () => void): void;
  removeEventListener(type: "close", listener: () => void): void;
  terminate(): void;
  unref?: (() => void) | undefined;
}

class BoundedWorkerLane {
  private worker: LargeDocWorkerHandle | null = null;
  private closeListener: (() => void) | null = null;
  private workerUnavailable = false;
  private activeTask: {
    readonly task: QueuedTask;
    readonly timer: ReturnType<typeof setTimeout>;
  } | null = null;
  private readonly queue: QueuedTask[] = [];
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(
    private readonly name: string,
    private readonly logger: ServerLogger | undefined,
    private readonly taskTimeoutMs: number,
    private readonly idleTerminateMs: number,
    private readonly maxQueueLength: number,
    private readonly workerFactory: (url: URL) => LargeDocWorkerHandle,
  ) {}

  get hasActiveWorker(): boolean {
    return this.worker !== null;
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private scheduleIdleTerminate(): void {
    this.clearIdleTimer();
    if (this.disposed || this.idleTerminateMs <= 0 || this.worker === null) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      this.terminateWorker();
    }, this.idleTerminateMs);
    (this.idleTimer as { readonly unref?: () => void }).unref?.();
  }

  private terminateWorker(force = false): void {
    this.clearIdleTimer();
    const current = this.worker;
    const closeListener = this.closeListener;
    this.worker = null;
    this.closeListener = null;
    if (current) {
      current.onmessage = null;
      current.onerror = null;
      current.onmessageerror = null;
      if (closeListener) {
        current.removeEventListener("close", closeListener);
      }
      if (force) {
        current.terminate();
        return;
      }
      // Graceful self-close avoids cross-thread `Worker.terminate()` races during JSC module boot
      // or GC pressure while `unref()` guarantees the detached worker never holds process exit.
      current.unref?.();
      try {
        current.postMessage({ kind: "shutdown" } satisfies LargeDocWorkerRequest);
      } catch {
        current.terminate();
      }
    }
  }

  private ensureWorker(): LargeDocWorkerHandle {
    if (this.worker !== null) return this.worker;
    const worker: LargeDocWorkerHandle = this.workerFactory(resolveLargeDocWorkerUrl());
    worker.onmessage = (event: MessageEvent<LargeDocWorkerResponse>) => {
      if (this.worker !== worker) return;
      this.handleWorkerMessage(event.data);
    };
    worker.onerror = (event: ErrorEvent) => {
      if (this.worker !== worker) return;
      const error = new Error(event.message || `Large document ${this.name} worker crashed`);
      this.logger?.warn({ err: error, lane: this.name }, "Large document worker error; restarting on demand");
      this.failActiveAndResetWorker(error);
    };
    worker.onmessageerror = () => {
      if (this.worker !== worker) return;
      const error = new Error(`Large document ${this.name} worker message deserialization failed`);
      this.logger?.warn({ err: error, lane: this.name }, "Large document worker message error; restarting on demand");
      this.failActiveAndResetWorker(error);
    };
    const onClose = () => {
      if (this.worker !== worker) return;
      const error = new Error(`Large document ${this.name} worker closed unexpectedly`);
      this.logger?.warn({ err: error, lane: this.name }, "Large document worker closed unexpectedly; restarting on demand");
      this.failActiveAndResetWorker(error);
    };
    worker.addEventListener("close", onClose);
    this.closeListener = onClose;
    this.worker = worker;
    return worker;
  }

  private failActiveAndResetWorker(error: Error): void {
    const active = this.activeTask;
    this.activeTask = null;
    if (active) {
      clearTimeout(active.timer);
      active.task.reject(error);
    }
    this.terminateWorker(true);
    this.pumpNext();
  }

  private handleWorkerMessage(response: LargeDocWorkerResponse): void {
    const active = this.activeTask;
    if (!active || active.task.req.id !== response.id) return;
    this.activeTask = null;
    clearTimeout(active.timer);
    if (response.ok) {
      active.task.resolve(response);
    } else {
      active.task.reject(new Error(response.error));
    }
    this.pumpNext();
  }

  private pumpNext(): void {
    if (this.disposed || this.activeTask !== null) return;
    const next = this.queue.shift();
    if (!next) {
      this.scheduleIdleTerminate();
      return;
    }
    this.clearIdleTimer();
    let worker: LargeDocWorkerHandle;
    try {
      worker = this.ensureWorker();
    } catch (err) {
      if (!this.workerUnavailable) {
        this.workerUnavailable = true;
        this.logger?.warn(
          { err, lane: this.name },
          "Large document worker unavailable; rejecting instead of falling back to the main thread",
        );
      }
      next.reject(new WorkerUnavailableError(err));
      this.pumpNext();
      return;
    }
    const timer = setTimeout(() => {
      this.failActiveAndResetWorker(
        new Error(`Large document ${this.name} worker timed out after ${this.taskTimeoutMs}ms`),
      );
    }, this.taskTimeoutMs);
    (timer as { readonly unref?: () => void }).unref?.();
    this.activeTask = { task: next, timer };
    try {
      if (next.transfer) {
        worker.postMessage(next.req, [...next.transfer]);
      } else {
        worker.postMessage(next.req);
      }
    } catch (err) {
      this.failActiveAndResetWorker(err instanceof Error ? err : new Error(String(err)));
    }
  }

  enqueue(
    req: LargeDocTaskRequest,
    transfer?: readonly Transferable[],
  ): Promise<LargeDocWorkerSuccessResponse> {
    if (this.disposed) {
      return Promise.reject(new Error("LargeDocWorkerService is disposed"));
    }
    if (this.workerUnavailable) {
      return Promise.reject(new WorkerUnavailableError(`Large document ${this.name} worker unavailable`));
    }
    if (this.queue.length >= this.maxQueueLength) {
      return Promise.reject(new Error(`Large document ${this.name} worker queue is full`));
    }
    return new Promise<LargeDocWorkerSuccessResponse>((resolve, reject) => {
      this.queue.push({ req, resolve, reject, ...(transfer ? { transfer: [...transfer] } : {}) });
      this.pumpNext();
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const shutdownErr = new Error("LargeDocWorkerService disposed");
    const active = this.activeTask;
    this.activeTask = null;
    if (active) {
      clearTimeout(active.timer);
      active.task.reject(shutdownErr);
    }
    while (this.queue.length > 0) {
      this.queue.shift()?.reject(shutdownErr);
    }
    this.terminateWorker();
  }
}

/**
 * Three bounded lazy Bun Worker lanes isolating foreground Markdown parsing from background BPE
 * chunking, local embeddings and PDF extraction so indexing bursts never starve HTTP write latency
 * or `/health`. Each lane auto-terminates after idling and terminates immediately on `dispose()`.
 *
 * The `pdfLane` is deliberately never backed by a main-thread fallback: a 50 MiB PDF parsed on the
 * API event loop would freeze health checks and every queued request, so worker unavailability is
 * surfaced as a retryable error instead of silently degrading into synchronous parsing.
 */
export class LargeDocWorkerService {
  private readonly thresholdChars: number;
  private readonly parseLane: BoundedWorkerLane;
  private readonly indexLane: BoundedWorkerLane;
  private readonly pdfLane: BoundedWorkerLane;
  private nextRequestId = 1;
  private disposed = false;

  constructor(options?: LargeDocWorkerServiceOptions) {
    const taskTimeoutMs = options?.taskTimeoutMs ?? DEFAULT_TASK_TIMEOUT_MS;
    const idleTerminateMs = options?.idleTerminateMs ?? DEFAULT_IDLE_TERMINATE_MS;
    const maxQueueLength = options?.maxQueueLength ?? DEFAULT_MAX_QUEUE_LENGTH;
    const workerFactory = options?.workerFactory ?? ((url: URL) => new Worker(url));
    this.thresholdChars = options?.thresholdChars ?? LARGE_DOC_WORKER_THRESHOLD_CHARS;
    this.parseLane = new BoundedWorkerLane(
      "parse",
      options?.logger,
      taskTimeoutMs,
      idleTerminateMs,
      maxQueueLength,
      workerFactory,
    );
    this.indexLane = new BoundedWorkerLane(
      "index",
      options?.logger,
      taskTimeoutMs,
      idleTerminateMs,
      maxQueueLength,
      workerFactory,
    );
    // Concurrency 1 comes from the task spec: one PDF at a time per host, never blocking indexLane.
    this.pdfLane = new BoundedWorkerLane(
      "pdf",
      options?.logger,
      options?.pdfTaskTimeoutMs ?? WORKER_TASK_SPECS.blob_extract_pdf.timeoutMs,
      idleTerminateMs,
      maxQueueLength,
      workerFactory,
    );
  }

  get hasActiveWorker(): boolean {
    return this.parseLane.hasActiveWorker || this.indexLane.hasActiveWorker || this.pdfLane.hasActiveWorker;
  }

  /**
   * Extracts a PDF strictly on the `pdfLane` worker. The bytes are copied once (the caller keeps
   * ownership of its buffer) and that private copy is transferred zero-copy to the worker thread.
   * `WorkerUnavailableError` is rethrown — never resolved by parsing on the API event loop.
   */
  async extractPdf(bytes: Uint8Array): Promise<PdfExtractionTaskResult> {
    if (this.disposed) {
      throw new Error("LargeDocWorkerService is disposed");
    }
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_PDF_BYTES) {
      throw new Error(`PDF payload outside the ${MAX_PDF_BYTES}-byte extraction budget`);
    }
    const id = this.nextRequestId++;
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const response = await this.pdfLane.enqueue({ id, kind: "extract_pdf", bytes: copy }, [
      copy.buffer,
    ]);
    if (response.kind !== "extract_pdf") {
      throw new Error("Unexpected response from large document PDF worker");
    }
    assertWorkerTaskResultWithinBudget("blob_extract_pdf", response.result);
    return response.result;
  }

  async parseDocument(markdown: string): Promise<ParsedMarkdownDocument> {
    if (markdown.length < this.thresholdChars) {
      return parseDocumentOnceCached(markdown);
    }
    if (isPlainProseWithoutMarkdownSyntax(markdown)) {
      if (this.disposed) {
        throw new Error("LargeDocWorkerService is disposed");
      }
      await yieldMacrotask();
      return parseDocumentOnce(markdown);
    }
    const id = this.nextRequestId++;
    try {
      const response = await this.parseLane.enqueue({ id, kind: "parse", markdown });
      if (response.kind !== "parse") {
        throw new Error("Unexpected response from large document parse worker");
      }
      return response.result;
    } catch (err) {
      if (err instanceof WorkerUnavailableError) {
        await yieldMacrotask();
        return parseDocumentOnce(markdown);
      }
      throw err;
    }
  }

  async chunkAndEmbedEntity(
    input: ChunkEntityInput,
    options: {
      readonly chunkingOptions?: ChunkingOptions | undefined;
      readonly embedLocal: boolean;
      readonly dimensions: number;
    },
  ): Promise<LargeDocChunkAndEmbedResult & { readonly ranAsync: boolean }> {
    const chunkingOptions: ChunkingOptions = {
      ...options.chunkingOptions,
      tokenCounter: options.chunkingOptions?.tokenCounter ?? "estimate",
    };
    if (estimateChunkInputSize(input) < this.thresholdChars) {
      return {
        drafts: chunkEntityContent(input, chunkingOptions),
        localVectors: null,
        ranAsync: false,
      };
    }
    const id = this.nextRequestId++;
    try {
      const response = await this.indexLane.enqueue({
        id,
        kind: "chunk_and_embed",
        input,
        options: chunkingOptions,
        embedLocal: options.embedLocal,
        dimensions: options.dimensions,
      });
      if (response.kind !== "chunk_and_embed") {
        throw new Error("Unexpected response from large document chunk worker");
      }
      return {
        drafts: response.result.drafts,
        localVectors: unpackLocalVectors(response.result),
        ranAsync: true,
      };
    } catch (err) {
      if (err instanceof WorkerUnavailableError) {
        await yieldMacrotask();
        const drafts = chunkEntityContent(input, chunkingOptions);
        const localVectors = options.embedLocal
          ? drafts.map((draft) => computeLocalTextEmbedding(draft.contentText, options.dimensions))
          : null;
        return { drafts, localVectors, ranAsync: true };
      }
      throw err;
    }
  }

  async tokenizeForFts(text: string): Promise<string> {
    if (text.length < this.thresholdChars) {
      return tokenizeForFtsIndex(text);
    }
    const id = this.nextRequestId++;
    try {
      const response = await this.indexLane.enqueue({ id, kind: "tokenize_fts", text });
      if (response.kind !== "tokenize_fts") {
        throw new Error("Unexpected response from large document tokenize_fts worker");
      }
      return response.result;
    } catch (err) {
      if (err instanceof WorkerUnavailableError) {
        await yieldMacrotask();
        return tokenizeForFtsIndex(text);
      }
      throw err;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.parseLane.dispose();
    this.indexLane.dispose();
    this.pdfLane.dispose();
  }
}
