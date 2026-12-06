import type { Database } from "bun:sqlite";
import { resolve } from "node:path";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { isInkadeError, type InkadeErrorCode } from "@inkade/core";
import {
  createSqliteDatabase,
  createSqliteRepositories,
  DEFAULT_WORKSPACE_ID,
  seedDefaultWorkspace,
  type InkadeRepositories,
} from "@inkade/db";
import {
  createInkadeAuth,
  isPlaceholderAuthSecret,
  type InkadeAuth,
} from "./auth/better-auth.ts";
import { createUseCaseDispatcher } from "./application/dispatcher.ts";
import { EmbedTicketManager } from "./auth/embed-ticket.ts";
import {
  buildCorsOriginAllowlist,
  isAllowedCorsOrigin,
  isSameWebSocketOrigin,
} from "./auth/origin-policy.ts";
import {
  createPrincipalMiddleware,
  parseBearerHeader,
  resolvePrincipalContextFromRequest,
} from "./auth/principal.ts";
import { sanitizeForwardedPrefix } from "./lib/forwarded-origin.ts";
import { createRequestLoggerMiddleware, createServerLogger, type ServerLogger } from "./logger.ts";
import { createInkadeMcpHttpHandler } from "./mcp/http-handler.ts";
import { SseHub } from "./realtime/sse-hub.ts";
import {
  parseSyncRouteDocumentId,
  YjsSyncHub,
  type BunWebSocketUpgradeServer,
} from "./realtime/yjs-sync.ts";
import { createApiV1Router } from "./routes/api-v1.ts";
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
import { createInkadeServices, type InkadeServices } from "./services/index.ts";
import type { CreateInkadeAppOptions, InkadeAppEnv } from "./types.ts";

export interface InkadeAppFetch {
  (req: Request): Promise<Response>;
  (req: Request, server?: BunWebSocketUpgradeServer): Promise<Response | undefined>;
}

export interface InkadeAppInstance {
  readonly app: Hono<InkadeAppEnv>;
  readonly sqlite: Database;
  readonly repos: InkadeRepositories;
  readonly auth: InkadeAuth;
  readonly sseHub: SseHub;
  readonly yjsHub: YjsSyncHub;
  readonly services: InkadeServices;
  readonly logger: ServerLogger;
  readonly ready: Promise<void>;
  readonly fetch: InkadeAppFetch;
  readonly websocket: ReturnType<YjsSyncHub["createBunWebSocketHandlers"]>;
  close(): void;
}

