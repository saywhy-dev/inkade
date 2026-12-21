import { ignoreExpectedError, isPlainRecord } from "@inkade/core/pure";
import type { InkadeEvent, WorkspaceId } from "@inkade/core";
import { createParser, type EventSourceParser } from "eventsource-parser";
import { createAbortError, createTimeoutError, InkadeApiError } from "./errors.ts";
import {
  computeExponentialBackoffMs,
  normalizeBaseUrl,
  parseApiErrorFromResponse,
  type FetchCredentials,
  type FetchLike,
} from "./http-transport.ts";

export const DEFAULT_SSE_CONNECT_TIMEOUT_MS = 15_000;
/** Server emits `: keepalive` every 20s, leaving a 3x safety margin before treating the stream as stalled. */
export const DEFAULT_SSE_IDLE_TIMEOUT_MS = 60_000;

export interface InkadeSseConfig {
  readonly baseUrl: string;
  readonly token?: string | undefined;
  readonly workspaceId?: WorkspaceId | string | null | undefined;
  readonly credentials?: FetchCredentials | undefined;
  readonly fetch?: FetchLike | typeof fetch | undefined;
  readonly lastEventId?: string | number | undefined;
  readonly initialRetryDelayMs?: number | undefined;
  readonly maxRetryDelayMs?: number | undefined;
  /** Consecutive `401` responses tolerated before the stream is treated as fatally unauthorized. */
  readonly maxAuthRetryAttempts?: number | undefined;
  /** Maximum time (ms) to wait for SSE response headers before aborting and reconnecting. Defaults to 15s. */
  readonly connectTimeoutMs?: number | undefined;
  /** Maximum time (ms) between consecutive non-empty stream chunks after opening before cancelling and reconnecting. Defaults to 60s. */
  readonly idleTimeoutMs?: number | undefined;
  /** Optional external cancellation signal; aborting stops the stream silently like `unsubscribe()`. */
  readonly signal?: AbortSignal | undefined;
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

interface SseLoopState {
  closed: boolean;
  lastEventId: string | null;
  serverRetryDelayMs: number | null;
  retryAfterMs: number | null;
  authAttempts: number;
  activeController: AbortController | null;
  activeReader: { cancel(): Promise<unknown> } | null;
  attempt: number;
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

/** Validates an incoming SSE event JSON frame without pulling in runtime schema libraries. */
export function parseInkadeEventFrame(rawJson: string): InkadeEvent {
  const parsed: unknown = JSON.parse(rawJson);
  if (!isPlainRecord(parsed)) {
    throw new Error("Invalid SSE event frame: expected JSON object");
  }
  if (typeof parsed.type !== "string" || parsed.type.length === 0) {
    throw new Error("Invalid SSE event frame: missing event type");
  }
  // Transport-level `sync.gap` control frames emitted by GET /api/v1/events carry
  // `{ type: "sync.gap", fromSeq, currentSeq?, workspaceId? }` without `seq`/`payload`.
  if (parsed.type === "sync.gap") {
    if (typeof parsed.fromSeq !== "number" || !Number.isFinite(parsed.fromSeq)) {
      throw new Error("Invalid SSE sync.gap frame: missing finite fromSeq");
    }
    if (
      parsed.currentSeq !== undefined &&
      (typeof parsed.currentSeq !== "number" || !Number.isFinite(parsed.currentSeq))
    ) {
      throw new Error("Invalid SSE sync.gap frame: invalid currentSeq");
    }
    if (parsed.workspaceId !== undefined && typeof parsed.workspaceId !== "string") {
      throw new Error("Invalid SSE sync.gap frame: invalid workspaceId");
    }
  } else {
    if (typeof parsed.seq !== "number" || !Number.isFinite(parsed.seq)) {
      throw new Error("Invalid SSE event frame: missing finite seq");
    }
    if (!isPlainRecord(parsed.payload)) {
      throw new Error("Invalid SSE event frame: missing object payload");
    }
  }
  return parsed as unknown as InkadeEvent;
}

function createSseEventParser(
  state: SseLoopState,
  maxDelay: number,
  handlers: InkadeSseHandlers,
): EventSourceParser {
  return createParser({
    onId(id) {
      state.lastEventId = id || null;
    },
    onRetry(retryMs) {
      if (Number.isFinite(retryMs) && retryMs >= 0) {
        state.serverRetryDelayMs = Math.min(retryMs, maxDelay);
      }
    },
    onEvent(evt) {
      const rawJson = evt.data.trim();
      if (!rawJson) return;
      try {
        const parsed = parseInkadeEventFrame(rawJson);
        if (evt.id !== undefined) {
          state.lastEventId = evt.id || null;
        } else if (typeof parsed.seq === "number" && Number.isFinite(parsed.seq)) {
          state.lastEventId = String(parsed.seq);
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
}

function buildSseRequestHeaders(config: InkadeSseConfig, lastEventId: string | null): Headers {
  const headers = new Headers();
  headers.set("accept", "text/event-stream");
  if (config.token) {
    headers.set("authorization", `Bearer ${config.token}`);
  }
  const workspaceId = typeof config.workspaceId === "string" ? config.workspaceId.trim() : "";
  if (workspaceId) {
    headers.set("X-Inkade-Workspace", workspaceId);
  }
  if (lastEventId !== null) {
    headers.set("last-event-id", lastEventId);
  }
  return headers;
}

async function handleNonOkSseResponse(
  response: Response,
  state: SseLoopState,
  maxDelay: number,
  maxAuthRetryAttempts: number,
  handlers: InkadeSseHandlers,
): Promise<boolean> {
  const apiErr = await parseApiErrorFromResponse(
    response,
    `SSE request failed with status ${response.status}`,
  );
  const retryAfter = parseSseRetryAfterMs(response.headers.get("retry-after"));
  if (retryAfter !== null) {
    state.retryAfterMs = Math.min(retryAfter, maxDelay);
  }

  if (response.status === 403) {
    handlers.onError?.(apiErr);
    state.closed = true;
    handlers.onFatal?.(apiErr);
    return true;
  }

  if (response.status === 401) {
    handlers.onError?.(apiErr);
    state.authAttempts += 1;
    if (state.authAttempts > maxAuthRetryAttempts) {
      state.closed = true;
      handlers.onFatal?.(apiErr);
      return true;
    }
    return false;
  }

  throw apiErr;
}

function normalizeTimeoutMs(value: number | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function createSseTimeoutError(kind: "connect" | "idle", timeoutMs: number): Error {
  return createTimeoutError(
    kind === "connect"
      ? `SSE connect timed out after ${timeoutMs}ms`
      : `SSE stream idle timed out after ${timeoutMs}ms`,
  );
}

function cancelStreamBodyQuietly(
  target: { cancel(reason?: unknown): Promise<unknown> } | null | undefined,
  reason: unknown,
): void {
  if (!target) return;
  void target.cancel(reason).then(undefined, (err: unknown) => {
    ignoreExpectedError(err, "stream_closed");
  });
}

function raceWithTimeout<T>(
  operation: Promise<T>,
  timeoutMs: number | null,
  abortSignal: AbortSignal,
  onTimeout: () => Error,
  onLateResolve?: (value: T) => void,
): Promise<T> {
  if (timeoutMs === null) return operation;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const clearTimer = (): void => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      abortSignal.removeEventListener("abort", onAbort);
    };
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      clearTimer();
      reject(abortSignal.reason instanceof Error ? abortSignal.reason : createAbortError("SSE aborted"));
    };
    if (abortSignal.aborted) {
      onAbort();
      return;
    }
    abortSignal.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      clearTimer();
      reject(onTimeout());
    }, timeoutMs);
    operation.then(
      (value) => {
        if (settled) {
          onLateResolve?.(value);
          return;
        }
        settled = true;
        clearTimer();
        resolve(value);
      },
      (err: unknown) => {
        if (settled) return;
        settled = true;
        clearTimer();
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

async function consumeSseBodyStream(
  response: Response,
  parser: EventSourceParser,
  state: SseLoopState,
  handlers: InkadeSseHandlers,
  options: {
    readonly idleTimeoutMs: number | null;
    readonly requestController: AbortController;
    readonly onTimeout: (err: Error) => void;
  },
): Promise<void> {
  if (!response.body) {
    throw new Error("SSE response body is empty");
  }

  state.retryAfterMs = null;
  handlers.onOpen?.();
  if (state.closed) {
    cancelStreamBodyQuietly(response.body, "sse_unsubscribed");
    return;
  }

  const reader = response.body.getReader();
  state.activeReader = reader;
  const decoder = new TextDecoder();
  let timedOut = false;
  let idleDeadline =
    options.idleTimeoutMs !== null ? Date.now() + options.idleTimeoutMs : Number.POSITIVE_INFINITY;

  try {
    while (!state.closed) {
      const remainingMs =
        options.idleTimeoutMs !== null ? Math.max(0, idleDeadline - Date.now()) : null;
      const { done, value } = await raceWithTimeout(
        reader.read(),
        remainingMs,
        options.requestController.signal,
        () => {
          timedOut = true;
          const err = createSseTimeoutError("idle", options.idleTimeoutMs ?? 0);
          options.onTimeout(err);
          if (state.activeReader === reader) {
            state.activeReader = null;
          }
          cancelStreamBodyQuietly(reader, err);
          options.requestController.abort(err);
          return err;
        },
      );
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (options.idleTimeoutMs !== null) {
        idleDeadline = Date.now() + options.idleTimeoutMs;
      }
      // Backoff counters may only be cleared once the stream proves healthy (first real bytes). A
      // `200 OK` + immediate EOF (buffering proxy, graceful restart) must keep escalating instead of
      // resetting to `initialRetryDelayMs` forever (measured: a pinned 500ms hot reconnect loop).
      state.attempt = 0;
      state.authAttempts = 0;
      parser.feed(decoder.decode(value, { stream: true }));
    }
    const tail = decoder.decode();
    if (tail && !state.closed) {
      parser.feed(tail);
    }
  } finally {
    if (state.activeReader === reader) {
      state.activeReader = null;
    }
    if (!timedOut) {
      try {
        reader.releaseLock();
      } catch (err) {
        ignoreExpectedError(err, "stream_closed");
      }
    }
  }
}

function nextSseReconnectDelayMs(
  state: SseLoopState,
  initialDelay: number,
  maxDelay: number,
): number {
  if (state.retryAfterMs !== null) {
    const delay = Math.min(state.retryAfterMs, maxDelay);
    state.retryAfterMs = null;
    return delay;
  }
  const serverDirectiveDelayMs = state.serverRetryDelayMs;
  return computeExponentialBackoffMs(state.attempt + 1, {
    initialDelayMs: serverDirectiveDelayMs ?? initialDelay,
    maxDelayMs: maxDelay,
    // Server `retry:` directives are a protocol contract (honored verbatim); only client-side
    // exponential reconnects get full jitter so clients cannot re-synchronize after an outage.
    jitter: serverDirectiveDelayMs === null ? "full" : "none",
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
  const connectTimeoutMs =
    config.connectTimeoutMs === undefined
      ? DEFAULT_SSE_CONNECT_TIMEOUT_MS
      : normalizeTimeoutMs(config.connectTimeoutMs);
  const idleTimeoutMs =
    config.idleTimeoutMs === undefined
      ? DEFAULT_SSE_IDLE_TIMEOUT_MS
      : normalizeTimeoutMs(config.idleTimeoutMs);

  const state: SseLoopState = {
    closed: false,
    lastEventId: config.lastEventId !== undefined ? String(config.lastEventId) : null,
    serverRetryDelayMs: null,
    retryAfterMs: null,
    authAttempts: 0,
    activeController: null,
    activeReader: null,
    attempt: 0,
  };

  const loopController = new AbortController();
  const parser = createSseEventParser(state, maxDelay, handlers);

  const run = async (): Promise<void> => {
    while (!state.closed) {
      parser.reset();
      const requestController = new AbortController();
      state.activeController = requestController;
      let timeoutError: Error | null = null;
      const onLoopAbort = () => requestController.abort(loopController.signal.reason);
      loopController.signal.addEventListener("abort", onLoopAbort, { once: true });

      try {
        const response = await raceWithTimeout(
          fetchFn(`${baseUrl}/api/v1/events`, {
            method: "GET",
            headers: buildSseRequestHeaders(config, state.lastEventId),
            signal: requestController.signal,
            ...(config.credentials !== undefined ? { credentials: config.credentials } : {}),
          }),
          connectTimeoutMs,
          loopController.signal,
          () => {
            const err = createSseTimeoutError("connect", connectTimeoutMs ?? 0);
            timeoutError = err;
            requestController.abort(err);
            return err;
          },
          (lateResponse) => {
            cancelStreamBodyQuietly(lateResponse.body, "sse_connect_timeout");
          },
        );
        if (!response.ok) {
          const fatal = await handleNonOkSseResponse(
            response,
            state,
            maxDelay,
            maxAuthRetryAttempts,
            handlers,
          );
          if (fatal) break;
        } else {
          await consumeSseBodyStream(response, parser, state, handlers, {
            idleTimeoutMs,
            requestController,
            onTimeout: (err) => {
              timeoutError = err;
            },
          });
        }
      } catch (error) {
        if (!state.closed) {
          if (timeoutError !== null) {
            handlers.onError?.(timeoutError);
          } else if (!requestController.signal.aborted) {
            handlers.onError?.(error);
          }
        }
      } finally {
        loopController.signal.removeEventListener("abort", onLoopAbort);
        if (state.activeController === requestController) {
          state.activeController = null;
        }
      }

      if (state.closed) break;
      const delayMs = nextSseReconnectDelayMs(state, initialDelay, maxDelay);
      state.attempt += 1;
      handlers.onReconnect?.(state.attempt, delayMs);
      await sleepWithAbort(delayMs, loopController.signal);
    }
  };

  const globalEventTarget = globalThis as {
    addEventListener?: (type: string, listener: () => void) => void;
    removeEventListener?: (type: string, listener: () => void) => void;
  };

  let cleaned = false;
  const externalSignal = config.signal;
  const onExternalAbort = (): void => {
    cleanup();
  };
  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    state.closed = true;
    const readerToCancel = state.activeReader;
    state.activeReader = null;
    if (readerToCancel) {
      cancelStreamBodyQuietly(readerToCancel, "sse_unsubscribed");
    }
    state.activeController?.abort(createAbortError("sse_unsubscribed"));
    loopController.abort(createAbortError("sse_unsubscribed"));
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
    if (typeof globalEventTarget.removeEventListener === "function") {
      globalEventTarget.removeEventListener("pagehide", cleanup);
      globalEventTarget.removeEventListener("beforeunload", cleanup);
    }
  };

  if (externalSignal?.aborted) {
    cleanup();
    return {
      unsubscribe: cleanup,
      get lastEventId() {
        return state.lastEventId;
      },
    };
  }
  if (externalSignal) {
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  if (typeof globalEventTarget.addEventListener === "function") {
    globalEventTarget.addEventListener("pagehide", cleanup);
    globalEventTarget.addEventListener("beforeunload", cleanup);
  }

  void run();

  return {
    unsubscribe: cleanup,
    get lastEventId() {
      return state.lastEventId;
    },
  };
}
