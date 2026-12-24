import { Hono, type Context } from "hono";
import { ignoreExpectedError, InkadeError } from "@inkade/core";
import { z } from "zod";
import type { InternalWorkerGateway } from "../../services/worker/internal-worker-gateway.ts";
import {
  WORKER_TASK_KINDS,
  WORKER_TASK_QUEUES,
  WORKER_TASK_SPECS,
  type WorkerJobType,
  type WorkerTaskQueue,
} from "../../services/worker/task-specs.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { shouldCloseConnectionAfterError } from "../../lib/http-connection-close.ts";
import { readRequestBytesWithLimit } from "../http-body-limit.ts";
import { constantTimeSecretMatch } from "../internal-shutdown.ts";

/**
 * `/internal/worker/*`: the compute plane's only ingress.
 *
 * Mounted at the root path (never under `INKADE_BASE_PATH`), outside the principal middleware, the
 * sidecar-secret gate and the CSRF/CORS stack. The three checks below run in a fixed order:
 *
 * 1. no configured `INKADE_WORKER_SECRET` → `404` on every endpoint (existence is not disclosed);
 * 2. any non-empty `Cookie` header → `403` (a browser must never confuse a worker route with a
 *    session-authenticated API route);
 * 3. `Authorization: Bearer <secret>` compared in constant time → `401` when absent or wrong.
 *    The scheme is matched exactly (`/^Bearer ([^\s]+)$/`), so neither `Bearer  <secret>` nor a
 *    trailing space is accepted: the wire contract is one space and no padding.
 *
 * Every lease-scoped read/write is delegated to `InternalWorkerGateway`, so this module contains
 * only HTTP concerns: body budgets, status mapping and error projection.
 */

export interface InternalWorkerRouterOptions {
  readonly workerSecret: string | undefined;
  readonly gateway: InternalWorkerGateway;
}

/** `/jobs/complete` is the only endpoint whose payload can legitimately approach 8 MiB. */
const MAX_WORKER_COMPLETE_BODY_BYTES = 8 * 1024 * 1024;
/** Claim/heartbeat/fail envelopes are tiny; a megabyte-sized one is an attack, not a client. */
const MAX_WORKER_CONTROL_BODY_BYTES = 64 * 1024;

const DEFAULT_MAX_JOBS = 4;

const MAX_JOBS = 16;
const DEFAULT_LEASE_MS = 30_000;
const MIN_LEASE_MS = 10_000;
const MAX_LEASE_MS = 300_000;
const MAX_WAIT_MS = 15_000;

const workerKindSchema = z.enum(WORKER_TASK_KINDS);
/** One SP exactly, no tabs, no trailing padding: the token itself may not contain whitespace. */
const WORKER_BEARER_PATTERN = /^Bearer ([^\s]+)$/;
const queueSchema = z.enum(WORKER_TASK_QUEUES.values);
const leaseTokenSchema = z.string().min(1).max(128);
const jobIdSchema = z.string().min(1).max(256);
const identifierSchema = z.string().min(1).max(128);

const claimSchema = z.strictObject({
  workerId: z.string().trim().min(1).max(128),
  kinds: z.array(workerKindSchema).min(1).max(WORKER_TASK_KINDS.length).optional(),
  maxJobs: z.number().int().min(1).max(MAX_JOBS).optional(),
  leaseMs: z.number().int().min(MIN_LEASE_MS).max(MAX_LEASE_MS).optional(),
  waitMs: z.number().int().min(0).max(MAX_WAIT_MS).optional(),
});

const heartbeatSchema = z.strictObject({
  queue: queueSchema,
  jobId: jobIdSchema,
  leaseToken: leaseTokenSchema,
  targetVersion: z.number().int().nullable().optional(),
  leaseMs: z.number().int().min(MIN_LEASE_MS).max(MAX_LEASE_MS).optional(),
});

