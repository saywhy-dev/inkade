import { createHash, timingSafeEqual } from "node:crypto";
import type { Hono } from "hono";
import type { InkadeAppEnv } from "../types.ts";

/**
 * Constant-time secret verification using SHA-256 digests so lengths never leak via timing.
 */
export function constantTimeSecretMatch(
  provided: string | undefined,
  expected: string,
): boolean {
  if (!provided || !expected) {
    return false;
  }
  const providedDigest = createHash("sha256").update(provided, "utf8").digest();
  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

export interface RegisterInternalShutdownRouteOptions {
  readonly sidecarSecret: string;
  readonly onShutdownRequest?: (() => void) | undefined;
}

export function registerInternalShutdownRoutes(
  app: Hono<InkadeAppEnv>,
  options: RegisterInternalShutdownRouteOptions,
): void {
  app.post("/internal/shutdown", (c) => {
    const provided = c.req.header("x-inkade-sidecar-secret");
    if (!provided) {
      return c.json(
        {
          error: {
            code: "UNAUTHORIZED",
            message: "Missing X-Inkade-Sidecar-Secret header",
          },
        },
        401,
      );
    }

    if (!constantTimeSecretMatch(provided, options.sidecarSecret)) {
      return c.json(
        {
          error: {
            code: "FORBIDDEN",
            message: "Invalid X-Inkade-Sidecar-Secret header",
          },
        },
        403,
      );
    }

    options.onShutdownRequest?.();
    return c.json({ ok: true, status: "shutting_down" }, 200);
  });
}
