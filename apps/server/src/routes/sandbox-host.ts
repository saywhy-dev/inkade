import type { Hono, MiddlewareHandler } from "hono";
import { isTrustedNativeShellOrigin } from "../auth/origin-policy.ts";
import {
  resolveForwardedHost,
  resolveForwardedOrigin,
  type ForwardedTrust,
} from "../lib/forwarded-origin.ts";
import {
  isLoopbackHostname,
  matchesSandboxHostname,
  normalizeHostnameInput,
} from "../lib/sandbox-origin.ts";
import type { SandboxRuntimeConfig } from "../services/artifact-service.ts";
import type { InkadeServices } from "../services/index.ts";
import type { InkadeAppEnv } from "../types.ts";
import { constantTimeSecretMatch } from "./internal-shutdown.ts";
import { injectInkadeSandboxRuntime } from "./sandbox-runtime-template.ts";

function extractRequestHostname(req: Request, forwardedTrust?: ForwardedTrust): string {
  return normalizeHostnameInput(resolveForwardedHost(req, undefined, forwardedTrust));
}

function isSandboxPath(pathname: string): boolean {
  return pathname === "/sandbox" || pathname.startsWith("/sandbox/");
}

function stripRequestCookies(rawReq: Request): void {
  try {
    rawReq.headers.delete("cookie");
  } catch {
    // Ignore immutable request header runtimes
  }
}

function stripResponseCookies(headers: Headers): void {
  headers.delete("set-cookie");
}

function applySameSiteSecurityHeaders(c: Parameters<MiddlewareHandler<InkadeAppEnv>>[0]): void {
  // Mutate finalized `c.res.headers` in place so Hono does not re-clone fixed-length bodies
  // through a `ReadableStream` (which strips `Content-Length`).
  c.res.headers.set("Cross-Origin-Resource-Policy", "same-origin");
  c.res.headers.set("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
  c.res.headers.set("Origin-Agent-Cluster", "?1");
}

export interface SandboxIsolationMiddlewareOptions {
  readonly sidecarSecret?: string | null | undefined;
  readonly trustProxy?: boolean | undefined;
}

function resolveSandboxHostMismatchMessage(
  runtimeConfig: SandboxRuntimeConfig,
  reqHostname: string,
  isSandboxHost: boolean,
): string | null {
  if (!runtimeConfig.sameSite && !isSandboxHost) {
    return "Sandbox routes are only served from the isolated sandbox host.";
  }
  if (
    runtimeConfig.sameSite &&
    !runtimeConfig.configuredSandboxOrigin &&
    runtimeConfig.hasExplicitAppOrigin &&
    reqHostname !== runtimeConfig.appHostname
  ) {
    return "Sandbox host mismatch.";
  }
  if (
    runtimeConfig.sameSite &&
    !runtimeConfig.configuredSandboxOrigin &&
    !runtimeConfig.hasExplicitAppOrigin &&
    reqHostname &&
    !isLoopbackHostname(reqHostname)
  ) {
    return "Sandbox host mismatch.";
  }
  return null;
}

function isTrustedOriginOrHeadless(
  reqOrigin: string | undefined,
  secFetchSite: string | undefined,
): boolean {
  return (
    (reqOrigin !== undefined && isTrustedNativeShellOrigin(reqOrigin)) ||
    (reqOrigin === undefined && secFetchSite === undefined)
  );
}

function resolveSameSiteMutationViolation(
  c: Parameters<MiddlewareHandler<InkadeAppEnv>>[0],
  runtimeConfig: SandboxRuntimeConfig,
  configuredSidecarSecret: string | null,
  forwardedTrust: ForwardedTrust,
): string | null {
  const method = c.req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return null;
  }
  const secFetchSite = c.req.header("sec-fetch-site")?.trim().toLowerCase();
  const reqOrigin = c.req.header("origin")?.trim();
  const rawAuthorization = c.req.header("authorization")?.trim() ?? "";
  const hasAuthorization = rawAuthorization.length > 0;
  const hasBearerAuthorization = /^bearer\s+\S+/i.test(rawAuthorization);
  const hasCookie = Boolean(c.req.header("cookie")?.trim());
  const originOk = isTrustedOriginOrHeadless(reqOrigin, secFetchSite);
  const isTrustedNativeBearerRequest = hasBearerAuthorization && originOk;
  const providedSidecarSecret = c.req.header("x-inkade-sidecar-secret")?.trim() ?? "";
  const isTrustedNativeSidecarRequest =
    configuredSidecarSecret !== null &&
    providedSidecarSecret.length > 0 &&
    constantTimeSecretMatch(providedSidecarSecret, configuredSidecarSecret) &&
    originOk;

  if (isTrustedNativeBearerRequest || isTrustedNativeSidecarRequest) {
    return null;
  }

  const expectedOrigin = runtimeConfig.hasExplicitAppOrigin
    ? runtimeConfig.appOrigin
    : resolveForwardedOrigin(c.req.raw, undefined, forwardedTrust);

  if (secFetchSite !== undefined && secFetchSite !== "same-origin") {
    return hasAuthorization
      ? "Cross-site browser mutations are blocked in same-site sandbox mode."
      : "Mutations require Sec-Fetch-Site: same-origin in same-site sandbox mode.";
  }
  if (!hasAuthorization && secFetchSite === undefined && hasCookie) {
    return "Cookie-authenticated mutations require Sec-Fetch-Site: same-origin.";
  }
  if (reqOrigin !== undefined && (reqOrigin.toLowerCase() === "null" || reqOrigin !== expectedOrigin)) {
    return hasAuthorization
      ? "Origin mismatch blocked by same-site sandbox policy."
      : "Cross-origin mutation blocked in same-site sandbox mode.";
  }
  return null;
}