const completeSchema = z.strictObject({
  queue: queueSchema,
  jobType: workerKindSchema,
  jobId: jobIdSchema,
  workspaceId: identifierSchema,
  blobId: identifierSchema.optional(),
  leaseToken: leaseTokenSchema,
  targetVersion: z.number().int().nullable().optional(),
  result: z.unknown(),
});

const failSchema = z.strictObject({
  queue: queueSchema,
  jobType: workerKindSchema,
  jobId: jobIdSchema,
  leaseToken: leaseTokenSchema,
  targetVersion: z.number().int().nullable().optional(),
  errorCode: z.string().trim().min(1).max(64),
  errorMessage: z.string().min(1).max(4_000),
});

interface ErrorBody {
  readonly error: { readonly code: string; readonly message: string };
}

function errorBody(code: string, message: string): ErrorBody {
  return { error: { code, message } };
}

function notConfigured(c: Context<InkadeAppEnv, "*">): Response {
  // Deliberately identical to a route that does not exist: no header, cookie or method changes
  // the answer when `/internal/worker/*` is disabled.
  return c.json(errorBody("NOT_FOUND", "Not found"), 404);
}

function forbiddenLease(c: Context<InkadeAppEnv, "*">): Response {
  return c.json(errorBody("FORBIDDEN", "Worker lease is invalid, expired or not bound to this resource"), 403);
}

function conflict(c: Context<InkadeAppEnv, "*">, message: string): Response {
  return c.json(errorBody("CONFLICT", message), 409);
}

function requireParam(c: Context<InkadeAppEnv, "*">, name: string): string {
  const value = c.req.param(name);
  if (value === undefined || value.length === 0) {
    throw new InkadeError("VALIDATION_ERROR", `Missing path parameter "${name}"`);
  }
  return value;
}

function badRequest(c: Context<InkadeAppEnv, "*">, message: string): Response {
  return c.json(errorBody("VALIDATION_ERROR", message), 400);
}

function tooLarge(c: Context<InkadeAppEnv, "*">, maxBytes: number): Response {
  // RFC 9112 §9.6: the request stream was aborted mid-body, so the connection must not be reused.
  c.header("Connection", "close");
  return c.json(errorBody("VALIDATION_ERROR", `Request body exceeds maximum ${maxBytes} bytes`), 413);
}

type JsonBodyOutcome =
  | { readonly kind: "ok"; readonly value: unknown }
  | { readonly kind: "too_large" }
  | { readonly kind: "invalid" };

