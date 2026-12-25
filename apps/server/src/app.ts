import type { Database } from "bun:sqlite";
import { Hono } from "hono";
import { createInkadeDbKernel, createSqliteDatabase, type InkadeDbKernel } from "@inkade/db";
import { createInkadeAuth, type InkadeAuth } from "./auth/better-auth.ts";
import { EmbedTicketManager } from "./auth/embed-ticket.ts";
import { buildCorsOriginAllowlist } from "./auth/origin-policy.ts";
import { createPrincipalMiddleware } from "./auth/principal.ts";
import {
  collectMemoryDiagnostics,
  type ServerMemoryDiagnosticsSnapshot,
} from "./lib/memory-diagnostics.ts";
import { resolveMemoryProfile, type ResolvedMemoryProfile } from "./lib/memory-profile.ts";
import { recordRequestPeerIp } from "./lib/rate-limiter.ts";
import { createServerLogger, type ServerLogger } from "./logger.ts";
import { SseHub } from "./realtime/sse-hub.ts";
import { CalendarRefreshScheduler } from "./services/calendar-refresh-scheduler.ts";
import { createInkadeServices, type InkadeServices } from "./services/index.ts";
import type { CreateInkadeAppOptions, InkadeAppEnv } from "./types.ts";
import {
  resolveAppBlobStore,
  resolveAppRuntimeInfo,
  resolveInkadeAppConfig,
} from "./app-config.ts";
import { createAppLifecycle } from "./app-lifecycle.ts";
import { registerAppCoreMiddleware } from "./app-middleware.ts";
import { bindRequestServerHandle } from "./lib/http-connection-close.ts";
import { registerAppRoutes } from "./app-routes.ts";

(globalThis as Record<string, unknown>).__INKADE_SERVER_ENTRY_LOADED__ = true;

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
  /** Lightweight zero-GC/zero-SQLite-I/O memory and compute diagnostics snapshot. */
  getMemoryDiagnostics(): ServerMemoryDiagnosticsSnapshot;
  /** Immediate synchronous best-effort teardown (tests / crash cleanup). */
  close(): void;
  /**
   * Graceful shutdown: rejects new requests, stops background timers, drains in-flight requests,
   * tracked post-commit flushes, cron and semantic jobs within the grace window, then checkpoints
   * and closes SQLite cleanly.
   */
  shutdown(options?: { readonly graceMs?: number | undefined }): Promise<void>;
}

export interface CreateInkadeAppMemoryOptions {
  readonly memoryProfile?: ResolvedMemoryProfile | undefined;
  /** Explicit override taking precedence over `memoryProfile.vectorIndexBudgetBytes`. */
  readonly vectorIndexBudgetBytes?: number | undefined;
  /** Explicit override taking precedence over `memoryProfile.centroidCacheMaxEntries`. */
  readonly centroidCacheMaxEntries?: number | undefined;
}

