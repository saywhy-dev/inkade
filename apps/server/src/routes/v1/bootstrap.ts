import type { Context, Hono } from "hono";
import {
  AUDIT_PRINCIPAL_KINDS,
  INKADE_ERROR_CODES,
  INKADE_VERSION,
  InkadeError,
  isInkadeError,
  publicShareAttachmentParamSchema,
  publicShareTokenParamSchema,
  publicSiteAttachmentParamSchema,
  publicSiteDocSlugParamSchema,
  publicSiteSlugParamSchema,
  setupOwnerBodySchema,
  sha256Hex,
  type BootstrapResponse,
  type SessionBootResponse,
  type SessionBootUnauthenticatedStatus,
} from "@inkade/core";
import { embedTicketExchangeInputSchema } from "@inkade/core/embed-bridge";
import {
  GET_BOOTSTRAP_ENDPOINT,
  GET_HEALTH_ENDPOINT,
  GET_PUBLIC_SHARE_ATTACHMENT_ENDPOINT,
  GET_PUBLIC_SHARE_ENDPOINT,
  GET_PUBLIC_SITE_ATTACHMENT_ENDPOINT,
  GET_PUBLIC_SITE_DOC_ENDPOINT,
  GET_PUBLIC_SITE_ENDPOINT,
  GET_SESSION_BOOT_ENDPOINT,
  GET_WHOAMI_ENDPOINT,
  GET_WORKSPACE_GRAPH_ENDPOINT,
  GET_WORKSPACE_STORAGE_BUCKETS_ENDPOINT,
  GET_WORKSPACE_SUMMARY_ENDPOINT,
  POST_AUTH_EMBED_TICKET_ENDPOINT,
  POST_BOOTSTRAP_SETUP_ENDPOINT,
  POST_EMBED_TICKET_EXCHANGE_ENDPOINT,
} from "@inkade/core/contracts";
import { workspaceGraphRouteQuerySchema } from "@inkade/core/validators";
import type { EmbedTicketManager } from "../../auth/embed-ticket.ts";
import type { PrincipalResolutionResult } from "../../auth/principal.ts";
import { resolveForwardedBaseUrl, type ForwardedTrust } from "../../lib/forwarded-origin.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv, Principal } from "../../types.ts";
import {
  contractJson,
  v1Subpath,
  validateContractJson,
  validateContractParam,
  validateContractQuery,
} from "../contract-route.ts";
import { buildAttachmentStreamResponse } from "./attachments.ts";

export interface BootstrapRouteDeps {
  readonly services: InkadeServices;
  readonly embedTickets: EmbedTicketManager;
  readonly resolvePrincipal?: ((req: Request) => Promise<PrincipalResolutionResult>) | undefined;
  readonly configuredBasePath?: string | undefined;
  readonly forwardedTrust?: ForwardedTrust | undefined;
  readonly trustProxy?: boolean | undefined;
}

const SESSION_BOOT_VARY_HEADERS = ["Authorization", "Cookie", "X-Inkade-Workspace"] as const;

async function buildBootstrapPayload(
  services: Pick<InkadeServices, "bootstrap" | "serverInstanceId">,
): Promise<BootstrapResponse> {
  const status = await services.bootstrap.getStatus();
  return {
    ...status,
    serverInstanceId: services.serverInstanceId,
  };
}

async function buildWhoamiPayload(
  services: Pick<InkadeServices, "token" | "serverInstanceId">,
  principal: Principal,
) {
  return {
    ...(await services.token.whoamiScope(principal)),
    serverInstanceId: services.serverInstanceId,
  };
}

function applySessionHintCookie(
  c: Context<InkadeAppEnv>,
  principal: Principal,
  trustProxy: boolean | undefined,
): void {
  const cookieHeader = c.req.header("cookie") ?? "";
  if (
    principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User &&
    principal.userId &&
    !c.req.header("authorization") &&
    /(?:better-auth|__Host-inkade)\.session_token=/i.test(cookieHeader)
  ) {
    const hint = sha256Hex(`${principal.workspaceId}:${principal.userId}`).slice(0, 16);
    const isHttps =
      c.req.url.startsWith("https://") ||
      (trustProxy === true &&
        c.req.header("x-forwarded-proto")?.toLowerCase() === "https");
    c.header(
      "Set-Cookie",
      `inkade_session_hint=${hint}; Path=/; SameSite=Lax; Max-Age=604800${isHttps ? "; Secure" : ""}`,
      { append: true },
    );
  }
}

