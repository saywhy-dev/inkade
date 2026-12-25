import { ComputeJobError } from "./compute-staging.ts";
import { COMPUTE_ERROR_CODES } from "./job-protocol.ts";

/**
 * Priority-aware compute slot queue with physical foreground/background isolation.
 *
 * - `interactive` may claim a slot while `activeTotal < maxConcurrentComputeTotal`.
 * - `background`/`export` may claim a slot only while
 *   `activeTotal < maxConcurrentComputeTotal - reservedInteractiveComputeSlots`, so a reserved
 *   slot is always immediately available to foreground interactive work.
 * - Waiters are served strictly `interactive > background > export`, FIFO within each priority.
 */

export const COMPUTE_JOB_PRIORITIES = ["interactive", "background", "export"] as const;
export type ComputeJobPriority = (typeof COMPUTE_JOB_PRIORITIES)[number];

const PRIORITY_ORDER: readonly ComputeJobPriority[] = COMPUTE_JOB_PRIORITIES;
const MIN_CONCURRENT_TOTAL = 1;
const DEFAULT_MAX_QUEUE_LENGTH = 16;
const DEFAULT_QUEUE_TIMEOUT_MS = 10_000;

export interface ComputePriorityQueueOptions {
  readonly maxConcurrentComputeTotal?: number | undefined;
  readonly reservedInteractiveComputeSlots?: number | undefined;
  readonly maxQueueLength?: number | undefined;
  readonly queueTimeoutMs?: number | undefined;
}

export interface ComputePriorityQueueDiagnostics {
  readonly activeTotal: number;
  readonly activeByPriority: Readonly<Record<ComputeJobPriority, number>>;
  readonly queueDepth: number;
  readonly queueDepthByPriority: Readonly<Record<ComputeJobPriority, number>>;
  readonly maxConcurrentComputeTotal: number;
  readonly reservedInteractiveComputeSlots: number;
  readonly maxConcurrentBackgroundCompute: number;
}

interface QueuedWaiter {
  readonly jobId: string;
  readonly priority: ComputeJobPriority;
  readonly grant: () => void;
  readonly reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
  abortCleanup: (() => void) | null;
  settled: boolean;
}

function normalizeTotal(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value < MIN_CONCURRENT_TOTAL) {
    return MIN_CONCURRENT_TOTAL;
  }
  return Math.floor(value);
}

function normalizeReserved(value: number | undefined, total: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return 0;
  // Never reserve every slot: background/export must retain at least one runnable slot.
  return Math.min(Math.floor(value), total - 1);
}

function normalizeQueueLimit(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value < 1) {
    return DEFAULT_MAX_QUEUE_LENGTH;
  }
  return Math.floor(value);
}

function normalizeQueueTimeout(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_QUEUE_TIMEOUT_MS;
  return Math.max(1, Math.floor(value));
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  (timer as { readonly unref?: () => void }).unref?.();
}

export class ComputePriorityQueue {
  private readonly maxConcurrentComputeTotal: number;
  private readonly reservedInteractiveComputeSlots: number;
  private readonly maxConcurrentBackgroundCompute: number;
  private readonly maxQueueLength: number;
  private readonly queueTimeoutMs: number;
  private readonly waiters: Record<ComputeJobPriority, QueuedWaiter[]> = {
    interactive: [],
    background: [],
    export: [],
  };
  private readonly activeByPriority: Record<ComputeJobPriority, number> = {
    interactive: 0,
    background: 0,
    export: 0,
  };
  private activeTotal = 0;
  private queueSize = 0;
  private shuttingDown = false;

  constructor(options: ComputePriorityQueueOptions = {}) {
    this.maxConcurrentComputeTotal = normalizeTotal(options.maxConcurrentComputeTotal);
    this.reservedInteractiveComputeSlots = normalizeReserved(
      options.reservedInteractiveComputeSlots,
      this.maxConcurrentComputeTotal,
    );
    this.maxConcurrentBackgroundCompute =
      this.maxConcurrentComputeTotal - this.reservedInteractiveComputeSlots;
    this.maxQueueLength = normalizeQueueLimit(options.maxQueueLength);
    this.queueTimeoutMs = normalizeQueueTimeout(options.queueTimeoutMs);
  }

  getDiagnostics(): ComputePriorityQueueDiagnostics {
    return {
      activeTotal: this.activeTotal,
      activeByPriority: { ...this.activeByPriority },
      queueDepth: this.queueSize,
      queueDepthByPriority: {
        interactive: this.waiters.interactive.length,
        background: this.waiters.background.length,
        export: this.waiters.export.length,
      },
      maxConcurrentComputeTotal: this.maxConcurrentComputeTotal,
      reservedInteractiveComputeSlots: this.reservedInteractiveComputeSlots,
      maxConcurrentBackgroundCompute: this.maxConcurrentBackgroundCompute,
    };
  }

