import { ComputeJobError } from "./compute-staging.ts";
import { COMPUTE_ERROR_CODES } from "./job-protocol.ts";
/** Priority compute slots: interactive > background > export, FIFO per priority, reserved foreground. */
const COMPUTE_JOB_PRIORITIES = ["interactive", "background", "export"] as const;
export type ComputeJobPriority = (typeof COMPUTE_JOB_PRIORITIES)[number];
export interface ComputePriorityQueueOptions {
  readonly maxConcurrentComputeTotal?: number | undefined; readonly reservedInteractiveComputeSlots?: number | undefined;
  readonly maxQueueLength?: number | undefined; readonly queueTimeoutMs?: number | undefined;
}
export interface ComputeQueueWaitStats {
  readonly count: number;
  readonly totalMs: number;
  readonly maxMs: number;
  readonly lastMs: number;
}
export interface ComputePriorityQueueDiagnostics {
  readonly activeTotal: number; readonly activeByPriority: Readonly<Record<ComputeJobPriority, number>>;
  readonly queueDepth: number; readonly queueDepthByPriority: Readonly<Record<ComputeJobPriority, number>>;
  readonly maxConcurrentComputeTotal: number; readonly reservedInteractiveComputeSlots: number;
  readonly maxConcurrentBackgroundCompute: number;
  readonly queueWaitMs: ComputeQueueWaitStats;
  readonly cancelled: number;
  readonly queueTimeouts: number;
  readonly busyRejections: number;
}
type WaiterRejectOutcome = "cancelled" | "queue_timeout";
interface QueuedWaiter {
  readonly priority: ComputeJobPriority;
  readonly enqueuedAtMs: number;
  readonly grant: () => void;
  readonly reject: (err: Error, outcome: WaiterRejectOutcome) => void;
  timer: ReturnType<typeof setTimeout> | null; abortCleanup: (() => void) | null; settled: boolean;
}
const emptyCounts = (): Record<ComputeJobPriority, number> => ({ interactive: 0, background: 0, export: 0 });
const abortError = (message: string): ComputeJobError => new ComputeJobError(COMPUTE_ERROR_CODES.Aborted, message, { retryable: true });
const unrefTimer = (timer: ReturnType<typeof setTimeout>): void => { (timer as { readonly unref?: () => void }).unref?.(); };
export class ComputePriorityQueue {
  private readonly maxConcurrentComputeTotal: number;
  private readonly reservedInteractiveComputeSlots: number;
  private readonly maxConcurrentBackgroundCompute: number;
  private readonly maxQueueLength: number;
  private readonly queueTimeoutMs: number;
  private readonly waiters: Record<ComputeJobPriority, QueuedWaiter[]> = { interactive: [], background: [], export: [] };
  private readonly activeByPriority: Record<ComputeJobPriority, number> = emptyCounts();
  private activeTotal = 0;
  private queueSize = 0;
  private shuttingDown = false;
  private queueWaitCount = 0;
  private queueWaitTotalMs = 0;
  private queueWaitMaxMs = 0;
  private queueWaitLastMs = 0;
  private cancelled = 0;
  private queueTimeouts = 0;
  private busyRejections = 0;
  constructor(options: ComputePriorityQueueOptions = {}) {
    const total = options.maxConcurrentComputeTotal;
    this.maxConcurrentComputeTotal = total === undefined || !Number.isFinite(total) || total < 1 ? 1 : Math.floor(total);
    const reserved = options.reservedInteractiveComputeSlots;
    this.reservedInteractiveComputeSlots = reserved === undefined || !Number.isFinite(reserved) || reserved <= 0
      ? 0 : Math.min(Math.floor(reserved), this.maxConcurrentComputeTotal - 1);
    this.maxConcurrentBackgroundCompute = this.maxConcurrentComputeTotal - this.reservedInteractiveComputeSlots;
    const maxQueue = options.maxQueueLength;
    this.maxQueueLength = maxQueue === undefined || !Number.isFinite(maxQueue) || maxQueue < 1 ? 16 : Math.floor(maxQueue);
    const timeout = options.queueTimeoutMs;
    this.queueTimeoutMs = timeout === undefined || !Number.isFinite(timeout) ? 10_000 : Math.max(1, Math.floor(timeout));
  }
  getDiagnostics(): ComputePriorityQueueDiagnostics {
    return {
      activeTotal: this.activeTotal, activeByPriority: { ...this.activeByPriority }, queueDepth: this.queueSize,
      queueDepthByPriority: {
        interactive: this.waiters.interactive.length, background: this.waiters.background.length, export: this.waiters.export.length,
      },
      maxConcurrentComputeTotal: this.maxConcurrentComputeTotal,
      reservedInteractiveComputeSlots: this.reservedInteractiveComputeSlots,
      maxConcurrentBackgroundCompute: this.maxConcurrentBackgroundCompute,
      queueWaitMs: {
        count: this.queueWaitCount,
        totalMs: this.queueWaitTotalMs,
        maxMs: this.queueWaitMaxMs,
        lastMs: this.queueWaitLastMs,
      },
      cancelled: this.cancelled,
      queueTimeouts: this.queueTimeouts,
      busyRejections: this.busyRejections,
    };
  }
  async acquire(jobId: string, priority: ComputeJobPriority, signal?: AbortSignal): Promise<void> {
    if (this.shuttingDown) {
      this.cancelled += 1;
      throw abortError("ComputeJobRunner is shutting down");
    }
    if (signal?.aborted === true) {
      this.cancelled += 1;
      throw abortError(`Compute job ${jobId} aborted before queue`);
    }
    if (this.canRun(priority)) {
      this.reserveSlot(priority);
      return;
    }
    if (this.queueSize >= this.maxQueueLength) {
      this.busyRejections += 1;
      throw new ComputeJobError(COMPUTE_ERROR_CODES.Busy, `Compute queue is full (${this.queueSize}/${this.maxQueueLength})`, { retryable: true });
    }
    await new Promise<void>((resolveSlot, rejectSlot) => {
      const waiter: QueuedWaiter = {
        priority,
        enqueuedAtMs: performance.now(),
        grant: () => {
          if (waiter.settled) return;
          waiter.settled = true;
          this.cleanupWaiter(waiter);
          this.recordQueueWait(performance.now() - waiter.enqueuedAtMs);
          this.reserveSlot(priority);
          resolveSlot();
        },
        reject: (err, outcome) => {
          if (waiter.settled) return;
          waiter.settled = true;
          this.cleanupWaiter(waiter);
          if (outcome === "cancelled") this.cancelled += 1;
          else this.queueTimeouts += 1;
          rejectSlot(err);
        },
        timer: null, abortCleanup: null, settled: false,
      };
      waiter.timer = setTimeout(() => {
        this.removeWaiter(waiter);
        waiter.reject(
          new ComputeJobError(COMPUTE_ERROR_CODES.QueueTimeout, `Compute job ${jobId} exceeded queue timeout of ${this.queueTimeoutMs}ms`, { retryable: true }),
          "queue_timeout",
        );
      }, this.queueTimeoutMs);
      unrefTimer(waiter.timer);
      if (signal !== undefined) {
        const onAbort = (): void => {
          this.removeWaiter(waiter);
          waiter.reject(abortError(`Compute job ${jobId} aborted while queued`), "cancelled");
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
    const err = abortError("ComputeJobRunner is shutting down");
    for (const priority of COMPUTE_JOB_PRIORITIES) {
      const parked = this.waiters[priority].splice(0);
      this.queueSize -= parked.length;
      for (const waiter of parked) waiter.reject(err, "cancelled");
    }
    this.queueSize = 0;
  }
  private recordQueueWait(elapsedMs: number): void {
    const clamped = Math.max(0, elapsedMs);
    this.queueWaitCount += 1;
    this.queueWaitTotalMs += clamped;
    if (clamped > this.queueWaitMaxMs) this.queueWaitMaxMs = clamped;
    this.queueWaitLastMs = clamped;
  }
  private canRun(priority: ComputeJobPriority): boolean {
    return priority === "interactive" ? this.activeTotal < this.maxConcurrentComputeTotal : this.activeTotal < this.maxConcurrentBackgroundCompute;
  }
  private reserveSlot(priority: ComputeJobPriority): void {
    this.activeTotal += 1;
    this.activeByPriority[priority] += 1;
  }
  private drain(): void {
    if (this.shuttingDown) return;
    for (;;) {
      const next = this.takeNextEligibleWaiter();
      if (next === undefined) return;
      next.grant();
    }
  }
  private takeNextEligibleWaiter(): QueuedWaiter | undefined {
    for (const priority of COMPUTE_JOB_PRIORITIES) {
      if (!this.canRun(priority)) continue;
      const head = this.waiters[priority].shift();
      if (head !== undefined) {
        this.queueSize -= 1;
        return head;
      }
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
}
