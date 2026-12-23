import { describe, expect, test } from "bun:test";
import { asEventId, asSpaceId, type InkadeEvent } from "@inkade/core";
import { InkadeApiError } from "./errors.ts";
import type { FetchLike } from "./http-transport.ts";
import {
  DEFAULT_SSE_CONNECT_TIMEOUT_MS,
  DEFAULT_SSE_IDLE_TIMEOUT_MS,
  subscribeInkadeEvents,
} from "./sse.ts";
import {
  apiErrorResponse,
  jsonResponse,
  makeTestEventBase,
  waitForCondition,
} from "./test-helpers/index.ts";

const BASE_URL = "http://127.0.0.1:3456";

const sampleEvent: InkadeEvent<"entity.changed"> = {
  ...makeTestEventBase({
    eventId: asEventId("evt_1"),
    spaceId: asSpaceId("spc_inbox"),
    actorType: "human",
  }),
  type: "entity.changed",
  payload: { entity: "space", action: "created", entityId: "spc_new", entitySubtype: null, target: null, relatedDocumentId: null, commentId: null, taskId: null, projectId: null, targetTokenId: null, targetUserId: null, meta: null },
};

function apiErrorWithHeaders(
  status: number,
  code: string,
  message: string,
  headers: Record<string, string>,
): Response {
  return jsonResponse({ error: { code, message } }, status, headers);
}

/** A 200 SSE response that emits one event and stays open, so no reconnect races the assertion. */
function openEventStream(): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(`id: 1\ndata: ${JSON.stringify(sampleEvent)}\n\n`));
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

/** A 200 SSE response whose body ends immediately (buffering proxy / graceful restart shape). */
function immediatelyClosedEventStream(): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
}

