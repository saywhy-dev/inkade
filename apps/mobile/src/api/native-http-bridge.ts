import {
  asDocumentId,
  asSpaceId,
  isPlainRecord,
  markdownToPlainText,
  normalizeBaseUrl,
  safeDecodeUriComponent,
  syncEntityTypeSchema,
  syncMutationOpSchema,
  type AttachmentRecord,
  type DocumentId,
  type SpaceId,
  type SyncBlobChunkUploadResult,
  type SyncChecksumsRequest,
  type SyncChecksumsResponse,
  type SyncEntityType,
  type SyncMutationOp,
  type SyncPullRequest,
  type SyncPullResponse,
  type SyncPushRequest,
  type SyncPushResponse,
} from "@inkade/core";
import { InkadeApiError, isLikelyNetworkError, type FetchLike } from "@inkade/sdk";
import {
  enqueueWithCompaction,
  type OutboxMutationRecord,
  type StoredSyncEntity,
  type SyncOversizeEntityPayload,
  type SyncTransport,
  type SyncTransportUploadAttachmentInput,
  type SyncTransportWhoAmI,
} from "@inkade/sync-engine";
import { encodeUint8ArrayToBase64 } from "@inkade/sync-engine/sqlite-adapter";
import {
  decodeBase64ToUint8Array,
  performNativeHttpRequest,
} from "../../modules/inkade-offline-shell/index.ts";
import { decodeUtf8Pure, encodeUtf8Pure } from "../storage/runtime-polyfills.ts";
import {
  queryMobileOfflineSearch,
  type MobileOfflineSearchResult,
  type MobileSharedSyncStores,
} from "../storage/sync-sqlite-store.ts";

export type MobileFetchStatus =
  | "idle"
  | "fetching"
  | "retrying"
  | "offline_paused"
  | "session_expired"
  | "revoked";

export interface MobileBridgeAuthError {
  readonly kind: "session_expired" | "token_revoked";
  readonly status: 401;
  readonly code: string;
  readonly message: string;
}

export interface MobileNativeTransportOptions {
  readonly getServerBaseUrl: () => string | null;
  readonly getSecureToken: () => Promise<string | null | undefined> | string | null | undefined;
  readonly fetchImpl?: FetchLike | undefined;
  readonly isOnline?: (() => boolean) | undefined;
  readonly onFetchStatusChange?: ((status: MobileFetchStatus) => void) | undefined;
  readonly onAuthError?: ((error: MobileBridgeAuthError) => void | Promise<void>) | undefined;
  readonly requestTimeoutMs?: number | undefined;
  readonly offlinePauseThreshold?: number | undefined;
}

export interface MobileNativeHttpRequest {
  readonly path: string;
  readonly method?: string | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly bodyText?: string | undefined;
  readonly bodyBytes?: Uint8Array | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface MobileNativeHttpResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly bodyBytes: Uint8Array;
  readonly bodyText: string;
}

export interface MobileNativeSyncTransport extends SyncTransport {
  getFetchStatus(): MobileFetchStatus;
  resetFetchStatus(nextStatus?: MobileFetchStatus): void;
  performHttpRequest(input: MobileNativeHttpRequest): Promise<MobileNativeHttpResponse>;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 8_000;
const DEFAULT_OFFLINE_PAUSE_THRESHOLD = 2;
const ALLOWED_BRIDGE_HTTP_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);

function encodeUtf8(text: string): Uint8Array {
  if (typeof globalThis.TextEncoder === "function") {
    return new globalThis.TextEncoder().encode(text);
  }
  return encodeUtf8Pure(text);
}

function decodeUtf8(bytes: Uint8Array): string {
  if (typeof globalThis.TextDecoder === "function") {
    return new globalThis.TextDecoder().decode(bytes);
  }
  return decodeUtf8Pure(bytes);
}

let cachedDefaultFetch: FetchLike | undefined;

async function resolveDefaultExpoOrGlobalFetch(): Promise<FetchLike> {
  if (cachedDefaultFetch) {
    return cachedDefaultFetch;
  }
  try {
    const mod = await import("expo/fetch");
    if (typeof mod.fetch === "function") {
      cachedDefaultFetch = (input, init) => {
        const target = typeof input === "string" || input instanceof URL ? input : input.url;
        return mod.fetch(target, init) as unknown as Promise<Response>;
      };
      return cachedDefaultFetch;
    }
  } catch {
    // Non-native runtimes (Bun/Node tests) do not transform React Native imports; use global fetch.
  }
  cachedDefaultFetch = (input, init) => globalThis.fetch(input, init);
  return cachedDefaultFetch;
}

