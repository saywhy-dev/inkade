import type { Database } from "bun:sqlite";
import { join, resolve } from "node:path";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import {
  INKADE_EXPORT_RECEIPT_HEADERS,
  isHiddenResourceNotFoundError,
  isInkadeError,
  resolveInkadeErrorCodeFromHttpStatus,
} from "@inkade/core";
import { createInkadeDbKernel, createSqliteDatabase, DEFAULT_WORKSPACE_ID, seedDefaultWorkspace, type InkadeDbKernel } from "@inkade/db";
import { createInkadeAuth, isPlaceholderAuthSecret, type InkadeAuth } from "./auth/better-auth.ts";
import { EmbedTicketManager } from "./auth/embed-ticket.ts";
import { buildCorsOriginAllowlist, isAllowedCorsOrigin, isSameWebSocketOrigin } from "./auth/origin-policy.ts";
import { createPrincipalMiddleware, parseBearerHeader, resolvePrincipalContextFromRequest } from "./auth/principal.ts";
import { createBunCompressMiddleware } from "./lib/compress-middleware.ts";
import {
  resolveProxyTrustFromEnv,
  sanitizeForwardedPrefix,
} from "./lib/forwarded-origin.ts";
import {
  DEFAULT_AUTH_BRUTE_FORCE_MAX_REQUESTS,
  DEFAULT_AUTH_BRUTE_FORCE_WINDOW_MS,
  isCredentialAuthPath,
  isRateLimitDisabled,
  recordRequestPeerIp,
  resolveRateLimitClientKey,
  resolveRateLimitEnvOverride,
  SlidingWindowRateLimiter,
} from "./lib/rate-limiter.ts";
import { createRequestLoggerMiddleware, createServerLogger, type ServerLogger } from "./logger.ts";
import { createInkadeMcpHttpHandler } from "./mcp/http-handler.ts";
import { SseHub } from "./realtime/sse-hub.ts";
import type { DrainableCommandPipeline } from "./application/command-pipeline.ts";
import { closeOwnedSqliteCleanly, resolveSkipWalCleanupFromEnv } from "./application/sqlite-close.ts";
import { createApiV1Router } from "./routes/api-v1.ts";
import {
  MCP_JSON_BODY_MAX_BYTES,
  readRequestBytesWithLimit,
  shouldCloseConnectionAfterError,
} from "./routes/http-body-limit.ts";
import {
  constantTimeSecretMatch,
  registerInternalShutdownRoutes,
} from "./routes/internal-shutdown.ts";
import {
  createSandboxIsolationMiddleware,
  registerSandboxHostRoutes,
} from "./routes/sandbox-host.ts";
import { registerStaticSpaRoutes } from "./routes/static-spa.ts";
import { servePublicSiteFeedResponse } from "./routes/v1/bootstrap.ts";
import { resolveSandboxRuntimeConfig } from "./services/artifact-service.ts";
import {
  createBlobObjectStoreFromConfig,
  resolveBlobStoreConfigFromEnv,
  type BlobStoreConfig,
} from "./services/blob/blob-store-config.ts";
import type { BlobObjectStore } from "./services/blob/object-store.ts";
import { createInkadeServices, type InkadeServices } from "./services/index.ts";
import { resolveWorkerModeFromEnv, WORKER_MODES } from "./services/worker/worker-mode.ts";
import { startWorkerJobPruneTimer, startupWorkerJobPrune } from "./services/worker/worker-job-prune.ts";
import {
  CalendarRefreshScheduler,
  DEFAULT_CALENDAR_REFRESH_INTERVAL_MS,
} from "./services/calendar-refresh-scheduler.ts";
import type { CreateInkadeAppOptions, InkadeAppEnv } from "./types.ts";

export interface InkadeAppFetch {
  (req: Request): Promise<Response>;
  (req: Request, _server?: unknown): Promise<Response>;
}

export interface InkadeAppInstance {
  readonly app: Hono<InkadeAppEnv>;
  readonly sqlite: Database;
  readonly kernel: InkadeDbKernel;
  readonly auth: InkadeAuth;
  readonly sseHub: SseHub;
  readonly services: InkadeServices;
  /** Background ICS poll scheduler; `isStarted()` is false when disabled (tests/dev). */
  readonly calendarRefreshScheduler: CalendarRefreshScheduler;
  readonly logger: ServerLogger;
  readonly ready: Promise<void>;
  readonly fetch: InkadeAppFetch;
  /** Immediate synchronous best-effort teardown (tests / crash cleanup). */
  close(): void;
  /**
   * Graceful shutdown: rejects new requests, stops background timers, drains in-flight requests,
   * tracked post-commit flushes, cron and semantic jobs within the grace window, then checkpoints
   * and closes SQLite cleanly.
   */
  shutdown(options?: { readonly graceMs?: number | undefined }): Promise<void>;
}

const SYNC_BLOB_PRUNE_INTERVAL_MS = 60 * 60 * 1000;
const WAL_PASSIVE_CHECKPOINT_INTERVAL_MS = 10_000;
const APP_SHUTDOWN_GRACE_MS = 5_000;

