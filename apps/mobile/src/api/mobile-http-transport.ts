import { isPlainRecord, normalizeBaseUrl } from "@inkade/core";
import { encodeUint8ArrayToBase64, InkadeApiError, isLikelyNetworkError, type FetchLike } from "@inkade/sdk";
import {
  decodeBase64ToUint8Array,
  performNativeHttpRequest,
  type NativeHttpRequestInput,
  type NativeHttpResponseResult,
} from "../../modules/inkade-offline-shell/index.ts";
import { decodeUtf8Pure, encodeUtf8Pure } from "../storage/runtime-polyfills.ts";

export type MobileFetchStatus = "idle" | "fetching" | "retrying" | "offline_paused" | "session_expired" | "revoked";

export interface MobileBridgeAuthError {
  readonly kind: "session_expired" | "token_revoked";
  readonly status: 401;
  readonly code: string;
  readonly message: string;
}

export type NativeHttpRequester = (input: NativeHttpRequestInput) => Promise<NativeHttpResponseResult | null>;

export interface MobileHttpTransportOptions {
  readonly getServerBaseUrl?: (() => string | null) | undefined;
  readonly getSecureToken: () => Promise<string | null | undefined> | string | null | undefined;
  readonly getWorkspaceId?: (() => string | null | undefined) | undefined;
  readonly fetchImpl?: FetchLike | undefined;
  readonly performNativeRequest?: NativeHttpRequester | undefined;
  readonly isOnline?: (() => boolean) | undefined;
  readonly onFetchStatusChange?: ((status: MobileFetchStatus) => void) | undefined;
  readonly onAuthError?: ((error: MobileBridgeAuthError) => void | Promise<void>) | undefined;
  readonly requestTimeoutMs?: number | undefined;
  readonly offlinePauseThreshold?: number | undefined;
}

export interface MobileHttpTransportController {
  readonly fetch: FetchLike;
  getFetchStatus(): MobileFetchStatus;
  resetFetchStatus(nextStatus?: MobileFetchStatus): void;
}

interface RawTransportResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly bodyBytes: Uint8Array;
}

interface CircuitState {
  status: MobileFetchStatus;
  failures: number;
  readonly offlinePauseThreshold: number;
  transition(next: MobileFetchStatus): void;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 8_000;
const DEFAULT_OFFLINE_PAUSE_THRESHOLD = 2;
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);
const TEXTUAL_CONTENT_TYPE_RE = /^text\/|json|xml|javascript|urlencoded/i;

const encodeUtf8 = (text: string): Uint8Array =>
  typeof globalThis.TextEncoder === "function" ? new globalThis.TextEncoder().encode(text) : encodeUtf8Pure(text);

const decodeUtf8 = (bytes: Uint8Array): string =>
  typeof globalThis.TextDecoder === "function" ? new globalThis.TextDecoder().decode(bytes) : decodeUtf8Pure(bytes);

function createAbortError(message = "Request aborted"): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

function isAbortOrTimeoutError(error: unknown): boolean {
  if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) return true;
  return /abort|timeout|timed out/i.test(error instanceof Error ? error.message : String(error));
}

function extractApiError(status: number, bodyText: string): InkadeApiError {
  let code = "HTTP_ERROR";
  let message = `Request failed with status ${status}`;
  let details: Record<string, unknown> | undefined;
  if (bodyText.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(bodyText);
      if (isPlainRecord(parsed) && isPlainRecord(parsed.error)) {
        if (typeof parsed.error.code === "string") code = parsed.error.code;
        if (typeof parsed.error.message === "string") message = parsed.error.message;
        if (isPlainRecord(parsed.error.details)) details = parsed.error.details;
      } else if (isPlainRecord(parsed) && typeof parsed.message === "string") {
        message = parsed.message;
      }
    } catch { /* non-JSON error body */ }
  }
  return new InkadeApiError(status, code, message, details);
}

function buildStandardResponse({ status, headers, bodyBytes }: RawTransportResponse): Response {
  if (NULL_BODY_STATUSES.has(status)) return new Response(null, { status, headers });
  const body = TEXTUAL_CONTENT_TYPE_RE.test(headers["content-type"] ?? "")
    ? decodeUtf8(bodyBytes)
    : new Uint8Array(bodyBytes);
  return new Response(body, { status, headers });
}

type ExpoFetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;
let cachedExpoFetch: FetchLike | null | undefined;
let cachedDefaultFetch: FetchLike | undefined;

export function resolveExpoFetch(): FetchLike | null {
  if (cachedExpoFetch !== undefined) return cachedExpoFetch;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require("expo/fetch") as { readonly fetch?: ExpoFetchLike };
    cachedExpoFetch =
      typeof mod?.fetch === "function"
        ? (input, init) =>
            mod.fetch!(typeof input === "string" || input instanceof URL ? input : input.url, init)
        : null;
  } catch { /* non-RN runtime falls back cleanly */
    cachedExpoFetch = null;
  }
  return cachedExpoFetch;
}