async function executeViaFetchLike(
  fetchFn: FetchLike,
  fullUrl: string,
  method: string,
  headers: Readonly<Record<string, string>>,
  input: MobileNativeHttpRequest,
  signal: AbortSignal,
): Promise<{
  readonly status: number;
  readonly respHeaders: Readonly<Record<string, string>>;
  readonly bodyBytes: Uint8Array;
}> {
  let fetchBody: BodyInit | undefined;
  if (input.bodyBytes !== undefined) {
    const copy = new Uint8Array(input.bodyBytes.byteLength);
    copy.set(input.bodyBytes);
    fetchBody = copy;
  } else if (input.bodyText !== undefined) {
    fetchBody = input.bodyText;
  }
  const resp = await fetchFn(fullUrl, {
    method,
    headers,
    ...(fetchBody !== undefined ? { body: fetchBody } : {}),
    signal,
  });
  return {
    status: resp.status,
    respHeaders: normalizeResponseHeaders(resp.headers),
    bodyBytes: new Uint8Array(await resp.arrayBuffer()),
  };
}

function createAbortError(message = "Request aborted"): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

function parseJsonBodySafe(text: string): unknown {
  if (!text.trim()) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function extractErrorFromRawResponse(
  status: number,
  bodyText: string,
): InkadeApiError {
  const parsed = parseJsonBodySafe(bodyText);
  let code = "HTTP_ERROR";
  let message = `Request failed with status ${status}`;
  let details: Record<string, unknown> | undefined;

  if (isPlainRecord(parsed)) {
    if (isPlainRecord(parsed.error)) {
      if (typeof parsed.error.code === "string") code = parsed.error.code;
      if (typeof parsed.error.message === "string") message = parsed.error.message;
      if (isPlainRecord(parsed.error.details)) details = parsed.error.details;
    } else if (typeof parsed.message === "string") {
      message = parsed.message;
    }
  }

  return new InkadeApiError(status, code, message, details);
}

function normalizeResponseHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

function isAbortOrTimeoutError(error: unknown): boolean {
  if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) {
    return true;
  }
  const msg = error instanceof Error ? error.message : String(error);
  return /abort|timeout|timed out/i.test(msg);
}

/**
 * Validates that a WebView-requested API path is a normalized `/api/v1/...` path or the single
 * `/api/auth/sign-out` route. Other auth endpoints must never inherit the native bridge's
 * locally-attached session credential.
 */