export function createSandboxIsolationMiddleware(
  runtimeConfig: SandboxRuntimeConfig,
  options: SandboxIsolationMiddlewareOptions = {},
): MiddlewareHandler<InkadeAppEnv> {
  const configuredSidecarSecret = options.sidecarSecret?.trim() || null;
  const forwardedTrust: ForwardedTrust = { trustProxy: options.trustProxy === true };
  return async (c, next) => {
    const reqHostname = extractRequestHostname(c.req.raw, forwardedTrust);
    const isSandboxHost = matchesSandboxHostname(
      reqHostname,
      runtimeConfig.configuredSandboxOrigin,
      runtimeConfig.appHostname,
    );

    if (isSandboxPath(c.req.path)) {
      stripRequestCookies(c.req.raw);
      const mismatchMessage = resolveSandboxHostMismatchMessage(runtimeConfig, reqHostname, isSandboxHost);
      if (mismatchMessage !== null) {
        return c.json({ error: { code: "MISDIRECTED_REQUEST", message: mismatchMessage } }, 421);
      }
      await next();
      stripResponseCookies(c.res.headers);
      if (runtimeConfig.sameSite) {
        applySameSiteSecurityHeaders(c);
      }
      return;
    }

    if (isSandboxHost) {
      return c.json(
        {
          error: {
            code: "MISDIRECTED_REQUEST",
            message: "Application and API endpoints are forbidden on the sandbox host.",
          },
        },
        421,
      );
    }

    if (runtimeConfig.sameSite) {
      const violation = resolveSameSiteMutationViolation(
        c,
        runtimeConfig,
        configuredSidecarSecret,
        forwardedTrust,
      );
      if (violation !== null) {
        return c.json({ error: { code: "FORBIDDEN", message: violation } }, 403);
      }
    }

    await next();

    if (runtimeConfig.sameSite) {
      applySameSiteSecurityHeaders(c);
    }
    return;
  };
}

export function registerSandboxHostRoutes(
  app: Hono<InkadeAppEnv>,
  services: InkadeServices,
  runtimeConfig: SandboxRuntimeConfig,
  options: SandboxIsolationMiddlewareOptions = {},
): void {
  const forwardedTrust: ForwardedTrust = { trustProxy: options.trustProxy === true };
  app.get("/sandbox/:ticket", async (c) => {
    stripRequestCookies(c.req.raw);
    const ticket = c.req.param("ticket");
    const payload = await services.artifact.resolveArtifactSandboxRenderData(ticket);
    if (!payload) {
      return new Response(
        `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Sandbox Expired</title></head><body><p>Sandbox ticket is invalid or expired.</p></body></html>`,
        {
          status: 401,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "content-security-policy": "default-src 'none'; sandbox",
            "cache-control": "no-store, max-age=0",
            "referrer-policy": "no-referrer",
            "x-content-type-options": "nosniff",
          },
        },
      );
    }

    const reqHostname = extractRequestHostname(c.req.raw, forwardedTrust);
    const expectedSandboxHostname = normalizeHostnameInput(new URL(payload.sandboxOrigin).hostname);
    const hasPerArtifactHost =
      !payload.sameSite ||
      Boolean(
        runtimeConfig.configuredSandboxOrigin &&
          (runtimeConfig.configuredSandboxOrigin.includes("{id}") ||
            runtimeConfig.configuredSandboxOrigin.includes("*.")),
      );

    if (hasPerArtifactHost && reqHostname !== expectedSandboxHostname) {
      return c.json(
        {
          error: {
            code: "MISDIRECTED_REQUEST",
            message: "Sandbox ticket does not match the requested artifact subdomain.",
          },
        },
        421,
      );
    }

    const html = injectInkadeSandboxRuntime(payload, ticket);
    return new Response(html, {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": payload.cspHeader,
        "cache-control": "no-store, max-age=0",
        "referrer-policy": "no-referrer",
        "x-content-type-options": "nosniff",
      },
    });
  });

  app.all("/sandbox/*", (_c) => {
    return new Response("Not Found", {
      status: 404,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "content-security-policy": "default-src 'none'",
        "cache-control": "no-store, max-age=0",
        "x-content-type-options": "nosniff",
      },
    });
  });
}