const UNSAFE_HTTP_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const LOOPBACK_BIND_HOSTNAMES = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function isLoopbackBindHostname(rawHost: string | undefined): boolean {
  const trimmed = rawHost?.trim().toLowerCase();
  if (!trimmed) return false;
  return LOOPBACK_BIND_HOSTNAMES.has(trimmed);
}

/** Fetch Metadata already classifies the request as not same-origin. */
function isCrossSiteFetchMetadata(rawSecFetchSite: string | undefined): boolean {
  const value = rawSecFetchSite?.trim().toLowerCase();
  return value === "cross-site" || value === "same-site";
}

function crossOriginMutationForbidden(c: Context<InkadeAppEnv, "*">): Response {
  return c.json(
    {
      error: {
        code: "FORBIDDEN",
        message: "Cross-origin cookie-authenticated mutations are blocked",
      },
    },
    403,
  );
}

/**
 * Production fail-closed gate for passwordless local auto-auth: an instance that can be reached
 * from a non-loopback interface must never turn anonymous requests into the workspace owner.
 */
function assertLocalAutoAuthIsSafe(localAutoAuth: boolean): void {
  if (!localAutoAuth || process.env.NODE_ENV !== "production") return;
  if (process.env.INKADE_ALLOW_REMOTE_LOCAL_AUTO_AUTH === "true") return;
  const bindHost = process.env.HOST ?? "0.0.0.0";
  if (isLoopbackBindHostname(bindHost)) return;
  throw new Error(
    `INKADE_LOCAL_AUTO_AUTH=true is refused in production while HOST="${bindHost}" is not loopback. ` +
      "Bind to 127.0.0.1/localhost/::1, disable local auto-auth, or set " +
      "INKADE_ALLOW_REMOTE_LOCAL_AUTO_AUTH=true to explicitly accept anonymous owner access",
  );
}

/**
 * Resolves the background ICS poll cadence: explicit option > `INKADE_CALENDAR_REFRESH_INTERVAL_MS`
 * > 15 minutes. Values under 1s are rejected so a typo cannot spin a hot loop.
 */
function resolveCalendarRefreshIntervalMs(explicit: number | undefined): number {
  if (explicit !== undefined) return explicit;
  const raw = process.env.INKADE_CALENDAR_REFRESH_INTERVAL_MS?.trim();
  if (!raw) return DEFAULT_CALENDAR_REFRESH_INTERVAL_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1_000) return DEFAULT_CALENDAR_REFRESH_INTERVAL_MS;
  return parsed;
}

function resolveDefaultXFrameOptions(frameAncestors: string): "SAMEORIGIN" | "DENY" | null {
  const tokens = frameAncestors.split(/\s+/).filter(Boolean);
  if (tokens.length === 1 && tokens[0] === "'self'") return "SAMEORIGIN";
  if (tokens.length === 1 && tokens[0] === "'none'") return "DENY";
  return null;
}

function resolveEffectiveDbPath(dataDir: string, dbPath: string, isMemoryDb: boolean): string {
  return isMemoryDb ? join(dataDir, "inkade.db") : dbPath;
}

function resolveAppBlobStoreConfig(
  options: CreateInkadeAppOptions,
  dataDir: string,
  dbPath: string,
  isMemoryDb: boolean,
): BlobStoreConfig {
  return resolveBlobStoreConfigFromEnv({
    env: process.env,
    dataDir,
    dbPath: resolveEffectiveDbPath(dataDir, dbPath, isMemoryDb),
    ...(options.syncStagingDir !== undefined
      ? { syncStagingDir: options.syncStagingDir }
      : {}),
  });
}

function resolveAppBlobStore(
  options: CreateInkadeAppOptions,
  dataDir: string,
  dbPath: string,
  isMemoryDb: boolean,
): { readonly blobStore: BlobObjectStore; readonly blobStoreConfig: BlobStoreConfig | undefined } {
  if (options.blobStore !== undefined) {
    // A caller-injected store bypasses S3 credential/endpoint resolution; create-services still
    // validates the local path layout from env/dataDir.
    return { blobStore: options.blobStore, blobStoreConfig: undefined };
  }
  const blobStoreConfig = resolveAppBlobStoreConfig(options, dataDir, dbPath, isMemoryDb);
  return {
    blobStore: createBlobObjectStoreFromConfig(blobStoreConfig),
    blobStoreConfig,
  };
}