async function readJsonBody(
  c: Context<InkadeAppEnv, "*">,
  maxBytes: number,
): Promise<JsonBodyOutcome> {
  let bytes: Uint8Array | null = null;
  let tooLarge = false;
  try {
    bytes = await readRequestBytesWithLimit(c.req.raw, maxBytes);
  } catch (err) {
    if (shouldCloseConnectionAfterError(err)) tooLarge = true;
    else ignoreExpectedError(err, "parse_invalid");
  }
  if (bytes === null) return tooLarge ? { kind: "too_large" } : { kind: "invalid" };
  if (bytes.byteLength === 0) return { kind: "invalid" };
  try {
    return { kind: "ok", value: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch (err) {
    if (err instanceof SyntaxError) return { kind: "invalid" };
    throw err;
  }
}

type ParsedBody<T> =
  | { readonly kind: "ok"; readonly value: T }
  | { readonly kind: "error"; readonly response: Response };

async function parseJsonBody<T extends z.ZodType>(
  c: Context<InkadeAppEnv, "*">,
  schema: T,
  maxBytes: number,
): Promise<ParsedBody<z.infer<T>>> {
  const body = await readJsonBody(c, maxBytes);
  if (body.kind === "too_large") {
    return { kind: "error", response: tooLarge(c, maxBytes) };
  }
  if (body.kind === "invalid") {
    return { kind: "error", response: badRequest(c, "Request body must be valid JSON") };
  }
  const parsed = schema.safeParse(body.value);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
      .join("; ");
    return { kind: "error", response: badRequest(c, `Request validation failed: ${detail}`) };
  }
  return { kind: "ok", value: parsed.data };
}

function requireTargetVersionForFts(
  c: Context<InkadeAppEnv, "*">,
  queue: WorkerTaskQueue,
  targetVersion: number | null | undefined,
): Response | null {
  if (queue !== WORKER_TASK_QUEUES.byKey.FtsIndex) return null;
  return typeof targetVersion === "number"
    ? null
    : badRequest(c, "fts_tokenize jobs require a numeric targetVersion");
}

export function createInternalWorkerRouter(
  options: InternalWorkerRouterOptions,
): Hono<InkadeAppEnv> {
  const router = new Hono<InkadeAppEnv>();
  const workerSecret = options.workerSecret;
  const gateway = options.gateway;

  router.use("*", async (c: Context<InkadeAppEnv, "*">, next) => {
    // Order matters: 404 before cookie/bearer checks, so a disabled surface never reveals itself.
    if (workerSecret === undefined) return notConfigured(c);
    const cookieHeader = c.req.header("cookie")?.trim();
    if (cookieHeader !== undefined && cookieHeader.length > 0) {
      return c.json(
        errorBody("FORBIDDEN", "Cookie-authenticated requests are not allowed on internal worker endpoints"),
        403,
      );
    }
    const authorization = c.req.header("authorization");
    const bearer =
      authorization === undefined
        ? null
        : (WORKER_BEARER_PATTERN.exec(authorization)?.[1] ?? null);
    if (bearer === null || !constantTimeSecretMatch(bearer, workerSecret)) {
      return c.json(errorBody("UNAUTHORIZED", "Missing or invalid worker bearer token"), 401);
    }
    await next();
    return;
  });

  router.post("/claim", async (c: Context<InkadeAppEnv, "*">) => {
    const body = await parseJsonBody(c, claimSchema, MAX_WORKER_CONTROL_BODY_BYTES);
    if (body.kind === "error") return body.response;
    const kinds: readonly WorkerJobType[] = body.value.kinds ?? WORKER_TASK_KINDS;
    const jobs = await gateway.claim(
      {
        workerId: body.value.workerId,
        kinds,
        maxJobs: body.value.maxJobs ?? DEFAULT_MAX_JOBS,
        leaseMs: body.value.leaseMs ?? DEFAULT_LEASE_MS,
        waitMs: body.value.waitMs ?? 0,
      },
      c.req.raw.signal,
    );
    return c.json(jobs);
  });

  router.get("/blobs/:workspaceId/:blobId", async (c: Context<InkadeAppEnv, "*">) => {
    const jobId = c.req.header("x-inkade-job-id")?.trim();
    const leaseToken = c.req.header("x-inkade-lease-token")?.trim();
    if (jobId === undefined || jobId.length === 0) return forbiddenLease(c);
    if (leaseToken === undefined || leaseToken.length === 0) return forbiddenLease(c);
    const payload = await gateway.openBlobPayload({
      workspaceId: requireParam(c, "workspaceId"),
      blobId: requireParam(c, "blobId"),
      jobId,
      leaseToken,
    });
    if (payload.kind === "forbidden") return forbiddenLease(c);
    if (payload.kind === "missing") {
      return c.json(errorBody("NOT_FOUND", "Blob object not found"), 404);
    }
    c.header("Content-Type", "application/octet-stream");
    c.header("Content-Length", String(payload.byteLength));
    c.header("Cache-Control", "no-store");
    return c.body(payload.body, 200);
  });

  router.get("/documents/:workspaceId/:entityType/:entityId", async (c: Context<InkadeAppEnv, "*">) => {
    const jobKey = c.req.header("x-inkade-job-key")?.trim();
    const leaseToken = c.req.header("x-inkade-lease-token")?.trim();
    if (jobKey === undefined || jobKey.length === 0) return forbiddenLease(c);
    if (leaseToken === undefined || leaseToken.length === 0) return forbiddenLease(c);
    const payload = await gateway.loadDocumentPayload({
      workspaceId: requireParam(c, "workspaceId"),
      entityType: requireParam(c, "entityType"),
      entityId: requireParam(c, "entityId"),
      jobKey,
      leaseToken,
    });
    if (payload.kind === "forbidden") return forbiddenLease(c);
    if (payload.kind === "missing") {
      // Deleted / trashed / `system_hidden`: never leak the body of a removed document.
      return c.json(errorBody("NOT_FOUND", "Document not found"), 404);
    }
    // A body is per-lease data: no shared cache may replay it to a later lease holder.
    c.header("Cache-Control", "no-store");
    return c.json(payload.document);
  });

  router.post("/jobs/heartbeat", async (c: Context<InkadeAppEnv, "*">) => {
    const body = await parseJsonBody(c, heartbeatSchema, MAX_WORKER_CONTROL_BODY_BYTES);
    if (body.kind === "error") return body.response;
    const targetVersionError = requireTargetVersionForFts(
      c,
      body.value.queue,
      body.value.targetVersion,
    );
    if (targetVersionError !== null) return targetVersionError;
    const renewed = await gateway.heartbeat({
      queue: body.value.queue,
      jobId: body.value.jobId,
      leaseToken: body.value.leaseToken,
      targetVersion: body.value.targetVersion,
      leaseMs: body.value.leaseMs,
    });
    if (!renewed) return conflict(c, "Lease expired or was superseded");
    return c.json({ renewed: true });
  });

  router.post("/jobs/complete", async (c: Context<InkadeAppEnv, "*">) => {
    const body = await parseJsonBody(c, completeSchema, MAX_WORKER_COMPLETE_BODY_BYTES);
    if (body.kind === "error") return body.response;
    const spec = WORKER_TASK_SPECS[body.value.jobType];
    if (spec.queue !== body.value.queue) {
      return badRequest(
        c,
        `job type "${body.value.jobType}" belongs to queue "${spec.queue}", not "${body.value.queue}"`,
      );
    }
    const result = spec.resultSchema.safeParse(body.value.result);
    if (!result.success) {
      return badRequest(
        c,
        `result for "${body.value.jobType}" failed validation: ${result.error.issues
          .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
          .join("; ")}`,
      );
    }
    const versionError = requireTargetVersionForFts(
      c,
      body.value.queue,
      body.value.targetVersion,
    );
    if (versionError !== null) return versionError;
    if (body.value.jobType === "blob_extract_pdf" && body.value.blobId === undefined) {
      return badRequest(c, "blob_extract_pdf completion requires blobId");
    }
    const outcome = await gateway.complete({
      queue: body.value.queue,
      jobType: body.value.jobType,
      jobId: body.value.jobId,
      workspaceId: body.value.workspaceId,
      blobId: body.value.blobId,
      leaseToken: body.value.leaseToken,
      targetVersion: body.value.targetVersion,
      result: result.data,
    });
    if (outcome === "lease_expired" || outcome === "stale_version") {
      return c.json({ outcome }, 409);
    }
    return c.json({ outcome }, 200);
  });

  router.post("/jobs/fail", async (c: Context<InkadeAppEnv, "*">) => {
    const body = await parseJsonBody(c, failSchema, MAX_WORKER_CONTROL_BODY_BYTES);
    if (body.kind === "error") return body.response;
    const spec = WORKER_TASK_SPECS[body.value.jobType];
    if (spec.queue !== body.value.queue) {
      return badRequest(
        c,
        `job type "${body.value.jobType}" belongs to queue "${spec.queue}", not "${body.value.queue}"`,
      );
    }
    const versionError = requireTargetVersionForFts(
      c,
      body.value.queue,
      body.value.targetVersion,
    );
    if (versionError !== null) return versionError;
    const outcome = await gateway.fail({
      queue: body.value.queue,
      jobType: body.value.jobType,
      jobId: body.value.jobId,
      leaseToken: body.value.leaseToken,
      targetVersion: body.value.targetVersion,
      errorCode: body.value.errorCode,
      errorMessage: body.value.errorMessage,
    });
    if (outcome === "stale") return conflict(c, "Lease expired or was superseded");
    return c.json({ outcome });
  });

  return router;
}
