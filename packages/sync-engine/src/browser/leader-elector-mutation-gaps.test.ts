import { describe, expect, test } from "bun:test";
import {
  LEADER_CHANNEL_PREFIX,
  WebLocksLeaderElector,
  type WebLockManagerLike,
} from "./leader-elector.ts";

describe("leader-elector mutation gaps", () => {
  test("resolves default navigator.locks, BroadcastChannel, and window lifecycle target when options are omitted", async () => {
    const prevNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    const prevBc = Object.getOwnPropertyDescriptor(globalThis, "BroadcastChannel");
    const prevWin = Object.getOwnPropertyDescriptor(globalThis, "window");

    try {
      // 1. navigator === undefined -> single-tab fallback becomes leader immediately
      Object.defineProperty(globalThis, "navigator", { value: undefined, configurable: true });
      Object.defineProperty(globalThis, "BroadcastChannel", { value: undefined, configurable: true });
      Object.defineProperty(globalThis, "window", { value: undefined, configurable: true });

      const noEnvElector = new WebLocksLeaderElector({ namespace: "ns_no_env" });
      await noEnvElector.start(() => undefined);
      expect(noEnvElector.isLeader).toBe(true);
      noEnvElector.broadcast({ type: "sync_poke", sourceClientId: "cli_test" });
      await noEnvElector.release();
      expect(noEnvElector.isLeader).toBe(false);

      // 2. navigator present with locks: undefined -> fallback becomes leader
      Object.defineProperty(globalThis, "navigator", {
        value: { locks: undefined },
        configurable: true,
      });
      const undefLocksElector = new WebLocksLeaderElector({ namespace: "ns_undef_locks" });
      await undefLocksElector.start(() => undefined);
      expect(undefLocksElector.isLeader).toBe(true);
      await undefLocksElector.release();

      // 3. Default locks, BroadcastChannel, and window lifecycle target all wired when present
      let lockRequestCalls = 0;
      const defaultLocks: WebLockManagerLike = {
        request(_name, _options, callback) {
          lockRequestCalls += 1;
          return callback({ name: "default" });
        },
      };

      const posted: Array<{ readonly channel: string; readonly data: unknown }> = [];
      const listeners = new Map<string, Set<() => void>>();
      class FakeBroadcastChannel {
        onmessage: ((ev: { readonly data: unknown }) => void) | null = null;
        constructor(private readonly name: string) {}
        postMessage(data: unknown): void {
          posted.push({ channel: this.name, data });
        }
        close(): void {
          this.onmessage = null;
        }
      }
      const fakeWindow = {
        addEventListener(type: string, listener: () => void) {
          let set = listeners.get(type);
          if (!set) {
            set = new Set();
            listeners.set(type, set);
          }
          set.add(listener);
        },
        removeEventListener(type: string, listener: () => void) {
          listeners.get(type)?.delete(listener);
        },
      };

      Object.defineProperty(globalThis, "navigator", {
        value: { locks: defaultLocks },
        configurable: true,
      });
      Object.defineProperty(globalThis, "BroadcastChannel", {
        value: FakeBroadcastChannel,
        configurable: true,
      });
      Object.defineProperty(globalThis, "window", {
        value: fakeWindow,
        configurable: true,
      });

      const fullDefaultElector = new WebLocksLeaderElector({ namespace: "ns_full_default" });
      await fullDefaultElector.start(() => undefined);
      expect(lockRequestCalls).toBe(1);
      expect(listeners.get("pagehide")?.size).toBe(1);
      expect(listeners.get("pageshow")?.size).toBe(1);
      fullDefaultElector.broadcast({ type: "sync_poke", sourceClientId: "cli_test" });
      expect(posted).toEqual([
        {
          channel: `${LEADER_CHANNEL_PREFIX}ns_full_default`,
          data: { type: "sync_poke", sourceClientId: "cli_test" },
        },
      ]);
      await fullDefaultElector.release();
      expect(listeners.get("pagehide")?.size).toBe(0);
      expect(listeners.get("pageshow")?.size).toBe(0);
    } finally {
      if (prevNav) Object.defineProperty(globalThis, "navigator", prevNav);
      else delete (globalThis as { navigator?: unknown }).navigator;
      if (prevBc) Object.defineProperty(globalThis, "BroadcastChannel", prevBc);
      else delete (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;
      if (prevWin) Object.defineProperty(globalThis, "window", prevWin);
      else delete (globalThis as { window?: unknown }).window;
    }
  });

  test("stale epoch callbacks from probe and queued requests never hijack leadership or clear active queued lock", async () => {
    // A. Probe callback invokes with lock=null on epoch 1 AFTER epoch 2 has started -> must not queue epoch 1 request
    let staleProbeCb: ((lock: unknown) => Promise<unknown>) | undefined;
    let totalRequests = 0;
    const locksA: WebLockManagerLike = {
      request<T>(
        _name: string,
        options: { readonly signal?: AbortSignal; readonly ifAvailable?: boolean },
        callback: (lock: unknown) => Promise<T>,
      ): Promise<T> {
        totalRequests += 1;
        if (totalRequests === 1 && options.ifAvailable) {
          // Simulate a delayed callback settling after the outer promise returned (restart race)
          staleProbeCb = (lock) => callback(lock);
          return Promise.resolve(undefined as T);
        }
        return callback({ name: "active" });
      },
    };
    const electorA = new WebLocksLeaderElector({
      namespace: "ns_stale_probe",
      locks: locksA,
      broadcastChannelFactory: null,
      lifecycleTarget: null,
    });
    const changesA: boolean[] = [];
    await electorA.start((isLeader) => changesA.push(isLeader));
    // Re-start bumps epoch to 2 while started remains true
    await electorA.start((isLeader) => changesA.push(isLeader));
    expect(totalRequests).toBe(2);
    // Fire stale epoch-1 probe callback with lock=null -> startQueuedRequest must bail without calling request #3
    if (staleProbeCb) {
      await staleProbeCb(null);
      // Also fire stale epoch-1 probe callback with a non-null lock -> must not steal leadership
      await staleProbeCb({ name: "stale_non_null" });
    }
    expect(totalRequests).toBe(2);
    expect(electorA.isLeader).toBe(true);
    await electorA.release();

    // B. Queued request callback fires after epoch bumped while started=true -> must not call onLeaderChange(true)
    let delayedQueuedCb: (() => Promise<unknown>) | undefined;
    let reqCountB = 0;
    const locksB: WebLockManagerLike = {
      request<T>(
        _name: string,
        options: { readonly signal?: AbortSignal; readonly ifAvailable?: boolean },
        callback: (lock: unknown) => Promise<T>,
      ): Promise<T> {
        reqCountB += 1;
        if (options.ifAvailable && reqCountB === 1) {
          return callback(null);
        }
        if (!options.ifAvailable && reqCountB === 2) {
          delayedQueuedCb = () => callback({ name: "stale_queued" });
          return Promise.resolve(undefined as T);
        }
        return callback({ name: "epoch2" });
      },
    };
    const electorB = new WebLocksLeaderElector({
      namespace: "ns_stale_queued",
      locks: locksB,
      broadcastChannelFactory: null,
      lifecycleTarget: null,
    });
    const changesB: boolean[] = [];
    await electorB.start((isLeader) => changesB.push(isLeader));
    // Re-start bumps epoch to 2 while started stays true
    await electorB.start((isLeader) => changesB.push(isLeader));
    changesB.length = 0;
    if (delayedQueuedCb) {
      await delayedQueuedCb();
    }
    expect(changesB).toEqual([]);
    await electorB.release();

    // C. When first probe hands off to queue, probe's finally must NOT clear the active queued lock hold
    const queueRef: { signal: AbortSignal | undefined } = { signal: undefined };
    let queuedAcquired!: () => void;
    const queuedAcquiredPromise = new Promise<void>((resolve) => {
      queuedAcquired = resolve;
    });
    const locksC: WebLockManagerLike = {
      request<T>(
        _name: string,
        options: { readonly signal?: AbortSignal; readonly ifAvailable?: boolean },
        callback: (lock: unknown) => Promise<T>,
      ): Promise<T> {
        if (options.ifAvailable) {
          return callback(null);
        }
        queueRef.signal = options.signal;
        return new Promise<T>((resolve, reject) => {
          queuedAcquired();
          void callback({ name: "queued_leader" }).then(resolve, reject);
        });
      },
    };
    const electorC = new WebLocksLeaderElector({
      namespace: "ns_handoff",
      locks: locksC,
      broadcastChannelFactory: null,
      lifecycleTarget: null,
    });
    await electorC.start(() => undefined);
    await queuedAcquiredPromise;
    await Promise.resolve();
    expect(electorC.isLeader).toBe(true);
    expect(queueRef.signal?.aborted).toBe(false);
    await electorC.release();
    expect(queueRef.signal?.aborted).toBe(true);
    expect(electorC.isLeader).toBe(false);

    // D. Releasing aborts the queued controller exactly once
    let abortCalls = 0;
    const abortRef: { signal: AbortSignal | undefined } = { signal: undefined };
    const electorD = new WebLocksLeaderElector({
      namespace: "ns_abort_once",
      locks: {
        request<T>(
          _name: string,
          options: { readonly signal?: AbortSignal; readonly ifAvailable?: boolean },
          callback: (lock: unknown) => Promise<T>,
        ): Promise<T> {
          if (options.ifAvailable) return callback(null);
          abortRef.signal = options.signal;
          return new Promise<T>((_resolve, reject) => {
            options.signal?.addEventListener("abort", () => {
              abortCalls += 1;
              const err = new Error("Aborted");
              err.name = "AbortError";
              reject(err);
            });
          });
        },
      },
      broadcastChannelFactory: null,
      lifecycleTarget: null,
    });
    await electorD.start(() => undefined);
    expect(abortRef.signal?.aborted).toBe(false);
    await electorD.release();
    expect(abortCalls).toBe(1);
    expect(abortRef.signal?.aborted).toBe(true);
  });
});