function applySessionBootHeaders(c: Context<InkadeAppEnv>): void {
  c.header("Cache-Control", "no-store, private");
  const existingVary = c.res.headers.get("Vary");
  if (!existingVary) {
    c.header("Vary", SESSION_BOOT_VARY_HEADERS.join(", "));
    return;
  }
  const present = new Set(
    existingVary
      .split(",")
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean),
  );
  const missing = SESSION_BOOT_VARY_HEADERS.filter((header) => !present.has(header.toLowerCase()));
  if (missing.length > 0) {
    c.header("Vary", `${existingVary}, ${missing.join(", ")}`);
  }
}

function classifySessionBootAuthError(
  err: unknown,
  hasAuthHeader: boolean,
): SessionBootUnauthenticatedStatus | null {
  if (!isInkadeError(err)) return null;
  switch (err.code) {
    case INKADE_ERROR_CODES.byKey.TokenRevoked:
      return "token_revoked";
    case INKADE_ERROR_CODES.byKey.SessionExpired:
      return "session_expired";
    case INKADE_ERROR_CODES.byKey.Forbidden:
      return "forbidden";
    case INKADE_ERROR_CODES.byKey.Unauthorized:
      return hasAuthHeader ? "invalid_token" : "unauthenticated";
    default:
      return null;
  }
}

function resolveRequestPublicPrefix(
  req: Request,
  configuredBasePath: string | undefined,
  forwardedTrust: ForwardedTrust | undefined,
): string {
  return resolveForwardedBaseUrl(req, configuredBasePath ?? "", undefined, forwardedTrust).prefix;
}

function matchesIfNoneMatch(ifNoneMatch: string | null | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const trimmed = ifNoneMatch.trim();
  if (!trimmed) return false;
  if (trimmed === "*") return true;
  const normalizeTag = (tag: string): string => tag.trim().replace(/^W\//i, "");
  const target = normalizeTag(etag);
  return trimmed.split(",").some((candidate) => normalizeTag(candidate) === target);
}

function buildPublicCachedResponse(
  body: string,
  contentType: string,
  etag: string,
  ifNoneMatch: string | null | undefined,
): Response {
  if (matchesIfNoneMatch(ifNoneMatch, etag)) {
    return new Response(null, {
      status: 304,
      headers: {
        etag,
        "cache-control": "public, max-age=0, must-revalidate",
      },
    });
  }
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": contentType,
      etag,
      "cache-control": "public, max-age=0, must-revalidate",
    },
  });
}

export async function servePublicSiteFeedResponse(
  services: Pick<InkadeServices, "publicSite">,
  slug: string,
  req: Request,
  ifNoneMatch?: string | null,
  options?: {
    readonly configuredBasePath?: string | undefined;
    readonly forwardedTrust?: ForwardedTrust | undefined;
  },
): Promise<Response> {
  const reqUrl = new URL(req.url);
  const { origin, prefix } = resolveForwardedBaseUrl(
    req,
    options?.configuredBasePath ?? "",
    undefined,
    options?.forwardedTrust,
  );
  const format = reqUrl.searchParams.get("format") === "atom" ? "atom" : "rss";
  const { xml, etag } = await services.publicSite.generatePublicFeedXmlCached(slug, {
    origin,
    format,
    basePath: prefix,
  });
  return buildPublicCachedResponse(
    xml,
    format === "atom"
      ? "application/atom+xml; charset=utf-8"
      : "application/rss+xml; charset=utf-8",
    etag,
    ifNoneMatch,
  );
}