  async acquire(
    jobId: string,
    priority: ComputeJobPriority,
    signal?: AbortSignal,
  ): Promise<void> {
    if (this.shuttingDown) throw this.shutdownError();
    if (signal?.aborted === true) {
      throw new ComputeJobError(
        COMPUTE_ERROR_CODES.Aborted,
        `Compute job ${jobId} aborted before queue`,
        { retryable: true },
      );
    }
    if (this.canRun(priority)) {
      this.reserveSlot(priority);
      return;
    }
    if (this.queueSize >= this.maxQueueLength) {
      throw new ComputeJobError(
        COMPUTE_ERROR_CODES.Busy,
        `Compute queue is full (${this.queueSize}/${this.maxQueueLength})`,
        { retryable: true },
      );
    }
    await new Promise<void>((resolveSlot, rejectSlot) => {
      const waiter: QueuedWaiter = {
        jobId,
        priority,
        grant: () => {
          if (waiter.settled) return;
          waiter.settled = true;
          this.cleanupWaiter(waiter);
          this.reserveSlot(priority);
          resolveSlot();
        },
        reject: (err) => {
          if (waiter.settled) return;
          waiter.settled = true;
          this.cleanupWaiter(waiter);
          rejectSlot(err);
        },
        timer: null,
        abortCleanup: null,
        settled: false,
      };
      waiter.timer = setTimeout(() => {
        this.removeWaiter(waiter);
        waiter.reject(
          new ComputeJobError(
            COMPUTE_ERROR_CODES.QueueTimeout,
            `Compute job ${jobId} exceeded queue timeout of ${this.queueTimeoutMs}ms`,
            { retryable: true },
          ),
        );
      }, this.queueTimeoutMs);
      unrefTimer(waiter.timer);
      if (signal !== undefined) {
        const onAbort = (): void => {
          this.removeWaiter(waiter);
          waiter.reject(
            new ComputeJobError(
              COMPUTE_ERROR_CODES.Aborted,
              `Compute job ${jobId} aborted while queued`,
              { retryable: true },
            ),
          );
        };
        signal.addEventListener("abort", onAbort, { once: true });
        waiter.abortCleanup = () => signal.removeEventListener("abort", onAbort);
      }
      this.waiters[priority].push(waiter);
      this.queueSize += 1;
    });
  }

  release(priority: ComputeJobPriority): void {
    this.activeTotal = Math.max(0, this.activeTotal - 1);
    this.activeByPriority[priority] = Math.max(0, this.activeByPriority[priority] - 1);
    this.drain();
  }

  beginShutdown(): void {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    const err = this.shutdownError();
    for (const priority of PRIORITY_ORDER) {
      const parked = this.waiters[priority].splice(0);
      this.queueSize -= parked.length;
      for (const waiter of parked) waiter.reject(err);
    }
    this.queueSize = 0;
  }

  private canRun(priority: ComputeJobPriority): boolean {
    if (priority === "interactive") {
      return this.activeTotal < this.maxConcurrentComputeTotal;
    }
    return this.activeTotal < this.maxConcurrentBackgroundCompute;
  }

  private reserveSlot(priority: ComputeJobPriority): void {
    this.activeTotal += 1;
    this.activeByPriority[priority] += 1;
  }

  private drain(): void {
    if (this.shuttingDown) return;
    while (true) {
      const next = this.takeNextEligibleWaiter();
      if (next === undefined) return;
      next.grant();
    }
  }

  private takeNextEligibleWaiter(): QueuedWaiter | undefined {
    for (const priority of PRIORITY_ORDER) {
      if (!this.canRun(priority)) continue;
      const queue = this.waiters[priority];
      const head = queue.shift();
      if (head === undefined) continue;
      this.queueSize -= 1;
      return head;
    }
    return undefined;
  }

  private cleanupWaiter(waiter: QueuedWaiter): void {
    if (waiter.timer !== null) {
      clearTimeout(waiter.timer);
      waiter.timer = null;
    }
    if (waiter.abortCleanup !== null) {
      waiter.abortCleanup();
      waiter.abortCleanup = null;
    }
  }

  private removeWaiter(waiter: QueuedWaiter): void {
    const queue = this.waiters[waiter.priority];
    const idx = queue.indexOf(waiter);
    if (idx === -1) return;
    queue.splice(idx, 1);
    this.queueSize -= 1;
  }

  private shutdownError(): ComputeJobError {
    return new ComputeJobError(
      COMPUTE_ERROR_CODES.Aborted,
      "ComputeJobRunner is shutting down",
      { retryable: true },
    );
  }
}
