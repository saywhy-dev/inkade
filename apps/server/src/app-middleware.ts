import type { Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import {
  INKADE_EXPORT_RECEIPT_HEADERS,
  isHiddenResourceNotFoundError,
  isInkadeError,
  resolveInkadeErrorCodeFromHttpStatus,
} from "@inkade/core";
import { isAllowedCorsOrigin, isSameWebSocketOrigin } from "./auth/origin-policy.ts";
import {
  parseBearerHeader,
  resolvePrincipalContextFromRequest,
  type PrincipalResolverDeps,
} from "./auth/principal.ts";
import { createBunCompressMiddleware } from "./lib/compress-middleware.ts";
import { crossOriginMutationForbidden, isCrossSiteFetchMetadata } from "./lib/host-guards.ts";
import { createRequestLoggerMiddleware } from "./http-logger-middleware.ts";
import type { ServerLogger } from "./logger.ts";
import {
  scheduleConnectionCloseIfNeeded,
  shouldCloseConnectionAfterError,
} from "./lib/http-connection-close.ts";
import {
  constantTimeSecretMatch,
  registerInternalShutdownRoutes,
} from "./routes/internal-shutdown.ts";
import { createSandboxIsolationMiddleware } from "./routes/sandbox-host.ts";
import type { SandboxRuntimeConfig } from "./services/artifact-service.ts";
import { ComputeJobError, mapComputeJobError } from "./services/compute/compute-job-runner.ts";
import type { InkadeAppEnv } from "./types.ts";
import type { AppLifecycleController } from "./app-lifecycle.ts";

const UNSAFE_HTTP_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export interface AppMiddlewareDeps {
  readonly logger: ServerLogger;
  readonly runtimeConfig: SandboxRuntimeConfig;
  readonly sidecarSecret: string | undefined;
  readonly trustProxy: boolean;
  readonly configuredBasePath: string;
  readonly effectiveFrameAncestors: string;
  readonly defaultXFrameOptions: "SAMEORIGIN" | "DENY" | null;
  readonly corsAllowlist: readonly string[];
  readonly principalDeps: PrincipalResolverDeps;
  readonly lifecycle: AppLifecycleController;
  readonly onShutdownRequest: (() => void) | undefined;
}

const CORS_ALLOW_METHODS = "GET,POST,PUT,PATCH,DELETE,OPTIONS";
const CORS_ALLOW_HEADERS = [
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
].join(",");
const CORS_EXPOSE_HEADERS = [
  "Mcp-Session-Id",
  "X-Inkade-Content-Sha256",
  ...INKADE_EXPORT_RECEIPT_HEADERS.values,
].join(",");

function appendVaryToken(headers: Headers, token: string): void {
  const existing = headers.get("Vary");
  if (!existing) {
    headers.set("Vary", token);
    return;
  }
  const needle = token.toLowerCase();
  const parts = existing
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  if (!parts.includes(needle)) {
    headers.append("Vary", token);
  }
}

function buildCorsPreflightResponse(origin: string): Response {
  const headers = new Headers();
  headers.set("Access-Control-Allow-Origin", origin);
  headers.set("Access-Control-Allow-Credentials", "true");
  headers.set("Access-Control-Expose-Headers", CORS_EXPOSE_HEADERS);
  headers.set("Access-Control-Allow-Methods", CORS_ALLOW_METHODS);
  headers.set("Access-Control-Allow-Headers", CORS_ALLOW_HEADERS);
  headers.append("Vary", "Origin");
  headers.append("Vary", "Access-Control-Request-Headers");
  return new Response(null, { status: 204, statusText: "No Content", headers });
}

function applyCorsResponseHeaders(headers: Headers, origin: string): void {
  headers.set("Access-Control-Allow-Origin", origin);
  headers.set("Access-Control-Allow-Credentials", "true");
  headers.set("Access-Control-Expose-Headers", CORS_EXPOSE_HEADERS);
  appendVaryToken(headers, "Origin");
}

function registerCorsAndCsrfMiddleware(
  app: Hono<InkadeAppEnv>,
  corsAllowlist: readonly string[],
  sidecarSecret: string | undefined,
): void {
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
      if (c.req.method === "OPTIONS") {
        c.header("Vary", "Origin", { append: true });
        return c.body(null, 403);
      }
      // Cookie-authenticated unsafe methods from a non-allowlisted origin are never executed,
      // even when the browser labels them same-site: a sibling subdomain shares session cookies.
      if (cookieAuthenticatedMutation && !isSameWebSocketOrigin(origin, c.req.raw)) {
        c.header("Vary", "Origin", { append: true });
        return crossOriginMutationForbidden(c);
      }
      await next();
      // Mutate `c.res.headers` directly after `next()` so Hono does not re-clone fixed-length bodies.
      appendVaryToken(c.res.headers, "Origin");
      return;
    }
    if (c.req.method === "OPTIONS") {
      return buildCorsPreflightResponse(origin);
    }
    await next();
    // Mutate `c.res.headers` directly after `next()` instead of calling `c.header(...)` (or
    // Hono's built-in `cors()` middleware), which clones `c.res.body` and strips `Content-Length`.
    applyCorsResponseHeaders(c.res.headers, origin);
    return;
  });
}