export function registerPublicBootstrapRoutes(
  router: Hono<InkadeAppEnv>,
  deps: BootstrapRouteDeps,
): void {
  router.get(v1Subpath(GET_HEALTH_ENDPOINT), async (c) => {
    try {
      await deps.services.bootstrap.checkDbHealth();
      return contractJson(
        c,
        GET_HEALTH_ENDPOINT,
        {
          ok: true,
          service: "inkade-server",
          version: INKADE_VERSION,
          // Single-baseline SQLite is the only dialect the kernel speaks; the wire field is frozen.
          dialect: "sqlite",
          timestamp: new Date().toISOString(),
        },
        200,
      );
    } catch {
      // intentional-fallback: best-effort operation failed; use safe fallback value
      return contractJson(
        c,
        GET_HEALTH_ENDPOINT,
        {
          ok: false,
          service: "inkade-server",
          dialect: "sqlite",
          timestamp: new Date().toISOString(),
        },
        503,
      );
    }
  });

  router.get(v1Subpath(GET_BOOTSTRAP_ENDPOINT), async (c) => {
    const status = await buildBootstrapPayload(deps.services);
    return contractJson(c, GET_BOOTSTRAP_ENDPOINT, status);
  });

  router.get(v1Subpath(GET_SESSION_BOOT_ENDPOINT), async (c) => {
    if (!deps.resolvePrincipal) {
      throw new InkadeError("INTERNAL_ERROR", "Session boot principal resolver is not configured");
    }

    let resolved: PrincipalResolutionResult;
    try {
      resolved = await deps.resolvePrincipal(c.req.raw);
    } catch (err) {
      const hasAuthHeader = Boolean(c.req.header("authorization")?.trim());
      const authStatus = classifySessionBootAuthError(err, hasAuthHeader);
      if (authStatus === null) {
        throw err;
      }
      const bootstrap = await buildBootstrapPayload(deps.services);
      applySessionBootHeaders(c);
      const payload: SessionBootResponse = {
        bootstrap,
        authenticated: false,
        authStatus,
      };
      return contractJson(c, GET_SESSION_BOOT_ENDPOINT, payload);
    }

    const { principal } = resolved;
    const [bootstrap, whoami, spaces, workspaceSummary] = await Promise.all([
      buildBootstrapPayload(deps.services),
      buildWhoamiPayload(deps.services, principal),
      deps.services.space.listSpaces(principal, { includeArchived: false }),
      deps.services.workspaceStats.getSummary(principal),
    ]);
    applySessionHintCookie(c, principal, deps.trustProxy);
    applySessionBootHeaders(c);
    const payload: SessionBootResponse = {
      bootstrap,
      authenticated: true,
      authStatus: "authenticated",
      whoami,
      spaces,
      workspaceSummary,
    };
    return contractJson(c, GET_SESSION_BOOT_ENDPOINT, payload);
  });

  router.post(
    v1Subpath(POST_BOOTSTRAP_SETUP_ENDPOINT),
    validateContractJson(POST_BOOTSTRAP_SETUP_ENDPOINT, setupOwnerBodySchema),
    async (c) => {
      return deps.services.bootstrap.setupOwner(c.req.valid("json"), c.req.raw.headers);
    },
  );

  router.get(
    v1Subpath(GET_PUBLIC_SHARE_ENDPOINT),
    async (c, next) => {
      c.header("Cache-Control", "no-store");
      await next();
    },
    validateContractParam(GET_PUBLIC_SHARE_ENDPOINT, publicShareTokenParamSchema),
    async (c) => {
      c.header("Cache-Control", "no-store");
      const basePath = resolveRequestPublicPrefix(
        c.req.raw,
        deps.configuredBasePath,
        deps.forwardedTrust,
      );
      const shared = await deps.services.share.getPublicShare(c.req.valid("param").token, {
        basePath,
      });
      return contractJson(c, GET_PUBLIC_SHARE_ENDPOINT, shared);
    },
  );

  router.get(
    v1Subpath(GET_PUBLIC_SHARE_ATTACHMENT_ENDPOINT),
    async (c, next) => {
      c.header("Cache-Control", "no-store");
      await next();
    },
    validateContractParam(GET_PUBLIC_SHARE_ATTACHMENT_ENDPOINT, publicShareAttachmentParamSchema),
    async (c) => {
      const { token, id } = c.req.valid("param");
      const resolved = await deps.services.share.resolvePublicShareAttachment(
        token,
        id,
        (wsId, attId) => deps.services.attachment.resolvePublicBlobById(wsId, attId),
      );
      return await buildAttachmentStreamResponse(c.req.header("range"), resolved, {
        cacheControl: "private, no-store",
      });
    },
  );

  router.get(
    v1Subpath(GET_PUBLIC_SITE_ENDPOINT),
    validateContractParam(GET_PUBLIC_SITE_ENDPOINT, publicSiteSlugParamSchema),
    async (c) => {
      const basePath = resolveRequestPublicPrefix(
        c.req.raw,
        deps.configuredBasePath,
        deps.forwardedTrust,
      );
      const cached = await deps.services.publicSite.getPublicSiteCached(c.req.valid("param").slug, {
        basePath,
      });
      return buildPublicCachedResponse(
        cached.jsonBody,
        "application/json; charset=utf-8",
        cached.etag,
        c.req.header("if-none-match"),
      );
    },
  );

  router.get(
    v1Subpath(GET_PUBLIC_SITE_DOC_ENDPOINT),
    validateContractParam(GET_PUBLIC_SITE_DOC_ENDPOINT, publicSiteDocSlugParamSchema),
    async (c) => {
      const { slug, docSlug } = c.req.valid("param");
      const basePath = resolveRequestPublicPrefix(
        c.req.raw,
        deps.configuredBasePath,
        deps.forwardedTrust,
      );
      const cached = await deps.services.publicSite.getPublicSiteDocumentCached(slug, docSlug, {
        basePath,
      });
      return buildPublicCachedResponse(
        cached.jsonBody,
        "application/json; charset=utf-8",
        cached.etag,
        c.req.header("if-none-match"),
      );
    },
  );

  router.get(
    v1Subpath(GET_PUBLIC_SITE_ATTACHMENT_ENDPOINT),
    validateContractParam(GET_PUBLIC_SITE_ATTACHMENT_ENDPOINT, publicSiteAttachmentParamSchema),
    async (c) => {
      const { slug, docSlug, id } = c.req.valid("param");
      const resolved = await deps.services.publicSite.resolvePublicSiteAttachment(
        slug,
        docSlug,
        id,
        (wsId, attId) => deps.services.attachment.resolvePublicBlobById(wsId, attId),
      );
      return await buildAttachmentStreamResponse(c.req.header("range"), resolved, {
        cacheControl: "public, max-age=0, must-revalidate",
      });
    },
  );

  router.post(
    v1Subpath(POST_EMBED_TICKET_EXCHANGE_ENDPOINT),
    validateContractJson(POST_EMBED_TICKET_EXCHANGE_ENDPOINT, embedTicketExchangeInputSchema),
    async (c) => {
      const { ticket } = c.req.valid("json");
      const exchanged = await deps.embedTickets.exchangeTicket(ticket);
      if (!exchanged) {
        throw new InkadeError("UNAUTHORIZED", "Invalid or expired embed ticket");
      }
      return contractJson(c, POST_EMBED_TICKET_EXCHANGE_ENDPOINT, exchanged);
    },
  );
}

