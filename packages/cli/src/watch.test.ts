import { describe, expect, test } from "bun:test";
import {
  asWakeEventId,
  asWorkspaceId,
  SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME,
  type WakeEnvelope,
} from "@inkade/core";
import { isAbortError, type InkadeClient } from "@inkade/sdk";
import { defaultExecFileNoShell, executeNudge } from "./nudge.ts";
import { processWatchWakeEvent, startWatchBridge } from "./watch.ts";

function makeWake(): WakeEnvelope {
  const wakeId = asWakeEventId("wke_watch_abort_1");
  const createdAt = "2026-12-20T00:00:00.000Z";
  return {
    id: wakeId,
    workspaceId: asWorkspaceId("ws_default"),
    bindingId: null,
    target: { entityType: "document", entityId: "doc_1" },
    targetTitle: "Spec",
    commentId: null,
    rootWakeId: null,
    hop: 0,
    senderPrincipalId: null,
    targetTrashedAt: null,
    targetAdeKind: "codex",
    targetExternalThreadId: "thr_1",
    targetWorkspacePath: "/repo",
    targetTokenId: null,
    senderKind: "owner",
    senderName: "Owner",
    reason: "steering",
    summary: "Run",
    formattedPromptText: "Run check",
    sourcePayload: {
      kind: "inkade.wake.v2",
      wakeId,
      reason: "steering",
      senderKind: "owner",
      senderName: "Owner",
      senderPrincipalId: null,
      target: { entityType: "document", entityId: "doc_1" },
      targetTitle: "Spec",
      nodeId: null,
      commentId: null,
      bindingId: null,
      rootWakeId: null,
      hop: 0,
      summary: "Run",
      createdAt,
    },
    deliveryStatus: "pending",
    attemptCount: 0,
    lastError: null,
    createdAt,
    deliveredAt: null,
    ackedAt: null,
  };
}

describe("@inkade/cli watch & nudge cancellation", () => {
  test("startWatchBridge stop() removes external abort listener and aborts in-flight heartbeat", async () => {
    const profile = SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME.codex!;
    let removedAbortListeners = 0;
    let addedAbortListeners = 0;
    const listeners = new Set<EventListenerOrEventListenerObject>();
    const fakeController = new AbortController();
    const trackedSignal = fakeController.signal;
    const origAdd = trackedSignal.addEventListener.bind(trackedSignal);
    const origRemove = trackedSignal.removeEventListener.bind(trackedSignal);
    trackedSignal.addEventListener = (
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) => {
      if (type === "abort") {
        addedAbortListeners += 1;
        listeners.add(listener);
      }
      origAdd(type, listener, options);
    };
    trackedSignal.removeEventListener = (
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | EventListenerOptions,
    ) => {
      if (type === "abort") {
        removedAbortListeners += 1;
        listeners.delete(listener);
      }
      origRemove(type, listener, options);
    };

    let heartbeatSignal: AbortSignal | undefined;
    let sseSignal: AbortSignal | undefined;
    let offlineStatusReported: string | undefined;
    const watcher = startWatchBridge({
      baseUrl: "http://127.0.0.1:1",
      profile,
      sessionId: "thr_watch_1",
      signal: trackedSignal,
      heartbeatIntervalMs: 60_000,
      offlineHeartbeatTimeoutMs: 200,
      fetchImpl: (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("/sessions/heartbeat")) {
          const body = typeof init?.body === "string" ? (JSON.parse(init.body) as { status?: string }) : {};
          if (body.status === "offline") {
            offlineStatusReported = body.status;
            return Promise.resolve(new Response(JSON.stringify({ session: { status: "offline" } }), { status: 200 }));
          }
          heartbeatSignal = init?.signal ?? undefined;
        } else if (url.includes("/events")) {
          sseSignal = init?.signal ?? undefined;
        }
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(init.signal?.reason instanceof Error ? init.signal.reason : new Error("aborted"));
          });
        });
      },
    });

    await Bun.sleep(10);
    expect(addedAbortListeners).toBe(1);
    expect(listeners.size).toBe(1);
    watcher.stop();
    await watcher.done;

    expect(removedAbortListeners).toBe(1);
    expect(listeners.size).toBe(0);
    expect(heartbeatSignal?.aborted).toBe(true);
    expect(sseSignal?.aborted).toBe(true);
    expect(offlineStatusReported).toBe("offline");
  });

  test("executeNudge and processWatchWakeEvent propagate AbortSignal without sending post-abort ack", async () => {
    const profile = SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME.codex!;
    const ac = new AbortController();
    let seenSignal: AbortSignal | undefined;
    const pendingNudge = executeNudge({
      profile,
      wake: makeWake(),
      sessionId: "thr_1",
      signal: ac.signal,
      execFileImpl: (_file, _args, options) => {
        seenSignal = options.signal;
        return new Promise<{ stdout: string; stderr: string }>((_resolve, reject) => {
          options.signal?.addEventListener("abort", () => {
            reject(options.signal?.reason instanceof Error ? options.signal.reason : new Error("aborted"));
          });
        });
      },
    });
    ac.abort(new DOMException("stopped", "AbortError"));
    const nudgeErr = await pendingNudge.catch((e: unknown) => e);
    expect(seenSignal?.aborted).toBe(true);
    expect(isAbortError(nudgeErr)).toBe(true);

    const execAc = new AbortController();
    const execPromise = defaultExecFileNoShell(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], {
      signal: execAc.signal,
      timeout: 5_000,
      shell: false,
    });
    await Bun.sleep(20);
    execAc.abort();
    const realErr = await execPromise.catch((e: unknown) => e);
    expect(realErr).toBeInstanceOf(Error);

    let ackCalled = false;
    const watchAc = new AbortController();
    watchAc.abort();
    const res = await processWatchWakeEvent({
      wake: makeWake(),
      target: { profile, sessionId: "thr_1" },
      signal: watchAc.signal,
      executeNudgeFn: () => Promise.resolve({ executed: true }),
      client: {
        threadBindings: {
          ackWakeEvent: () => {
            ackCalled = true;
            return Promise.resolve(makeWake());
          },
        } as unknown as InkadeClient["threadBindings"],
      },
    });
    expect(res.action).toBe("ignored");
    expect(ackCalled).toBe(false);
  });
});
