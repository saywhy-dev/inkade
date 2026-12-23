import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { InkadeEvent } from "@inkade/core";
import { DEFAULT_WORKSPACE_ID } from "@inkade/db";
import type { SseSubscriber } from "../../realtime/sse-hub.ts";
import { createTestApp, makeOwnerPrincipal, registerAutoCleanup } from "../../test/harness.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { MAX_STAGED_REPLAY_EVENTS, registerRealtimeRoutes } from "./realtime.ts";

registerAutoCleanup();

interface ParsedSseFrame {
  readonly event: string | null;
  readonly data: Record<string, unknown>;
}

async function readSseFramesUntil(
  response: Response,
  stopWhen: (frames: ParsedSseFrame[]) => boolean,
  timeoutMs = 3_000,
): Promise<ParsedSseFrame[]> {
  const frames: ParsedSseFrame[] = [];
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && !stopWhen(frames)) {
    const chunk = await Promise.race([
      reader.read(),
      Bun.sleep(Math.max(1, deadline - Date.now())).then(() => null),
    ]);
    if (chunk === null || chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    let boundary = buffer.indexOf("\n\n");
    while (boundary >= 0) {
      const raw = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      boundary = buffer.indexOf("\n\n");
      const eventLine = raw.split("\n").find((line) => line.startsWith("event:"));
      const dataLine = raw.split("\n").find((line) => line.startsWith("data:"));
      if (!dataLine) continue;
      frames.push({
        event: eventLine ? eventLine.slice("event:".length).trim() : null,
        data: JSON.parse(dataLine.slice("data:".length).trim()) as Record<string, unknown>,
      });
    }
  }
  await reader.cancel();
  return frames;
}

function createScopedRealtimeApp(
  instance: Awaited<ReturnType<typeof createTestApp>>["instance"],
  maxStagedReplayEvents?: number,
): Hono<InkadeAppEnv> {
  const app = new Hono<InkadeAppEnv>();
  const owner = makeOwnerPrincipal();
  app.use("*", async (c, next) => {
    c.set("principal", owner);
    await next();
  });
  registerRealtimeRoutes(app, {
    sseHub: instance.sseHub,
    kernel: instance.kernel,
    services: instance.services,
    ...(maxStagedReplayEvents !== undefined ? { maxStagedReplayEvents } : {}),
  });
  return app;
}

function syncEpochOf(frame: ParsedSseFrame): string | undefined {
  const payload = frame.data.payload as { syncEpoch?: string } | undefined;
  return payload?.syncEpoch;
}