export function isAllowedBridgeApiPath(rawPath: string): boolean {
  if (typeof rawPath !== "string" || rawPath.length === 0) return false;
  if (/[\0\r\n\\]/.test(rawPath)) return false;
  if (
    (!rawPath.startsWith("/api/v1/") && rawPath !== "/api/auth/sign-out") ||
    rawPath.startsWith("//")
  ) {
    return false;
  }

  const pathOnly = rawPath.split(/[?#]/, 1)[0] ?? "";
  if (pathOnly.includes("//") || /%00|%5c/i.test(pathOnly)) return false;
  const decoded = safeDecodeUriComponent(pathOnly);
  if (decoded === null || decoded.includes("//") || /[\0\r\n\\]/.test(decoded)) return false;

  for (const segment of pathOnly.split("/")) {
    const decodedSeg = safeDecodeUriComponent(segment);
    if (
      segment === "." ||
      segment === ".." ||
      decodedSeg === null ||
      decodedSeg === "." ||
      decodedSeg === ".." ||
      decodedSeg.includes("/") ||
      decodedSeg.includes("\\")
    ) {
      return false;
    }
  }
  return decoded.startsWith("/api/v1/") || decoded === "/api/auth/sign-out";
}

/**
 * Creates a `SyncTransport` backed by Native HTTP (`URLSession` on iOS / `OkHttp` on Android via
 * Expo native module with `fetchImpl` fallback), attaching the Keychain/SecureStore Bearer token
 * on the native side and driving the `MobileFetchStatus` state machine cleanly.
 */
export function createMobileNativeSyncTransport(
  options: MobileNativeTransportOptions,
): MobileNativeSyncTransport {
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const offlinePauseThreshold = Math.max(
    1,
    options.offlinePauseThreshold ?? DEFAULT_OFFLINE_PAUSE_THRESHOLD,
  );

  let currentStatus: MobileFetchStatus = "idle";
  let consecutiveNetworkFailures = 0;

  const transitionStatus = (next: MobileFetchStatus): void => {
    if (currentStatus === next) return;
    currentStatus = next;
    options.onFetchStatusChange?.(next);
  };

  const executeRawHttp = async (input: MobileNativeHttpRequest): Promise<MobileNativeHttpResponse> => {
    const rawBase = options.getServerBaseUrl();
    if (!rawBase || !rawBase.trim()) {
      transitionStatus("offline_paused");
      throw new InkadeApiError(0, "OFFLINE", "Inkade server base URL is not configured");
    }

    if (options.isOnline && !options.isOnline()) {
      transitionStatus("offline_paused");
      throw new InkadeApiError(0, "OFFLINE", "Device is currently offline");
    }

    if (input.signal?.aborted) {
      throw createAbortError();
    }

    const baseUrl = normalizeBaseUrl(rawBase);
    const fullUrl = `${baseUrl}${input.path.startsWith("/") ? input.path : `/${input.path}`}`;
    const method = (input.method ?? "GET").trim().toUpperCase();

    transitionStatus("fetching");

    const rawToken = await options.getSecureToken();
    const cleanToken = typeof rawToken === "string" && rawToken.trim().length > 0 ? rawToken.trim() : null;

    const headers: Record<string, string> = {};
    if (input.headers) {
      for (const [key, value] of Object.entries(input.headers)) {
        headers[key.toLowerCase()] = value;
      }
    }
    if (cleanToken) {
      headers.authorization = `Bearer ${cleanToken}`;
    }

    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const timeoutController = new AbortController();
    const onCallerAbort = (): void => {
      timeoutController.abort(input.signal?.reason ?? createAbortError());
    };
    input.signal?.addEventListener("abort", onCallerAbort, { once: true });
    timeoutId = setTimeout(() => {
      timeoutController.abort(createAbortError("Request timed out"));
    }, requestTimeoutMs);

    try {
      let status: number;
      let respHeaders: Readonly<Record<string, string>>;
      let bodyBytes: Uint8Array;

      let bodyBytesToSend: Uint8Array | undefined;
      if (input.bodyBytes !== undefined) {
        bodyBytesToSend = input.bodyBytes;
      } else if (input.bodyText !== undefined) {
        bodyBytesToSend = encodeUtf8(input.bodyText);
      }

      if (!options.fetchImpl) {
        const nativeRes = await performNativeHttpRequest({
          url: fullUrl,
          method,
          headers,
          ...(bodyBytesToSend !== undefined
            ? { bodyBase64: encodeUint8ArrayToBase64(bodyBytesToSend) }
            : {}),
          timeoutMs: requestTimeoutMs,
        });

        if (nativeRes !== null) {
          status = nativeRes.status;
          respHeaders = nativeRes.headers;
          bodyBytes = decodeBase64ToUint8Array(nativeRes.bodyBase64);
        } else {
          const fetchFn = await resolveDefaultExpoOrGlobalFetch();
          const fetched = await executeViaFetchLike(
            fetchFn,
            fullUrl,
            method,
            headers,
            input,
            timeoutController.signal,
          );
          status = fetched.status;
          respHeaders = fetched.respHeaders;
          bodyBytes = fetched.bodyBytes;
        }
      } else {
        const fetched = await executeViaFetchLike(
          options.fetchImpl,
          fullUrl,
          method,
          headers,
          input,
          timeoutController.signal,
        );
        status = fetched.status;
        respHeaders = fetched.respHeaders;
        bodyBytes = fetched.bodyBytes;
      }

      const bodyText = decodeUtf8(bodyBytes);

      if (status >= 200 && status < 300) {
        consecutiveNetworkFailures = 0;
        transitionStatus("idle");
        return { status, headers: respHeaders, bodyBytes, bodyText };
      }

      const apiError = extractErrorFromRawResponse(status, bodyText);
      if (status === 401) {
        const isRevoked = apiError.code === "TOKEN_REVOKED";
        const authKind = isRevoked ? "token_revoked" : "session_expired";
        transitionStatus(isRevoked ? "revoked" : "session_expired");
        await options.onAuthError?.({
          kind: authKind,
          status: 401,
          code: isRevoked ? "TOKEN_REVOKED" : apiError.code || "SESSION_EXPIRED",
          message: apiError.message,
        });
        throw apiError;
      }

      if (status === 408 || status === 429 || status >= 500) {
        consecutiveNetworkFailures += 1;
        transitionStatus(
          consecutiveNetworkFailures >= offlinePauseThreshold ? "offline_paused" : "retrying",
        );
      } else {
        consecutiveNetworkFailures = 0;
        transitionStatus("idle");
      }
      throw apiError;
    } catch (error) {
      if (error instanceof InkadeApiError) {
        throw error;
      }
      if (isLikelyNetworkError(error) || isAbortOrTimeoutError(error)) {
        consecutiveNetworkFailures += 1;
        const shouldPause =
          options.isOnline?.() === false || consecutiveNetworkFailures >= offlinePauseThreshold;
        transitionStatus(shouldPause ? "offline_paused" : "retrying");
      } else {
        transitionStatus("idle");
      }
      throw error;
    } finally {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
      input.signal?.removeEventListener("abort", onCallerAbort);
    }
  };

  const requestJson = async <T>(
    path: string,
    init: {
      readonly method?: string | undefined;
      readonly headers?: Readonly<Record<string, string>> | undefined;
      readonly body?: unknown;
      readonly signal?: AbortSignal | undefined;
    } = {},
  ): Promise<T> => {
    const bodyText = init.body !== undefined ? JSON.stringify(init.body) : undefined;
    const headers: Record<string, string> = { ...(init.headers ?? {}) };
    if (bodyText !== undefined && !headers["content-type"]) {
      headers["content-type"] = "application/json";
    }
    const res = await executeRawHttp({
      path,
      method: init.method ?? "GET",
      headers,
      ...(bodyText !== undefined ? { bodyText } : {}),
      ...(init.signal !== undefined ? { signal: init.signal } : {}),
    });
    const parsed = parseJsonBodySafe(res.bodyText);
    if (parsed === null && res.bodyText.trim().length > 0) {
      throw new Error(`Invalid JSON response from ${path}`);
    }
    return parsed as T;
  };

  return {
    getFetchStatus: () => currentStatus,
    resetFetchStatus: (nextStatus = "idle") => {
      consecutiveNetworkFailures = 0;
      transitionStatus(nextStatus);
    },
    performHttpRequest: executeRawHttp,

    async whoami(reqOptions) {
      const res = await requestJson<{
        readonly workspaceId: SyncTransportWhoAmI["workspaceId"];
        readonly serverInstanceId?: string | undefined;
        readonly principalKind: "token" | "user";
        readonly tokenId: string | null;
        readonly userId: string | null;
      }>("/api/v1/whoami", { signal: reqOptions?.signal });

      const actorKey =
        res.principalKind === "user"
          ? `user:${res.userId ?? ""}`
          : `token:${res.tokenId ?? ""}`;
      return {
        workspaceId: res.workspaceId,
        actorKey,
        ...(res.serverInstanceId !== undefined ? { serverInstanceId: res.serverInstanceId } : {}),
      };
    },

    push(req: SyncPushRequest, reqOptions): Promise<SyncPushResponse> {
      return requestJson<SyncPushResponse>("/api/v1/sync/push", {
        method: "POST",
        body: req,
        signal: reqOptions?.signal,
      });
    },

    pull(req: SyncPullRequest, reqOptions): Promise<SyncPullResponse> {
      return requestJson<SyncPullResponse>("/api/v1/sync/pull", {
        method: "POST",
        body: req,
        signal: reqOptions?.signal,
      });
    },

    checksums(req: SyncChecksumsRequest, reqOptions): Promise<SyncChecksumsResponse> {
      return requestJson<SyncChecksumsResponse>("/api/v1/sync/checksums", {
        method: "POST",
        body: req,
        signal: reqOptions?.signal,
      });
    },

    async uploadBlobChunk(
      sha256: string,
      index: number,
      totalChunks: number,
      bytes: Uint8Array,
      reqOptions,
    ): Promise<SyncBlobChunkUploadResult> {
      const qs = `?totalChunks=${encodeURIComponent(String(totalChunks))}`;
      const res = await executeRawHttp({
        path: `/api/v1/sync/blobs/${encodeURIComponent(sha256)}/chunks/${index}${qs}`,
        method: "POST",
        headers: {
          "content-type": "application/octet-stream",
          "x-inkade-total-chunks": String(totalChunks),
        },
        bodyBytes: bytes,
        signal: reqOptions?.signal,
      });
      return parseJsonBodySafe(res.bodyText) as SyncBlobChunkUploadResult;
    },

    getOversizeEntity(
      entityType: SyncEntityType,
      entityId: string,
      reqOptions,
    ): Promise<SyncOversizeEntityPayload> {
      return requestJson<SyncOversizeEntityPayload>(
        `/api/v1/sync/entities/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}`,
        { signal: reqOptions?.signal },
      );
    },

    async uploadAttachment(
      input: SyncTransportUploadAttachmentInput,
      reqOptions,
    ): Promise<{ readonly attachment: AttachmentRecord }> {
      // Send deterministic id + sha256 + base64 over JSON to avoid multipart/httpBodyStream drops.
      const res = await requestJson<{ readonly attachment: AttachmentRecord }>(
        "/api/v1/attachments",
        {
          method: "POST",
          body: {
            id: input.id,
            sha256: input.sha256,
            documentId: input.documentId ?? null,
            filename: input.filename,
            mimeType: input.mimeType,
            contentBase64: encodeUint8ArrayToBase64(input.bytes),
          },
          signal: reqOptions?.signal,
        },
      );
      return { attachment: res.attachment };
    },
  };
}

export type WebViewBridgeRequest =
  | {
      readonly kind: "http_request";
      readonly requestId: string;
      readonly path: string;
      readonly method?: string | undefined;
      readonly headers?: Readonly<Record<string, string>> | undefined;
      readonly bodyText?: string | undefined;
      readonly bodyBase64?: string | undefined;
    }
  | {
      readonly kind: "sqlite_fts_search";
      readonly requestId: string;
      readonly query: string;
      readonly limit?: number | undefined;
      readonly spaceIds?: readonly SpaceId[] | undefined;
    }
  | {
      readonly kind: "sqlite_replica_get";
      readonly requestId: string;
      readonly entityType: SyncEntityType;
      readonly entityId: string;
    }
  | {
      readonly kind: "sqlite_replica_list";
      readonly requestId: string;
      readonly entityType: SyncEntityType;
      readonly spaceId?: SpaceId | undefined;
      readonly documentId?: DocumentId | undefined;
    }
  | {
      readonly kind: "sqlite_outbox_enqueue";
      readonly requestId: string;
      readonly clientId?: string | undefined;
      readonly op: SyncMutationOp;
    }
  | {
      readonly kind: "sqlite_outbox_stats";
      readonly requestId: string;
    };

export type WebViewBridgeResponse =
  | {
      readonly kind: "http_response";
      readonly requestId: string;
      readonly ok: boolean;
      readonly status: number;
      readonly headers: Readonly<Record<string, string>>;
      readonly bodyText?: string | undefined;
      readonly bodyBase64?: string | undefined;
      readonly errorCode?: string | undefined;
      readonly errorMessage?: string | undefined;
    }
  | {
      readonly kind: "sqlite_fts_result";
      readonly requestId: string;
      readonly ok: boolean;
      readonly hits: readonly MobileOfflineSearchResult[];
      readonly errorMessage?: string | undefined;
    }
  | {
      readonly kind: "sqlite_replica_result";
      readonly requestId: string;
      readonly ok: boolean;
      readonly entity?: StoredSyncEntity | null | undefined;
      readonly entities?: readonly StoredSyncEntity[] | undefined;
      readonly errorMessage?: string | undefined;
    }
  | {
      readonly kind: "sqlite_outbox_result";
      readonly requestId: string;
      readonly ok: boolean;
      readonly mutation?: OutboxMutationRecord | undefined;
      readonly errorMessage?: string | undefined;
    }
  | {
      readonly kind: "sqlite_outbox_stats_result";
      readonly requestId: string;
      readonly ok: boolean;
      readonly pendingCount: number;
      readonly deadLetterCount: number;
      readonly fetchStatus: MobileFetchStatus;
      readonly errorMessage?: string | undefined;
    };

export interface WebViewBridgeContext {
  readonly transport: MobileNativeSyncTransport;
  readonly getStores: () => Promise<MobileSharedSyncStores> | MobileSharedSyncStores;
  readonly defaultClientId?: string | undefined;
  readonly onOutboxChanged?: (() => void | Promise<void>) | undefined;
}

const RPC_KINDS = new Set<WebViewBridgeRequest["kind"]>([
  "http_request",
  "sqlite_fts_search",
  "sqlite_replica_get",
  "sqlite_replica_list",
  "sqlite_outbox_enqueue",
  "sqlite_outbox_stats",
]);

function unwrapRawBridgePayload(raw: unknown): Record<string, unknown> | null {
  let candidate = raw;
  if (typeof raw === "string") {
    candidate = parseJsonBodySafe(raw);
  }
  return isPlainRecord(candidate) ? candidate : null;
}

export function isWebViewBridgeRequest(raw: unknown): boolean {
  const rec = unwrapRawBridgePayload(raw);
  if (!rec || typeof rec.kind !== "string" || typeof rec.requestId !== "string") {
    return false;
  }
  return RPC_KINDS.has(rec.kind as WebViewBridgeRequest["kind"]);
}

function sanitizeHeaderMap(raw: unknown): Record<string, string> | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    const lower = k.toLowerCase();
    if (
      typeof v === "string" &&
      lower !== "authorization" &&
      lower !== "cookie" &&
      lower !== "x-inkade-sidecar-secret"
    ) {
      out[lower] = v;
    }
  }
  return out;
}