function registerAppErrorHandler(app: Hono<InkadeAppEnv>, logger: ServerLogger): void {
  app.onError((err, c) => {
    if (isInkadeError(err)) {
      // Single-point existence-oracle kill switch: any scope denial that marks a concrete resource
      // (a document or one of its child rows) as hidden is answered exactly like an absent resource.
      // Space-scoped write denials keep their 403 contract: the space is already visible to the
      // caller, so no existence information could leak.
      if (isHiddenResourceNotFoundError(err)) {
        return c.json({ error: { code: "NOT_FOUND", message: "Resource not found" } }, 404);
      }
      if (shouldCloseConnectionAfterError(err)) {
        // RFC 9112 §9.6: aborting a chunked/streaming body early must close the connection so
        // unread request bytes cannot desync the next HTTP/1.1 keep-alive request.
        c.header("Connection", "close");
        scheduleConnectionCloseIfNeeded(err, c.req.raw);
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

    if (err instanceof ComputeJobError) {
      const mapped = mapComputeJobError(err);
      logger.warn(
        { err, computeErrorCode: err.code, retryable: mapped.retryable },
        "Compute job rejected request",
      );
      return c.json(
        {
          error: {
            code: mapped.code,
            message: err.message,
            details: {
              computeErrorCode: err.code,
              retryable: mapped.retryable,
            },
          },
        },
        mapped.httpStatus,
      );
    }

    if (err instanceof HTTPException) {
      const code = resolveInkadeErrorCodeFromHttpStatus(err.status);
      return c.json({ error: { code, message: err.message } }, err.status);
    }

    logger.error({ err }, "Unhandled server error");
    // Never echo internal parser/driver text to clients; the details stay in the server log.
    return c.json(
      { error: { code: "INTERNAL_ERROR", message: "Internal server error" } },
      500,
    );
  });
}

function registerSidecarGuard(
  app: Hono<InkadeAppEnv>,
  sidecarSecret: string,
  configuredBasePath: string,
  principalDeps: PrincipalResolverDeps,
  onShutdownRequest: (() => void) | undefined,
): void {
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
    onShutdownRequest,
  });
}

export function registerAppCoreMiddleware(
  app: Hono<InkadeAppEnv>,
  deps: AppMiddlewareDeps,
): void {
  const {
    logger,
    runtimeConfig,
    sidecarSecret,
    trustProxy,
    configuredBasePath,
    effectiveFrameAncestors,
    defaultXFrameOptions,
    corsAllowlist,
    principalDeps,
    lifecycle,
    onShutdownRequest,
  } = deps;

  app.use("*", async (c, next) => {
    if (lifecycle.isUnavailable()) {
      return c.json(
        {
          error: {
            code: "INTERNAL_ERROR",
            message: lifecycle.isStartupBlocked() ? "Server startup blocked" : "Server is shutting down",
          },
        },
        503,
      );
    }
    lifecycle.beginRequest();
    try {
      await next();
    } finally {
      lifecycle.endRequest();
    }
    return;
  });
  app.use("*", createRequestLoggerMiddleware(logger));
  app.use("*", createBunCompressMiddleware());
  app.use("*", createSandboxIsolationMiddleware(runtimeConfig, { sidecarSecret, trustProxy }));
  app.use("*", async (c, next) => {
    await next();
    if (c.req.path !== "/sandbox" && !c.req.path.startsWith("/sandbox/")) {
      // Mutate finalized `c.res.headers` in place so Hono does not re-clone fixed-length bodies
      // through a `ReadableStream` (which strips `Content-Length`).
      if (!c.res.headers.has("x-content-type-options")) {
        c.res.headers.set("X-Content-Type-Options", "nosniff");
      }
      if (!c.res.headers.has("referrer-policy")) {
        c.res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
      }
      if (!c.res.headers.has("content-security-policy")) {
        c.res.headers.set("Content-Security-Policy", `frame-ancestors ${effectiveFrameAncestors}`);
      }
      if (defaultXFrameOptions !== null && !c.res.headers.has("x-frame-options")) {
        c.res.headers.set("X-Frame-Options", defaultXFrameOptions);
      }
    }
  });

  registerCorsAndCsrfMiddleware(app, corsAllowlist, sidecarSecret);
  registerAppErrorHandler(app, logger);

  // Ensure initial seed completes before serving requests.
  app.use("*", async (_c, next) => {
    await lifecycle.ready;
    await next();
  });

  if (sidecarSecret) {
    registerSidecarGuard(app, sidecarSecret, configuredBasePath, principalDeps, onShutdownRequest);
  }
}