export function registerAuthenticatedWorkspaceRoutes(
  router: Hono<InkadeAppEnv>,
  deps: Pick<BootstrapRouteDeps, "services" | "embedTickets"> & {
    /** Honour `X-Forwarded-Proto` only when the deployment trusts a reverse proxy. */
    readonly trustProxy?: boolean | undefined;
  },
): void {
  router.get(v1Subpath(GET_WHOAMI_ENDPOINT), async (c) => {
    const principal = c.get("principal");
    const result = await buildWhoamiPayload(deps.services, principal);
    applySessionHintCookie(c, principal, deps.trustProxy);
    return contractJson(c, GET_WHOAMI_ENDPOINT, result);
  });

  router.post(v1Subpath(POST_AUTH_EMBED_TICKET_ENDPOINT), async (c) => {
    const ticket = await deps.embedTickets.issueTicket(c.get("principal"));
    return contractJson(c, POST_AUTH_EMBED_TICKET_ENDPOINT, ticket, 201);
  });

  router.get(v1Subpath(GET_WORKSPACE_SUMMARY_ENDPOINT), async (c) => {
    const summary = await deps.services.workspaceStats.getSummary(c.get("principal"));
    return contractJson(c, GET_WORKSPACE_SUMMARY_ENDPOINT, summary);
  });

  router.get(v1Subpath(GET_WORKSPACE_STORAGE_BUCKETS_ENDPOINT), async (c) => {
    const buckets = await deps.services.workspaceStats.getStorageBuckets(c.get("principal"));
    return contractJson(c, GET_WORKSPACE_STORAGE_BUCKETS_ENDPOINT, buckets);
  });

  router.get(
    v1Subpath(GET_WORKSPACE_GRAPH_ENDPOINT),
    validateContractQuery(GET_WORKSPACE_GRAPH_ENDPOINT, workspaceGraphRouteQuerySchema),
    async (c) => {
      const graph = await deps.services.graph.getWorkspaceGraph(
        c.get("principal"),
        c.req.valid("query"),
      );
      return contractJson(c, GET_WORKSPACE_GRAPH_ENDPOINT, graph);
    },
  );
}