function resolveDefaultExpoOrGlobalFetch(): FetchLike {
  if (cachedDefaultFetch) return cachedDefaultFetch;
  cachedDefaultFetch = resolveExpoFetch() ?? ((input, init) => globalThis.fetch(input, init));
  return cachedDefaultFetch;
}

function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(signal.reason instanceof Error ? signal.reason : createAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => { reject(signal.reason instanceof Error ? signal.reason : createAbortError()); };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => { signal.removeEventListener("abort", onAbort); resolve(value); },
      (err: unknown) => { signal.removeEventListener("abort", onAbort); reject(err instanceof Error ? err : new Error(String(err))); },
    );
  });
}

async function resolveNativeBodyBytes(body: BodyInit | null | undefined): Promise<Uint8Array | null> {
  if (body === undefined || body === null) return null;
  if (typeof body === "string") return encodeUtf8(body);
  if (body instanceof Uint8Array) return body;
  if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) return encodeUtf8(body.toString());
  if (typeof Blob !== "undefined" && body instanceof Blob) return new Uint8Array(await body.arrayBuffer());
  return null;
}

interface RawDispatchParams {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: BodyInit | null | undefined;
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
  readonly fetchImpl?: FetchLike | undefined;
  readonly nativeRequester: NativeHttpRequester;
}

async function dispatchRawRequest(params: RawDispatchParams): Promise<RawTransportResponse> {
  const isFormData = typeof FormData !== "undefined" && params.body instanceof FormData;
  if (!params.fetchImpl && !isFormData) {
    const bodyBytes = await resolveNativeBodyBytes(params.body);
    const nativeRes = await raceWithSignal(
      params.nativeRequester({
        url: params.url,
        method: params.method,
        headers: params.headers,
        ...(bodyBytes !== null ? { bodyBase64: encodeUint8ArrayToBase64(bodyBytes) } : {}),
        timeoutMs: params.timeoutMs,
      }),
      params.signal,
    );
    if (nativeRes !== null) {
      return { status: nativeRes.status, headers: nativeRes.headers, bodyBytes: decodeBase64ToUint8Array(nativeRes.bodyBase64) };
    }
  }
  const fetchFn = params.fetchImpl ?? resolveDefaultExpoOrGlobalFetch();
  let fetchBody: BodyInit | undefined;
  if (params.body instanceof Uint8Array) {
    fetchBody = new Uint8Array(params.body);
  } else if (params.body !== undefined && params.body !== null) {
    fetchBody = params.body;
  }
  const resp = await fetchFn(params.url, {
    method: params.method,
    headers: params.headers,
    ...(fetchBody !== undefined ? { body: fetchBody } : {}),
    signal: params.signal,
  });
  const respHeaders: Record<string, string> = {};
  resp.headers.forEach((value, key) => { respHeaders[key.toLowerCase()] = value; });
  return {
    status: resp.status,
    headers: respHeaders,
    bodyBytes: NULL_BODY_STATUSES.has(resp.status) ? new Uint8Array(0) : new Uint8Array(await resp.arrayBuffer()),
  };
}

function resolveRequestMeta(input: string | URL | Request, init: RequestInit | undefined, base: string | null) {
  const isRequest = typeof Request !== "undefined" && input instanceof Request;
  let rawUrl: string;
  if (typeof input === "string") rawUrl = input;
  else if (input instanceof URL) rawUrl = input.toString();
  else rawUrl = input.url;
  const url = rawUrl.startsWith("/") && base ? `${normalizeBaseUrl(base)}${rawUrl}` : rawUrl;
  const method = (init?.method ?? (isRequest ? input.method : "GET")).trim().toUpperCase();
  const headers: Record<string, string> = {};
  if (isRequest) input.headers.forEach((value, key) => { headers[key.toLowerCase()] = value; });
  if (init?.headers) new Headers(init.headers).forEach((value, key) => { headers[key.toLowerCase()] = value; });
  return { url, method, headers, signal: init?.signal ?? (isRequest ? input.signal : undefined) };
}

