import { ignoreExpectedError, isPlainRecord, normalizeBaseUrl } from "@inkade/core";
import { InkadeApiError, type FetchLike } from "@inkade/sdk";
import { encodeUtf8Pure } from "../storage/runtime-polyfills.ts";
import { resolveExpoFetch, type MobileBridgeAuthError } from "./mobile-http-transport.ts";

export interface MobileSseFetchOptions {
  readonly getServerBaseUrl?: (() => string | null) | undefined;
  readonly getAuthToken: () => Promise<string | null | undefined> | string | null | undefined;
  readonly getWorkspaceId?: (() => string | null | undefined) | undefined;
  readonly isOnline?: (() => boolean) | undefined;
  readonly onAuthError?: ((error: MobileBridgeAuthError) => void | Promise<void>) | undefined;
  readonly fetchImpl?: FetchLike | undefined;
  readonly useExpoFetch?: boolean | undefined;
  readonly xmlHttpRequestFactory?: (() => XMLHttpRequest) | undefined;
}

const encodeUtf8 = (text: string): Uint8Array =>
  typeof globalThis.TextEncoder === "function"
    ? new globalThis.TextEncoder().encode(text)
    : encodeUtf8Pure(text);

function createAbortError(message = "SSE request aborted"): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

function parseRawHeaders(raw: string): Headers {
  const headers = new Headers();
  for (const line of raw.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    const val = line.slice(colon + 1).trim();
    if (key) {
      headers.append(key, val);
    }
  }
  return headers;
}

function extractRequestMeta(
  input: string | URL | Request,
  init: RequestInit | undefined,
  configuredBase: string | null,
): {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly signal: AbortSignal | undefined;
} {
  const isRequest = typeof Request !== "undefined" && input instanceof Request;
  let rawUrl: string;
  if (typeof input === "string") rawUrl = input;
  else if (input instanceof URL) rawUrl = input.toString();
  else rawUrl = input.url;
  const url =
    rawUrl.startsWith("/") && configuredBase
      ? `${normalizeBaseUrl(configuredBase)}${rawUrl}`
      : rawUrl;
  const method = (init?.method ?? (isRequest ? input.method : "GET")).trim().toUpperCase();
  const headers: Record<string, string> = {};
  if (isRequest) {
    input.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
  }
  if (init?.headers) {
    new Headers(init.headers).forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
  }
  return { url, method, headers, signal: init?.signal ?? (isRequest ? input.signal : undefined) };
}

function parseAuthError(status: number, bodyText: string): MobileBridgeAuthError {
  let code = "SESSION_EXPIRED";
  let message = `Request failed with status ${status}`;
  if (bodyText.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(bodyText);
      if (isPlainRecord(parsed) && isPlainRecord(parsed.error)) {
        if (typeof parsed.error.code === "string" && parsed.error.code.trim()) {
          code = parsed.error.code;
        }
        if (typeof parsed.error.message === "string" && parsed.error.message.trim()) {
          message = parsed.error.message;
        }
      } else if (isPlainRecord(parsed) && typeof parsed.message === "string") {
        message = parsed.message;
      }
    } catch (err) {
      ignoreExpectedError(err, "parse_invalid");
    }
  }
  const isRevoked = code === "TOKEN_REVOKED";
  return {
    kind: isRevoked ? "token_revoked" : "session_expired",
    status: 401,
    code: isRevoked ? "TOKEN_REVOKED" : code,
    message,
  };
}

interface StreamingChunkQueue {
  enqueue(chunk: Uint8Array): void;
  close(): void;
  fail(err: unknown): void;
  toStreamBody(onCancel: () => void): ReadableStream<Uint8Array>;
}

