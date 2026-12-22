import { CORE_ENTITY_TYPES, ignoreExpectedError } from "@inkade/core";
import { redactSensitiveSecrets } from "../../lib/redact-secrets.ts";
import { MAX_PDF_BYTES } from "../blob/blob-limits.ts";
import { normalizeWorkerApiBaseUrl } from "./worker-api-url.ts";
import {
  assertWorkerTaskResultWithinBudget,
  WORKER_TASK_SPECS,
  type WorkerClaimedJob,
  type WorkerDocumentPayload,
  type WorkerJobType,
  type WorkerTaskQueue,
} from "./task-specs.ts";

/**
 * The standalone worker's only server contact: a plain Web Fetch client for `/internal/worker/*`.
 *
 * It holds no SQLite handle, no `SseHub`, no object-store credentials and no AI keys — just the
 * worker secret and the API base URL. Every read is bounded and every body is validated locally
 * before it is sent, so a worker can never push an envelope that is guaranteed to be rejected.
 *
 * Redirects are never followed (`redirect: "manual"` + an explicit 3xx rejection): a 307 would
 * replay the `Authorization` and `X-Inkade-*` lease headers at a host this worker never chose.
 */

/** Hard ceiling for `/documents` bodies (an indexed document body never approaches this). */
const MAX_WORKER_DOCUMENT_BYTES = 8 * 1024 * 1024;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
/** `waitMs` may be shared across a few workers; the server parks the request, not this client. */
const CLAIM_TIMEOUT_MARGIN_MS = 10_000;
/** An error body is a diagnostic, never a payload: 4 KiB is more than a status message needs. */
const MAX_ERROR_BODY_BYTES = 4_096;
const MAX_ERROR_TEXT_CHARS = 300;
/** A claim batch is metadata only; this ceiling is four orders of magnitude above a real one. */
const MAX_CLAIM_RESPONSE_BYTES = 1024 * 1024;
/** `/complete` and `/fail` answer with one tiny outcome object; never trust that unboundedly. */
const MAX_CONTROL_RESPONSE_BYTES = 16 * 1024;

export class RemoteWorkerHttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "RemoteWorkerHttpError";
    this.status = status;
    this.code = code;
  }

  /** `true` when the API no longer recognizes this lease (the job was reclaimed or completed). */
  get isLeaseLost(): boolean {
    return this.status === 403 || this.status === 409;
  }
}

export interface RemoteWorkerClientOptions {
  /** API origin, e.g. `http://inkade-api:3456` (trailing slash tolerated). */
  readonly baseUrl: string;
  readonly secret: string;
  readonly workerId: string;
  readonly fetchFn?: typeof fetch | undefined;
  /** Per-request budget; `/claim` extends it by its `waitMs` automatically. */
  readonly requestTimeoutMs?: number | undefined;
}

export interface RemoteWorkerClaimRequest {
  readonly kinds: readonly WorkerJobType[];
  readonly maxJobs: number;
  readonly leaseMs: number;
  readonly waitMs: number;
}

export interface RemoteWorkerLeaseRef {
  readonly queue: WorkerTaskQueue;
  readonly jobId: string;
  readonly leaseToken: string;
  readonly targetVersion: number | null;
}

export interface RemoteWorkerCompleteRequest extends RemoteWorkerLeaseRef {
  readonly jobType: WorkerJobType;
  readonly workspaceId: string;
  readonly blobId: string | null;
  readonly result: unknown;
}

export interface RemoteWorkerFailRequest extends RemoteWorkerLeaseRef {
  readonly jobType: WorkerJobType;
  readonly errorCode: string;
  readonly errorMessage: string;
}

export interface RemoteWorkerCompleteResponse {
  readonly outcome: string;
}

export interface RemoteWorkerBlobRequest {
  readonly workspaceId: string;
  readonly blobId: string;
  readonly jobId: string;
  readonly leaseToken: string;
}

export interface RemoteWorkerDocumentRequest {
  readonly workspaceId: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly jobKey: string;
  readonly leaseToken: string;
}

