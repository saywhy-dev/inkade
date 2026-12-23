import { describe, expect, test } from "bun:test";
import {
  SingleFlightSaveQueue,
  shouldClearDraftAfterSettlement,
} from "./single-flight-save-queue.ts";

function createDeferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("SingleFlightSaveQueue", () => {
  test("coalesces concurrent enqueues and executes the latest payload serially", async () => {
    const first = createDeferred<string>();
    const second = createDeferred<string>();
    const calls: string[] = [];

    const queue = new SingleFlightSaveQueue<string, string>({
      initialKey: "doc_1",
      execute: (payload) => {
        calls.push(payload);
        return calls.length === 1 ? first.promise : second.promise;
      },
      isEquivalent: (current, pending) => current === pending,
    });

    const p1 = queue.enqueue("v1");
    const p2 = queue.enqueue("v2");
    const p3 = queue.enqueue("v3");

    expect(calls).toEqual(["v1"]);
    expect(p2).toBe(p1);
    expect(p3).toBe(p1);
    expect(queue.getState()).toMatchObject({
      key: "doc_1",
      inFlight: true,
      hasPending: true,
      pendingPayload: "v3",
    });

    first.resolve("ack-1");
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toEqual(["v1", "v3"]);

    second.resolve("ack-3");
    const results = await Promise.all([p1, p2, p3]);
    expect(results).toEqual([
      { ok: true, status: "succeeded", value: "ack-3" },
      { ok: true, status: "succeeded", value: "ack-3" },
      { ok: true, status: "succeeded", value: "ack-3" },
    ]);
    expect(queue.getState()).toMatchObject({ inFlight: false, hasPending: false, pendingPayload: null });
  });

  test("retains custom merged pending payload across coalesced calls and skips equivalent trailing write", async () => {
    const first = createDeferred<number>();
    const calls: Array<{ readonly text: string; readonly silent: boolean }> = [];

    const queue = new SingleFlightSaveQueue<{ readonly text: string; readonly silent: boolean }, number>({
      initialKey: "doc_merge",
      execute: (payload) => {
        calls.push(payload);
        return first.promise;
      },
      mergePending: (existing, incoming) => ({
        text: incoming.text,
        silent: existing.silent && incoming.silent,
      }),
      isEquivalent: (current, pending) => current.text === pending.text,
    });

    const p1 = queue.enqueue({ text: "same", silent: true });
    const p2 = queue.enqueue({ text: "mid", silent: false });
    const p3 = queue.enqueue({ text: "same", silent: true });

    expect(queue.getState().pendingPayload).toEqual({ text: "same", silent: false });
    first.resolve(2);
    const res = await Promise.all([p1, p2, p3]);
    expect(calls).toEqual([{ text: "same", silent: true }]);
    expect(res[0]).toEqual({ ok: true, status: "succeeded", value: 2 });
    expect(queue.getState().hasPending).toBe(false);
  });

  test("preserves pending dirty payload when in-flight save fails and allows flush retry", async () => {
    const first = createDeferred<string>();
    const calls: string[] = [];
    const errors: unknown[] = [];

    const queue = new SingleFlightSaveQueue<string, string>({
      initialKey: "doc_fail",
      execute: (payload) => {
        calls.push(payload);
        if (calls.length === 1) return first.promise;
        return Promise.resolve(`ack:${payload}`);
      },
      onError: (err) => errors.push(err),
    });

    const p1 = queue.enqueue("draft-1");
    void queue.enqueue("draft-2-dirty");

    first.reject(new Error("network down"));
    const failed = await p1;
    expect(failed.ok).toBe(false);
    expect(failed.status).toBe("failed");
    expect(errors).toHaveLength(1);
    expect(queue.getState()).toMatchObject({
      inFlight: false,
      hasPending: true,
      pendingPayload: "draft-2-dirty",
    });

    const flushed = await queue.flush();
    expect(flushed).toEqual({ ok: true, status: "succeeded", value: "ack:draft-2-dirty" });
    expect(calls).toEqual(["draft-1", "draft-2-dirty"]);
    expect(queue.getState().hasPending).toBe(false);
  });

  test("Review #9 P1-F5: enqueue after failure merges stale pending without replaying old draft, and failed flush restores pending", async () => {
    const first = createDeferred<string>();
    const retryGate = createDeferred<string>();
    const calls: Array<{ readonly text: string; readonly silent: boolean }> = [];

    const queue = new SingleFlightSaveQueue<{ readonly text: string; readonly silent: boolean }, string>({
      initialKey: "doc_fail_merge",
      execute: (payload) => {
        calls.push(payload);
        if (calls.length === 1) return first.promise;
        if (calls.length === 3) return retryGate.promise;
        return Promise.resolve(`ack:${payload.text}`);
      },
      mergePending: (existing, incoming) => ({
        text: incoming.text,
        silent: existing.silent && incoming.silent,
      }),
    });

    // A fails while B (non-silent) is queued in pending.
    const p1 = queue.enqueue({ text: "A", silent: true });
    void queue.enqueue({ text: "B-stale", silent: false });
    first.reject(new Error("boom-1"));
    expect((await p1).status).toBe("failed");
    expect(queue.getState().pendingPayload).toEqual({ text: "B-stale", silent: false });

    // Enqueue C while idle: must merge B->C (inheriting silent:false) and NEVER replay B after C succeeds!
    const pC = await queue.enqueue({ text: "C-newer", silent: true });
    expect(pC).toEqual({ ok: true, status: "succeeded", value: "ack:C-newer" });
    expect(calls).toEqual([
      { text: "A", silent: true },
      { text: "C-newer", silent: false },
    ]);
    expect(queue.getState().hasPending).toBe(false);

    // Now test failed flush(): first seed pending via a failing flight, then fail flush() and confirm dirty payload is restored.
    let shouldFail = true;
    const flushCalls: string[] = [];
    const flushQueue = new SingleFlightSaveQueue<string, string>({
      initialKey: "doc_flush_fail",
      execute: (payload) => {
        flushCalls.push(payload);
        if (shouldFail) return Promise.reject(new Error("offline"));
        return Promise.resolve(`ok:${payload}`);
      },
    });
    const f1 = flushQueue.enqueue("initial");
    void flushQueue.enqueue("dirty-v2");
    expect((await f1).status).toBe("failed");
    expect(flushQueue.getState().pendingPayload).toBe("dirty-v2");

    const f2 = await flushQueue.flush();
    expect(f2.status).toBe("failed");
    expect(flushQueue.getState()).toMatchObject({ inFlight: false, hasPending: true, pendingPayload: "dirty-v2" });

    shouldFail = false;
    const f3 = await flushQueue.flush();
    expect(f3).toEqual({ ok: true, status: "succeeded", value: "ok:dirty-v2" });
    expect(flushCalls).toEqual(["initial", "dirty-v2", "dirty-v2"]);
    expect(flushQueue.getState().hasPending).toBe(false);

    // Silence unused retryGate
    retryGate.resolve("unused");
  });

  test("Review #10 P1-2: restores merged pending dirty draft if an idle enqueue following a prior failure also fails", async () => {
    let failCount = 2;
    const calls: Array<{ readonly text: string; readonly silent: boolean }> = [];
    const queue = new SingleFlightSaveQueue<{ readonly text: string; readonly silent: boolean }, string>({
      initialKey: "doc_fail_twice",
      execute: (payload) => {
        calls.push(payload);
        if (failCount > 0) {
          failCount -= 1;
          return Promise.reject(new Error("still offline"));
        }
        return Promise.resolve(`ok:${payload.text}`);
      },
      mergePending: (existing, incoming) => ({
        text: incoming.text,
        silent: existing.silent && incoming.silent,
      }),
    });

    const p1 = queue.enqueue({ text: "A", silent: true });
    void queue.enqueue({ text: "B-dirty", silent: false });
    expect((await p1).status).toBe("failed");
    expect(queue.getState().pendingPayload).toEqual({ text: "B-dirty", silent: false });

    // Idle enqueue(C) merges B->C and also fails: merged C MUST stay in pending, not be dropped!
    const p2 = await queue.enqueue({ text: "C-dirty", silent: true });
    expect(p2.status).toBe("failed");
    expect(queue.getState()).toMatchObject({
      inFlight: false,
      hasPending: true,
      pendingPayload: { text: "C-dirty", silent: false },
    });

    const p3 = await queue.flush();
    expect(p3).toEqual({ ok: true, status: "succeeded", value: "ok:C-dirty" });
    expect(calls).toEqual([
      { text: "A", silent: true },
      { text: "C-dirty", silent: false },
      { text: "C-dirty", silent: false },
    ]);
  });

  test("flush returns idle when queue is empty and waits for active flight otherwise", async () => {
    const gate = createDeferred<string>();
    const queue = new SingleFlightSaveQueue<string, string>({
      initialKey: "doc_flush",
      execute: () => gate.promise,
    });

    expect(await queue.flush()).toEqual({ ok: true, status: "idle" });

    const active = queue.enqueue("a");
    const flushing = queue.flush();
    expect(flushing).toBe(active);
    gate.resolve("done");
    expect(await flushing).toEqual({ ok: true, status: "succeeded", value: "done" });
  });

  test("cancel and reset prevent stale completions from mutating state or running follow-ups", async () => {
    const first = createDeferred<string>();
    const second = createDeferred<string>();
    const calls: string[] = [];
    const settled: Array<string | null> = [];

    const queue = new SingleFlightSaveQueue<string, string>({
      initialKey: "doc_a",
      execute: (payload) => {
        calls.push(payload);
        return calls.length === 1 ? first.promise : second.promise;
      },
      onSettled: (key) => settled.push(key),
    });

    const pCancelled = queue.enqueue("a1");
    void queue.enqueue("a2");
    queue.cancel();
    expect(queue.getState()).toMatchObject({ inFlight: false, hasPending: false, key: "doc_a" });
    first.resolve("late-a1");
    expect(await pCancelled).toEqual({ ok: false, status: "cancelled" });
    expect(calls).toEqual(["a1"]);
    expect(settled).toEqual([]);

    const pSuperseded = queue.enqueue("a3");
    queue.reset("doc_b");
    expect(queue.getState()).toMatchObject({ key: "doc_b", inFlight: false, hasPending: false });
    second.resolve("late-a3");
    expect(await pSuperseded).toEqual({ ok: false, status: "superseded" });
    expect(settled).toEqual([]);

    queue.dispose();
    expect(await queue.enqueue("b1")).toEqual({ ok: false, status: "cancelled" });
    expect(await queue.flush()).toEqual({ ok: false, status: "cancelled" });
    queue.activate();
    expect(queue.getState().disposed).toBe(false);
  });

  test("clearPending drops queued payload without aborting active flight", async () => {
    const gate = createDeferred<string>();
    const calls: string[] = [];
    const queue = new SingleFlightSaveQueue<string, string>({
      initialKey: "doc_clear",
      execute: (payload) => {
        calls.push(payload);
        return gate.promise;
      },
    });

    const p1 = queue.enqueue("keep");
    void queue.enqueue("discard");
    queue.clearPending();
    expect(queue.getState()).toMatchObject({ inFlight: true, hasPending: false });

    gate.resolve("saved-keep");
    expect(await p1).toEqual({ ok: true, status: "succeeded", value: "saved-keep" });
    expect(calls).toEqual(["keep"]);
  });
});