export function createInkadeApp(
  options: CreateInkadeAppOptions & CreateInkadeAppMemoryOptions = {},
): InkadeAppInstance {
  const logger = createServerLogger();
  const config = resolveInkadeAppConfig(options);
  const memoryProfile = options.memoryProfile ?? resolveMemoryProfile({ env: process.env });
  // Aborted the instant shutdown starts so parked `/internal/worker/claim` long polls return `[]`
  // without holding `waitForInFlightRequests()` for their whole `waitMs`.
  const shutdownAbortController = new AbortController();

  const { blobStore, blobStoreConfig } = resolveAppBlobStore(
    options,
    config.dataDir,
    config.dbPath,
    config.isMemoryDb,
  );
  const runtimeInfo = resolveAppRuntimeInfo(blobStoreConfig, blobStore, config.workerRuntime.mode);
  const bundle =
    options.dbBundle ??
    createSqliteDatabase(config.dbPath, {
      useInlineMigrations: options.useInlineMigrations,
      backupBeforeMigration: options.backupBeforeMigration,
    });
  const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db, {
    onSlowTx: (metrics) =>
      logger.warn({ ...metrics, event: "sqlite.tx.slow" }, "Slow SQLite write transaction"),
  });

  const auth = createInkadeAuth({
    db: bundle.db,
    secret: options.authSecret,
    baseURL:
      options.baseURL ??
      (config.runtimeConfig.hasExplicitAppOrigin ? config.runtimeConfig.appOrigin : undefined),
    appOrigin: config.runtimeConfig.appOrigin,
    trustedOrigins: options.trustedOrigins,
    useHostCookiePrefix: config.runtimeConfig.hostCookiePrefixEnabled,
  });

  const sseHub = new SseHub({ spaces: kernel });
  const services = createInkadeServices({
    kernel,
    auth,
    sseHub,
    dataDir: config.dataDir,
    dbPath: config.effectiveDbPath,
    syncStagingDir: options.syncStagingDir,
    blobStoreConfig,
    blobStore,
    runtimeInfo,
    defaultWorkspaceId: config.defaultWorkspaceId,
    localAutoAuth: config.localAutoAuth,
    allowSignup: config.allowSignup,
    seedMode: config.seedMode,
    sandboxRuntimeConfig: config.runtimeConfig,
    logger,
    clipperResolveDns: options.clipperResolveDns,
    clipperFetch: options.clipperFetch,
    calendarResolveDns: options.calendarResolveDns,
    calendarFetch: options.calendarFetch,
    embeddingProvider: options.embeddingProvider,
    embeddingFetch: options.embeddingFetch,
    briefingTransport: options.briefingTransport,
    attachmentDraftLeaseTtlMs: options.attachmentDraftLeaseTtlMs,
    shutdownSignal: shutdownAbortController.signal,
    memoryProfile,
    vectorIndexBudgetBytes: options.vectorIndexBudgetBytes,
    centroidCacheMaxEntries: options.centroidCacheMaxEntries,
    maxConcurrentComputeTotal: options.maxConcurrentComputeTotal,
    maxConcurrentBackgroundCompute: options.maxConcurrentBackgroundCompute,
    reservedInteractiveComputeSlots: options.reservedInteractiveComputeSlots,
    now: options.now,
  });

  const calendarRefreshScheduler = new CalendarRefreshScheduler({
    workspaceIds: () => kernel.workspaceAuth.listWorkspaceIds(),
    signal: shutdownAbortController.signal,
    intervalMs: config.calendarRefreshIntervalMs,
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

  const lastTouchedByTokenId = new Map<string, number>();
  const lifecycle = createAppLifecycle({
    sqlite: bundle.sqlite,
    kernel,
    services,
    calendarRefreshScheduler,
    logger,
    shutdownAbortController,
    lastTouchedByTokenId,
    dbPath: config.dbPath,
    ownsSqlite: config.ownsSqlite,
    skipWalCleanup: config.skipWalCleanup,
    isMemoryDb: config.isMemoryDb,
    seedMode: config.seedMode,
    workerMode: config.workerRuntime.mode,
    syncBlobPruneIntervalMs: config.syncBlobPruneIntervalMs,
    enableBriefingScheduler: options.enableBriefingScheduler,
    enableCalendarRefreshScheduler: options.enableCalendarRefreshScheduler,
    computeJobRunner: services.computeJobRunner,
  });

  const embedTickets = new EmbedTicketManager({ now: options.now });
  const corsAllowlist = buildCorsOriginAllowlist({
    baseURL: options.baseURL,
    appOrigin: config.runtimeConfig.appOrigin,
    trustedOrigins: options.trustedOrigins,
    corsOrigins: options.corsOrigins,
  });

  const principalDeps = {
    kernel,
    provisionPersonalWorkspace: (
      user: Parameters<typeof services.workspaceSaas.provisionPersonalWorkspaceForUser>[0],
    ) => services.workspaceSaas.provisionPersonalWorkspaceForUser(user),
    auth,
    embedTickets,
    lastTouchedByTokenId,
    defaultWorkspaceId: config.defaultWorkspaceId,
    localAutoAuth: config.localAutoAuth,
  };
  const principalMiddleware = createPrincipalMiddleware(principalDeps);

  const getMemoryDiagnostics = (): ServerMemoryDiagnosticsSnapshot =>
    collectMemoryDiagnostics({
      memoryProfile,
      computeJobRunner: services.computeJobRunner,
      semanticSearch: services.semanticSearch,
    });

  const app = new Hono<InkadeAppEnv>();
  registerAppCoreMiddleware(app, {
    logger,
    runtimeConfig: config.runtimeConfig,
    sidecarSecret: config.sidecarSecret,
    trustProxy: config.trustProxy,
    configuredBasePath: config.configuredBasePath,
    effectiveFrameAncestors: config.effectiveFrameAncestors,
    defaultXFrameOptions: config.defaultXFrameOptions,
    corsAllowlist,
    principalDeps,
    lifecycle,
    onShutdownRequest: options.onShutdownRequest,
  });
  registerAppRoutes(app, {
    kernel,
    auth,
    embedTickets,
    sseHub,
    services,
    principalDeps,
    principalMiddleware,
    logger,
    runtimeConfig: config.runtimeConfig,
    blobStore,
    workerRuntime: config.workerRuntime,
    shutdownSignal: shutdownAbortController.signal,
    configuredBasePath: config.configuredBasePath,
    allowSignup: config.allowSignup,
    trustProxy: config.trustProxy,
    trustedProxyHops: config.trustedProxyHops,
    webDistDir: options.webDistDir,
    getMemoryDiagnostics,
    now: options.now,
  });

  function fetchHandler(req: Request): Promise<Response>;
  function fetchHandler(req: Request, server?: unknown): Promise<Response>;
  async function fetchHandler(req: Request, server?: unknown): Promise<Response> {
    // Bun.serve passes the server instance as the second fetch argument; record the real socket
    // address so untrusted forwarded headers can never split a rate-limit bucket.
    bindRequestServerHandle(req, server);
    const requestServer = server as
      | { readonly requestIP?: ((req: Request) => { readonly address?: string | null } | null) | undefined }
      | undefined;
    const peer = requestServer?.requestIP?.(req);
    if (peer?.address) recordRequestPeerIp(req, peer.address);
    await lifecycle.ready;
    return app.fetch(req);
  }

  return {
    app,
    sqlite: bundle.sqlite,
    kernel,
    auth,
    sseHub,
    services,
    calendarRefreshScheduler,
    logger,
    ready: lifecycle.ready,
    fetch: fetchHandler,
    getMemoryDiagnostics,
    close: () => {
      lifecycle.close();
    },
    shutdown: (shutdownOptions) => lifecycle.shutdown(shutdownOptions),
  };
}