export function parseWebViewBridgeRequest(raw: unknown): WebViewBridgeRequest | null {
  const rec = unwrapRawBridgePayload(raw);
  if (!rec || typeof rec.kind !== "string" || typeof rec.requestId !== "string") {
    return null;
  }
  const requestId = rec.requestId.trim();
  if (!requestId || requestId.length > 128) return null;

  switch (rec.kind) {
    case "http_request": {
      if (typeof rec.path !== "string") return null;
      const sanitizedHeaders = sanitizeHeaderMap(rec.headers);
      return {
        kind: "http_request",
        requestId,
        path: rec.path,
        ...(typeof rec.method === "string" ? { method: rec.method } : {}),
        ...(sanitizedHeaders ? { headers: sanitizedHeaders } : {}),
        ...(typeof rec.bodyText === "string" ? { bodyText: rec.bodyText } : {}),
        ...(typeof rec.bodyBase64 === "string" ? { bodyBase64: rec.bodyBase64 } : {}),
      };
    }
    case "sqlite_fts_search": {
      if (typeof rec.query !== "string") return null;
      const limit =
        typeof rec.limit === "number" && Number.isFinite(rec.limit) ? rec.limit : undefined;
      const spaceIds = Array.isArray(rec.spaceIds)
        ? rec.spaceIds.filter((s): s is string => typeof s === "string").map(asSpaceId)
        : undefined;
      return {
        kind: "sqlite_fts_search",
        requestId,
        query: rec.query,
        ...(limit !== undefined ? { limit } : {}),
        ...(spaceIds !== undefined ? { spaceIds } : {}),
      };
    }
    case "sqlite_replica_get": {
      const entityType = syncEntityTypeSchema.safeParse(rec.entityType);
      if (!entityType.success || typeof rec.entityId !== "string" || !rec.entityId.trim()) {
        return null;
      }
      return {
        kind: "sqlite_replica_get",
        requestId,
        entityType: entityType.data,
        entityId: rec.entityId.trim(),
      };
    }
    case "sqlite_replica_list": {
      const entityType = syncEntityTypeSchema.safeParse(rec.entityType);
      if (!entityType.success) return null;
      return {
        kind: "sqlite_replica_list",
        requestId,
        entityType: entityType.data,
        ...(typeof rec.spaceId === "string" && rec.spaceId.trim()
          ? { spaceId: asSpaceId(rec.spaceId) }
          : {}),
        ...(typeof rec.documentId === "string" && rec.documentId.trim()
          ? { documentId: asDocumentId(rec.documentId) }
          : {}),
      };
    }
    case "sqlite_outbox_enqueue": {
      const parsedOp = syncMutationOpSchema.safeParse(rec.op);
      if (!parsedOp.success) return null;
      return {
        kind: "sqlite_outbox_enqueue",
        requestId,
        ...(typeof rec.clientId === "string" && rec.clientId.trim()
          ? { clientId: rec.clientId.trim() }
          : {}),
        op: parsedOp.data,
      };
    }
    case "sqlite_outbox_stats":
      return {
        kind: "sqlite_outbox_stats",
        requestId,
      };
    default:
      return null;
  }
}