describe("shouldClearDraftAfterSettlement", () => {
  test("clears draft only on acknowledged, non-conflicted, matching latest content", () => {
    const base = {
      succeeded: true,
      queued: false,
      superseded: false,
      cancelled: false,
      hasConflict: false,
      sameScope: true,
      savedContent: "hello",
      latestContent: "hello",
      draftContent: "hello",
    };

    expect(shouldClearDraftAfterSettlement(base)).toBe(true);
    expect(shouldClearDraftAfterSettlement({ ...base, succeeded: false })).toBe(false);
    expect(shouldClearDraftAfterSettlement({ ...base, queued: true })).toBe(false);
    expect(shouldClearDraftAfterSettlement({ ...base, superseded: true })).toBe(false);
    expect(shouldClearDraftAfterSettlement({ ...base, cancelled: true })).toBe(false);
    expect(shouldClearDraftAfterSettlement({ ...base, hasConflict: true })).toBe(false);
    expect(shouldClearDraftAfterSettlement({ ...base, sameScope: false })).toBe(false);
    expect(shouldClearDraftAfterSettlement({ ...base, latestContent: "hello world" })).toBe(false);
    expect(shouldClearDraftAfterSettlement({ ...base, draftContent: "drifted" })).toBe(false);
    expect(shouldClearDraftAfterSettlement({ ...base, draftContent: undefined })).toBe(true);
  });
});
