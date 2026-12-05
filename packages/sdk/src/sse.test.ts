import { describe, expect, test } from "bun:test";
import { asEventId, asSpaceId, asWorkspaceId, type InkadeEvent } from "@inkade/core";
import { InkadeApiError } from "./errors.ts";
import type { FetchLike } from "./http-transport.ts";
import { subscribeInkadeEvents } from "./sse.ts";

const BASE_URL = "http://127.0.0.1:3456";

const sampleEvent: InkadeEvent<"entity.changed"> = {
  seq: 1,
  eventId: asEventId("evt_1"),
  workspaceId: asWorkspaceId("ws_default"),
  spaceId: asSpaceId("spc_inbox"),
  actorType: "human",
  timestamp: "2026-12-01T00:00:00.000Z",
  type: "entity.changed",
  payload: { entity: "space", action: "created", entityId: "spc_new" },
};

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function apiErrorResponse(
  status: number,
  code: string,
  message: string,
  headers: Record<string, string> = {},
): Response {
  return jsonResponse(status, { error: { code, message } }, headers);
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

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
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
    await waitFor(() => fatals.length === 1);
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
    await waitFor(() => received.length === 1);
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
    await waitFor(() => fatals.length === 1);
    sub.unsubscribe();

    expect(calls).toBe(3);
    expect(reconnectDelays).toEqual([1, 2]);
    expect(fatals).toHaveLength(1);
    expect(fatals[0]?.status).toBe(401);
  });

  test("honors Retry-After integer seconds for the reconnect delay", async () => {
    let calls = 0;
    const reconnectDelays: number[] = [];
    const fetchFn: FetchLike = () => {
      calls += 1;
      if (calls === 1) {
        return Promise.resolve(
          apiErrorResponse(429, "RATE_LIMITED", "Slow down", { "retry-after": "2" }),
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
    await waitFor(() => reconnectDelays.length === 1);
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
          apiErrorResponse(503, "UNAVAILABLE", "Maintenance", {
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
    await waitFor(() => reconnectDelays.length === 1);
    sub.unsubscribe();

    expect(reconnectDelays[0]).toBe(1_500);
  });
});
