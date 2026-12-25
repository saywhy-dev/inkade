import { describe, expect, test } from "bun:test";
import { ComputeJobError } from "./compute-staging.ts";
import { ComputePriorityQueue } from "./compute-priority-queue.ts";
import { COMPUTE_ERROR_CODES } from "./job-protocol.ts";

async function flush(): Promise<void> {
  await Bun.sleep(0);
}

async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  return await promise.then(
    () => null,
    (err: unknown) => err,
  );
}

describe("ComputePriorityQueue", () => {
  test("standard profile keeps background capped while interactive immediately gets the reserved slot", async () => {
    const queue = new ComputePriorityQueue({
      maxConcurrentComputeTotal: 2,
      reservedInteractiveComputeSlots: 1,
      maxQueueLength: 8,
      queueTimeoutMs: 5_000,
    });
    await queue.acquire("bg-1", "background");
    let bg2Granted = false;
    const bg2 = queue.acquire("bg-2", "background").then(() => {
      bg2Granted = true;
    });
    await flush();
    expect(bg2Granted).toBe(false);
    expect(queue.getDiagnostics()).toMatchObject({
      activeTotal: 1,
      activeByPriority: { interactive: 0, background: 1, export: 0 },
      queueDepth: 1,
      queueDepthByPriority: { interactive: 0, background: 1, export: 0 },
      maxConcurrentComputeTotal: 2,
      reservedInteractiveComputeSlots: 1,
      maxConcurrentBackgroundCompute: 1,
    });

    await queue.acquire("interactive-1", "interactive");
    await flush();
    expect(bg2Granted).toBe(false);
    expect(queue.getDiagnostics()).toMatchObject({
      activeTotal: 2,
      activeByPriority: { interactive: 1, background: 1, export: 0 },
      queueDepthByPriority: { interactive: 0, background: 1, export: 0 },
    });

    queue.release("background");
    await flush();
    expect(bg2Granted).toBe(false);
    expect(queue.getDiagnostics().activeTotal).toBe(1);

    queue.release("interactive");
    await bg2;
    expect(bg2Granted).toBe(true);
    expect(queue.getDiagnostics()).toMatchObject({
      activeTotal: 1,
      activeByPriority: { interactive: 0, background: 1, export: 0 },
      queueDepth: 0,
    });

    queue.release("background");
    expect(queue.getDiagnostics()).toMatchObject({
      activeTotal: 0,
      activeByPriority: { interactive: 0, background: 0, export: 0 },
      queueDepth: 0,
    });
  });

  test("micro profile wakes waiters strictly interactive > background > export with FIFO inside each priority", async () => {
    const queue = new ComputePriorityQueue({
      maxConcurrentComputeTotal: 1,
      reservedInteractiveComputeSlots: 0,
      maxQueueLength: 8,
      queueTimeoutMs: 5_000,
    });
    await queue.acquire("export-1", "export");
    const order: string[] = [];
    const pending = [
      queue.acquire("export-2", "export").then(() => order.push("export-2")),
      queue.acquire("background-1", "background").then(() => order.push("background-1")),
      queue.acquire("export-3", "export").then(() => order.push("export-3")),
      queue.acquire("interactive-1", "interactive").then(() => order.push("interactive-1")),
      queue.acquire("interactive-2", "interactive").then(() => order.push("interactive-2")),
      queue.acquire("background-2", "background").then(() => order.push("background-2")),
    ];
    expect(queue.getDiagnostics().queueDepthByPriority).toEqual({
      interactive: 2,
      background: 2,
      export: 2,
    });

    queue.release("export");
    await flush();
    expect(order).toEqual(["interactive-1"]);

    queue.release("interactive");
    await flush();
    expect(order).toEqual(["interactive-1", "interactive-2"]);

    queue.release("interactive");
    await flush();
    expect(order).toEqual(["interactive-1", "interactive-2", "background-1"]);

    queue.release("background");
    await flush();
    expect(order).toEqual([
      "interactive-1",
      "interactive-2",
      "background-1",
      "background-2",
    ]);

    queue.release("background");
    await flush();
    expect(order).toEqual([
      "interactive-1",
      "interactive-2",
      "background-1",
      "background-2",
      "export-2",
    ]);

    queue.release("export");
    await flush();
    expect(order).toEqual([
      "interactive-1",
      "interactive-2",
      "background-1",
      "background-2",
      "export-2",
      "export-3",
    ]);
    queue.release("export");
    await Promise.all(pending);
    expect(queue.getDiagnostics()).toMatchObject({
      activeTotal: 0,
      queueDepth: 0,
      queueDepthByPriority: { interactive: 0, background: 0, export: 0 },
    });
  });

  test("rejects Busy, QueueTimeout, pre-aborted and queued AbortSignal without leaking slots", async () => {
    const queue = new ComputePriorityQueue({
      maxConcurrentComputeTotal: 1,
      reservedInteractiveComputeSlots: 0,
      maxQueueLength: 1,
      queueTimeoutMs: 30,
    });
    await queue.acquire("running", "export");

    const controller = new AbortController();
    const queued = queue.acquire("queued", "background", controller.signal);
    const busyErr = await errorOf(queue.acquire("overflow", "export"));
    expect(busyErr).toBeInstanceOf(ComputeJobError);
    expect((busyErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.Busy);
    expect(queue.getDiagnostics()).toMatchObject({ activeTotal: 1, queueDepth: 1 });

    controller.abort();
    const abortErr = await errorOf(queued);
    expect(abortErr).toBeInstanceOf(ComputeJobError);
    expect((abortErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.Aborted);
    expect(queue.getDiagnostics()).toMatchObject({ activeTotal: 1, queueDepth: 0 });

    const timeoutErr = await errorOf(queue.acquire("slow", "background"));
    expect(timeoutErr).toBeInstanceOf(ComputeJobError);
    expect((timeoutErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.QueueTimeout);
    expect(queue.getDiagnostics()).toMatchObject({ activeTotal: 1, queueDepth: 0 });

    queue.release("export");
    expect(queue.getDiagnostics()).toMatchObject({ activeTotal: 0, queueDepth: 0 });

    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    const preAbortErr = await errorOf(
      queue.acquire("pre-aborted", "interactive", alreadyAborted.signal),
    );
    expect(preAbortErr).toBeInstanceOf(ComputeJobError);
    expect((preAbortErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.Aborted);
    expect(queue.getDiagnostics()).toMatchObject({ activeTotal: 0, queueDepth: 0 });

    await queue.acquire("reused", "interactive");
    queue.release("interactive");
    expect(queue.getDiagnostics().activeTotal).toBe(0);
  });

  test("beginShutdown rejects every waiter, grants nothing on release, and keeps accounting leak-free", async () => {
    const queue = new ComputePriorityQueue({
      maxConcurrentComputeTotal: 1,
      reservedInteractiveComputeSlots: 0,
      maxQueueLength: 8,
      queueTimeoutMs: 5_000,
    });
    await queue.acquire("active", "interactive");
    const waiters = [
      queue.acquire("waiting-interactive", "interactive"),
      queue.acquire("waiting-background", "background"),
      queue.acquire("waiting-export", "export"),
    ];
    queue.beginShutdown();
    queue.beginShutdown();
    const errors = await Promise.all(waiters.map(errorOf));
    for (const err of errors) {
      expect(err).toBeInstanceOf(ComputeJobError);
      expect((err as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.Aborted);
    }
    expect(queue.getDiagnostics()).toMatchObject({
      activeTotal: 1,
      activeByPriority: { interactive: 1, background: 0, export: 0 },
      queueDepth: 0,
      queueDepthByPriority: { interactive: 0, background: 0, export: 0 },
    });

    queue.release("interactive");
    expect(queue.getDiagnostics()).toMatchObject({
      activeTotal: 0,
      activeByPriority: { interactive: 0, background: 0, export: 0 },
      queueDepth: 0,
    });
    const afterShutdownErr = await errorOf(queue.acquire("late", "interactive"));
    expect(afterShutdownErr).toBeInstanceOf(ComputeJobError);
    expect((afterShutdownErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.Aborted);
  });

  test("normalizes reserved slots so background/export always keep at least one runnable slot", async () => {
    const queue = new ComputePriorityQueue({
      maxConcurrentComputeTotal: 1,
      reservedInteractiveComputeSlots: 5,
    });
    expect(queue.getDiagnostics()).toMatchObject({
      maxConcurrentComputeTotal: 1,
      reservedInteractiveComputeSlots: 0,
      maxConcurrentBackgroundCompute: 1,
    });
    await queue.acquire("bg", "background");
    queue.release("background");
    expect(queue.getDiagnostics().activeTotal).toBe(0);
  });

  test("tracks queueWaitMs only for queued grants and counts cancelled, queueTimeouts, and busyRejections without double counting", async () => {
    const queue = new ComputePriorityQueue({
      maxConcurrentComputeTotal: 1,
      reservedInteractiveComputeSlots: 0,
      maxQueueLength: 2,
      queueTimeoutMs: 40,
    });

    // Immediate grant must not increment queueWaitMs.
    await queue.acquire("immediate", "interactive");
    expect(queue.getDiagnostics().queueWaitMs).toEqual({
      count: 0,
      totalMs: 0,
      maxMs: 0,
      lastMs: 0,
    });

    // Queued waiter that gets granted records wait duration.
    const waitedPromise = queue.acquire("waited", "background");
    await Bun.sleep(15);
    queue.release("interactive");
    await waitedPromise;
    const afterWait = queue.getDiagnostics();
    expect(afterWait.queueWaitMs.count).toBe(1);
    expect(afterWait.queueWaitMs.lastMs).toBeGreaterThanOrEqual(5);
    expect(afterWait.queueWaitMs.maxMs).toBe(afterWait.queueWaitMs.lastMs);
    expect(afterWait.queueWaitMs.totalMs).toBe(afterWait.queueWaitMs.lastMs);

    // Queue full + abort + timeout + pre-abort + shutdown cancellation.
    const abortController = new AbortController();
    const queuedAbort = queue.acquire("queued-abort", "background", abortController.signal);
    const queuedTimeout = queue.acquire("queued-timeout", "export");
    const busyErr = await errorOf(queue.acquire("overflow", "export"));
    expect((busyErr as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.Busy);

    abortController.abort();
    expect((await errorOf(queuedAbort) as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.Aborted);
    expect((await errorOf(queuedTimeout) as ComputeJobError).code).toBe(
      COMPUTE_ERROR_CODES.QueueTimeout,
    );

    const preAborted = new AbortController();
    preAborted.abort();
    expect((await errorOf(queue.acquire("pre", "interactive", preAborted.signal)) as ComputeJobError).code).toBe(
      COMPUTE_ERROR_CODES.Aborted,
    );

    const parked = queue.acquire("parked-shutdown", "export");
    queue.beginShutdown();
    expect((await errorOf(parked) as ComputeJobError).code).toBe(COMPUTE_ERROR_CODES.Aborted);
    expect((await errorOf(queue.acquire("after-shutdown", "interactive")) as ComputeJobError).code).toBe(
      COMPUTE_ERROR_CODES.Aborted,
    );

    const finalDiag = queue.getDiagnostics();
    expect(finalDiag.busyRejections).toBe(1);
    expect(finalDiag.queueTimeouts).toBe(1);
    expect(finalDiag.cancelled).toBe(4);
    expect(finalDiag.queueWaitMs.count).toBe(1);
    queue.release("background");
    expect(queue.getDiagnostics().activeTotal).toBe(0);
  });
});
