/**
 * Low-level HTTP transport for `@inkade/sdk`.
 *
 * Runtime response-validation boundary (`ARCH-PLAN.md` §8):
 * - **Validated at runtime**:
 *   - `resources/bootstrap.ts` (`parseAuthEmailSessionResponse`): strict zero-Zod structural check.
 *   - `resources/ai.ts` (`parseAiSseEvent`): top-level object + non-empty `type` check (payload inner fields are NOT validated).
 *   - `resources/sync.ts` paired with `@inkade/sync-engine`: Sync V4 protocol/manifest/op double-layer validation.
 * - **NOT runtime-validated** (rely on server-side contract tests and TypeScript compile-time types):
 *   - `readResponseJsonWithDeadline` (`JSON.parse(...) as T`): enforces HTTP deadline/abort and JSON syntax only.
 *   - `requestJson` / `requestContract`: pass-through callers across general REST resource endpoints.
 *   - `parseApiErrorFromResponse`: best-effort extraction of structured error envelope fields only.
 */
import type { WorkspaceId } from "@inkade/core";
import { ignoreExpectedError } from "@inkade/core/pure";
import {
  interpolateEndpointPath,
  type AnyEndpointDescriptor,
  type ContractRequestInput,
  type DescriptorWireResponse,
} from "@inkade/core/contracts";
import {
  createAbortError,
  createTimeoutError,
  InkadeApiError,
  isLikelyNetworkError,
  isTimeoutError,
} from "./errors.ts";

export { isLikelyNetworkError };

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

export interface RequestInitWithTimeout extends RequestInit {
  /** Per-request deadline in ms. Pass `0` or a negative number only to explicitly disable deadlines. */
  readonly timeoutMs?: number | undefined;
}

export interface ComposedDeadlineSignal {
  readonly signal: AbortSignal;
  readonly didTimeout: () => boolean;
  readonly getTimeoutError: () => Error | null;
  readonly cleanup: () => void;
}

function normalizeAbortReason(reason: unknown, fallbackMessage: string): Error {
  return reason instanceof Error ? reason : createAbortError(fallbackMessage);
}

/**
 * Links an optional caller `AbortSignal` with an optional finite deadline while keeping
 * `TimeoutError` strictly distinct from caller-initiated `AbortError`.
 */
export function composeSignalWithDeadline(
  callerSignal: AbortSignal | null | undefined,
  timeoutMs: number | undefined,
  options?: { readonly message?: string | undefined; readonly outcomeMayBeUnknown?: boolean | undefined },
): ComposedDeadlineSignal {
  const controller = new AbortController();
  let timedOut = false;
  let timeoutError: Error | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let cleaned = false;

  const onCallerAbort = (): void => {
    if (controller.signal.aborted) return;
    controller.abort(normalizeAbortReason(callerSignal?.reason, "The operation was aborted."));
  };

  if (callerSignal) {
    if (callerSignal.aborted) {
      onCallerAbort();
    } else {
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }
  }

  if (
    !controller.signal.aborted &&
    typeof timeoutMs === "number" &&
    Number.isFinite(timeoutMs) &&
    timeoutMs > 0
  ) {
    timer = setTimeout(() => {
      timer = null;
      if (controller.signal.aborted) return;
      timedOut = true;
      timeoutError = createTimeoutError(
        options?.message ?? `Request timed out after ${timeoutMs}ms`,
        options?.outcomeMayBeUnknown !== undefined
          ? { outcomeMayBeUnknown: options.outcomeMayBeUnknown }
          : undefined,
      );
      controller.abort(timeoutError);
    }, timeoutMs);
  }

  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (callerSignal) {
      callerSignal.removeEventListener("abort", onCallerAbort);
    }
  };

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    getTimeoutError: () => timeoutError,
    cleanup,
  };
}

function cancelBodyQuietly(
  target: { cancel(reason?: unknown): Promise<unknown> } | null | undefined,
  reason: unknown,
): void {
  if (!target) return;
  void target.cancel(reason).then(undefined, (err: unknown) => {
    ignoreExpectedError(err, "stream_closed");
  });
}