async function applyOptimisticOutboxMutationToReplica(
  stores: MobileSharedSyncStores,
  op: SyncMutationOp,
  nowIso: string,
): Promise<void> {
  if (op.kind === "document.create") {
    const markdown = op.input.contentMarkdown ?? "";
    const plainText = markdownToPlainText(markdown);
    await stores.replicaStore.applyEntriesMonotonic([
      {
        key: `document:${op.entityId}`,
        entityType: "document",
        entityId: op.entityId,
        spaceId: op.input.spaceId,
        documentId: op.entityId,
        syncSeq: 0,
        version: 1,
        updatedAt: nowIso,
        data: {
          id: op.entityId,
          spaceId: op.input.spaceId,
          kind: op.input.kind,
          visibility: "user",
          title: op.input.title ?? "",
          contentMarkdown: markdown,
          contentText: plainText,
          excerpt: plainText.slice(0, 240),
          tags: [...(op.input.tags ?? [])],
          ...(op.input.sourceUrl ? { sourceUrl: op.input.sourceUrl } : {}),
          version: 1,
          trashedAt: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      },
    ]);
    return;
  }

  if (op.kind === "document.update_content" && op.contentMarkdown !== undefined) {
    const existing = await stores.replicaStore.getEntity<Record<string, unknown>>(
      "document",
      op.entityId,
    );
    if (!existing || !isPlainRecord(existing.data)) return;
    const plainText = markdownToPlainText(op.contentMarkdown);
    await stores.replicaStore.applyEntriesMonotonic([
      {
        ...existing,
        updatedAt: nowIso,
        data: {
          ...existing.data,
          contentMarkdown: op.contentMarkdown,
          contentText: plainText,
          excerpt: plainText.slice(0, 240),
          updatedAt: nowIso,
        },
      },
    ]);
  }
}

/**
 * Handles WebView -> Native RPC requests so the bundled offline shell delegates `/api/v1/*`
 * HTTP requests (through Native HTTP + Keychain Bearer), SQLite FTS5 searches, replica reads,
 * and outbox writes cleanly without CORS issues or JS-exposed secrets.
 */
export async function handleWebViewBridgeRequest(
  rawRequest: unknown,
  context: WebViewBridgeContext,
): Promise<WebViewBridgeResponse | null> {
  const req = parseWebViewBridgeRequest(rawRequest);
  if (!req) return null;

  switch (req.kind) {
    case "http_request": {
      const method = (req.method ?? "GET").trim().toUpperCase();
      if (!ALLOWED_BRIDGE_HTTP_METHODS.has(method) || !isAllowedBridgeApiPath(req.path)) {
        return {
          kind: "http_response",
          requestId: req.requestId,
          ok: false,
          status: 403,
          headers: {},
          errorCode: "FORBIDDEN_BRIDGE_PATH",
          errorMessage: `Disallowed bridge HTTP request: ${method} ${req.path}`,
        };
      }
      try {
        const res = await context.transport.performHttpRequest({
          path: req.path,
          method,
          ...(req.headers ? { headers: req.headers } : {}),
          ...(req.bodyBase64 !== undefined
            ? { bodyBytes: decodeBase64ToUint8Array(req.bodyBase64) }
            : {}),
          ...(req.bodyText !== undefined && req.bodyBase64 === undefined
            ? { bodyText: req.bodyText }
            : {}),
        });
        const isBinary =
          (res.headers["content-type"] ?? "").startsWith("image/") ||
          (res.headers["content-type"] ?? "").includes("octet-stream");
        return {
          kind: "http_response",
          requestId: req.requestId,
          ok: true,
          status: res.status,
          headers: res.headers,
          ...(isBinary
            ? { bodyBase64: encodeUint8ArrayToBase64(res.bodyBytes) }
            : { bodyText: res.bodyText }),
        };
      } catch (error) {
        if (error instanceof InkadeApiError) {
          return {
            kind: "http_response",
            requestId: req.requestId,
            ok: false,
            status: error.status,
            headers: { "content-type": "application/json" },
            bodyText: JSON.stringify({
              error: {
                code: error.code,
                message: error.message,
                ...(error.details ? { details: error.details } : {}),
              },
            }),
            errorCode: error.code,
            errorMessage: error.message,
          };
        }
        return {
          kind: "http_response",
          requestId: req.requestId,
          ok: false,
          status: 0,
          headers: {},
          errorCode: "NETWORK_ERROR",
          errorMessage: error instanceof Error ? error.message : String(error),
        };
      }
    }

    case "sqlite_fts_search": {
      try {
        const stores = await context.getStores();
        const hits = await queryMobileOfflineSearch(stores, req.query, {
          ...(req.limit !== undefined ? { limit: req.limit } : {}),
          ...(req.spaceIds !== undefined ? { spaceIds: req.spaceIds } : {}),
        });
        return {
          kind: "sqlite_fts_result",
          requestId: req.requestId,
          ok: true,
          hits,
        };
      } catch (error) {
        return {
          kind: "sqlite_fts_result",
          requestId: req.requestId,
          ok: false,
          hits: [],
          errorMessage: error instanceof Error ? error.message : String(error),
        };
      }
    }

    case "sqlite_replica_get": {
      try {
        const stores = await context.getStores();
        const entity = await stores.replicaStore.getEntity(req.entityType, req.entityId);
        return {
          kind: "sqlite_replica_result",
          requestId: req.requestId,
          ok: true,
          entity,
        };
      } catch (error) {
        return {
          kind: "sqlite_replica_result",
          requestId: req.requestId,
          ok: false,
          entity: null,
          errorMessage: error instanceof Error ? error.message : String(error),
        };
      }
    }

    case "sqlite_replica_list": {
      try {
        const stores = await context.getStores();
        const entities = await stores.replicaStore.listEntities(req.entityType, {
          ...(req.spaceId !== undefined ? { spaceId: req.spaceId } : {}),
          ...(req.documentId !== undefined ? { documentId: req.documentId } : {}),
        });
        return {
          kind: "sqlite_replica_result",
          requestId: req.requestId,
          ok: true,
          entities,
        };
      } catch (error) {
        return {
          kind: "sqlite_replica_result",
          requestId: req.requestId,
          ok: false,
          entities: [],
          errorMessage: error instanceof Error ? error.message : String(error),
        };
      }
    }

    case "sqlite_outbox_enqueue": {
      try {
        const stores = await context.getStores();
        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();
        const mutation = await enqueueWithCompaction(stores.outboxStore, {
          clientId: req.clientId ?? context.defaultClientId ?? "cli_mobile_webview",
          op: req.op,
          nowIso,
          nowMs,
        });
        await applyOptimisticOutboxMutationToReplica(stores, req.op, nowIso);
        await context.onOutboxChanged?.();
        return {
          kind: "sqlite_outbox_result",
          requestId: req.requestId,
          ok: true,
          mutation,
        };
      } catch (error) {
        return {
          kind: "sqlite_outbox_result",
          requestId: req.requestId,
          ok: false,
          errorMessage: error instanceof Error ? error.message : String(error),
        };
      }
    }

    case "sqlite_outbox_stats": {
      try {
        const stores = await context.getStores();
        const [pendingCount, deadLetters] = await Promise.all([
          stores.outboxStore.getPendingCount(),
          stores.outboxStore.listDeadLetters(),
        ]);
        return {
          kind: "sqlite_outbox_stats_result",
          requestId: req.requestId,
          ok: true,
          pendingCount,
          deadLetterCount: deadLetters.length,
          fetchStatus: context.transport.getFetchStatus(),
        };
      } catch (error) {
        return {
          kind: "sqlite_outbox_stats_result",
          requestId: req.requestId,
          ok: false,
          pendingCount: 0,
          deadLetterCount: 0,
          fetchStatus: context.transport.getFetchStatus(),
          errorMessage: error instanceof Error ? error.message : String(error),
        };
      }
    }
  }
}