/** Reads a response body under a hard byte budget, cancelling the stream the moment it is exceeded. */
async function readBoundedBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declaredHeader = response.headers.get("content-length");
  const declared = declaredHeader === null ? Number.NaN : Number(declaredHeader);
  if (Number.isFinite(declared) && declared > maxBytes) {
    // Never leave the socket half-read: a rejected oversized body must be cancelled, not abandoned.
    try {
      await response.body?.cancel();
    } catch (err) {
      ignoreExpectedError(err, "cleanup_best_effort");
    }
    throw new Error(`response declares ${declared} bytes, above the ${maxBytes}-byte budget`);
  }
  if (response.body === null) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        throw new Error(`response body exceeded the ${maxBytes}-byte budget`);
      }
      chunks.push(value);
    }
  } finally {
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch (err) {
        ignoreExpectedError(err, "cleanup_best_effort");
      }
    } else {
      reader.releaseLock();
    }
  }
  if (chunks.length === 1) return chunks[0] ?? new Uint8Array();
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

/**
 * Best-effort error text for an HTTP failure. A closed stream, a truncated body or a body above
 * the diagnostics budget is not actionable; the status code is, so it is never rethrown as if the
 * request itself had failed differently.
 */
async function readErrorBody(response: Response): Promise<string> {
  try {
    return new TextDecoder().decode(await readBoundedBytes(response, MAX_ERROR_BODY_BYTES));
  } catch (err) {
    ignoreExpectedError(err, "stream_closed");
    return "";
  }
}

async function readBoundedJson(response: Response, maxBytes: number): Promise<unknown> {
  const text = new TextDecoder().decode(await readBoundedBytes(response, maxBytes));
  return JSON.parse(text);
}

function requestSignal(timeoutMs: number, extra: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(Math.max(1, timeoutMs));
  return extra === undefined ? timeout : AbortSignal.any([timeout, extra]);
}

export class RemoteWorkerClient {
  readonly workerId: string;
  private readonly baseUrl: string;
  private readonly secret: string;
  private readonly fetchFn: typeof fetch;
  private readonly requestTimeoutMs: number;