describe("SSE replay cleanup", () => {
  test("exports bounded MAX_STAGED_REPLAY_EVENTS default", () => {
    expect(MAX_STAGED_REPLAY_EVENTS).toBe(500);
  });

  test("releases replay window and subscription when scope filtering throws", async () => {
    const { instance } = await createTestApp({ prefix: "inkade-sse-cleanup-", inMemory: true });
    const hub = instance.sseHub;
    const originalOpen = hub.openReplayWindow.bind(hub);
    const originalSubscribe = hub.subscribe.bind(hub);
    let closed = 0;
    let unsubscribed = 0;

    hub.openReplayWindow = (...args) => {
      const window = originalOpen(...args);
      const originalClose = window.close.bind(window);
      window.close = () => {
        closed += 1;
        originalClose();
      };
      return window;
    };
    hub.subscribe = (...args) => {
      const unsubscribe = originalSubscribe(...args);
      return () => {
        unsubscribed += 1;
        unsubscribe();
      };
    };
    hub.filterEventsForScope = () => Promise.reject(new Error("scope filter exploded"));

    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), 1_500);
    try {
      const response = await instance.app.request("http://localhost/api/v1/events", {
        headers: { "Last-Event-ID": "0" },
        signal: controller.signal,
      });
      try {
        await response.arrayBuffer();
      } catch (err) {
        expect(err).toBeInstanceOf(Error);
      }
    } finally {
      clearTimeout(abortTimer);
      controller.abort();
    }

    expect(closed).toBeGreaterThan(0);
    expect(unsubscribed).toBeGreaterThan(0);
  });

  test("emits sync.gap and drops staged queue when live events exceed maxStagedReplayEvents during replay", async () => {
    const { instance } = await createTestApp({ prefix: "inkade-sse-staged-cap-", inMemory: true });
    const app = createScopedRealtimeApp(instance, 3);
    const hub = instance.sseHub;
    const boundFilter = hub.filterEventsForScope.bind(hub);
    const capturedSubscribers: SseSubscriber[] = [];
    const boundSubscribe = hub.subscribe.bind(hub);
    hub.subscribe = (subscriber) => {
      capturedSubscribers.push(subscriber);
      return boundSubscribe(subscriber);
    };

    const historyEvt = hub.publish({
      type: "sync.poke",
      workspaceId: DEFAULT_WORKSPACE_ID,
      spaceId: null,
      actorType: "human",
      payload: { syncSeq: 1, syncEpoch: "evt_history_cap", reason: "sync_push" },
    });

    hub.filterEventsForScope = async (...args) => {
      const subscriber = capturedSubscribers[0]!;
      // Deliver 4 staged live events directly while replaying=true to exceed the cap of 3 deterministically.
      for (let i = 1; i <= 4; i += 1) {
        const liveEvt: InkadeEvent = {
          ...historyEvt,
          seq: historyEvt.seq + i,
          eventId: `evt_overflow_${i}`,
          payload: { syncSeq: i + 1, syncEpoch: `evt_overflow_${i}`, reason: "sync_push" },
        } as InkadeEvent;
        await subscriber.send(liveEvt);
      }
      return boundFilter(...args);
    };

    const controller = new AbortController();
    try {
      const response = await app.request("http://localhost/events", {
        headers: { "Last-Event-ID": "0" },
        signal: controller.signal,
      });
      expect(response.status).toBe(200);
      const frames = await readSseFramesUntil(response, (seen) =>
        seen.some((frame) => frame.event === "sync.gap"),
      );
      const gapFrame = frames.find((frame) => frame.event === "sync.gap");
      expect(gapFrame).toBeDefined();
      expect(gapFrame?.data.fromSeq).toBe(historyEvt.seq + 1);
      expect(frames.some((frame) => syncEpochOf(frame) === "evt_history_cap")).toBe(true);
      expect(frames.some((frame) => syncEpochOf(frame)?.startsWith("evt_overflow_"))).toBe(false);
    } finally {
      controller.abort();
      Reflect.deleteProperty(hub, "filterEventsForScope");
      Reflect.deleteProperty(hub, "subscribe");
    }
  });

  test("lowers sync.gap fromSeq when an earlier seq arrives after replay staging overflow", async () => {
    const { instance } = await createTestApp({ prefix: "inkade-sse-staged-min-", inMemory: true });
    const app = createScopedRealtimeApp(instance, 1);
    const hub = instance.sseHub;
    const boundFilter = hub.filterEventsForScope.bind(hub);
    const capturedSubscribers: SseSubscriber[] = [];
    const boundSubscribe = hub.subscribe.bind(hub);
    hub.subscribe = (subscriber) => {
      capturedSubscribers.push(subscriber);
      return boundSubscribe(subscriber);
    };

    const historyEvt = hub.publish({
      type: "sync.poke",
      workspaceId: DEFAULT_WORKSPACE_ID,
      spaceId: null,
      actorType: "human",
      payload: { syncSeq: 1, syncEpoch: "evt_history_min", reason: "sync_push" },
    });

    hub.filterEventsForScope = async (...args) => {
      const subscriber = capturedSubscribers[0]!;
      const seqs = [historyEvt.seq + 10, historyEvt.seq + 8, historyEvt.seq + 5, historyEvt.seq + 9];
      for (let i = 0; i < seqs.length; i += 1) {
        const liveEvt: InkadeEvent = {
          ...historyEvt,
          seq: seqs[i]!,
          eventId: `evt_min_${i}`,
          payload: { syncSeq: seqs[i]!, syncEpoch: `evt_min_${i}`, reason: "sync_push" },
        } as InkadeEvent;
        await subscriber.send(liveEvt);
      }
      return boundFilter(...args);
    };

    const controller = new AbortController();
    try {
      const response = await app.request("http://localhost/events", {
        headers: { "Last-Event-ID": "0" },
        signal: controller.signal,
      });
      expect(response.status).toBe(200);
      const frames = await readSseFramesUntil(response, (seen) =>
        seen.some((frame) => frame.event === "sync.gap"),
      );
      const gapFrame = frames.find((frame) => frame.event === "sync.gap");
      expect(gapFrame?.data.fromSeq).toBe(historyEvt.seq + 5);
    } finally {
      controller.abort();
      Reflect.deleteProperty(hub, "filterEventsForScope");
      Reflect.deleteProperty(hub, "subscribe");
    }
  });

  test("deduplicates replay vs staged events by eventId so transient events sharing seq are preserved", async () => {
    const { instance } = await createTestApp({ prefix: "inkade-sse-eventid-dedupe-", inMemory: true });
    const app = createScopedRealtimeApp(instance, 10);
    const hub = instance.sseHub;
    const boundFilter = hub.filterEventsForScope.bind(hub);
    const boundSubscribe = hub.subscribe.bind(hub);
    const capturedSubscribers: SseSubscriber[] = [];
    hub.subscribe = (subscriber) => {
      capturedSubscribers.push(subscriber);
      return boundSubscribe(subscriber);
    };

    const historyEvt = hub.publish({
      type: "sync.poke",
      workspaceId: DEFAULT_WORKSPACE_ID,
      spaceId: null,
      actorType: "human",
      payload: { syncSeq: 1, syncEpoch: "evt_persistent_seq1", reason: "sync_push" },
    });

    let transientId = "";
    hub.filterEventsForScope = async (...args) => {
      const subscriber = capturedSubscribers[0]!;
      // True duplicate sharing the exact same eventId must be dropped.
      await subscriber.send(historyEvt);
      // Transient event shares the exact same seq as historyEvt, but has a distinct eventId.
      const transientEvt = hub.publish(
        {
          type: "sync.poke",
          workspaceId: DEFAULT_WORKSPACE_ID,
          spaceId: null,
          actorType: "human",
          payload: { syncSeq: 1, syncEpoch: "evt_transient_same_seq", reason: "sync_push" },
        },
        { transient: true },
      );
      expect(transientEvt.seq).toBe(historyEvt.seq);
      expect(transientEvt.eventId).not.toBe(historyEvt.eventId);
      transientId = transientEvt.eventId;
      return boundFilter(...args);
    };

    const controller = new AbortController();
    try {
      const response = await app.request("http://localhost/events", {
        headers: { "Last-Event-ID": "0" },
        signal: controller.signal,
      });
      expect(response.status).toBe(200);
      const frames = await readSseFramesUntil(response, (seen) =>
        seen.some((frame) => syncEpochOf(frame) === "evt_transient_same_seq"),
      );
      const epochs = frames.map(syncEpochOf);
      expect(epochs.filter((epoch) => epoch === "evt_persistent_seq1")).toHaveLength(1);
      expect(epochs.filter((epoch) => epoch === "evt_transient_same_seq")).toHaveLength(1);
      expect(frames.find((frame) => frame.data.eventId === transientId)).toBeDefined();
    } finally {
      controller.abort();
      Reflect.deleteProperty(hub, "filterEventsForScope");
      Reflect.deleteProperty(hub, "subscribe");
    }
  });
});