async function applyHttpOutcome(
  raw: RawTransportResponse,
  circuit: CircuitState,
  onAuthError?: MobileHttpTransportOptions["onAuthError"],
): Promise<Response> {
  if (raw.status >= 200 && raw.status < 300) {
    circuit.failures = 0;
    circuit.transition("idle");
    return buildStandardResponse(raw);
  }
  if (raw.status === 401) {
    const apiError = extractApiError(raw.status, decodeUtf8(raw.bodyBytes));
    const isRevoked = apiError.code === "TOKEN_REVOKED";
    circuit.transition(isRevoked ? "revoked" : "session_expired");
    await onAuthError?.({
      kind: isRevoked ? "token_revoked" : "session_expired",
      status: 401,
      code: isRevoked ? "TOKEN_REVOKED" : apiError.code || "SESSION_EXPIRED",
      message: apiError.message,
    });
    return buildStandardResponse(raw);
  }
  if (raw.status === 408 || raw.status === 429 || raw.status >= 500) {
    circuit.failures += 1;
    circuit.transition(circuit.failures >= circuit.offlinePauseThreshold ? "offline_paused" : "retrying");
  } else {
    circuit.failures = 0;
    circuit.transition("idle");
  }
  return buildStandardResponse(raw);
}

function recordFailure(circuit: CircuitState, error: unknown, isOnline?: () => boolean): void {
  if (isLikelyNetworkError(error) || isAbortOrTimeoutError(error)) {
    circuit.failures += 1;
    circuit.transition(isOnline?.() === false || circuit.failures >= circuit.offlinePauseThreshold ? "offline_paused" : "retrying");
  } else {
    circuit.transition("idle");
  }
}

/**
 * Creates the single unified mobile HTTP transport (`FetchLike`) shared by React Query
 * `InkadeClient` calls and `SyncEngine` (`createSdkSyncTransport`). Injects Keychain Bearer +
 * optional workspace headers, routes via native OkHttp/URLSession (with `expo/fetch` fallback),
 * enforces timeouts + Lie-Fi circuit breaking, and stratifies HTTP 401 errors.
 */
export function createMobileHttpTransport(options: MobileHttpTransportOptions): MobileHttpTransportController {
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const nativeRequester = options.performNativeRequest ?? performNativeHttpRequest;
  const circuit: CircuitState = {
    status: "idle",
    failures: 0,
    offlinePauseThreshold: Math.max(1, options.offlinePauseThreshold ?? DEFAULT_OFFLINE_PAUSE_THRESHOLD),
    transition(next) {
      if (circuit.status === next) return;
      circuit.status = next;
      options.onFetchStatusChange?.(next);
    },
  };

  const unifiedFetch: FetchLike = async (input, init) => {
    const configuredBase = options.getServerBaseUrl ? options.getServerBaseUrl() : null;
    if (options.getServerBaseUrl && (!configuredBase || !configuredBase.trim())) {
      circuit.transition("offline_paused");
      throw new InkadeApiError(0, "OFFLINE", "Inkade server base URL is not configured");
    }
    if (options.isOnline && !options.isOnline()) {
      circuit.transition("offline_paused");
      throw new InkadeApiError(0, "OFFLINE", "Device is currently offline");
    }
    const meta = resolveRequestMeta(input, init, configuredBase);
    if (meta.signal?.aborted) throw createAbortError();
    circuit.transition("fetching");

    let rawToken: string | null | undefined;
    try {
      rawToken = await options.getSecureToken();
    } catch (err) {
      circuit.transition("idle");
      throw err;
    }
    if (meta.signal?.aborted) {
      circuit.transition("idle");
      throw createAbortError();
    }
    const cleanToken = typeof rawToken === "string" && rawToken.trim().length > 0 ? rawToken.trim() : null;
    if (cleanToken) meta.headers.authorization = `Bearer ${cleanToken}`;
    const rawWs = options.getWorkspaceId?.();
    const cleanWs = typeof rawWs === "string" && rawWs.trim().length > 0 ? rawWs.trim() : null;
    if (cleanWs && !meta.headers["x-inkade-workspace"]) meta.headers["x-inkade-workspace"] = cleanWs;

    const timeoutController = new AbortController();
    const onCallerAbort = (): void => { timeoutController.abort(meta.signal?.reason ?? createAbortError()); };
    meta.signal?.addEventListener("abort", onCallerAbort, { once: true });
    const timeoutId = setTimeout(() => { timeoutController.abort(createAbortError("Request timed out")); }, requestTimeoutMs);

    try {
      const rawResponse = await dispatchRawRequest({
        url: meta.url, method: meta.method, headers: meta.headers, body: init?.body,
        timeoutMs: requestTimeoutMs, signal: timeoutController.signal, fetchImpl: options.fetchImpl, nativeRequester,
      });
      return await applyHttpOutcome(rawResponse, circuit, options.onAuthError);
    } catch (error) {
      if (meta.signal?.aborted) {
        circuit.transition("idle");
      } else {
        recordFailure(circuit, error, options.isOnline);
      }
      throw error;
    } finally {
      clearTimeout(timeoutId);
      meta.signal?.removeEventListener("abort", onCallerAbort);
    }
  };

  return {
    fetch: unifiedFetch,
    getFetchStatus: () => circuit.status,
    resetFetchStatus: (nextStatus = "idle") => { circuit.failures = 0; circuit.transition(nextStatus); },
  };
}