function createChunkQueue(): StreamingChunkQueue {
  const buffered: Uint8Array[] = [];
  const waiters: Array<{
    readonly resolve: (res: ReadableStreamReadResult<Uint8Array>) => void;
    readonly reject: (err: unknown) => void;
  }> = [];
  let closed = false;
  let failure: unknown = null;
  let hasFailure = false;

  const enqueue = (chunk: Uint8Array): void => {
    if (closed || hasFailure || chunk.byteLength === 0) return;
    const waiter = waiters.shift();
    if (waiter) {
      waiter.resolve({ done: false, value: chunk });
    } else {
      buffered.push(chunk);
    }
  };

  const close = (): void => {
    if (closed || hasFailure) return;
    closed = true;
    let waiter = waiters.shift();
    while (waiter) {
      waiter.resolve({ done: true, value: undefined });
      waiter = waiters.shift();
    }
  };

  const fail = (err: unknown): void => {
    if (closed || hasFailure) return;
    hasFailure = true;
    failure = err instanceof Error ? err : new Error(String(err));
    let waiter = waiters.shift();
    while (waiter) {
      waiter.reject(failure);
      waiter = waiters.shift();
    }
  };

  const toStreamBody = (onCancel: () => void): ReadableStream<Uint8Array> => {
    if (typeof ReadableStream === "function") {
      return new ReadableStream<Uint8Array>({
        pull(controller) {
          const next = buffered.shift();
          if (next) {
            controller.enqueue(next);
            return;
          }
          if (hasFailure) {
            controller.error(failure);
            return;
          }
          if (closed) {
            controller.close();
          }
        },
        start(controller) {
          queueApi.enqueue = (chunk: Uint8Array) => {
            if (closed || hasFailure || chunk.byteLength === 0) return;
            try {
              controller.enqueue(chunk);
            } catch (err) {
              ignoreExpectedError(err, "stream_closed");
              buffered.push(chunk);
            }
          };
          queueApi.close = () => {
            if (closed || hasFailure) return;
            closed = true;
            try {
              controller.close();
            } catch (err) {
              ignoreExpectedError(err, "stream_closed");
            }
          };
          queueApi.fail = (err: unknown) => {
            if (closed || hasFailure) return;
            hasFailure = true;
            failure = err;
            try {
              controller.error(err);
            } catch (inner) {
              ignoreExpectedError(inner, "stream_closed");
            }
          };
        },
        cancel() {
          closed = true;
          onCancel();
        },
      });
    }

    const minimalReader = {
      closed: Promise.resolve(undefined),
      read(): Promise<ReadableStreamReadResult<Uint8Array>> {
        const next = buffered.shift();
        if (next) return Promise.resolve({ done: false, value: next });
        if (hasFailure) {
          return Promise.reject(failure instanceof Error ? failure : new Error(String(failure)));
        }
        if (closed) return Promise.resolve({ done: true, value: undefined });
        return new Promise((resolve, reject) => {
          waiters.push({ resolve, reject });
        });
      },
      cancel(): Promise<void> {
        close();
        onCancel();
        return Promise.resolve();
      },
      releaseLock(): void {
        // Minimal shim owns no exclusive lock.
      },
    };
    return {
      getReader: () => minimalReader,
    } as unknown as ReadableStream<Uint8Array>;
  };

  const queueApi: StreamingChunkQueue = { enqueue, close, fail, toStreamBody };
  return queueApi;
}

function buildXhrStreamingResponse(params: {
  readonly status: number;
  readonly statusText: string;
  readonly headers: Headers;
  readonly body: ReadableStream<Uint8Array>;
  readonly getFullText: () => string;
}): Response {
  if (typeof Response === "function" && typeof ReadableStream === "function") {
    return new Response(params.body, {
      status: params.status,
      statusText: params.statusText,
      headers: params.headers,
    });
  }
  return {
    ok: params.status >= 200 && params.status < 300,
    status: params.status,
    statusText: params.statusText,
    headers: params.headers,
    body: params.body,
    text: () => Promise.resolve(params.getFullText()),
    json: () => Promise.resolve(JSON.parse(params.getFullText()) as unknown),
  } as unknown as Response;
}

function performProgressiveXhrStream(
  url: string,
  method: string,
  headers: Readonly<Record<string, string>>,
  signal: AbortSignal | undefined,
  factory: () => XMLHttpRequest,
): Promise<Response> {
  if (signal?.aborted) {
    return Promise.reject(signal.reason instanceof Error ? signal.reason : createAbortError());
  }

  return new Promise<Response>((resolve, reject) => {
    const xhr = factory();
    const queue = createChunkQueue();
    let settled = false;
    let cursor = 0;

    const detachAbort = (): void => {
      signal?.removeEventListener("abort", onAbort);
    };

    const abortXhr = (): void => {
      detachAbort();
      try {
        xhr.abort();
      } catch (err) {
        ignoreExpectedError(err, "abort_cancelled");
      }
    };

    const onAbort = (): void => {
      const reason = signal?.reason instanceof Error ? signal.reason : createAbortError();
      if (!settled) {
        settled = true;
        reject(reason);
      } else {
        queue.fail(reason);
      }
      abortXhr();
    };

    const flushProgress = (): void => {
      const text = typeof xhr.responseText === "string" ? xhr.responseText : "";
      if (text.length <= cursor) return;
      const delta = text.slice(cursor);
      cursor = text.length;
      queue.enqueue(encodeUtf8(delta));
    };

    const resolveHeaders = (): void => {
      if (settled) return;
      if (xhr.readyState < 2 || xhr.status === 0) return;
      settled = true;
      const respHeaders = parseRawHeaders(xhr.getAllResponseHeaders());
      const body = queue.toStreamBody(abortXhr);
      resolve(
        buildXhrStreamingResponse({
          status: xhr.status,
          statusText: xhr.statusText || "",
          headers: respHeaders,
          body,
          getFullText: () => (typeof xhr.responseText === "string" ? xhr.responseText : ""),
        }),
      );
    };

    xhr.onreadystatechange = () => {
      if (xhr.readyState >= 2) {
        resolveHeaders();
      }
      if (xhr.readyState === 3) {
        flushProgress();
      } else if (xhr.readyState === 4) {
        detachAbort();
        if (!settled) {
          if (xhr.status > 0) {
            resolveHeaders();
          } else {
            settled = true;
            reject(new TypeError("SSE network request failed"));
            return;
          }
        }
        flushProgress();
        queue.close();
      }
    };

    xhr.onprogress = () => {
      if (!settled) resolveHeaders();
      flushProgress();
    };

    xhr.onload = () => {
      detachAbort();
      if (!settled) {
        resolveHeaders();
      }
      flushProgress();
      queue.close();
    };

    xhr.onerror = () => {
      detachAbort();
      const err = new TypeError("SSE network request failed");
      if (!settled) {
        settled = true;
        reject(err);
      } else {
        queue.fail(err);
      }
    };

    xhr.onabort = () => {
      detachAbort();
      const err = createAbortError();
      if (!settled) {
        settled = true;
        reject(err);
      } else {
        queue.close();
      }
    };

    signal?.addEventListener("abort", onAbort, { once: true });
    xhr.open(method, url, true);
    for (const [key, value] of Object.entries(headers)) {
      xhr.setRequestHeader(key, value);
    }
    xhr.send();
  });
}

