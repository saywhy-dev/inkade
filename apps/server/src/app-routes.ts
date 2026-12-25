import type { Context, Hono, MiddlewareHandler } from "hono";
import type { InkadeDbKernel } from "@inkade/db";
import type { InkadeAuth } from "./auth/better-auth.ts";
import type { EmbedTicketManager } from "./auth/embed-ticket.ts";
import {
  resolvePrincipalContextFromRequest,
  type PrincipalResolverDeps,
} from "./auth/principal.ts";
import {
  DEFAULT_AUTH_BRUTE_FORCE_MAX_REQUESTS,
  DEFAULT_AUTH_BRUTE_FORCE_WINDOW_MS,
  isCredentialAuthPath,
  isRateLimitDisabled,
  resolveRateLimitClientKey,
  resolveRateLimitEnvOverride,
  SlidingWindowRateLimiter,
} from "./lib/rate-limiter.ts";
import type { ServerLogger } from "./logger.ts";
import type { SseHub } from "./realtime/sse-hub.ts";
import { createApiV1Router } from "./routes/api-v1.ts";
import type { ServerMemoryDiagnosticsSnapshot } from "./lib/memory-diagnostics.ts";
import { createCachedModuleLoader } from "./lib/ai-runtime.ts";
import { shouldCloseConnectionAfterError } from "./lib/http-connection-close.ts";
import {
  MCP_JSON_BODY_MAX_BYTES,
  readRequestBytesWithLimit,
} from "./routes/http-body-limit.ts";
import { registerSandboxHostRoutes } from "./routes/sandbox-host.ts";
import { registerStaticSpaRoutes } from "./routes/static-spa.ts";
import { servePublicSiteFeedResponse } from "./routes/v1/bootstrap.ts";
import type { SandboxRuntimeConfig } from "./services/artifact-service.ts";
import type { BlobObjectStore } from "./services/blob/object-store.ts";
import type { InkadeServices } from "./services/index.ts";
import type { WorkerRuntimeConfig } from "./services/worker/worker-mode.ts";
import { registerInternalWorkerSurface } from "./worker-surface.ts";
import type { InkadeAppEnv } from "./types.ts";

export interface AppRoutesDeps {
  readonly kernel: InkadeDbKernel;
  readonly auth: InkadeAuth;
  readonly embedTickets: EmbedTicketManager;
  readonly sseHub: SseHub;
  readonly services: InkadeServices;
  readonly principalDeps: PrincipalResolverDeps;
  readonly principalMiddleware: MiddlewareHandler<InkadeAppEnv>;
  readonly logger: ServerLogger;
  readonly runtimeConfig: SandboxRuntimeConfig;
  readonly blobStore: BlobObjectStore;
  readonly workerRuntime: WorkerRuntimeConfig;
  readonly shutdownSignal: AbortSignal;
  readonly configuredBasePath: string;
  readonly allowSignup: boolean;
  readonly trustProxy: boolean;
  readonly trustedProxyHops: number;
  readonly webDistDir: string | undefined;
  readonly getMemoryDiagnostics?: (() => ServerMemoryDiagnosticsSnapshot) | undefined;
  readonly now: (() => number) | undefined;
}

// Auth handlers always see the canonical `/api/auth/*` path even when mounted under a base path.
function rewriteAuthRequestForMount(raw: Request, mountPrefix: string): Request {
  if (mountPrefix.length === 0) return raw;
  const url = new URL(raw.url);
  if (url.pathname === mountPrefix || url.pathname.startsWith(`${mountPrefix}/`)) {
    url.pathname = url.pathname.slice(mountPrefix.length) || "/";
    return new Request(url.toString(), raw);
  }
  return raw;
}

function registerAuthRoutes(
  app: Hono<InkadeAppEnv>,
  mountPrefixes: readonly string[],
  deps: Pick<AppRoutesDeps, "auth" | "kernel" | "services" | "allowSignup" | "trustProxy" | "trustedProxyHops">,
): void {
  const { auth, kernel, services, allowSignup, trustProxy, trustedProxyHops } = deps;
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
}

export function registerAppRoutes(app: Hono<InkadeAppEnv>, deps: AppRoutesDeps): void {
  const {
    kernel,
    auth,
    embedTickets,
    sseHub,
    services,
    principalDeps,
    principalMiddleware,
    logger,
    runtimeConfig,
    blobStore,
    workerRuntime,
    shutdownSignal,
    configuredBasePath,
    trustProxy,
    webDistDir,
    now,
  } = deps;

  const mountPrefixes: readonly string[] =
    configuredBasePath.length > 0 ? ["", configuredBasePath] : [""];

  registerAuthRoutes(app, mountPrefixes, deps);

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
    getMemoryDiagnostics: deps.getMemoryDiagnostics,
  });

  // Lazily load and initialize the native Streamable HTTP MCP handler on first `/mcp` request.
  // Concurrent first requests share one promise so initialization runs exactly once.
  type McpHttpHandler = (c: Context<InkadeAppEnv>) => Promise<Response>;
  const loadMcpHandler = createCachedModuleLoader<McpHttpHandler>(async () => {
    const { createInkadeMcpHttpHandler } = await import("./mcp/http-handler.ts");
    return createInkadeMcpHttpHandler({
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
  });
  const handleMcpRequest: McpHttpHandler = async (c) => {
    const handler = await loadMcpHandler();
    return handler(c);
  };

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

  registerInternalWorkerSurface(app, {
    config: workerRuntime,
    kernel,
    services,
    blobStore,
    sseHub,
    logger,
    shutdownSignal,
    now,
  });

  registerSandboxHostRoutes(app, services, runtimeConfig, { trustProxy });
  registerStaticSpaRoutes(app, {
    webDistDir,
    configuredBasePath,
    logger,
    trustProxy,
    publicSeoServices: {
      share: services.share,
      publicSite: services.publicSite,
    },
  });
}
