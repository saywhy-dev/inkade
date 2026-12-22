import { describe, expect, spyOn, test } from "bun:test";
import type { InkadeDbKernel } from "@inkade/db";
import {
  createJobActivityNotifier,
  MAX_PENDING_CLAIM_WAITERS,
  MAX_SYNC_PDF_WAITERS,
} from "./job-notifier.ts";

function createFakeTx(): {
  readonly tx: Pick<InkadeDbKernel["tx"], "isInTransaction" | "onAfterCommit">;
  readonly hooks: (() => void)[];
  readonly setInTx: (value: boolean) => void;
  readonly commit: () => void;
} {
  let inTx = true;
  const hooks: (() => void)[] = [];
  return {
    tx: {
      isInTransaction: () => inTx,
      onAfterCommit: (fn) => hooks.push(fn),
    },
    hooks,
    setInTx: (value) => {
      inTx = value;
    },
    commit: () => {
      inTx = false;
      for (const hook of hooks.splice(0)) hook();
    },
  };
}

describe("JobActivityNotifier", () => {
  test("caps synchronous PDF upload waiters at MAX_SYNC_PDF_WAITERS and saturates with zero waiting", async () => {
    const notifier = createJobActivityNotifier();
    const parked = Array.from({ length: MAX_SYNC_PDF_WAITERS }, (_, index) =>
      notifier.waitForCompletion(`job_${index}`, 30_000),
    );
    expect(notifier.pendingSyncWaiters).toBe(MAX_SYNC_PDF_WAITERS);

    const startedAt = performance.now();
    const ninth = await notifier.waitForCompletion("job_9", 30_000);
    const elapsedMs = performance.now() - startedAt;
    expect(ninth).toBe("saturated");
    // Zero-wait fast path: the HTTP request must not park beside the 15s upload budget.
    expect(elapsedMs).toBeLessThan(50);
    expect(notifier.pendingSyncWaiters).toBe(MAX_SYNC_PDF_WAITERS);

    for (let index = 0; index < MAX_SYNC_PDF_WAITERS; index += 1) {
      notifier.notifyJobFinished(`job_${index}`, "completed");
    }
    expect(await Promise.all(parked)).toEqual(
      Array.from({ length: MAX_SYNC_PDF_WAITERS }, () => "completed"),
    );
    expect(notifier.pendingSyncWaiters).toBe(0);
    notifier.dispose();
  });

  test("waitForCompletion clears its timer/listeners on timeout and on abort", async () => {
    const notifier = createJobActivityNotifier();
    expect(await notifier.waitForCompletion("timeout_job", 10)).toBe("timeout");
    expect(notifier.pendingSyncWaiters).toBe(0);

    const controller = new AbortController();
    const aborted = notifier.waitForCompletion("abort_job", 30_000, controller.signal);
    controller.abort();
    expect(await aborted).toBe("aborted");
    expect(notifier.pendingSyncWaiters).toBe(0);

    expect(await notifier.waitForCompletion("already", 30_000, AbortSignal.abort())).toBe(
      "aborted",
    );
    notifier.dispose();
  });

  test("a finished job resolves every waiter parked on it exactly once", async () => {
    const notifier = createJobActivityNotifier();
    const first = notifier.waitForCompletion("shared_job", 30_000);
    const second = notifier.waitForCompletion("shared_job", 30_000);
    expect(notifier.pendingSyncWaiters).toBe(2);
    notifier.notifyJobFinished("shared_job", "retried");
    expect(await first).toBe("retried");
    expect(await second).toBe("retried");
    expect(notifier.pendingSyncWaiters).toBe(0);
    notifier.dispose();
  });

  test("claim long polls are capped at MAX_PENDING_CLAIM_WAITERS and woken by availability", async () => {
    const notifier = createJobActivityNotifier();
    const parked = Array.from({ length: MAX_PENDING_CLAIM_WAITERS }, () =>
      notifier.waitForJobAvailable(["blob_extract_pdf"], 30_000),
    );
    expect(notifier.pendingClaimWaiters).toBe(MAX_PENDING_CLAIM_WAITERS);
    const startedAt = performance.now();
    expect(await notifier.waitForJobAvailable(["blob_extract_pdf"], 30_000)).toBe("saturated");
    expect(performance.now() - startedAt).toBeLessThan(50);

    notifier.notifyJobAvailable("blob_extract_pdf");
    expect(await Promise.all(parked)).toEqual(
      Array.from({ length: MAX_PENDING_CLAIM_WAITERS }, () => "available"),
    );
    expect(notifier.pendingClaimWaiters).toBe(0);
    notifier.dispose();
  });

  test("availability fires only after the enqueue transaction commited", async () => {
    const fake = createFakeTx();
    const notifier = createJobActivityNotifier({ tx: fake.tx });
    const parked = notifier.waitForJobAvailable(["blob_extract_pdf"], 30_000);
    notifier.notifyJobAvailable("blob_extract_pdf");
    // Still inside `BEGIN IMMEDIATE`: a worker woken now would not see the row.
    expect(fake.hooks).toHaveLength(1);
    let settled = false;
    void parked.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    fake.commit();
    expect(await parked).toBe("available");
    notifier.dispose();
  });

  test("abort wins over saturation so a shutting-down upload never reports a queue verdict", async () => {
    const notifier = createJobActivityNotifier();
    const parked = Array.from({ length: MAX_SYNC_PDF_WAITERS }, (_, index) =>
      notifier.waitForCompletion(`job_${index}`, 30_000),
    );
    expect(notifier.pendingSyncWaiters).toBe(MAX_SYNC_PDF_WAITERS);
    // Both conditions hold here (saturated *and* aborted): the abort check runs first now.
    expect(await notifier.waitForCompletion("overflow", 30_000, AbortSignal.abort())).toBe("aborted");
    for (let index = 0; index < MAX_SYNC_PDF_WAITERS; index += 1) {
      notifier.notifyJobFinished(`job_${index}`, "completed");
    }
    await Promise.all(parked);
    notifier.dispose();
  });

  test("dispose detaches the externally owned shutdown listener instead of leaking it", () => {
    const external = new AbortController();
    const added = spyOn(external.signal, "addEventListener");
    const removed = spyOn(external.signal, "removeEventListener");
    const notifier = createJobActivityNotifier({ shutdownSignal: external.signal });
    expect(added).toHaveBeenCalledTimes(1);
    const [eventName, handler] = added.mock.calls[0] ?? [];

    notifier.dispose();

    expect(removed).toHaveBeenCalledTimes(1);
    expect(removed.mock.calls[0]?.[0]).toBe(eventName);
    expect(removed.mock.calls[0]?.[1]).toBe(handler);
  });

  test("shutdown aborts parked claim waiters and later calls resolve aborted (TOCTOU safe)", async () => {
    const notifier = createJobActivityNotifier();
    const parked = notifier.waitForJobAvailable(["blob_extract_pdf"], 30_000);
    notifier.dispose();
    expect(await parked).toBe("aborted");
    expect(notifier.isShuttingDown).toBe(true);
    expect(await notifier.waitForJobAvailable(["blob_extract_pdf"], 30_000)).toBe("aborted");
    expect(await notifier.waitForCompletion("job_after_shutdown", 30_000)).toBe("aborted");
  });
});