function hasReadableBody(response: Response): boolean {
  return Boolean(response.body && typeof response.body.getReader === "function");
}

/**
 * Dedicated streaming `FetchLike` for Mobile SSE (`/api/v1/events`). Bypasses the buffered
 * OkHttp `performNativeHttpRequest` path and 8s HTTP request timeout, prefers streaming
 * `expo/fetch`, and falls back to progressive `XMLHttpRequest` on RN/Hermes runtimes lacking
 * Web Streams while sharing Keychain Bearer, workspace headers, and HTTP 401 stratification.
 */
export function createMobileSseFetch(options: MobileSseFetchOptions): FetchLike {
  const xhrFactory =
    options.xmlHttpRequestFactory ??
    (typeof globalThis.XMLHttpRequest === "function"
      ? () => new globalThis.XMLHttpRequest()
      : null);

  const notifyIfUnauthorized = async (response: Response): Promise<void> => {
    if (response.status !== 401 || !options.onAuthError) return;
    let bodyText = "";
    try {
      bodyText = typeof response.clone === "function" ? await response.clone().text() : "";
    } catch (err) {
      ignoreExpectedError(err, "stream_closed");
    }
    await options.onAuthError(parseAuthError(response.status, bodyText));
  };

  return async (input, init) => {
    const configuredBase = options.getServerBaseUrl ? options.getServerBaseUrl() : null;
    if (options.getServerBaseUrl && (!configuredBase || !configuredBase.trim())) {
      throw new InkadeApiError(0, "OFFLINE", "Inkade server base URL is not configured");
    }
    if (options.isOnline && !options.isOnline()) {
      throw new InkadeApiError(0, "OFFLINE", "Device is currently offline");
    }

    const meta = extractRequestMeta(input, init, configuredBase);
    if (meta.signal?.aborted) {
      throw createAbortError();
    }

    const rawToken = await options.getAuthToken();
    if (meta.signal?.aborted) {
      throw createAbortError();
    }
    const cleanToken = typeof rawToken === "string" && rawToken.trim().length > 0 ? rawToken.trim() : null;
    if (cleanToken) {
      meta.headers.authorization = `Bearer ${cleanToken}`;
    }
    const rawWs = options.getWorkspaceId?.();
    const cleanWs = typeof rawWs === "string" && rawWs.trim().length > 0 ? rawWs.trim() : null;
    if (cleanWs && !meta.headers["x-inkade-workspace"]) {
      meta.headers["x-inkade-workspace"] = cleanWs;
    }

    const requestInit: RequestInit = {
      method: meta.method,
      headers: meta.headers,
      ...(meta.signal ? { signal: meta.signal } : {}),
    };

    if (options.fetchImpl) {
      const response = await options.fetchImpl(meta.url, requestInit);
      await notifyIfUnauthorized(response);
      return response;
    }

    if (options.useExpoFetch !== false) {
      const expoFetch = resolveExpoFetch();
      if (expoFetch) {
        const response = await expoFetch(meta.url, requestInit);
        if (!response.ok || hasReadableBody(response)) {
          await notifyIfUnauthorized(response);
          return response;
        }
      }
    }

    if (xhrFactory) {
      const response = await performProgressiveXhrStream(
        meta.url,
        meta.method,
        meta.headers,
        meta.signal,
        xhrFactory,
      );
      await notifyIfUnauthorized(response);
      return response;
    }

    const response = await globalThis.fetch(meta.url, requestInit);
    await notifyIfUnauthorized(response);
    return response;
  };
}