export function createInkadeApp(options: CreateInkadeAppOptions = {}): InkadeAppInstance {
  const dbPath = options.dbPath ?? process.env.INKADE_DB_PATH ?? "./data/inkade.db";
  const dataDir = resolve(options.dataDir ?? process.env.INKADE_DATA_DIR ?? "./data");
  const defaultWorkspaceId = options.defaultWorkspaceId ?? DEFAULT_WORKSPACE_ID;
  const localAutoAuth =
    options.localAutoAuth ?? process.env.INKADE_LOCAL_AUTO_AUTH === "true";
  const allowSignup =
    options.allowSignup ?? process.env.INKADE_ALLOW_SIGNUP === "true";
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

  const sidecarSecret =
    options.sidecarSecret === undefined ? undefined : options.sidecarSecret.trim();
  if (sidecarSecret !== undefined && sidecarSecret.length === 0) {
    throw new Error("sidecarSecret must be a non-empty string when configured");
  }

  const ownsSqlite = options.dbBundle === undefined;
  const bundle =
    options.dbBundle ??
    createSqliteDatabase(dbPath, {
      useInlineMigrations: options.useInlineMigrations,
      backupBeforeMigration: options.backupBeforeMigration,
    });
  const repos = createSqliteRepositories(bundle.sqlite, bundle.db);

  const auth = createInkadeAuth({
    db: bundle.db,
    secret: options.authSecret,
    baseURL: options.baseURL ?? (runtimeConfig.hasExplicitAppOrigin ? runtimeConfig.appOrigin : undefined),
    appOrigin: runtimeConfig.appOrigin,
    trustedOrigins: options.trustedOrigins,
    useHostCookiePrefix: runtimeConfig.hostCookiePrefixEnabled,
  });

  const sseHub = new SseHub({
    spaceRepo: repos.space,
  });
  const services = createInkadeServices({
    repos,
    auth,
    sseHub,
    dataDir,
    defaultWorkspaceId,
    localAutoAuth,
    allowSignup,
    sandboxRuntimeConfig: runtimeConfig,
    logger,
    clipperResolveDns: options.clipperResolveDns,
    clipperFetch: options.clipperFetch,
    calendarResolveDns: options.calendarResolveDns,
    calendarFetch: options.calendarFetch,
    embeddingProvider: options.embeddingProvider,
    embeddingFetch: options.embeddingFetch,
    briefingTransport: options.briefingTransport,
  });

  let closed = false;

  const ready = (options.skipSeed
    ? Promise.resolve()
    : seedDefaultWorkspace(repos)
  ).then(async () => {
    if (!closed && options.enableBriefingScheduler) {
      await services.briefing.startScheduler();
    }
  });

  const embedTickets = new EmbedTicketManager({ now: options.now });

  const corsAllowlist = buildCorsOriginAllowlist({
    baseURL: options.baseURL,
    appOrigin: runtimeConfig.appOrigin,
    trustedOrigins: options.trustedOrigins,
    corsOrigins: options.corsOrigins,
  });

  const lastTouchedByTokenId = new Map<string, number>();
  const principalDeps = {
    tokenRuleRepo: repos.tokenRule,
    auth,
    embedTickets,
    lastTouchedByTokenId,
    defaultWorkspaceId,
    localAutoAuth,
  };
  const principalMiddleware = createPrincipalMiddleware(principalDeps);
  const yjsHub = new YjsSyncHub({
    documentRepo: repos.document,
    yjsStateRepo: repos.yjsState,
    spaceRepo: repos.space,
    tokenRuleRepo: repos.tokenRule,
    principalDeps,
    logger,
    now: options.now,
    isAllowedOrigin: (origin, req) =>
      isAllowedCorsOrigin(origin, corsAllowlist) || isSameWebSocketOrigin(origin, req),
    onUpgradeAudit: (evt) => {
      void services.audit
        .recordPrincipalEvent(evt.principal, {
          transport: "rest",
          action: evt.action,
          resource: evt.resource,
          spaceId: evt.spaceId,
          documentId: evt.documentId,
          decision: evt.decision,
          reason: evt.reason ?? null,
          summary: evt.summary,
          reversible: false,
          irreversibleReason: evt.decision === "denied" ? "Access denied" : null,
        })
        .catch((err: unknown) => {
          logger.warn({ err, action: evt.action }, "Failed to persist Yjs upgrade audit event");
        });
    },
  });
  const unsubscribeYjsSseRevalidation = yjsHub.observeSseEvents(sseHub);
  const unsubscribeYjsTokenWatcher = services.token.onTokenChanged((tokenId) =>
    yjsHub.revalidatePeers(tokenId),
  );
  const websocket = yjsHub.createBunWebSocketHandlers();

  const app = new Hono<InkadeAppEnv>();
  app.use("*", createRequestLoggerMiddleware(logger));
  app.use("*", createSandboxIsolationMiddleware(runtimeConfig));
  app.use("*", async (c, next) => {
    await next();
    if (c.req.path !== "/sandbox" && !c.req.path.startsWith("/sandbox/")) {
      if (!c.res.headers.has("x-content-type-options")) {
        c.header("X-Content-Type-Options", "nosniff");
      }
      if (!c.res.headers.has("referrer-policy")) {
        c.header("Referrer-Policy", "strict-origin-when-cross-origin");
      }
    }
  });

  if (frameAncestorsRaw) {
    app.use("*", async (c, next) => {
      await next();
      if (c.req.path !== "/sandbox" && !c.req.path.startsWith("/sandbox/")) {
        c.header("Content-Security-Policy", `frame-ancestors ${frameAncestorsRaw}`);
      }
    });
  }

  const honoCors = cors({
    origin: (origin) => (isAllowedCorsOrigin(origin, corsAllowlist) ? origin : ""),
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: [
      "Content-Type",
      "Authorization",
      "Last-Event-ID",
      "Mcp-Session-Id",
      "Mcp-Protocol-Version",
      "X-Forwarded-Prefix",
      "X-Inkade-Host",
      "X-Inkade-Mcp-Ui",
      "X-Inkade-Session-Id",
      "X-Inkade-Sidecar-Secret",
      "X-Inkade-Workspace",
    ],
    exposeHeaders: ["Mcp-Session-Id"],
    credentials: true,
  });

  app.use("*", async (c: Context<InkadeAppEnv, "*">, next) => {
    if (c.req.path === "/sandbox" || c.req.path.startsWith("/sandbox/")) {
      await next();
      return;
    }
    const origin = c.req.header("origin");
    if (!origin) {
      await next();
      return;
    }
    if (!isAllowedCorsOrigin(origin, corsAllowlist)) {
      c.header("Vary", "Origin", { append: true });
      if (c.req.method === "OPTIONS") {
        return c.body(null, 403);
      }
      await next();
      return;
    }
    return honoCors(c, next);
  });

  app.onError((err, c) => {
    if (isInkadeError(err)) {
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
      const HTTP_STATUS_CODES: Readonly<Record<number, InkadeErrorCode>> = {
        400: "VALIDATION_ERROR",
        401: "UNAUTHORIZED",
        403: "FORBIDDEN",
        404: "NOT_FOUND",
        409: "CONFLICT",
        429: "RATE_LIMITED",
      };
      const code: InkadeErrorCode = HTTP_STATUS_CODES[err.status] ?? "INTERNAL_ERROR";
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
    return c.json(
      {
        error: {
          code: "INTERNAL_ERROR",
          message: err instanceof Error ? err.message : "Internal server error",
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

  // Guard public sign-up once an owner exists unless INKADE_ALLOW_SIGNUP=true.
  app.post("/api/auth/sign-up/*", async (c, next) => {
    if (!allowSignup && (await repos.workspace.hasRegisteredUsers())) {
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
  });

  // Mount Better Auth handler.
  app.on(["GET", "POST"], "/api/auth/*", (c) => {
    return auth.handler(c.req.raw);
  });

  // Mount REST + SSE routes.
  const dispatcher = createUseCaseDispatcher({
    services,
    documentRepo: repos.document,
    logger,
  });
  const apiV1 = createApiV1Router({
    dialect: repos.dialect,
    tokenRuleRepo: repos.tokenRule,
    embedTickets,
    sseHub,
    yjsHub,
    services,
    dispatcher,
    principalMiddleware,
    logger,
  });
  app.route("/api/v1", apiV1);

  // Mount native Streamable HTTP MCP server sharing the exact same principal & domain services.
  const handleMcpRequest = createInkadeMcpHttpHandler({
    repos,
    services,
    sseHub,
    embedTickets,
    configuredBasePath,
    logger,
  });
  app.all("/mcp", principalMiddleware, handleMcpRequest);

  // Canonical Public Digital Garden RSS/Atom feed.
  app.get("/site/:slug/feed.xml", async (c) => {
    return servePublicSiteFeedResponse(
      services,
      c.req.param("slug"),
      c.req.raw,
      c.req.header("if-none-match"),
    );
  });

  registerSandboxHostRoutes(app, services, runtimeConfig);
  registerStaticSpaRoutes(app, {
    webDistDir: options.webDistDir,
    configuredBasePath,
    logger,
  });

  function fetchHandler(req: Request): Promise<Response>;
  function fetchHandler(
    req: Request,
    server?: BunWebSocketUpgradeServer,
  ): Promise<Response | undefined>;
  async function fetchHandler(
    req: Request,
    server?: BunWebSocketUpgradeServer,
  ): Promise<Response | undefined> {
    await ready;
    const upgradeResponse = await yjsHub.handleHttpUpgrade(req, server);
    if (upgradeResponse) {
      return upgradeResponse;
    }
    if (
      req.method.toUpperCase() === "GET" &&
      req.headers.get("upgrade")?.trim().toLowerCase() === "websocket" &&
      parseSyncRouteDocumentId(new URL(req.url).pathname) &&
      server
    ) {
      // Upgraded successfully by Bun; return undefined so Bun completes the 101 handshake.
      return undefined;
    }
    return app.fetch(req);
  }

  return {
    app,
    sqlite: bundle.sqlite,
    repos,
    auth,
    sseHub,
    yjsHub,
    services,
    logger,
    ready,
    fetch: fetchHandler,
    websocket,
    close: () => {
      closed = true;
      unsubscribeYjsSseRevalidation();
      unsubscribeYjsTokenWatcher();
      lastTouchedByTokenId.clear();
      services.briefing.stopScheduler();
      services.semanticSearch.dispose();
      services.wake.dispose();
      void yjsHub.close();
      if (ownsSqlite) {
        try {
          bundle.sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE);");
        } catch (err) {
          logger.warn({ err }, "Best-effort SQLite WAL checkpoint failed during close");
        }
        bundle.sqlite.close();
      }
    },
  };
}