describe("packages/sdk SSE auth fatal vs retryable handling", () => {
  test("403 is fatal immediately: onError + onFatal once, no reconnect", async () => {
    let calls = 0;
    const errors: unknown[] = [];
    const fatals: InkadeApiError[] = [];
    const reconnects: number[] = [];
    const fetchFn: FetchLike = () => {
      calls += 1;
      return Promise.resolve(apiErrorResponse(403, "FORBIDDEN", "Scope denied"));
    };

    const sub = subscribeInkadeEvents(
      { baseUrl: BASE_URL, fetch: fetchFn },
      {
        onEvent: () => {},
        onError: (error) => errors.push(error),
        onFatal: (error) => fatals.push(error),
        onReconnect: (attempt) => reconnects.push(attempt),
      },
    );
    await waitForCondition(() => fatals.length === 1, { label: "fatal SSE error" });
    sub.unsubscribe();

    expect(calls).toBe(1);
    expect(errors).toHaveLength(1);
    expect(fatals).toHaveLength(1);
    expect(fatals[0]?.status).toBe(403);
    expect(reconnects).toEqual([]);
  });

  test("transient 401 retries with backoff and recovers on the next attempt", async () => {
    let calls = 0;
    const opens: number[] = [];
    const fatals: InkadeApiError[] = [];
    const received: InkadeEvent[] = [];
    const fetchFn: FetchLike = () => {
      calls += 1;
      if (calls === 1) {
        return Promise.resolve(apiErrorResponse(401, "UNAUTHORIZED", "Token expired"));
      }
      return Promise.resolve(openEventStream());
    };

    const sub = subscribeInkadeEvents(
      { baseUrl: BASE_URL, fetch: fetchFn, initialRetryDelayMs: 1 },
      {
        onEvent: (event) => received.push(event),
        onOpen: () => opens.push(calls),
        onFatal: (error) => fatals.push(error),
      },
    );
    await waitForCondition(() => received.length === 1, { label: "recovered SSE event" });
    sub.unsubscribe();

    expect(calls).toBe(2);
    expect(opens).toEqual([2]);
    expect(fatals).toEqual([]);
    expect(received[0]?.seq).toBe(1);
  });

  test("persistent 401 stops after the finite auth retry cap and invokes onFatal", async () => {
    let calls = 0;
    const fatals: InkadeApiError[] = [];
    const reconnectDelays: number[] = [];
    const fetchFn: FetchLike = () => {
      calls += 1;
      return Promise.resolve(apiErrorResponse(401, "UNAUTHORIZED", "Token expired"));
    };

    const sub = subscribeInkadeEvents(
      { baseUrl: BASE_URL, fetch: fetchFn, initialRetryDelayMs: 1, maxAuthRetryAttempts: 2 },
      {
        onEvent: () => {},
        onFatal: (error) => fatals.push(error),
        onReconnect: (_attempt, delayMs) => reconnectDelays.push(delayMs),
      },
    );
    await waitForCondition(() => fatals.length === 1, { label: "fatal SSE error" });
    sub.unsubscribe();

    expect(calls).toBe(3);
    // Full jitter randomizes each window, so only the growing caps are asserted here.
    expect(reconnectDelays).toHaveLength(2);
    expect(reconnectDelays[0]).toBeLessThanOrEqual(1);
    expect(reconnectDelays[1]).toBeLessThanOrEqual(2);
    expect(fatals).toHaveLength(1);
    expect(fatals[0]?.status).toBe(401);
  });

  test("a 200 response with an immediately-closed body escalates backoff instead of hot-looping", async () => {
    // Deterministic full jitter: delay = floor(0.5 * cappedDelay).
    const originalRandom = Math.random;
    Math.random = () => 0.5;
    let calls = 0;
    const reconnectAttempts: number[] = [];
    const reconnectDelays: number[] = [];
    const fetchFn: FetchLike = () => {
      calls += 1;
      return Promise.resolve(immediatelyClosedEventStream());
    };

    const sub = subscribeInkadeEvents(
      { baseUrl: BASE_URL, fetch: fetchFn, initialRetryDelayMs: 8, maxRetryDelayMs: 1_000 },
      {
        onEvent: () => {},
        onOpen: () => {},
        onReconnect: (attempt, delayMs) => {
          reconnectAttempts.push(attempt);
          reconnectDelays.push(delayMs);
        },
      },
    );
    try {
      await waitForCondition(() => reconnectAttempts.length >= 4, {
        label: "escalating SSE reconnect for an empty 200 stream",
      });
    } finally {
      sub.unsubscribe();
      Math.random = originalRandom;
    }

    expect(calls).toBeGreaterThanOrEqual(4);
    expect(reconnectAttempts.slice(0, 4)).toEqual([1, 2, 3, 4]);
    expect(reconnectDelays.slice(0, 4)).toEqual([4, 8, 16, 32]);
  });

  test("counters reset only after the stream delivers real bytes", async () => {
    const encoder = new TextEncoder();
    let calls = 0;
    const reconnectAttempts: number[] = [];
    const received: InkadeEvent[] = [];
    const fatals: InkadeApiError[] = [];
    const fetchFn: FetchLike = () => {
      calls += 1;
      if (calls <= 2) return Promise.resolve(immediatelyClosedEventStream());
      if (calls === 3) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(`id: 1\ndata: ${JSON.stringify(sampleEvent)}\n\n`));
            controller.close();
          },
        });
        return Promise.resolve(
          new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } }),
        );
      }
      return Promise.resolve(apiErrorResponse(403, "FORBIDDEN", "Scope denied"));
    };

    const sub = subscribeInkadeEvents(
      { baseUrl: BASE_URL, fetch: fetchFn, initialRetryDelayMs: 1, maxRetryDelayMs: 2 },
      {
        onEvent: (event) => received.push(event),
        onFatal: (error) => fatals.push(error),
        onReconnect: (attempt) => reconnectAttempts.push(attempt),
      },
    );
    await waitForCondition(() => fatals.length === 1, { label: "fatal SSE after healthy stream" });
    sub.unsubscribe();

    expect(received).toHaveLength(1);
    // Two empty 200s escalate (attempts 1, 2); the healthy stream then reset the counter, so the next
    // reconnect starts again at attempt 1.
    expect(reconnectAttempts.slice(0, 3)).toEqual([1, 2, 1]);
  });

  test("honors Retry-After integer seconds for the reconnect delay", async () => {
    let calls = 0;
    const reconnectDelays: number[] = [];
    const fetchFn: FetchLike = () => {
      calls += 1;
      if (calls === 1) {
        return Promise.resolve(
          apiErrorWithHeaders(429, "RATE_LIMITED", "Slow down", { "retry-after": "2" }),
        );
      }
      return Promise.resolve(apiErrorResponse(403, "FORBIDDEN", "stop"));
    };

    const sub = subscribeInkadeEvents(
      { baseUrl: BASE_URL, fetch: fetchFn, initialRetryDelayMs: 10, maxRetryDelayMs: 5_000 },
      {
        onEvent: () => {},
        onReconnect: (_attempt, delayMs) => reconnectDelays.push(delayMs),
      },
    );
    await waitForCondition(() => reconnectDelays.length === 1, {
      label: "Retry-After integer reconnect delay",
    });
    sub.unsubscribe();

    expect(reconnectDelays[0]).toBe(2_000);
  });

  test("honors Retry-After HTTP dates and clamps them to maxRetryDelayMs", async () => {
    let calls = 0;
    const reconnectDelays: number[] = [];
    const fetchFn: FetchLike = () => {
      calls += 1;
      if (calls === 1) {
        return Promise.resolve(
          apiErrorWithHeaders(503, "UNAVAILABLE", "Maintenance", {
            "retry-after": new Date(Date.now() + 60_000).toUTCString(),
          }),
        );
      }
      return Promise.resolve(apiErrorResponse(403, "FORBIDDEN", "stop"));
    };

    const sub = subscribeInkadeEvents(
      { baseUrl: BASE_URL, fetch: fetchFn, initialRetryDelayMs: 10, maxRetryDelayMs: 1_500 },
      {
        onEvent: () => {},
        onReconnect: (_attempt, delayMs) => reconnectDelays.push(delayMs),
      },
    );
    await waitForCondition(() => reconnectDelays.length === 1, {
      label: "Retry-After date reconnect delay",
    });
    sub.unsubscribe();

    expect(reconnectDelays[0]).toBe(1_500);
  });

  test("parses split CRLF chunks, updates lastEventId, and honors retry: directive", async () => {
    const encoder = new TextEncoder();
    const evt7: InkadeEvent<"entity.changed"> = {
      ...makeTestEventBase({
        seq: 7,
        eventId: asEventId("evt_7"),
        spaceId: asSpaceId("spc_new"),
        actorType: "human",
      }),
      type: "entity.changed",
      payload: {
        entity: "space",
        action: "created",
        entityId: "spc_new",
        entitySubtype: null,
        target: null,
        relatedDocumentId: null,
        commentId: null,
        taskId: null,
        projectId: null,
        targetTokenId: null,
        targetUserId: null,
        meta: null,
      },
    };
    const rawSse = `id: 7\r\nretry: 5\r\ndata: ${JSON.stringify(evt7)}\r\n\r\n`;
    const crSplitIndex = rawSse.indexOf("\r\n") + 1; // split right between \r and \n
    const chunks = [rawSse.slice(0, crSplitIndex), rawSse.slice(crSplitIndex)];

    let callCount = 0;
    const seenHeaders: Array<string | null> = [];
    const reconnectDelays: number[] = [];
    const receivedEvents: InkadeEvent[] = [];

    const fakeFetch: FetchLike = (_input, init) => {
      callCount += 1;
      const headers = new Headers(init?.headers);
      seenHeaders.push(headers.get("last-event-id"));
      if (callCount === 1) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            for (const slice of chunks) {
              controller.enqueue(encoder.encode(slice));
            }
            controller.close();
          },
        });
        return Promise.resolve(
          new Response(stream, {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          }),
        );
      }
      return Promise.reject(new InkadeApiError(403, "FORBIDDEN", "stop reconnect"));
    };

    const sub = subscribeInkadeEvents(
      {
        baseUrl: BASE_URL,
        fetch: fakeFetch,
        initialRetryDelayMs: 500,
        maxRetryDelayMs: 5_000,
      },
      {
        onEvent: (event) => receivedEvents.push(event),
        onReconnect: (_attempt, delayMs) => reconnectDelays.push(delayMs),
      },
    );

    await waitForCondition(() => seenHeaders.length >= 2, {
      label: "SSE reconnect with Last-Event-ID",
    });
    sub.unsubscribe();

    expect(receivedEvents).toHaveLength(1);
    expect(receivedEvents[0]?.seq).toBe(7);
    expect(sub.lastEventId).toBe("7");
    expect(reconnectDelays[0]).toBe(5);
    expect(seenHeaders[1]).toBe("7");
  });
});