function raceWithDeadlineSignal<T>(
  operation: Promise<T>,
  composed: ComposedDeadlineSignal,
  onAbort?: (reason: Error) => void,
  onLateResolve?: (value: T) => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const detach = (): void => {
      composed.signal.removeEventListener("abort", onAbortListener);
    };
    const resolveReason = (): Error => {
      if (composed.didTimeout()) {
        return composed.getTimeoutError() ?? createTimeoutError("Request timed out");
      }
      return normalizeAbortReason(composed.signal.reason, "The operation was aborted.");
    };
    const onAbortListener = (): void => {
      if (settled) return;
      settled = true;
      detach();
      const reason = resolveReason();
      onAbort?.(reason);
      reject(reason);
    };
    if (composed.signal.aborted) {
      onAbortListener();
      return;
    }
    composed.signal.addEventListener("abort", onAbortListener, { once: true });
    operation.then(
      (value) => {
        if (settled) {
          onLateResolve?.(value);
          return;
        }
        settled = true;
        detach();
        resolve(value);
      },
      (err: unknown) => {
        if (settled) return;
        settled = true;
        detach();
        if (composed.didTimeout() && !isTimeoutError(err)) {
          reject(composed.getTimeoutError() ?? createTimeoutError("Request timed out"));
          return;
        }
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

async function readResponseJsonWithDeadline<T>(
  response: Response,
  composed: ComposedDeadlineSignal,
): Promise<T> {
  if (!response.body) {
    return raceWithDeadlineSignal(response.json() as Promise<T>, composed);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let aborted = false;
  try {
    for (;;) {
      const { done, value } = await raceWithDeadlineSignal(
        reader.read(),
        composed,
        (reason) => {
          aborted = true;
          cancelBodyQuietly(reader, reason);
        },
      );
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      chunks.push(value);
      total += value.byteLength;
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const parsed: unknown = JSON.parse(new TextDecoder().decode(merged));
    return parsed as T;
  } finally {
    if (!aborted) {
      try {
        reader.releaseLock();
      } catch (err) {
        ignoreExpectedError(err, "stream_closed");
      }
    }
  }
}

/** Trims whitespace and trailing slashes from an API base URL without pulling Zod into root SDK bundles. */
export function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

export interface ExponentialBackoffOptions {
  readonly initialDelayMs?: number | undefined;
  readonly maxDelayMs?: number | undefined;
  readonly maxExponent?: number | undefined;
  /**
   * `"full"` applies AWS-style full jitter (`random(0, cappedDelay)`), which de-synchronizes a fleet of
   * clients that all failed at the same instant (reconnect storms after a proxy restart). It defaults to
   * `"none"` so persisted retry timestamps (`computeOfflineNextRetryAt`) stay deterministic.
   */
  readonly jitter?: "none" | "full" | undefined;
  /** Injectable RNG returning `[0, 1)`; only used when `jitter: "full"`. */
  readonly random?: (() => number) | undefined;
}

/** Computes capped exponential backoff in ms for 1-based `attempt >= 1`. */
export function computeExponentialBackoffMs(
  attempt: number,
  options?: ExponentialBackoffOptions,
): number {
  const initialDelayMs = options?.initialDelayMs ?? 1_000;
  const maxDelayMs = options?.maxDelayMs ?? 5 * 60 * 1_000;
  const maxExponent = options?.maxExponent ?? 10;
  const exponent = Math.max(0, Math.min(Math.floor(attempt) - 1, maxExponent));
  const cappedDelayMs = Math.min(maxDelayMs, initialDelayMs * 2 ** exponent);
  if (options?.jitter !== "full") return cappedDelayMs;
  const random = options.random ?? Math.random;
  return Math.max(0, Math.min(cappedDelayMs, Math.floor(random() * cappedDelayMs)));
}

/** Parses Inkade JSON `{ error: { code, message, details } }` payloads from a non-OK `Response`. */
export async function parseApiErrorFromResponse(
  response: Response,
  fallbackMessage = `Request failed with status ${response.status}`,
): Promise<InkadeApiError> {
  let code = "HTTP_ERROR";
  let message = fallbackMessage;
  let details: Record<string, unknown> | undefined;
  try {
    const parsed = (await response.json()) as {
      error?: { code?: string; message?: string; details?: Record<string, unknown> };
      message?: string;
    };
    if (parsed.error) {
      code = parsed.error.code ?? code;
      message = parsed.error.message ?? message;
      details = parsed.error.details;
    } else if (parsed.message) {
      message = parsed.message;
    }
  } catch {
    // Response is not JSON (e.g. HTML gateway error); keep HTTP status fallback.
  }
  return new InkadeApiError(response.status, code, message, details);
}

export interface MultipartFilePart {
  readonly data: Blob | Uint8Array;
  readonly filename?: string | undefined;
  readonly mimeType?: string | undefined;
}

/** Builds a `FormData` payload from file parts and optional scalar/string-array fields. */
export function buildMultipartBody(
  files: Record<string, MultipartFilePart | undefined>,
  fields?: Record<string, string | number | boolean | readonly string[] | undefined>,
): FormData {
  const form = new FormData();
  for (const [key, part] of Object.entries(files)) {
    if (!part) continue;
    let blob: Blob;
    if (part.data instanceof Blob) {
      blob = part.data;
    } else {
      const copy = new Uint8Array(part.data.byteLength);
      copy.set(part.data);
      blob = new Blob([copy], { type: part.mimeType ?? "application/octet-stream" });
    }
    if (part.filename !== undefined) {
      form.set(key, blob, part.filename);
    } else {
      form.set(key, blob);
    }
  }
  if (fields) {
    for (const [key, value] of Object.entries(fields)) {
      if (value === undefined) continue;
      if (Array.isArray(value)) {
        if (value.length > 0) form.set(key, JSON.stringify(value));
      } else {
        form.set(key, String(value));
      }
    }
  }
  return form;
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/**
 * Pure-JS RFC 4648 Base64 encoder for `Uint8Array` (Hermes-safe; zero `Buffer`/`btoa`/`Blob` dependency).
 */
export function encodeUint8ArrayToBase64(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return "";
  const chunks: string[] = [];
  const len = bytes.byteLength;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i] ?? 0;
    const hasB1 = i + 1 < len;
    const hasB2 = i + 2 < len;
    const b1 = hasB1 ? (bytes[i + 1] ?? 0) : 0;
    const b2 = hasB2 ? (bytes[i + 2] ?? 0) : 0;

    const c0 = b0 >> 2;
    const c1 = ((b0 & 0x03) << 4) | (b1 >> 4);
    const c2 = ((b1 & 0x0f) << 2) | (b2 >> 6);
    const c3 = b2 & 0x3f;

    chunks.push(
      `${BASE64_ALPHABET[c0] ?? ""}${BASE64_ALPHABET[c1] ?? ""}${
        hasB1 ? (BASE64_ALPHABET[c2] ?? "") : "="
      }${hasB2 ? (BASE64_ALPHABET[c3] ?? "") : "="}`,
    );
  }
  return chunks.join("");
}

export type FetchCredentials = "omit" | "same-origin" | "include";

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface InkadeClientConfig {
  readonly baseUrl: string;
  readonly token?: string | undefined;
  readonly workspaceId?: WorkspaceId | string | null | undefined;
  readonly credentials?: FetchCredentials | undefined;
  readonly fetch?: FetchLike | typeof fetch | undefined;
  readonly preferJsonAttachmentUpload?: boolean | undefined;
  readonly requestTimeoutMs?: number | undefined;
}

export type InkadeClientOptions = InkadeClientConfig;

export interface InkadeConnectionConfig {
  readonly baseUrl: string;
  readonly token?: string | undefined;
  readonly workspaceId?: string | undefined;
  readonly credentials?: FetchCredentials | undefined;
  readonly fetch: FetchLike;
  readonly preferJsonAttachmentUpload?: boolean | undefined;
  readonly requestTimeoutMs?: number | undefined;
}

function normalizeWorkspaceId(raw: WorkspaceId | string | null | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

const MUTATING_HTTP_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const SYNCED_DOMAIN_WRITE_ROOTS = new Set([
  "documents",
  "outline-nodes",
  "tasks",
  "projects",
  "spaces",
  "objects",
  "object-types",
  "comments",
  "entity-links",
  "entity-tags",
  "milestones",
  "property-schemas",
  "preferences",
  "views",
  "saved-views",
  "clips",
  "daily",
  "inbox",
  "briefings",
  "calendar",
  "calendar-subscriptions",
  "workflows",
  "workflow-states",
  "templates",
  "artifacts",
  "task-reminders",
  "focus-sessions",
  "tags",
  "workspaces",
  "context-packs",
  "pdf",
  "pdf-assets",
  "thread-bindings",
  "import",
  "audit-logs",
  "audit",
]);

function extractPathname(path: string): string {
  const withoutFragment = path.split("#", 1)[0] ?? "";
  const withoutQuery = withoutFragment.split("?", 1)[0] ?? "";
  let pathname = withoutQuery;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(pathname)) {
    try {
      pathname = new URL(pathname).pathname;
    } catch {
      // intentional-fallback: keep the raw path when URL parsing rejects an unusual absolute input.
    }
  }
  if (!pathname.startsWith("/")) {
    pathname = `/${pathname}`;
  }
  if (pathname.length > 1) {
    pathname = pathname.replace(/\/+$/, "");
  }
  return pathname;
}

function isPathOrChild(pathname: string, base: string): boolean {
  return pathname === base || pathname.startsWith(`${base}/`);
}

function isProtocolMismatchExemptMutation(method: string, pathname: string): boolean {
  if (isPathOrChild(pathname, "/api/v1/sync")) return true;
  if (isPathOrChild(pathname, "/api/v1/attachments")) return true;
  if (isPathOrChild(pathname, "/api/auth")) return true;
  if (isPathOrChild(pathname, "/api/v1/auth")) return true;
  if (pathname === "/api/v1/whoami") return true;
  if (isPathOrChild(pathname, "/api/v1/session")) return true;
  if (isPathOrChild(pathname, "/api/v1/maintenance")) return true;
  if (isPathOrChild(pathname, "/api/v1/search")) return true;
  if (isPathOrChild(pathname, "/api/v1/embed")) return true;
  if (pathname.startsWith("/api/v1/ai/test-")) return true;
  if (method === "POST") {
    if (pathname === "/api/v1/views/query") return true;
    if (pathname === "/api/v1/artifacts/validate") return true;
    if (/^\/api\/v1\/artifacts\/[^/]+\/sandbox-ticket$/.test(pathname)) return true;
    if (pathname === "/api/v1/import/preview") return true;
    if (pathname === "/api/v1/context-packs/render-adhoc") return true;
  }
  return false;
}

function isSyncedDomainMutationRequest(method: string, path: string): boolean {
  if (!MUTATING_HTTP_METHODS.has(method)) return false;
  const pathname = extractPathname(path);
  if (!pathname.startsWith("/api/v1/")) return false;
  if (isProtocolMismatchExemptMutation(method, pathname)) return false;
  const root = pathname.slice("/api/v1/".length).split("/", 1)[0] ?? "";
  return SYNCED_DOMAIN_WRITE_ROOTS.has(root);
}

export type MutationGuard = (method: string, path: string) => void;

export type QueryParamValue =
  | string
  | number
  | boolean
  | readonly string[]
  | null
  | undefined;

export interface BuildQueryOptions {
  /** `"csv"` (default) matches `objects.ts` tags serialization; `"repeat"` emits `?k=a&k=b`. */
  readonly arrayFormat?: "csv" | "repeat" | undefined;
}

export function buildQuery(
  params: Readonly<Record<string, QueryParamValue>>,
  options?: BuildQueryOptions,
): string {
  const arrayFormat = options?.arrayFormat ?? "csv";
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      const items = value as readonly string[];
      if (items.length === 0) continue;
      if (arrayFormat === "repeat") {
        for (const item of items) qs.append(key, item);
      } else {
        qs.set(key, items.join(","));
      }
    } else {
      qs.set(key, String(value));
    }
  }
  const encoded = qs.toString();
  return encoded ? `?${encoded}` : "";
}

/**
 * Shared HTTP transport for all `InkadeClient` domain resource clients.
 */
export class InkadeHttpTransport {
  private readonly baseUrl: string;
  private readonly token: string | undefined;
  private readonly workspaceId: string | undefined;
  private readonly credentials: FetchCredentials | undefined;
  private readonly fetchFn: FetchLike;
  private readonly preferJsonAttachmentUpload: boolean;
  private readonly requestTimeoutMs: number;
  private readonly hasCustomRequestTimeout: boolean;
  private mutationGuard: MutationGuard | null = null;

  constructor(config: InkadeClientConfig) {
    this.baseUrl = normalizeBaseUrl(config.baseUrl);
    this.token = config.token;
    this.workspaceId = normalizeWorkspaceId(config.workspaceId);
    this.credentials = config.credentials;
    this.fetchFn = config.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.preferJsonAttachmentUpload = Boolean(config.preferJsonAttachmentUpload);
    this.hasCustomRequestTimeout = config.requestTimeoutMs !== undefined;
    this.requestTimeoutMs = config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  prefersJsonAttachmentUpload(): boolean {
    return this.preferJsonAttachmentUpload;
  }

  setMutationGuard(guard: MutationGuard | null): void {
    this.mutationGuard = guard;
  }

  /**
   * Returns a read-only snapshot of the resolved transport configuration for SSE and React bindings.
   */
  getConnectionConfig(): InkadeConnectionConfig {
    return {
      baseUrl: this.baseUrl,
      token: this.token,
      workspaceId: this.workspaceId,
      credentials: this.credentials,
      fetch: this.fetchFn,
      ...(this.preferJsonAttachmentUpload ? { preferJsonAttachmentUpload: true } : {}),
      ...(this.hasCustomRequestTimeout ? { requestTimeoutMs: this.requestTimeoutMs } : {}),
    };
  }

  private async executeWithDeadline<T>(
    path: string,
    init: RequestInitWithTimeout,
    readSuccessBody: (response: Response, composed: ComposedDeadlineSignal) => Promise<T>,
  ): Promise<T> {
    const method = (init.method ?? "GET").toUpperCase();
    if (this.mutationGuard !== null && isSyncedDomainMutationRequest(method, path)) {
      this.mutationGuard(method, path);
    }
    const headers = new Headers(init.headers);
    if (this.token && !headers.has("authorization")) {
      headers.set("authorization", `Bearer ${this.token}`);
    }
    if (this.workspaceId && !headers.has("x-inkade-workspace")) {
      headers.set("X-Inkade-Workspace", this.workspaceId);
    }

    const { timeoutMs, signal: callerSignal, ...fetchInit } = init;
    const effectiveTimeoutMs = timeoutMs !== undefined ? timeoutMs : this.requestTimeoutMs;
    const isMutating = MUTATING_HTTP_METHODS.has(method);
    const composed = composeSignalWithDeadline(callerSignal, effectiveTimeoutMs, {
      message: `${method} ${path} timed out after ${effectiveTimeoutMs}ms`,
      ...(isMutating ? { outcomeMayBeUnknown: true } : {}),
    });

    const resolvedCredentials = fetchInit.credentials ?? this.credentials;
    try {
      const response = await raceWithDeadlineSignal(
        this.fetchFn(`${this.baseUrl}${path}`, {
          ...fetchInit,
          headers,
          signal: composed.signal,
          ...(resolvedCredentials !== undefined ? { credentials: resolvedCredentials } : {}),
        }),
        composed,
        undefined,
        (lateResponse) => {
          cancelBodyQuietly(lateResponse.body, composed.getTimeoutError() ?? composed.signal.reason);
        },
      );

      if (!response.ok) {
        const apiError = await raceWithDeadlineSignal(
          parseApiErrorFromResponse(response),
          composed,
          (reason) => {
            cancelBodyQuietly(response.body, reason);
          },
        );
        throw apiError;
      }

      return await readSuccessBody(response, composed);
    } finally {
      composed.cleanup();
    }
  }

  async requestRaw(path: string, init: RequestInitWithTimeout = {}): Promise<Response> {
    return this.executeWithDeadline(path, init, (response) => Promise.resolve(response));
  }

  async requestJson<T>(path: string, init: RequestInitWithTimeout = {}): Promise<T> {
    const headers = new Headers(init.headers);
    const isFormDataBody = typeof FormData !== "undefined" && init.body instanceof FormData;
    if (init.body !== undefined && !isFormDataBody && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    return this.executeWithDeadline(path, { ...init, headers }, (response, composed) =>
      readResponseJsonWithDeadline<T>(response, composed),
    );
  }

  /**
   * Executes a Zod-free `EndpointDescriptor`: interpolates and encodes `:param` placeholders,
   * serializes query/body values, and returns the HTTP wire envelope unchanged.
   */
  async requestContract<D extends AnyEndpointDescriptor>(
    descriptor: D,
    input: ContractRequestInput<D>,
    requestInit?: Omit<RequestInitWithTimeout, "method" | "body">,
  ): Promise<DescriptorWireResponse<D>> {
    const request = input as unknown as {
      readonly params?: Readonly<Record<string, string | number | null | undefined>>;
      readonly query?: Readonly<Record<string, QueryParamValue>>;
      readonly body?: unknown;
    };
    const path = interpolateEndpointPath(descriptor.path, request.params ?? {});
    const query =
      request.query === undefined ? "" : buildQuery(request.query);
    const init: RequestInitWithTimeout = { ...requestInit, method: descriptor.method };
    if (request.body !== undefined) {
      init.body = JSON.stringify(request.body);
    }
    return this.requestJson<DescriptorWireResponse<D>>(`${path}${query}`, init);
  }
}
