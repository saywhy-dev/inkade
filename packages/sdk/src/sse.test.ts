import { describe, expect, test } from "bun:test";
import { asEventId, asSpaceId, type InkadeEvent } from "@inkade/core";
import { InkadeApiError } from "./errors.ts";
import type { FetchLike } from "./http-transport.ts";
import { subscribeInkadeEvents } from "./sse.ts";
import {
  apiErrorResponse,
  jsonResponse,
  makeTestEventBase,
  waitForCondition,
} from "./test-helpers.ts";

const BASE_URL = "http://127.0.0.1:3456";

const sampleEvent: InkadeEvent<"entity.changed"> = {
  ...makeTestEventBase({
    eventId: asEventId("evt_1"),
    spaceId: asSpaceId("spc_inbox"),
    actorType: "human",
  }),
  type: "entity.changed",
  payload: { entity: "space", action: "created", entityId: "spc_new" },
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