describe("packages/sdk SSE connectTimeoutMs, idleTimeoutMs, and abort semantics", () => {
  test("active unsubscribe() closes silently without onError, onReconnect, or duplicate timers", async () => {
    let calls = 0;
    let signalAborted = false;
    let cancelled = false;
    const errors: unknown[] = [];
    const reconnects: number[] = [];

    const fetchFn: FetchLike = (_input, init) => {
      calls += 1;
      init?.signal?.addEventListener("abort", () => {
        signalAborted = true;
      });
      const stream = new ReadableStream<Uint8Array>({
        cancel() {
          cancelled = true;
        },
      });
      return Promise.resolve(
        new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        }),
      );
    };

    const sub = subscribeInkadeEvents(
      {
        baseUrl: BASE_URL,
        fetch: fetchFn,
        connectTimeoutMs: 40,
        idleTimeoutMs: 40,
        initialRetryDelayMs: 5,
      },
      {
        onEvent: () => {},
        onError: (err) => errors.push(err),
        onReconnect: (attempt) => reconnects.push(attempt),
      },
    );

    await waitForCondition(() => calls === 1, { label: "initial SSE request" });
    sub.unsubscribe();
    // Wait past both connectTimeoutMs and idleTimeoutMs to confirm no leaked timers fire.
    await new Promise((resolve) => setTimeout(resolve, 90));

    expect(signalAborted).toBe(true);
    expect(cancelled).toBe(true);
    expect(calls).toBe(1);
    expect(errors).toEqual([]);
    expect(reconnects).toEqual([]);
  });

  test("connectTimeoutMs aborts stalled headers, emits onError once per timeout, and reconnects with escalating backoff", async () => {
    const originalRandom = Math.random;
    Math.random = () => 0.99;
    let calls = 0;
    const abortedAttempts: number[] = [];
    const errors: unknown[] = [];
    const reconnectAttempts: number[] = [];
    const received: InkadeEvent[] = [];

    const fetchFn: FetchLike = (_input, init) => {
      const attempt = ++calls;
      if (attempt <= 2) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            abortedAttempts.push(attempt);
            const reason: unknown = init.signal?.reason;
            reject(
              reason instanceof Error
                ? reason
                : new Error(typeof reason === "string" ? reason : "aborted"),
            );
          });
        });
      }
      return Promise.resolve(openEventStream());
    };

    const sub = subscribeInkadeEvents(
      {
        baseUrl: BASE_URL,
        fetch: fetchFn,
        connectTimeoutMs: 30,
        idleTimeoutMs: 200,
        initialRetryDelayMs: 10,
        maxRetryDelayMs: 100,
      },
      {
        onEvent: (event) => received.push(event),
        onError: (err) => errors.push(err),
        onReconnect: (attempt) => reconnectAttempts.push(attempt),
      },
    );

    try {
      await waitForCondition(() => received.length === 1, {
        label: "SSE recovered after connect timeouts",
      });
    } finally {
      sub.unsubscribe();
      Math.random = originalRandom;
    }

    expect(abortedAttempts).toEqual([1, 2]);
    expect(errors).toHaveLength(2);
    expect(errors.every((e) => e instanceof Error && /connect/i.test(e.message))).toBe(true);
    expect(reconnectAttempts).toEqual([1, 2]);
    expect(calls).toBe(3);
  });

  test("idleTimeoutMs cancels stalled body stream, emits onError, preserves lastEventId, and reconnects without overlapping loops", async () => {
    const encoder = new TextEncoder();
    let calls = 0;
    let firstCancelled = false;
    let firstAborted = false;
    const seenLastEventIds: Array<string | null> = [];
    const errors: unknown[] = [];
    const reconnects: number[] = [];
    const received: InkadeEvent[] = [];
    let activeRequests = 0;
    let maxConcurrentRequests = 0;

    const evt9: InkadeEvent<"entity.changed"> = {
      ...makeTestEventBase({
        seq: 9,
        eventId: asEventId("evt_9"),
        spaceId: asSpaceId("spc_inbox"),
        actorType: "human",
      }),
      type: "entity.changed",
      payload: { entity: "space", action: "updated", entityId: "spc_inbox", entitySubtype: null, target: null, relatedDocumentId: null, commentId: null, taskId: null, projectId: null, targetTokenId: null, targetUserId: null, meta: null },
    };

    const fetchFn: FetchLike = (_input, init) => {
      const attempt = ++calls;
      activeRequests += 1;
      maxConcurrentRequests = Math.max(maxConcurrentRequests, activeRequests);
      const headers = new Headers(init?.headers);
      seenLastEventIds.push(headers.get("last-event-id"));
      if (attempt === 1) {
        init?.signal?.addEventListener("abort", () => {
          firstAborted = true;
        });
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(`id: 9\ndata: ${JSON.stringify(evt9)}\n\n`));
          },
          cancel() {
            firstCancelled = true;
            activeRequests -= 1;
          },
        });
        return Promise.resolve(
          new Response(stream, {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          }),
        );
      }
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(`id: 10\ndata: ${JSON.stringify(sampleEvent)}\n\n`));
        },
        cancel() {
          activeRequests -= 1;
        },
      });
      return Promise.resolve(
        new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        }),
      );
    };

    const sub = subscribeInkadeEvents(
      {
        baseUrl: BASE_URL,
        fetch: fetchFn,
        connectTimeoutMs: 200,
        idleTimeoutMs: 35,
        initialRetryDelayMs: 5,
      },
      {
        onEvent: (event) => received.push(event),
        onError: (err) => errors.push(err),
        onReconnect: (attempt) => reconnects.push(attempt),
      },
    );

    try {
      await waitForCondition(() => calls >= 2 && received.length >= 2, {
        label: "SSE reconnected with last-event-id after idle timeout",
      });
    } finally {
      sub.unsubscribe();
    }

    expect(firstCancelled).toBe(true);
    expect(firstAborted).toBe(true);
    expect(errors).toHaveLength(1);
    expect(errors[0] instanceof Error && /idle/i.test(errors[0].message)).toBe(true);
    expect(reconnects).toEqual([1]);
    expect(seenLastEventIds).toEqual([null, "9"]);
    expect(maxConcurrentRequests).toBe(1);
  });

  test("connectTimeoutMs works even when custom fetch ignores AbortSignal", async () => {
    let calls = 0;
    const errors: unknown[] = [];
    const fetchFn: FetchLike = () => {
      calls += 1;
      if (calls === 1) {
        return new Promise<Response>(() => {});
      }
      return Promise.resolve(openEventStream());
    };

    const sub = subscribeInkadeEvents(
      {
        baseUrl: BASE_URL,
        fetch: fetchFn,
        connectTimeoutMs: 25,
        initialRetryDelayMs: 5,
      },
      {
        onEvent: () => {},
        onError: (err) => errors.push(err),
      },
    );

    try {
      await waitForCondition(() => calls === 2 && errors.length === 1, {
        label: "connect timeout recovered despite ignored AbortSignal",
      });
    } finally {
      sub.unsubscribe();
    }

    expect(calls).toBe(2);
    expect(errors).toHaveLength(1);
  });

  test("defaults connectTimeoutMs=15s and idleTimeoutMs=60s and honors external AbortSignal quietly", async () => {
    expect(DEFAULT_SSE_CONNECT_TIMEOUT_MS).toBe(15_000);
    expect(DEFAULT_SSE_IDLE_TIMEOUT_MS).toBe(60_000);

    // Verify default timers are actually scheduled when connect/idle timeouts are omitted.
    const scheduledDelays: number[] = [];
    const origSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
      if (typeof ms === "number") scheduledDelays.push(ms);
      return origSetTimeout(fn, ms, ...(args as []));
    }) as typeof setTimeout;

    let aborted = false;
    let calls = 0;
    const errors: unknown[] = [];
    const reconnects: number[] = [];
    const externalAc = new AbortController();
    const fetchFn: FetchLike = (_input, init) => {
      calls += 1;
      init?.signal?.addEventListener("abort", () => {
        aborted = true;
      });
      return Promise.resolve(openEventStream());
    };

    try {
      const sub = subscribeInkadeEvents(
        { baseUrl: BASE_URL, fetch: fetchFn, signal: externalAc.signal },
        {
          onEvent: () => {},
          onError: (err) => errors.push(err),
          onReconnect: (attempt) => reconnects.push(attempt),
        },
      );
      await waitForCondition(() => calls === 1, { label: "initial SSE open" });
      await new Promise((resolve) => origSetTimeout(resolve, 10));
      externalAc.abort();
      await new Promise((resolve) => origSetTimeout(resolve, 15));
      sub.unsubscribe();
    } finally {
      globalThis.setTimeout = origSetTimeout;
    }

    expect(scheduledDelays).toContain(15_000);
    expect(scheduledDelays).toContain(60_000);
    expect(aborted).toBe(true);
    expect(errors).toEqual([]);
    expect(reconnects).toEqual([]);
  });
});
