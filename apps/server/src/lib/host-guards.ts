import type { Context } from "hono";
import type { InkadeAppEnv } from "../types.ts";

/**
 * Host-level request guards shared by the app composition root: loopback detection for the
 * passwordless local auto-auth gate, Fetch Metadata cross-site classification, and the canonical
 * `403` projection for cookie-authenticated cross-origin mutations.
 */

const LOOPBACK_BIND_HOSTNAMES = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function isLoopbackBindHostname(rawHost: string | undefined): boolean {
  const trimmed = rawHost?.trim().toLowerCase();
  if (!trimmed) return false;
  return LOOPBACK_BIND_HOSTNAMES.has(trimmed);
}

/** Fetch Metadata already classifies the request as not same-origin. */
export function isCrossSiteFetchMetadata(rawSecFetchSite: string | undefined): boolean {
  const value = rawSecFetchSite?.trim().toLowerCase();
  return value === "cross-site" || value === "same-site";
}

export function crossOriginMutationForbidden(c: Context<InkadeAppEnv, "*">): Response {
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
export function assertLocalAutoAuthIsSafe(localAutoAuth: boolean): void {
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
