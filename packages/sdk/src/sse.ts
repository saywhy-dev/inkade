import type { InkadeEvent } from "@inkade/core";
import { createParser } from "eventsource-parser";
import { InkadeApiError } from "./errors.ts";
import {
  computeExponentialBackoffMs,
  normalizeBaseUrl,
  parseApiErrorFromResponse,
  type FetchCredentials,
  type FetchLike,
} from "./http-transport.ts";

export interface InkadeSseConfig {
  readonly baseUrl: string;
  readonly token?: string | undefined;
  readonly credentials?: FetchCredentials | undefined;
  readonly fetch?: FetchLike | typeof fetch | undefined;
  readonly lastEventId?: string | number | undefined;
  readonly initialRetryDelayMs?: number | undefined;
  readonly maxRetryDelayMs?: number | undefined;
  /** Consecutive `401` responses tolerated before the stream is treated as fatally unauthorized. */
  readonly maxAuthRetryAttempts?: number | undefined;
}

export interface InkadeSseHandlers {
  readonly onEvent: (event: InkadeEvent) => void;
  readonly onOpen?: (() => void) | undefined;
  readonly onError?: ((error: unknown) => void) | undefined;
  readonly onReconnect?: ((attempt: number, delayMs: number) => void) | undefined;
  /** Terminal authorization failure (`403`, or `401` past the retry cap): the stream stops here. */
  readonly onFatal?: ((error: InkadeApiError) => void) | undefined;
}

export interface InkadeSseSubscription {
  unsubscribe(): void;
  readonly lastEventId: string | null;
}

/**
 * Extracts raw `data:` event payloads from an SSE response string via `eventsource-parser`.
 */
export function parseSseDataPayloads(rawSse: string): string[] {
  if (!rawSse.trim()) return [];
  const payloads: string[] = [];
  const parser = createParser({
    onEvent(evt) {
      payloads.push(evt.data);
    },
  });
  parser.feed(rawSse.endsWith("\n\n") ? rawSse : `${rawSse}\n\n`);
  parser.reset();
  return payloads;
}

