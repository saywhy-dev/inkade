import { createMiddleware } from "hono/factory";
import { sanitizeLogPath, type ServerLogger } from "./logger.ts";
import type { InkadeAppEnv } from "./types.ts";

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
