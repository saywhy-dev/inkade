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
  c.header("Cross-Origin-Resource-Policy", "same-origin");
  c.header("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
  c.header("Origin-Agent-Cluster", "?1");
}

export interface SandboxIsolationMiddlewareOptions {
  readonly sidecarSecret?: string | null | undefined;
  readonly trustProxy?: boolean | undefined;
}

export function createSandboxIsolationMiddleware(
  runtimeConfig: SandboxRuntimeConfig,
  options: SandboxIsolationMiddlewareOptions = {},
): MiddlewareHandler<InkadeAppEnv> {
  const configuredSidecarSecret = options.sidecarSecret?.trim() || null;
  const forwardedTrust: ForwardedTrust = { trustProxy: options.trustProxy === true };
  return async (c, next) => {
    const reqHostname = extractRequestHostname(c.req.raw, forwardedTrust);
    const pathname = c.req.path;
    const onSandboxPath = isSandboxPath(pathname);
    const isSandboxHost = matchesSandboxHostname(
      reqHostname,
      runtimeConfig.configuredSandboxOrigin,
      runtimeConfig.appHostname,
    );

    if (onSandboxPath) {
      stripRequestCookies(c.req.raw);

      if (!runtimeConfig.sameSite && !isSandboxHost) {
        return c.json(
          {
            error: {
              code: "MISDIRECTED_REQUEST",
              message: "Sandbox routes are only served from the isolated sandbox host.",
            },
          },
          421,
        );
      }

      if (
        runtimeConfig.sameSite &&
        !runtimeConfig.configuredSandboxOrigin &&
        runtimeConfig.hasExplicitAppOrigin &&
        reqHostname !== runtimeConfig.appHostname
      ) {
        return c.json(
          {
            error: {
              code: "MISDIRECTED_REQUEST",
              message: "Sandbox host mismatch.",
            },
          },
          421,
        );
      }

      if (
        runtimeConfig.sameSite &&
        !runtimeConfig.configuredSandboxOrigin &&
        !runtimeConfig.hasExplicitAppOrigin &&
        reqHostname &&
        !isLoopbackHostname(reqHostname)
      ) {
        return c.json(
          {
            error: {
              code: "MISDIRECTED_REQUEST",
              message: "Sandbox host mismatch.",
            },
          },
          421,
        );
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
      const method = c.req.method.toUpperCase();
      if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
        const secFetchSite = c.req.header("sec-fetch-site")?.trim().toLowerCase();
        const reqOrigin = c.req.header("origin")?.trim();
        const rawAuthorization = c.req.header("authorization")?.trim() ?? "";
        const hasAuthorization = rawAuthorization.length > 0;
        const hasBearerAuthorization = /^bearer\s+\S+/i.test(rawAuthorization);
        const hasCookie = Boolean(c.req.header("cookie")?.trim());
        const isTrustedNativeBearerRequest =
          hasBearerAuthorization &&
          ((reqOrigin !== undefined && isTrustedNativeShellOrigin(reqOrigin)) ||
            (reqOrigin === undefined && secFetchSite === undefined));
        const providedSidecarSecret = c.req.header("x-inkade-sidecar-secret")?.trim() ?? "";
        const isTrustedNativeSidecarRequest =
          configuredSidecarSecret !== null &&
          providedSidecarSecret.length > 0 &&
          constantTimeSecretMatch(providedSidecarSecret, configuredSidecarSecret) &&
          ((reqOrigin !== undefined && isTrustedNativeShellOrigin(reqOrigin)) ||
            (reqOrigin === undefined && secFetchSite === undefined));

        const expectedOrigin = runtimeConfig.hasExplicitAppOrigin
          ? runtimeConfig.appOrigin
          : resolveForwardedOrigin(c.req.raw, undefined, forwardedTrust);

        if (!isTrustedNativeBearerRequest && !isTrustedNativeSidecarRequest) {
          if (secFetchSite !== undefined && secFetchSite !== "same-origin") {
            return c.json(
              {
                error: {
                  code: "FORBIDDEN",
                  message: hasAuthorization
                    ? "Cross-site browser mutations are blocked in same-site sandbox mode."
                    : "Mutations require Sec-Fetch-Site: same-origin in same-site sandbox mode.",
                },
              },
              403,
            );
          }
          if (!hasAuthorization && secFetchSite === undefined && hasCookie) {
            return c.json(
              {
                error: {
                  code: "FORBIDDEN",
                  message: "Cookie-authenticated mutations require Sec-Fetch-Site: same-origin.",
                },
              },
              403,
            );
          }
          if (
            reqOrigin !== undefined &&
            (reqOrigin.toLowerCase() === "null" || reqOrigin !== expectedOrigin)
          ) {
            return c.json(
              {
                error: {
                  code: "FORBIDDEN",
                  message: hasAuthorization
                    ? "Origin mismatch blocked by same-site sandbox policy."
                    : "Cross-origin mutation blocked in same-site sandbox mode.",
                },
              },
              403,
            );
          }
        }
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