/** Parses an HTTP `Retry-After` header: integer seconds or an HTTP date. */
function parseSseRetryAfterMs(value: string | null, nowMs = Date.now()): number | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed) * 1_000;
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isFinite(dateMs)) return null;
  return Math.max(0, dateMs - nowMs);
}

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function subscribeInkadeEvents(
  config: InkadeSseConfig,
  handlers: InkadeSseHandlers,
): InkadeSseSubscription {
  const fetchFn: FetchLike = config.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const initialDelay = config.initialRetryDelayMs ?? 500;
  const maxDelay = config.maxRetryDelayMs ?? 15_000;
  const maxAuthRetryAttempts = Math.max(0, config.maxAuthRetryAttempts ?? 3);

  let closed = false;
  let lastEventId: string | null =
    config.lastEventId !== undefined ? String(config.lastEventId) : null;
  let serverRetryDelayMs: number | null = null;
  let retryAfterMs: number | null = null;
  let authAttempts = 0;
  let activeController: AbortController | null = null;
  let activeReader: { cancel(): Promise<unknown> } | null = null;
  let attempt = 0;

  const loopController = new AbortController();

  const parser = createParser({
    onId(id) {
      lastEventId = id || null;
    },
    onRetry(retryMs) {
      if (Number.isFinite(retryMs) && retryMs >= 0) {
        serverRetryDelayMs = Math.min(retryMs, maxDelay);
      }
    },
    onEvent(evt) {
      const rawJson = evt.data.trim();
      if (!rawJson) {
        return;
      }
      try {
        const parsed = JSON.parse(rawJson) as InkadeEvent;
        if (evt.id !== undefined) {
          lastEventId = evt.id || null;
        } else if (typeof parsed.seq === "number") {
          lastEventId = String(parsed.seq);
        }
        handlers.onEvent(parsed);
      } catch (error) {
        handlers.onError?.(error);
      }
    },
    onError(error) {
      handlers.onError?.(error);
    },
  });

  const run = async () => {
    while (!closed) {
      parser.reset();
      const requestController = new AbortController();
      activeController = requestController;
      const onLoopAbort = () => requestController.abort();
      loopController.signal.addEventListener("abort", onLoopAbort, { once: true });

      try {
        const headers = new Headers();
        headers.set("accept", "text/event-stream");
        if (config.token) {
          headers.set("authorization", `Bearer ${config.token}`);
        }
        if (lastEventId !== null) {
          headers.set("last-event-id", lastEventId);
        }

        const fetchInit: RequestInit = {
          method: "GET",
          headers,
          signal: requestController.signal,
          ...(config.credentials !== undefined ? { credentials: config.credentials } : {}),
        };
        const response = await fetchFn(`${baseUrl}/api/v1/events`, fetchInit);

        if (!response.ok) {
          const apiErr = await parseApiErrorFromResponse(
            response,
            `SSE request failed with status ${response.status}`,
          );
          const retryAfter = parseSseRetryAfterMs(response.headers.get("retry-after"));
          if (retryAfter !== null) {
            retryAfterMs = Math.min(retryAfter, maxDelay);
          }

          if (response.status === 403) {
            handlers.onError?.(apiErr);
            closed = true;
            handlers.onFatal?.(apiErr);
            break;
          }

          if (response.status === 401) {
            handlers.onError?.(apiErr);
            authAttempts += 1;
            if (authAttempts > maxAuthRetryAttempts) {
              closed = true;
              handlers.onFatal?.(apiErr);
              break;
            }
            // transient auth failure: fall through to the backoff reconnect below
          } else {
            // Non-auth failures are reported once by the catch block, then retried.
            throw apiErr;
          }
        } else {
          if (!response.body) {
            throw new Error("SSE response body is empty");
          }

          attempt = 0;
          authAttempts = 0;
          retryAfterMs = null;
          handlers.onOpen?.();

          const reader = response.body.getReader();
          activeReader = reader;
          const decoder = new TextDecoder();

          try {
            while (!closed) {
              const { done, value } = await reader.read();
              if (done) break;
              parser.feed(decoder.decode(value, { stream: true }));
            }
            const tail = decoder.decode();
            if (tail) {
              parser.feed(tail);
            }
          } finally {
            if (activeReader === reader) {
              activeReader = null;
            }
            reader.releaseLock();
          }
        }
      } catch (error) {
        if (!closed && !requestController.signal.aborted) {
          handlers.onError?.(error);
        }
      } finally {
        loopController.signal.removeEventListener("abort", onLoopAbort);
        if (activeController === requestController) {
          activeController = null;
        }
      }

      if (closed) break;

      let delayMs: number;
      if (retryAfterMs !== null) {
        delayMs = Math.min(retryAfterMs, maxDelay);
        retryAfterMs = null;
      } else {
        delayMs = computeExponentialBackoffMs(attempt + 1, {
          initialDelayMs: serverRetryDelayMs ?? initialDelay,
          maxDelayMs: maxDelay,
        });
      }
      attempt++;
      handlers.onReconnect?.(attempt, delayMs);
      await sleepWithAbort(delayMs, loopController.signal);
    }
  };

  const globalEventTarget = globalThis as {
    addEventListener?: (type: string, listener: () => void) => void;
    removeEventListener?: (type: string, listener: () => void) => void;
  };

  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    closed = true;
    const readerToCancel = activeReader;
    activeReader = null;
    if (readerToCancel) {
      // Unsubscribing can race with an already-aborted response stream; safe to ignore cancel errors.
      void readerToCancel.cancel().catch(() => undefined);
    }
    activeController?.abort("sse_unsubscribed");
    loopController.abort("sse_unsubscribed");
    if (typeof globalEventTarget.removeEventListener === "function") {
      globalEventTarget.removeEventListener("pagehide", cleanup);
      globalEventTarget.removeEventListener("beforeunload", cleanup);
    }
  };

  if (typeof globalEventTarget.addEventListener === "function") {
    globalEventTarget.addEventListener("pagehide", cleanup);
    globalEventTarget.addEventListener("beforeunload", cleanup);
  }

  void run();

  return {
    unsubscribe: cleanup,
    get lastEventId() {
      return lastEventId;
    },
  };
}