  constructor(options: RemoteWorkerClientOptions) {
    this.baseUrl = normalizeWorkerApiBaseUrl(options.baseUrl);
    this.secret = options.secret;
    this.workerId = options.workerId;
    this.fetchFn = options.fetchFn ?? fetch;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  private headers(extra: Record<string, string> | undefined): Record<string, string> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.secret}`,
      "X-Inkade-Worker-Id": this.workerId,
    };
    if (extra !== undefined) Object.assign(headers, extra);
    return headers;
  }

  private async request(
    path: string,
    init: RequestInit,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<Response> {
    const response = await this.fetchFn(`${this.baseUrl}${path}`, {
      ...init,
      redirect: "manual",
      headers: this.headers(init.headers as Record<string, string> | undefined),
      signal: requestSignal(timeoutMs, signal),
    });
    if (response.ok) return response;
    if (response.status >= 300 && response.status < 400) {
      // Never follow `Location`, and never echo it: the origin we were told to leave is the only
      // host this worker agreed to trust with its lease credentials.
      try {
        await response.body?.cancel();
      } catch (err) {
        ignoreExpectedError(err, "cleanup_best_effort");
      }
      throw new RemoteWorkerHttpError(
        response.status,
        "UNEXPECTED_REDIRECT",
        `${path} answered ${response.status}; refusing to follow a redirect`,
      );
    }
    const message = redactSensitiveSecrets(await readErrorBody(response), [this.secret]).slice(
      0,
      MAX_ERROR_TEXT_CHARS,
    );
    throw new RemoteWorkerHttpError(
      response.status,
      response.statusText || "HTTP_ERROR",
      `${path} failed with ${response.status}${message.length > 0 ? `: ${message}` : ""}`,
    );
  }

  async claim(
    input: RemoteWorkerClaimRequest,
    signal?: AbortSignal,
  ): Promise<readonly WorkerClaimedJob[]> {
    const response = await this.request(
      "/internal/worker/claim",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workerId: this.workerId,
          kinds: [...input.kinds],
          maxJobs: input.maxJobs,
          leaseMs: input.leaseMs,
          waitMs: input.waitMs,
        }),
      },
      this.requestTimeoutMs + input.waitMs + CLAIM_TIMEOUT_MARGIN_MS,
      signal,
    );
    const parsed = await readBoundedJson(response, MAX_CLAIM_RESPONSE_BYTES);
    if (!Array.isArray(parsed)) {
      throw new Error("worker claim returned a non-array payload");
    }
    return parsed as readonly WorkerClaimedJob[];
  }

  async heartbeat(input: RemoteWorkerLeaseRef & { readonly leaseMs: number }): Promise<void> {
    await this.request("/internal/worker/jobs/heartbeat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        queue: input.queue,
        jobId: input.jobId,
        leaseToken: input.leaseToken,
        targetVersion: input.targetVersion,
        leaseMs: input.leaseMs,
      }),
    }, this.requestTimeoutMs);
  }

  async complete(input: RemoteWorkerCompleteRequest): Promise<RemoteWorkerCompleteResponse> {
    // Reject locally what the API would reject with 413: never ship a doomed multi-megabyte body.
    const spec = WORKER_TASK_SPECS[input.jobType];
    assertWorkerTaskResultWithinBudget(input.jobType, input.result);
    const body = {
      queue: input.queue,
      jobType: input.jobType,
      jobId: input.jobId,
      workspaceId: input.workspaceId,
      blobId: input.blobId ?? undefined,
      leaseToken: input.leaseToken,
      targetVersion: input.targetVersion,
      result: input.result,
    };
    const bodyBytes = Buffer.byteLength(JSON.stringify(body), "utf8");
    if (bodyBytes > spec.maxResultBytes) {
      throw new Error(
        `complete envelope for ${input.jobType} is ${bodyBytes} bytes, above ${spec.maxResultBytes}`,
      );
    }
    const response = await this.request(
      "/internal/worker/jobs/complete",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      this.requestTimeoutMs,
    );
    return (await readBoundedJson(response, MAX_CONTROL_RESPONSE_BYTES)) as RemoteWorkerCompleteResponse;
  }

  async fail(input: RemoteWorkerFailRequest): Promise<RemoteWorkerCompleteResponse> {
    const response = await this.request(
      "/internal/worker/jobs/fail",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          queue: input.queue,
          jobType: input.jobType,
          jobId: input.jobId,
          leaseToken: input.leaseToken,
          targetVersion: input.targetVersion,
          errorCode: input.errorCode,
          errorMessage: input.errorMessage,
        }),
      },
      this.requestTimeoutMs,
    );
    return (await readBoundedJson(response, MAX_CONTROL_RESPONSE_BYTES)) as RemoteWorkerCompleteResponse;
  }

  /** Streams one leased attachment, bounded by the PDF ceiling. */
  async fetchBlob(
    input: RemoteWorkerBlobRequest,
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    const response = await this.request(
      `/internal/worker/blobs/${encodeURIComponent(input.workspaceId)}/${encodeURIComponent(input.blobId)}`,
      {
        method: "GET",
        headers: {
          "X-Inkade-Job-Id": input.jobId,
          "X-Inkade-Lease-Token": input.leaseToken,
        },
      },
      this.requestTimeoutMs,
      signal,
    );
    return await readBoundedBytes(response, MAX_PDF_BYTES);
  }

  /** Reads the pending body of one leased document. */
  async fetchDocument(
    input: RemoteWorkerDocumentRequest,
    signal?: AbortSignal,
  ): Promise<WorkerDocumentPayload> {
    const response = await this.request(
      `/internal/worker/documents/${encodeURIComponent(input.workspaceId)}/${encodeURIComponent(input.entityType)}/${encodeURIComponent(input.entityId)}`,
      {
        method: "GET",
        headers: {
          "X-Inkade-Job-Key": input.jobKey,
          "X-Inkade-Lease-Token": input.leaseToken,
        },
      },
      this.requestTimeoutMs,
      signal,
    );
    const text = new TextDecoder().decode(
      await readBoundedBytes(response, MAX_WORKER_DOCUMENT_BYTES),
    );
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null) {
      throw new Error("worker document payload is malformed");
    }
    const record = parsed as Record<string, unknown>;
    if (
      typeof record.workspaceId !== "string" ||
      record.entityType !== CORE_ENTITY_TYPES.byKey.Document ||
      typeof record.entityId !== "string" ||
      typeof record.title !== "string" ||
      typeof record.body !== "string" ||
      typeof record.version !== "number"
    ) {
      throw new Error("worker document payload is malformed");
    }
    return {
      workspaceId: record.workspaceId,
      entityType: "document",
      entityId: record.entityId,
      title: record.title,
      body: record.body,
      version: record.version,
    };
  }
}