export function createInkadeApp(options: CreateInkadeAppOptions = {}): InkadeAppInstance {
  const dbPath = options.dbPath ?? process.env.INKADE_DB_PATH ?? "./data/inkade.db";
  const dataDir = resolve(options.dataDir ?? process.env.INKADE_DATA_DIR ?? "./data");
  const defaultWorkspaceId = options.defaultWorkspaceId ?? DEFAULT_WORKSPACE_ID;
  const localAutoAuth =
    options.localAutoAuth ?? process.env.INKADE_LOCAL_AUTO_AUTH === "true";
  // Reverse-proxy trust is a single deployment switch: when it is off, every `X-Forwarded-*`
  // header (host/proto/port/for) is ignored for origin resolution and rate-limit keying.
  const proxyTrust = resolveProxyTrustFromEnv();
  const trustProxy = options.trustProxy ?? proxyTrust.trustProxy;
  // With a trusted proxy the real client address is read from the right-hand side of the
  // X-Forwarded-For chain (the segment appended by our own proxy). The left-most segment is
  // client-controlled under append-mode proxies and must never key a rate-limit bucket.
  const trustedProxyHops = proxyTrust.trustedProxyHops;
  const allowSignup =
    options.allowSignup ?? process.env.INKADE_ALLOW_SIGNUP === "true";
  // An explicit unseeded target keeps the workspace shell (spaces + workflow states) but
  // creates no example documents, so blank_remote migration can start from a truly empty DB.
  const seedMode =
    options.seedMode ??
    (process.env.INKADE_SKIP_SEED === "true" ? "structure_only" : "full");
  const configuredBasePath = sanitizeForwardedPrefix(
    options.basePath ?? process.env.INKADE_BASE_PATH,
  );
  const frameAncestorsRaw = (
    options.frameAncestors ??
    process.env.INKADE_FRAME_ANCESTORS ??
    ""
  )
    .replace(/[\r\n]/g, "")
    .trim();

  const runtimeConfig = resolveSandboxRuntimeConfig({
    appOrigin: options.appOrigin,
    baseURL: options.baseURL,
    sandboxOrigin: options.sandboxOrigin,
    sandboxSameSite: options.sandboxSameSite,
    sandboxAllowedNetworkOrigins: options.sandboxAllowedNetworkOrigins,
    frameAncestors: frameAncestorsRaw || undefined,
  });

  const logger = createServerLogger();
  const effectiveAuthSecret =
    options.authSecret ??
    process.env.INKADE_AUTH_SECRET ??
    process.env.BETTER_AUTH_SECRET;
  // A shipped placeholder secret in production forges auth cookies for anyone who reads this repo.
  if (process.env.NODE_ENV === "production" && isPlaceholderAuthSecret(effectiveAuthSecret)) {
    throw new Error(
      "INKADE_AUTH_SECRET must be a random secret of at least 32 characters in production; " +
        "refusing to start with a missing, short, or placeholder secret",
    );
  }
  assertLocalAutoAuthIsSafe(localAutoAuth);

  const sidecarSecret =
    options.sidecarSecret === undefined ? undefined : options.sidecarSecret.trim();
  if (sidecarSecret !== undefined && sidecarSecret.length === 0) {
    throw new Error("sidecarSecret must be a non-empty string when configured");
  }

  const ownsSqlite = options.dbBundle === undefined;
  // Litestream deployments set INKADE_SQLITE_WAL_CLEANUP=false so shutdown keeps WAL mode and the
  // -wal/-shm sidecars for the replicator; desktop sidecar and default single-container boots stay
  // on the clean-exit path. Resolved here (not in teardown) so a bad value fails closed at startup.
  const skipWalCleanup = ownsSqlite ? resolveSkipWalCleanupFromEnv(process.env) : false;
  const isMemoryDb = dbPath === ":memory:" || dbPath.startsWith("file::memory:");
  const effectiveDbPath = resolveEffectiveDbPath(dataDir, dbPath, isMemoryDb);
  const { blobStore, blobStoreConfig } = resolveAppBlobStore(
    options,
    dataDir,
    dbPath,
    isMemoryDb,
  );
  const bundle =
    options.dbBundle ??
    createSqliteDatabase(dbPath, {
      useInlineMigrations: options.useInlineMigrations,
      backupBeforeMigration: options.backupBeforeMigration,
    });
  const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db, {
    onSlowTx: (metrics) => logger.warn({ ...metrics, event: "sqlite.tx.slow" }, "Slow SQLite write transaction"),
  });

  const auth = createInkadeAuth({
    db: bundle.db,
    secret: options.authSecret,
    baseURL: options.baseURL ?? (runtimeConfig.hasExplicitAppOrigin ? runtimeConfig.appOrigin : undefined),
    appOrigin: runtimeConfig.appOrigin,
    trustedOrigins: options.trustedOrigins,
    useHostCookiePrefix: runtimeConfig.hostCookiePrefixEnabled,
  });

  const sseHub = new SseHub({
    spaces: kernel,
  });
  const services = createInkadeServices({
    kernel,
    auth,
    sseHub,
    dataDir,
    dbPath: effectiveDbPath,
    syncStagingDir: options.syncStagingDir,
    blobStoreConfig,
    blobStore,
    defaultWorkspaceId,
    localAutoAuth,
    allowSignup,
    seedMode,
    sandboxRuntimeConfig: runtimeConfig,
    logger,
    clipperResolveDns: options.clipperResolveDns,
    clipperFetch: options.clipperFetch,
    calendarResolveDns: options.calendarResolveDns,
    calendarFetch: options.calendarFetch,
    embeddingProvider: options.embeddingProvider,
    embeddingFetch: options.embeddingFetch,
    briefingTransport: options.briefingTransport,
    attachmentDraftLeaseTtlMs: options.attachmentDraftLeaseTtlMs,
    now: options.now,
  });

  const calendarRefreshScheduler = new CalendarRefreshScheduler({
    workspaceIds: [defaultWorkspaceId],
    intervalMs: resolveCalendarRefreshIntervalMs(options.calendarRefreshIntervalMs),
    logger,
    listEnabledSubscriptions: (workspaceId) =>
      services.calendar.listEnabledSubscriptionsForBackgroundRefresh(workspaceId),
    refreshSubscription: async (workspaceId, subscriptionId) => {
      const result = await services.calendar.refreshSubscriptionInBackground(
        workspaceId,
        subscriptionId,
      );
      if (!result) return null;
      return {
        subscription: { lastError: result.subscription.lastError },
        syncedCount: result.syncedCount,
      };
    },
  });

  let closed = false;
  let startupBlocked = false;
  let tornDown = false;
  let draining = false;
  let inFlightRequests = 0;
  const inFlightWaiters = new Set<() => void>();
  const syncBlobPruneRaw = process.env.INKADE_SYNC_BLOB_PRUNE_INTERVAL_MS?.trim();
  const syncBlobPruneIntervalEnv = syncBlobPruneRaw ? Number(syncBlobPruneRaw) : Number.NaN;
  const syncBlobPruneIntervalMs =
    Number.isFinite(syncBlobPruneIntervalEnv) && syncBlobPruneIntervalEnv >= 0
      ? syncBlobPruneIntervalEnv
      : SYNC_BLOB_PRUNE_INTERVAL_MS;
  let syncBlobPruneTimer: ReturnType<typeof setInterval> | null = null;
  const stopSyncBlobPruneTimer = (): void => {
    if (syncBlobPruneTimer !== null) {
      clearInterval(syncBlobPruneTimer);
      syncBlobPruneTimer = null;
    }
  };
  let workerJobPruneTimer: ReturnType<typeof startWorkerJobPruneTimer> | null = null;
  const stopWorkerJobPruneTimer = (): void => {
    workerJobPruneTimer?.stop();
  };
  let walCheckpointTimer: ReturnType<typeof setTimeout> | null = null;
  let walCheckpointFailures = 0;
  const stopWalCheckpointTimer = (): void => {
    if (walCheckpointTimer !== null) {
      clearTimeout(walCheckpointTimer);
      walCheckpointTimer = null;
    }
  };
  const scheduleWalCheckpoint = (delayMs = WAL_PASSIVE_CHECKPOINT_INTERVAL_MS): void => {
    if (!ownsSqlite || isMemoryDb || closed || draining || tornDown) return;
    if (walCheckpointTimer !== null) return;
    walCheckpointTimer = setTimeout(() => {
      walCheckpointTimer = null;
      if (closed || draining || tornDown) return;
      let nextDelayMs = WAL_PASSIVE_CHECKPOINT_INTERVAL_MS;
      if (!kernel.tx.isInTransaction()) {
        try {
          bundle.sqlite.query("PRAGMA wal_checkpoint(PASSIVE);").get();
          walCheckpointFailures = 0;
        } catch (err) {
          walCheckpointFailures += 1;
          nextDelayMs = Math.min(60_000, WAL_PASSIVE_CHECKPOINT_INTERVAL_MS * Math.min(6, walCheckpointFailures));
          logger.warn({ err, consecutiveFailures: walCheckpointFailures }, "Idle SQLite passive WAL checkpoint failed");
        }
      }
      scheduleWalCheckpoint(nextDelayMs);
    }, delayMs);
    (walCheckpointTimer as { readonly unref?: () => void }).unref?.();
  };

  const waitForInFlightRequests = (): Promise<void> => {
    if (inFlightRequests === 0) return Promise.resolve();
    return new Promise<void>((resolveWait) => {
      inFlightWaiters.add(resolveWait);
    });
  };

  const ready = (async () => {
    if (closed) return;
    // Fail closed before accepting traffic or running any startup maintenance if legacy unscoped
    // sync staging still holds unresolved files. Deliberately outside the best-effort prune catch.
    try {
      await services.syncBlobStore.assertLegacyStagingDrained();
    } catch (err) {
      startupBlocked = true;
      throw err;
    }
    if (closed) return;
    await seedDefaultWorkspace(kernel, { mode: seedMode });
    if (closed) return;
    // Crash self-heal: drain durable unlink intents, prune stale sync staging blobs and schedule
    // re-indexing for documents whose semantic chunks/embeddings were lost before shutdown.
    try {
      await services.attachment.drainPendingBlobUnlinksOnStartup();
    } catch (err) {
      logger.warn({ err }, "Startup pending blob unlink drain failed");
    }
    if (closed) return;
    try {
      await services.syncBlobStore.pruneExpiredBlobs();
    } catch (err) {
      logger.warn({ err }, "Startup sync blob prune failed");
    }
    if (closed) return;
    services.ftsIndexJobRunner.start();
    if (resolveWorkerModeFromEnv() === WORKER_MODES.byKey.Embedded) {
      services.localJobLoop.start();
    }
    await startupWorkerJobPrune(kernel, logger);
    try {
      const workspaceIds = await kernel.workspaceAuth.listWorkspaceIds();
      await services.semanticSearch.scheduleMissingChunkRepair(workspaceIds);
    } catch (err) {
      logger.warn({ err }, "Startup semantic chunk repair scan failed");
    }
    if (!closed) {
      services.wake.startBackgroundSweep({
        workspaceIds: [defaultWorkspaceId],
        onError: (err) => logger.warn({ err }, "Wake background sweep failed"),
      });
      if (options.enableBriefingScheduler) {
        await services.briefing.startScheduler();
      }
      if (options.enableCalendarRefreshScheduler) {
        calendarRefreshScheduler.start();
      }
      if (!closed) {
        workerJobPruneTimer = startWorkerJobPruneTimer({ kernel, logger });
      }
      if (syncBlobPruneIntervalMs > 0 && !closed) {
        syncBlobPruneTimer = setInterval(() => {
          void services.syncBlobStore.pruneExpiredBlobs().catch((err: unknown) => {
            logger.warn({ err }, "Periodic sync blob prune failed");
          });
        }, syncBlobPruneIntervalMs);
        (syncBlobPruneTimer as { readonly unref?: () => void }).unref?.();
      }
      scheduleWalCheckpoint();
    }
  })();

  const embedTickets = new EmbedTicketManager({ now: options.now });

  const corsAllowlist = buildCorsOriginAllowlist({
    baseURL: options.baseURL,
    appOrigin: runtimeConfig.appOrigin,
    trustedOrigins: options.trustedOrigins,
    corsOrigins: options.corsOrigins,
  });

  const lastTouchedByTokenId = new Map<string, number>();
  const principalDeps = {
    kernel,
    provisionPersonalWorkspace: (user: Parameters<typeof services.workspaceSaas.provisionPersonalWorkspaceForUser>[0]) =>
      services.workspaceSaas.provisionPersonalWorkspaceForUser(user),
    auth,
    embedTickets,
    lastTouchedByTokenId,
    defaultWorkspaceId,
    localAutoAuth,
  };
  const principalMiddleware = createPrincipalMiddleware(principalDeps);

  const app = new Hono<InkadeAppEnv>();
  const effectiveFrameAncestors = frameAncestorsRaw || "'self'";
  const defaultXFrameOptions = resolveDefaultXFrameOptions(effectiveFrameAncestors);
  app.use("*", async (c, next) => {
    if (draining || startupBlocked) {
      return c.json(
        {
          error: {
            code: "INTERNAL_ERROR",
            message: startupBlocked ? "Server startup blocked" : "Server is shutting down",
          },
        },
        503,
      );
    }
    inFlightRequests += 1;
    try {
      await next();
    } finally {
      inFlightRequests -= 1;
      if (inFlightRequests === 0) {
        for (const resolveWait of [...inFlightWaiters]) {
          resolveWait();
        }
        inFlightWaiters.clear();
      }
    }
    return;
  });
  app.use("*", createRequestLoggerMiddleware(logger));
  app.use("*", createBunCompressMiddleware());
  app.use("*", createSandboxIsolationMiddleware(runtimeConfig, { sidecarSecret, trustProxy }));
  app.use("*", async (c, next) => {
    await next();
    if (c.req.path !== "/sandbox" && !c.req.path.startsWith("/sandbox/")) {
      if (!c.res.headers.has("x-content-type-options")) {
        c.header("X-Content-Type-Options", "nosniff");
      }
      if (!c.res.headers.has("referrer-policy")) {
        c.header("Referrer-Policy", "strict-origin-when-cross-origin");
      }
      if (!c.res.headers.has("content-security-policy")) {
        c.header("Content-Security-Policy", `frame-ancestors ${effectiveFrameAncestors}`);
      }
      if (defaultXFrameOptions !== null && !c.res.headers.has("x-frame-options")) {
        c.header("X-Frame-Options", defaultXFrameOptions);
      }
    }
  });

  const honoCors = cors({
    origin: (origin) => (isAllowedCorsOrigin(origin, corsAllowlist) ? origin : ""),
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: [
      "Content-Type",
      "Authorization",
      "Idempotency-Key",
      "X-Inkade-Idempotency-Key",
      "Last-Event-ID",
      "Mcp-Session-Id",
      "Mcp-Protocol-Version",
      "X-Forwarded-Prefix",
      "X-Inkade-Host",
      "X-Inkade-Mcp-Ui",
      "X-Inkade-Session-Id",
      "X-Inkade-Sidecar-Secret",
      "X-Inkade-Total-Chunks",
      "X-Inkade-Workspace",
    ],
    exposeHeaders: [
      "Mcp-Session-Id",
      "X-Inkade-Content-Sha256",
      ...INKADE_EXPORT_RECEIPT_HEADERS.values,
    ],
    credentials: true,
  });

  app.use("*", async (c: Context<InkadeAppEnv, "*">, next) => {
    if (c.req.path === "/sandbox" || c.req.path.startsWith("/sandbox/")) {
      await next();
      return;
    }
    const origin = c.req.header("origin");
    const cookieAuthenticatedMutation =
      UNSAFE_HTTP_METHODS.has(c.req.method.toUpperCase()) &&
      Boolean(c.req.header("cookie")?.trim()) &&
      parseBearerHeader(c.req.header("authorization")) === null &&
      !(
        sidecarSecret &&
        constantTimeSecretMatch(c.req.header("x-inkade-sidecar-secret")?.trim() ?? "", sidecarSecret)
      );
    if (!origin) {
      // A browser mutation that omits Origin (sandboxed iframe, legacy client) is still CSRF when
      // Fetch Metadata already labels it cross-site/same-site; reject before any handler runs.
      if (cookieAuthenticatedMutation && isCrossSiteFetchMetadata(c.req.header("sec-fetch-site"))) {
        return crossOriginMutationForbidden(c);
      }
      await next();
      return;
    }
    if (!isAllowedCorsOrigin(origin, corsAllowlist)) {
      c.header("Vary", "Origin", { append: true });
      if (c.req.method === "OPTIONS") {
        return c.body(null, 403);
      }
      // Cookie-authenticated unsafe methods from a non-allowlisted origin are never executed,
      // even when the browser labels them same-site: a sibling subdomain shares session cookies.
      if (cookieAuthenticatedMutation && !isSameWebSocketOrigin(origin, c.req.raw)) {
        return crossOriginMutationForbidden(c);
      }
      await next();
      return;
    }
    return honoCors(c, next);
  });

  app.onError((err, c) => {
    if (isInkadeError(err)) {
      // Single-point existence-oracle kill switch: any scope denial that marks a concrete resource
      // (a document or one of its child rows) as hidden is answered exactly like an absent resource.
      // Space-scoped write denials keep their 403 contract: the space is already visible to the
      // caller, so no existence information could leak.
      if (isHiddenResourceNotFoundError(err)) {
        return c.json(
          { error: { code: "NOT_FOUND", message: "Resource not found" } },
          404,
        );
      }
      if (shouldCloseConnectionAfterError(err)) {
        // RFC 9112 §9.6: aborting a chunked/streaming body early must close the connection so
        // unread request bytes cannot desync the next HTTP/1.1 keep-alive request.
        c.header("Connection", "close");
      }
      return c.json(
        {
          error: {
            code: err.code,
            message: err.message,
            ...(err.details ? { details: err.details } : {}),
          },
        },
        err.httpStatus as ContentfulStatusCode,
      );
    }

    if (err instanceof HTTPException) {
      const code = resolveInkadeErrorCodeFromHttpStatus(err.status);
      return c.json(
        {
          error: {
            code,
            message: err.message,
          },
        },
        err.status,
      );
    }

    logger.error({ err }, "Unhandled server error");
    // Never echo internal parser/driver text to clients; the details stay in the server log.
    return c.json(
      {
        error: {
          code: "INTERNAL_ERROR",
          message: "Internal server error",
        },
      },
      500,
    );
  });

  // Ensure initial seed completes before serving requests.
  app.use("*", async (_c, next) => {
    await ready;
    await next();
  });

  if (sidecarSecret) {
    app.use("*", async (c, next) => {
      if (c.req.method.toUpperCase() === "OPTIONS") {
        await next();
        return;
      }

      const rawPath = c.req.path;
      const reqPath =
        configuredBasePath &&
        (rawPath === configuredBasePath || rawPath.startsWith(`${configuredBasePath}/`))
          ? rawPath.slice(configuredBasePath.length) || "/"
          : rawPath;

      const isProtectedSidecarSurface =
        reqPath === "/api/v1" ||
        reqPath.startsWith("/api/v1/") ||
        reqPath === "/api/auth" ||
        reqPath.startsWith("/api/auth/") ||
        reqPath === "/mcp" ||
        reqPath.startsWith("/mcp/");

      if (!isProtectedSidecarSurface) {
        await next();
        return;
      }

      if (c.req.method.toUpperCase() === "GET" && reqPath === "/api/v1/health") {
        await next();
        return;
      }

      const providedSecret = c.req.header("x-inkade-sidecar-secret");
      if (providedSecret && constantTimeSecretMatch(providedSecret, sidecarSecret)) {
        await next();
        return;
      }

      const bearerToken = parseBearerHeader(c.req.header("authorization"));
      if (bearerToken !== null) {
        await resolvePrincipalContextFromRequest(c.req.raw, principalDeps);
        await next();
        return;
      }

      return c.json(
        {
          error: {
            code: "FORBIDDEN",
            message: "Missing or invalid X-Inkade-Sidecar-Secret header for local sidecar access",
          },
        },
        403,
      );
    });

    registerInternalShutdownRoutes(app, {
      sidecarSecret,
      onShutdownRequest: options.onShutdownRequest,
    });
  }

  const mountPrefixes: readonly string[] =
    configuredBasePath.length > 0 ? ["", configuredBasePath] : [""];

  // Auth handlers always see the canonical `/api/auth/*` path even when mounted under a base path.
  const rewriteAuthRequestForMount = (raw: Request, mountPrefix: string): Request => {
    if (mountPrefix.length === 0) return raw;
    const url = new URL(raw.url);
    if (url.pathname === mountPrefix || url.pathname.startsWith(`${mountPrefix}/`)) {
      url.pathname = url.pathname.slice(mountPrefix.length) || "/";
      return new Request(url.toString(), raw);
    }
    return raw;
  };

  // Online brute-force protection for credential-verifying Better Auth endpoints.
  const authBruteForceLimiter = new SlidingWindowRateLimiter({
    maxRequests: resolveRateLimitEnvOverride(
      "INKADE_AUTH_BRUTE_FORCE_MAX_REQUESTS",
      DEFAULT_AUTH_BRUTE_FORCE_MAX_REQUESTS,
    ),
    windowMs: resolveRateLimitEnvOverride(
      "INKADE_AUTH_BRUTE_FORCE_WINDOW_MS",
      DEFAULT_AUTH_BRUTE_FORCE_WINDOW_MS,
    ),
    message: "Too many authentication attempts. Please wait before retrying.",
  });
  const authBruteForceDisabled = isRateLimitDisabled();

  for (const mountPrefix of mountPrefixes) {
    const authBase = `${mountPrefix}/api/auth`;
    app.use(`${authBase}/*`, async (c, next) => {
      const canonicalPath = rewriteAuthRequestForMount(c.req.raw, mountPrefix);
      const canonicalUrl = new URL(canonicalPath.url);
      if (!authBruteForceDisabled && isCredentialAuthPath(canonicalUrl.pathname)) {
        authBruteForceLimiter.consume(
          `auth:${resolveRateLimitClientKey(c.req.raw, "anonymous", trustProxy, trustedProxyHops)}`,
        );
      }
      await next();
    });

    // Guard public sign-up once an owner exists unless INKADE_ALLOW_SIGNUP=true. The zero-user
    // check and the sign-up request share the same per-instance mutex as /bootstrap/setup so
    // racing owner bootstrap against public registration creates exactly one account.
    app.post(`${authBase}/sign-up/*`, async (c, next) => {
      if (allowSignup) {
        await next();
        return;
      }
      return services.bootstrap.runSerializedRegistration(async () => {
        if (await kernel.workspaceAuth.hasRegisteredUsers()) {
          return c.json(
            {
              error: {
                code: "SIGNUP_DISABLED",
                message: "Public registration is disabled after workspace initialization",
              },
            },
            403,
          );
        }
        await next();
        return;
      });
    });

    // Mount Better Auth handler.
    app.on(["GET", "POST"], `${authBase}/*`, async (c) => {
      const authRequest = rewriteAuthRequestForMount(c.req.raw, mountPrefix);
      const response = await auth.handler(authRequest);
      if (new URL(authRequest.url).pathname === "/api/auth/sign-out") {
        const headers = new Headers(response.headers);
        const isHttps =
          c.req.url.startsWith("https://") ||
          (trustProxy && c.req.header("x-forwarded-proto")?.toLowerCase() === "https");
        headers.append(
          "Set-Cookie",
          `inkade_session_hint=; Path=/; SameSite=Lax; Max-Age=0${isHttps ? "; Secure" : ""}`,
        );
        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      }
      return response;
    });
  }

  // Mount REST + SSE routes. Every REST mutation runs through `services.commandPipeline`.
  const apiV1 = createApiV1Router({
    kernel,
    auth,
    embedTickets,
    sseHub,
    services,
    principalMiddleware,
    resolvePrincipal: (req: Request) => resolvePrincipalContextFromRequest(req, principalDeps),
    logger,
    trustProxy,
    configuredBasePath,
  });

  // Mount native Streamable HTTP MCP server sharing the exact same principal & domain services.
  const handleMcpRequest = createInkadeMcpHttpHandler({
    kernel,
    services,
    sseHub,
    embedTickets,
    configuredBasePath,
    logger,
    readRequestBody: readRequestBytesWithLimit,
    shouldCloseConnectionAfterError,
    maxJsonBodyBytes: MCP_JSON_BODY_MAX_BYTES,
    trustProxy,
  });

  // Mount every canonical API surface at both `/` and the configured `INKADE_BASE_PATH` prefix.
  for (const mountPrefix of mountPrefixes) {
    app.route(`${mountPrefix}/api/v1`, apiV1);
    app.all(`${mountPrefix}/mcp`, principalMiddleware, handleMcpRequest);
    app.get(`${mountPrefix}/site/:slug/feed.xml`, async (c) => {
      return servePublicSiteFeedResponse(
        services,
        c.req.param("slug"),
        c.req.raw,
        c.req.header("if-none-match"),
        {
          configuredBasePath,
          forwardedTrust: { trustProxy },
        },
      );
    });
  }

  registerSandboxHostRoutes(app, services, runtimeConfig, { trustProxy });
  registerStaticSpaRoutes(app, {
    webDistDir: options.webDistDir,
    configuredBasePath,
    logger,
    trustProxy,
    publicSeoServices: {
      share: services.share,
      publicSite: services.publicSite,
    },
  });

  function fetchHandler(req: Request): Promise<Response>;
  function fetchHandler(req: Request, server?: unknown): Promise<Response>;
  async function fetchHandler(req: Request, server?: unknown): Promise<Response> {
    // Bun.serve passes the server instance as the second fetch argument; record the real socket
    // address so untrusted forwarded headers can never split a rate-limit bucket.
    const requestServer = server as
      | { readonly requestIP?: ((req: Request) => { readonly address?: string | null } | null) | undefined }
      | undefined;
    const peer = requestServer?.requestIP?.(req);
    if (peer?.address) recordRequestPeerIp(req, peer.address);
    await ready;
    return app.fetch(req);
  }

  const teardown = (): void => {
    if (tornDown) return;
    tornDown = true;
    closed = true;
    draining = true;
    stopWalCheckpointTimer();
    stopSyncBlobPruneTimer();
    stopWorkerJobPruneTimer();
    lastTouchedByTokenId.clear();
    calendarRefreshScheduler.stop();
    services.briefing.stopScheduler();
    services.ftsIndexJobRunner.dispose();
    services.localJobLoop.dispose();
    services.jobNotifier.dispose();
    services.semanticSearch.dispose();
    services.largeDocWorker.dispose();
    services.wake.stopBackgroundSweep();
    services.wake.dispose();
    if (ownsSqlite) {
      closeOwnedSqliteCleanly(bundle.sqlite, dbPath, logger, { skipWalCleanup });
    }
  };

  let shutdownPromise: Promise<void> | null = null;
  const shutdown = (shutdownOptions?: { readonly graceMs?: number | undefined }): Promise<void> => {
    if (shutdownPromise !== null) return shutdownPromise;
    const graceRaw = process.env.INKADE_SHUTDOWN_GRACE_MS?.trim();
    const graceEnv = graceRaw ? Number(graceRaw) : Number.NaN;
    const defaultGraceMs =
      Number.isFinite(graceEnv) && graceEnv >= 0 ? graceEnv : APP_SHUTDOWN_GRACE_MS;
    const graceMs = Math.max(0, shutdownOptions?.graceMs ?? defaultGraceMs);
    closed = true;
    draining = true;
    stopWalCheckpointTimer();
    stopSyncBlobPruneTimer();
    stopWorkerJobPruneTimer();
    // Abort every parked job waiter first: a bounded PDF upload wait and a `/internal/worker` long
    // poll must never keep `waitForInFlightRequests()` alive for their full timeout.
    services.jobNotifier.dispose();
    // Stop claiming before draining: a drain-triggered pump would otherwise claim a fresh 15 s job.
    services.localJobLoop.beginShutdown();
    calendarRefreshScheduler.stop();
    services.briefing.stopScheduler();
    services.semanticSearch.beginShutdown();
    const deadline = Date.now() + graceMs;
    const waitBounded = async (task: Promise<unknown>): Promise<void> => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          task.then(
            () => undefined,
            () => undefined,
          ),
          new Promise<void>((resolveTimer) => {
            timer = setTimeout(resolveTimer, remaining);
          }),
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    };
    shutdownPromise = (async () => {
      try {
        await waitBounded(ready.catch(() => undefined));
        const pipelineDrain = (
          services.commandPipeline as Partial<DrainableCommandPipeline>
        ).drainPendingFlushes?.();
        await waitBounded(
          Promise.allSettled([
            waitForInFlightRequests(),
            pipelineDrain ?? Promise.resolve(),
            services.briefing.drainActiveJobs(),
            calendarRefreshScheduler.drainActiveTick(),
            services.ftsIndexJobRunner.drain(),
            services.localJobLoop.drain(),
            services.semanticSearch.drainPendingJobs(),
          ]),
        );
        await waitBounded(services.ftsIndexJobRunner.stop());
        await waitBounded(services.localJobLoop.stop());
        if (!startupBlocked) {
          await waitBounded(services.syncBlobStore.pruneExpiredBlobs());
        }
      } finally {
        teardown();
      }
    })();
    return shutdownPromise;
  };

  return {
    app,
    sqlite: bundle.sqlite,
    kernel,
    auth,
    sseHub,
    services,
    calendarRefreshScheduler,
    logger,
    ready,
    fetch: fetchHandler,
    close: () => {
      closed = true;
      teardown();
    },
    shutdown,
  };
}
