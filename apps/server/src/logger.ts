import { createMiddleware } from "hono/factory";
import pino, { type DestinationStream, type Logger } from "pino";
import type { InkadeAppEnv } from "./types.ts";

export type ServerLogger = Logger;

export interface CreateServerLoggerOptions {
  readonly level?: string | undefined;
  readonly destination?: DestinationStream | undefined;
}

const SENSITIVE_QUERY_PARAM_RE = /([?&](?:token|ticket)=)([^&#\s]*)/gi;
/** Clip lookup URLs are query-replayable SSRF/credential carriers; never persist them. */
const LOOKUP_URL_QUERY_PARAM_RE = /([?&]url=)([^&#\s]*)/gi;

/**
 * Path segments that are themselves bearer secrets: one-time sandbox tickets, share/invitation
 * tokens, and ingest webhook tokens. Log only the route prefix plus a redaction marker.
 */
const SECRET_PATH_SEGMENT_RES: readonly { readonly pattern: RegExp; readonly keep: string }[] = [
  { pattern: /(\/sandbox\/)([^/?#]+)/, keep: "$1" },
  { pattern: /(\/public\/shares\/)([^/?#]+)/, keep: "$1" },
  { pattern: /(\/invitations\/)([^/?#]+)/, keep: "$1" },
  { pattern: /(\/ingest\/)(?!audio(?:[/?#]|$))([^/?#]+)/, keep: "$1" },
];

function sanitizeLogPath(rawPath: string): string {
  const queryIdx = rawPath.indexOf("?");
  const pathname = queryIdx >= 0 ? rawPath.slice(0, queryIdx) : rawPath;
  let sanitized = pathname;
  for (const { pattern, keep } of SECRET_PATH_SEGMENT_RES) {
    sanitized = sanitized.replace(pattern, `${keep}[REDACTED]`);
  }
  if (queryIdx < 0) return sanitized;
  const search = rawPath.slice(queryIdx);
  const sanitizedSearch = sanitized.includes("/clips/lookup")
    ? search.replace(LOOKUP_URL_QUERY_PARAM_RE, "$1[REDACTED]")
    : search;
  return `${sanitized}${sanitizedSearch}`;
}

/**
 * Redacts sensitive `token` and `ticket` query parameter values from logged URLs.
 */
function sanitizeLogUrl(rawUrl: string): string {
  return rawUrl.replace(SENSITIVE_QUERY_PARAM_RE, "$1[REDACTED]");
}

function sanitizeLoggedObject(obj: Record<string, unknown>): Record<string, unknown> {
  let copy: Record<string, unknown> | null = null;
  if (typeof obj.path === "string") {
    const sanitized = sanitizeLogPath(obj.path);
    if (sanitized !== obj.path) {
      copy = { ...obj, path: sanitized };
    }
  }
  if (typeof obj.url === "string") {
    const sanitized = sanitizeLogUrl(obj.url);
    if (sanitized !== obj.url) {
      copy = { ...(copy ?? obj), url: sanitized };
    }
  }
  const reqVal = obj.req;
  if (reqVal && typeof reqVal === "object" && !Array.isArray(reqVal)) {
    const reqObj = reqVal as Record<string, unknown>;
    if (typeof reqObj.url === "string") {
      const sanitizedReqUrl = sanitizeLogUrl(reqObj.url);
      if (sanitizedReqUrl !== reqObj.url) {
        copy ??= { ...obj };
        copy.req = { ...reqObj, url: sanitizedReqUrl };
      }
    }
  }
  return copy ?? obj;
}

function isTestRuntime(): boolean {
  if (process.env.NODE_ENV === "test" || process.env.BUN_ENV === "test") {
    return true;
  }
  return typeof Bun !== "undefined" && Array.isArray(Bun.argv)
    ? Bun.argv.some((arg) => arg === "test" || arg.endsWith(".test.ts"))
    : false;
}

/**
 * Creates a structured JSON logger powered by `pino`.
 */
export function createServerLogger(options?: CreateServerLoggerOptions): ServerLogger {
  const level =
    options?.level ??
    process.env.INKADE_LOG_LEVEL ??
    process.env.LOG_LEVEL ??
    (isTestRuntime() ? "silent" : "info");
  const pinoOptions = {
    name: "inkade-server",
    level,
    base: null,
    redact: {
      paths: [
        "req.headers.authorization",
        "headers.authorization",
        "req.headers.cookie",
        "headers.cookie",
        "cookie",
        "*.cookie",
        "apiKey",
        "*.apiKey",
        "token",
        "*.token",
        "ticket",
        "*.ticket",
      ],
      censor: "[REDACTED]",
    },
    formatters: {
      log: sanitizeLoggedObject,
    },
  };
  return options?.destination ? pino(pinoOptions, options.destination) : pino(pinoOptions);
}

/**
 * Attaches a per-request correlation ID (`X-Request-Id`) and logs structured request metrics.
 */
export function createRequestLoggerMiddleware(logger: ServerLogger) {
  return createMiddleware<InkadeAppEnv>(async (c, next) => {
    const incomingId = c.req.header("x-request-id")?.trim();
    const requestId = incomingId && incomingId.length > 0 ? incomingId : crypto.randomUUID();
    const startMs = performance.now();
    c.header("X-Request-Id", requestId);

    try {
      await next();
    } finally {
      const durationMs = Number((performance.now() - startMs).toFixed(2));
      const principal = c.get("principal");
      logger.info(
        {
          requestId,
          method: c.req.method,
          path: sanitizeLogPath(c.req.path),
          status: c.res.status,
          durationMs,
          ...(principal ? { principalKind: principal.kind } : {}),
        },
        "http request",
      );
    }
  });
}
