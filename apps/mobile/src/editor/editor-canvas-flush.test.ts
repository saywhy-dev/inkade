import { describe, expect, test } from "bun:test";
import {
  CANVAS_FLUSH_ACK_TIMEOUT_MS,
  createCanvasFlushLedger,
  type CanvasFlushMessage,
} from "./editor-canvas-flush.ts";

interface FakeTimers {
  readonly schedule: (callback: () => void, delayMs: number) => number;
  readonly cancel: (handle: number) => void;
  readonly pendingCount: () => number;
  readonly runAll: () => void;
}

function createFakeTimers(): FakeTimers {
  let nextHandle = 1;
  const timers = new Map<number, () => void>();
  return {
    schedule: (callback) => {
      const handle = nextHandle++;
      timers.set(handle, callback);
      return handle;
    },
    cancel: (handle) => {
      timers.delete(handle);
    },
    pendingCount: () => timers.size,
    runAll: () => {
      const callbacks = [...timers.values()];
      timers.clear();
      for (const callback of callbacks) callback();
    },
  };
}

function createLedger(
  options: {
    readonly maxPending?: number;
    readonly onTimeout?: (info: { readonly requestId: string; readonly reason?: string | undefined }) => void;
  } = {},
) {
  const timers = createFakeTimers();
  const sent: CanvasFlushMessage[] = [];
  const ledger = createCanvasFlushLedger({
    send: (message) => sent.push(message),
    schedule: timers.schedule,
    cancel: timers.cancel,
    ...(options.maxPending !== undefined ? { maxPending: options.maxPending } : {}),
    ...(options.onTimeout ? { onTimeout: options.onTimeout } : {}),
  });
  return { ledger, timers, sent };
}

describe("canvas flush ledger (S12-P2-5)", () => {
  test("posts flush_now and resolves true once the canvas acks", async () => {
    const { ledger, timers, sent } = createLedger();

    const acked = ledger.request("navigate_back");
    expect(sent).toEqual([{ kind: "flush_now", requestId: "navigate_back_1" }]);
    expect(timers.pendingCount()).toBe(1);

    ledger.acknowledge("navigate_back_1");
    expect(await acked).toBe(true);
    expect(timers.pendingCount()).toBe(0);
    expect(ledger.pendingCount()).toBe(0);
  });

  test("resolves false after the 250ms ack timeout instead of hanging the exit path", async () => {
    const { ledger, timers } = createLedger();

    const acked = ledger.request();
    expect(timers.pendingCount()).toBe(1);

    timers.runAll();
    expect(await acked).toBe(false);
    expect(ledger.pendingCount()).toBe(0);
  });

  test("exposes the ack timeout constant used by the WebView host", () => {
    expect(CANVAS_FLUSH_ACK_TIMEOUT_MS).toBe(250);
  });

  test("settling on WebView reload/unmount resolves pending promises instead of dropping them", async () => {
    const { ledger, timers } = createLedger();

    const first = ledger.request("appstate_background");
    const second = ledger.request("navigate_back");
    expect(ledger.pendingCount()).toBe(2);

    ledger.settleAll(false);

    expect(await first).toBe(false);
    expect(await second).toBe(false);
    expect(ledger.pendingCount()).toBe(0);
    // Timers are cancelled so a late timeout cannot settle an already-resolved promise.
    expect(timers.pendingCount()).toBe(0);
  });

  test("bounds the ledger by settling the oldest unacked request with false", async () => {
    const { ledger } = createLedger({ maxPending: 2 });

    const first = ledger.request("appstate_background");
    const second = ledger.request("appstate_background");
    const third = ledger.request("appstate_background");

    expect(ledger.pendingCount()).toBe(2);
    expect(await first).toBe(false);
    expect(second).toBeInstanceOf(Promise);
    expect(third).toBeInstanceOf(Promise);

    ledger.acknowledge("appstate_background_2");
    ledger.acknowledge("appstate_background_3");
    expect(await second).toBe(true);
    expect(await third).toBe(true);
  });

  test("ignores unknown or already-settled ack ids", async () => {
    const { ledger } = createLedger();

    const acked = ledger.request("done_edit");
    ledger.acknowledge("done_edit_1");
    ledger.acknowledge("done_edit_1");
    ledger.acknowledge("unknown_9");

    expect(await acked).toBe(true);
    expect(ledger.pendingCount()).toBe(0);
  });

  test("fires onTimeout strictly on timer expiry and never on settleAll, acknowledge, or overflow eviction", async () => {
    const timeouts: Array<{ readonly requestId: string; readonly reason?: string | undefined }> = [];
    const { ledger, timers } = createLedger({
      maxPending: 2,
      onTimeout: (info) => timeouts.push(info),
    });

    // Overflow eviction resolves false without calling onTimeout
    const evicted = ledger.request("appstate_background");
    const acked = ledger.request("done_edit");
    const settled = ledger.request("navigate_back");
    expect(await evicted).toBe(false);
    expect(timeouts).toEqual([]);

    // Explicit ack cancels timer without calling onTimeout
    ledger.acknowledge("done_edit_2");
    expect(await acked).toBe(true);
    expect(timeouts).toEqual([]);

    // Teardown settleAll(false) cancels timer without calling onTimeout
    ledger.settleAll(false);
    expect(await settled).toBe(false);
    expect(timeouts).toEqual([]);

    // Real timer expiry fires onTimeout once with requestId and reason
    const timedOutWithReason = ledger.request("dirty_probe");
    const timedOutWithoutReason = ledger.request();
    timers.runAll();
    expect(await timedOutWithReason).toBe(false);
    expect(await timedOutWithoutReason).toBe(false);
    expect(timeouts).toEqual([
      { requestId: "dirty_probe_4", reason: "dirty_probe" },
      { requestId: "flush_5" },
    ]);
  });

  test("resolves false on ok:false flush_ack and ignores acks with mismatched generation or documentId", async () => {
    const { ledger, sent } = createLedger();

    const rejected = ledger.request("done_edit", { generation: 2, documentId: "doc_a" });
    expect(sent[0]).toEqual({ kind: "flush_now", requestId: "done_edit_1_g2" });
    ledger.acknowledge("done_edit_1_g2", false, { generation: 2, documentId: "doc_a" });
    expect(await rejected).toBe(false);

    const scoped = ledger.request("navigate_back", { generation: 3, documentId: "doc_b" });
    ledger.acknowledge("navigate_back_2_g3", true, { generation: 2, documentId: "doc_b" });
    ledger.acknowledge("navigate_back_2_g3", true, { generation: 3, documentId: "doc_a" });
    expect(ledger.pendingCount()).toBe(1);

    ledger.acknowledge("navigate_back_2_g3", true, { generation: 3, documentId: "doc_b" });
    expect(await scoped).toBe(true);
    expect(ledger.pendingCount()).toBe(0);
  });
});
