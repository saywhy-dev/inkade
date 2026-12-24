import type { MiddlewareHandler } from "hono";
import {
  ADMIN_USER_SCOPE,
  assertGovernanceAllowed,
  asUserId,
  AUDIT_PRINCIPAL_KINDS,
  DEFAULT_LOCAL_OWNER_ID,
  evaluateScopeAccess,
  ID_PREFIXES,
  ignoreExpectedError,
  InkadeError,
  isPrefixedId,
  resolveScopeForWorkspaceRole,
  safeDecodeUriComponent,
  TOKEN_PERMISSIONS,
  WORKSPACE_ROLE_RANK,
  WORKSPACE_ROLES,
  type ApiTokenRecord,
  type TokenScope,
  type UserId,
  type WorkspaceId,
  type WorkspaceMembershipSummary,
  type WorkspaceRole,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { InkadeAppEnv, Principal } from "../types.ts";
import type { InkadeAuth } from "./better-auth.ts";
import { assertEmbedPrincipalActive, type WorkspaceAuthKernel } from "./embed-session-guard.ts";
import type { EmbedTicketManager } from "./embed-ticket.ts";
import { CALENDAR_FEED_TOKEN_PREFIX, sha256Hex } from "./tokens.ts";

const LAST_USED_TOUCH_INTERVAL_MS = 30_000;
const WORKSPACE_COOKIE_NAME = "inkade_workspace_id";
const defaultLastTouchedByTokenId = new Map<string, number>();

function parseCookieValue(cookieHeader: string | null, cookieName: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    if (part.slice(0, eqIdx).trim() !== cookieName) continue;
    const raw = part.slice(eqIdx + 1).trim();
    if (!raw) return null;
    const decoded = safeDecodeUriComponent(raw).trim();
    return decoded.length > 0 ? decoded : null;
  }
  return null;
}

export function extractRequestedWorkspaceHeader(req: Request): string | null {
  const rawHeader = req.headers.get("x-inkade-workspace");
  if (rawHeader === null) return null;
  const fromHeader = rawHeader.trim();
  if (fromHeader.length === 0) return null;
  return fromHeader;
}

export function extractRequestedWorkspaceId(req: Request): string | null {
  const fromHeader = extractRequestedWorkspaceHeader(req);
  if (fromHeader) return fromHeader;
  return parseCookieValue(req.headers.get("cookie"), WORKSPACE_COOKIE_NAME);
}

function assertExplicitWorkspaceHeaderMatches(
  req: Request,
  tokenWorkspaceId: WorkspaceId,
): void {
  const requestedWorkspaceId = extractRequestedWorkspaceHeader(req);
  if (requestedWorkspaceId !== null && requestedWorkspaceId !== tokenWorkspaceId) {
    throw new InkadeError("FORBIDDEN", "Access to requested workspace is forbidden");
  }
}

function shouldTouchLastUsed(
  lastTouchedByTokenId: Map<string, number> | undefined,
  tokenId: string,
  nowFn: () => number,
): boolean {
  const tracker = lastTouchedByTokenId ?? defaultLastTouchedByTokenId;
  const now = nowFn();
  const prev = tracker.get(tokenId) ?? 0;
  if (now - prev < LAST_USED_TOUCH_INTERVAL_MS) {
    return false;
  }
  if (tracker.size >= 1000 && !tracker.has(tokenId)) {
    const oldest = tracker.keys().next().value;
    if (oldest !== undefined) tracker.delete(oldest);
  }
  tracker.set(tokenId, now);
  return true;
}

export interface WorkspaceProvisionRequest {
  readonly userId: UserId;
  readonly name?: string | null | undefined;
  readonly email?: string | null | undefined;
}

export interface PrincipalResolverDeps {
  readonly kernel: WorkspaceAuthKernel;
  readonly provisionPersonalWorkspace?:
    | ((user: WorkspaceProvisionRequest) => Promise<WorkspaceMembershipSummary>)
    | undefined;
  readonly auth: InkadeAuth;
  readonly embedTickets?: EmbedTicketManager | undefined;
  readonly lastTouchedByTokenId?: Map<string, number> | undefined;
  readonly now?: (() => number) | undefined;
  readonly defaultWorkspaceId: WorkspaceId;
  readonly localAutoAuth: boolean;
}

export interface PrincipalResolutionResult {
  readonly principal: Principal;
  readonly embedSessionId?: string | null | undefined;
  readonly authSessionId?: string | null | undefined;
  readonly authUserEmail?: string | null | undefined;
}

export function parseBearerHeader(authorization: string | null | undefined): string | null {
  if (!authorization) return null;
  const trimmed = authorization.trim();
  if (!trimmed) return null;
  const spaceIdx = trimmed.indexOf(" ");
  if (spaceIdx <= 0) {
    throw new InkadeError("UNAUTHORIZED", "Malformed Authorization header");
  }
  const scheme = trimmed.slice(0, spaceIdx).toLowerCase();
  const credential = trimmed.slice(spaceIdx + 1).trim();
  if (scheme !== "bearer" || !credential) {
    throw new InkadeError("UNAUTHORIZED", "Authorization header must use Bearer scheme");
  }
  return credential;
}

const CALENDAR_FEED_ISSUER_REF_RE = /^(user|token):(.+)$/;

async function validateCalendarFeedCredential(
  token: ApiTokenRecord,
  deps: PrincipalResolverDeps,
): Promise<void> {
  if (token.expiresAt === null) {
    throw new InkadeError("UNAUTHORIZED", "Calendar feed credential must define an expiration");
  }
  const match =
    typeof token.issuerRef === "string" ? CALENDAR_FEED_ISSUER_REF_RE.exec(token.issuerRef) : null;
  if (!match) {
    throw new InkadeError("UNAUTHORIZED", "Calendar feed credential is missing active issuer binding");
  }
  const [, issuerType, issuerId] = match;
  if (issuerType === "token") {
    const now = deps.now ?? Date.now;
    const parent = await deps.kernel.workspaceAuth.getApiTokenById(token.workspaceId, issuerId!);
    if (
      !parent ||
      parent.revokedAt !== null ||
      (parent.expiresAt !== null && Date.parse(parent.expiresAt) <= now())
    ) {
      throw new InkadeError(
        "UNAUTHORIZED",
        "Parent API token for calendar feed credential is no longer active",
      );
    }
    assertGovernanceAllowed("token", parent.scope, "calendar.feed_token.create");
    const isUnrestrictedAdminScope =
      parent.scope.permission === TOKEN_PERMISSIONS.byKey.Admin &&
      parent.scope.spaceIds === "*" &&
      parent.scope.tagAllowlist === undefined &&
      parent.scope.allowedEntityTypes === undefined &&
      parent.scope.allowedTrustTiers === undefined;
    if (!isUnrestrictedAdminScope) {
      throw new InkadeError(
        "FORBIDDEN",
        "Parent API token for calendar feed credential no longer holds unrestricted admin scope",
      );
    }
    const allSpaces = await deps.kernel.workspaceAuth.listSpaces(token.workspaceId, {
      includeArchived: true,
    });
    const decision = evaluateScopeAccess(
      parent.scope,
      "admin",
      { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: null },
      allSpaces,
    );
    if (!decision.allowed) {
      throw new InkadeError(
        "FORBIDDEN",
        decision.reason ??
          "Parent API token for calendar feed credential no longer holds admin access",
      );
    }
    return;
  }

  if (issuerId !== DEFAULT_LOCAL_OWNER_ID) {
    const membership = await deps.kernel.workspaceAuth.getWorkspaceMembership(
      token.workspaceId,
      asUserId(issuerId!),
    );
    if (!membership || WORKSPACE_ROLE_RANK[membership.role] < WORKSPACE_ROLE_RANK.admin) {
      throw new InkadeError(
        "FORBIDDEN",
        "Workspace membership for calendar feed credential issuer is no longer active",
      );
    }
  }
}

async function resolveApiTokenPrincipal(
  rawToken: string,
  deps: PrincipalResolverDeps,
  options?: { readonly requireFeedOnly?: boolean | undefined },
): Promise<PrincipalResolutionResult> {
  const tokenHash = await sha256Hex(rawToken);
  const found = await deps.kernel.workspaceAuth.findApiTokenByHash(tokenHash);
  if (!found) {
    throw new InkadeError("UNAUTHORIZED", "Invalid API token");
  }
  const { token } = found;
  if (token.revokedAt !== null) {
    throw new InkadeError("TOKEN_REVOKED", "API token has been revoked");
  }
  const now = deps.now ?? Date.now;
  if (token.expiresAt !== null && Date.parse(token.expiresAt) <= now()) {
    throw new InkadeError("UNAUTHORIZED", "API token has expired");
  }

  const isFeedCredential =
    rawToken.startsWith(CALENDAR_FEED_TOKEN_PREFIX) ||
    token.tokenPrefix.startsWith(CALENDAR_FEED_TOKEN_PREFIX);
  if (isFeedCredential && !options?.requireFeedOnly) {
    throw new InkadeError(
      "UNAUTHORIZED",
      "Calendar feed credentials can only authenticate GET /calendar/feed.ics",
    );
  }
  if (options?.requireFeedOnly && !isFeedCredential) {
    throw new InkadeError(
      "UNAUTHORIZED",
      "Query parameter ?token= only accepts ink_feed_ calendar feed credentials",
    );
  }
  if (isFeedCredential) {
    await validateCalendarFeedCredential(token, deps);
  }

  if (shouldTouchLastUsed(deps.lastTouchedByTokenId, token.id, now)) {
    void deps.kernel.workspaceAuth.touchApiTokenLastUsed(token.id).catch((err) => {
      console.warn("touchApiTokenLastUsed failed:", err);
    });
  }

  return {
    principal: {
      kind: "token",
      tokenId: token.id,
      tokenName: token.name,
      workspaceId: token.workspaceId,
      scope: token.scope,
      actorType: "agent",
      actorId: token.id,
    },
  };
}

/**
 * Resolves the authenticated Principal (plus optional embed session ID) directly from SQLite/session/embed state.
 */
export async function resolvePrincipalContextFromRequest(
  req: Request,
  deps: PrincipalResolverDeps,
): Promise<PrincipalResolutionResult> {
  const bearerToken = parseBearerHeader(req.headers.get("authorization"));

  if (bearerToken !== null) {
    if (bearerToken.startsWith("ink_emb_")) {
      const details = deps.embedTickets
        ? await deps.embedTickets.resolveSessionDetails(bearerToken)
        : null;
      if (!details) {
        throw new InkadeError("UNAUTHORIZED", "Invalid or expired embed session token");
      }
      const activePrincipal = await assertEmbedPrincipalActive(details.principal, deps.kernel);
      assertExplicitWorkspaceHeaderMatches(req, activePrincipal.workspaceId);
      return {
        principal: activePrincipal,
        embedSessionId: details.embedSessionId,
      };
    }

    const resolved = await resolveApiTokenPrincipal(bearerToken, deps);
    assertExplicitWorkspaceHeaderMatches(req, resolved.principal.workspaceId);
    return resolved;
  }

  const reqUrl = new URL(req.url);
  if (req.method.toUpperCase() === "GET" && reqUrl.pathname.endsWith("/calendar/feed.ics")) {
    const queryToken = reqUrl.searchParams.get("token")?.trim() ?? "";
    if (queryToken.length > 0) {
      if (!queryToken.startsWith(CALENDAR_FEED_TOKEN_PREFIX)) {
        throw new InkadeError(
          "UNAUTHORIZED",
          "Query parameter ?token= only accepts ink_feed_ calendar feed credentials",
        );
      }
      const resolved = await resolveApiTokenPrincipal(queryToken, deps, { requireFeedOnly: true });
      assertExplicitWorkspaceHeaderMatches(req, resolved.principal.workspaceId);
      return {
        principal: {
          ...resolved.principal,
          scope: {
            ...resolved.principal.scope,
            permission: TOKEN_PERMISSIONS.byKey.Read,
          },
        },
      };
    }
  }

  const sessionResult = await deps.auth.api.getSession({ headers: req.headers });
  if (sessionResult?.user) {
    return resolveAuthenticatedUserPrincipal(req, sessionResult, deps);
  }

  if (
    req.method.toUpperCase() === "POST" &&
    reqUrl.pathname.endsWith("/embed/command")
  ) {
    const clonedBody = (await req
      .clone()
      .json()
      .catch((err: unknown) => {
        ignoreExpectedError(err, "parse_invalid");
        return null;
      })) as {
      readonly embedSessionId?: unknown;
    } | null;
    const rawEmbedSessionId =
      typeof clonedBody?.embedSessionId === "string" ? clonedBody.embedSessionId.trim() : "";
    if (rawEmbedSessionId) {
      const embedSession = deps.embedTickets?.resolveSessionById(rawEmbedSessionId);
      if (!embedSession) {
        throw new InkadeError("UNAUTHORIZED", "Invalid or expired embed session");
      }
      const activePrincipal = await assertEmbedPrincipalActive(embedSession.principal, deps.kernel);
      return {
        principal: activePrincipal,
        embedSessionId: embedSession.embedSessionId,
      };
    }
  }

  if (deps.localAutoAuth) {
    return resolveLocalAutoAuthPrincipal(req, deps);
  }

  const rawCookieHeader = req.headers.get("cookie");
  if (rawCookieHeader && rawCookieHeader.replace(/[;\s]+/g, "").length > 0) {
    throw new InkadeError("SESSION_EXPIRED", "Session has expired");
  }

  throw new InkadeError("UNAUTHORIZED", "Authentication required");
}

async function resolveAuthenticatedUserPrincipal(
  req: Request,
  sessionResult: NonNullable<Awaited<ReturnType<InkadeAuth["api"]["getSession"]>>>,
  deps: PrincipalResolverDeps,
): Promise<PrincipalResolutionResult> {
  const workspaceAuth = deps.kernel.workspaceAuth;
  const userId = asUserId(sessionResult.user.id);
  let memberships = await workspaceAuth.listWorkspacesForUser(userId);
  if (memberships.length === 0) {
    if (!deps.provisionPersonalWorkspace) {
      throw new InkadeError("INTERNAL_ERROR", "Workspace auto-provisioning is not configured");
    }
    const provisioned = await deps.provisionPersonalWorkspace({
      userId,
      name: sessionResult.user.name,
      email: sessionResult.user.email,
    });
    memberships = [provisioned];
  }

  const requestedWorkspaceId = extractRequestedWorkspaceId(req);
  let selected: WorkspaceMembershipSummary | undefined;
  if (requestedWorkspaceId !== null) {
    selected = memberships.find((m) => m.workspaceId === requestedWorkspaceId);
    if (!selected) {
      throw new InkadeError("FORBIDDEN", "Access to requested workspace is forbidden");
    }
  } else {
    selected = memberships[0];
    if (!selected) {
      throw new InkadeError("FORBIDDEN", "No accessible workspace found for user");
    }
  }

  return {
    principal: {
      kind: "user",
      userId,
      workspaceId: selected.workspaceId,
      workspaceRole: selected.role,
      scope: resolveScopeForWorkspaceRole(selected.role),
      actorType: "human",
      actorId: userId,
    },
    authSessionId: sessionResult.session?.id ?? null,
    authUserEmail: sessionResult.user.email ?? null,
  };
}

async function resolveLocalAutoAuthPrincipal(
  req: Request,
  deps: PrincipalResolverDeps,
): Promise<PrincipalResolutionResult> {
  const ownerId = DEFAULT_LOCAL_OWNER_ID;
  const requestedWorkspaceId = extractRequestedWorkspaceId(req);
  let workspaceId = deps.defaultWorkspaceId;
  let workspaceRole: WorkspaceRole = WORKSPACE_ROLES.byKey.Owner;
  let scope: TokenScope = ADMIN_USER_SCOPE;

  if (requestedWorkspaceId !== null) {
    if (!isPrefixedId(ID_PREFIXES.workspace, requestedWorkspaceId)) {
      throw new InkadeError("FORBIDDEN", "Access to requested workspace is forbidden");
    }
    if (requestedWorkspaceId !== deps.defaultWorkspaceId) {
      const membership = await deps.kernel.workspaceAuth.getWorkspaceMembership(
        requestedWorkspaceId,
        ownerId,
      );
      if (!membership) {
        throw new InkadeError("FORBIDDEN", "Access to requested workspace is forbidden");
      }
      workspaceId = membership.workspaceId;
      workspaceRole = membership.role;
      scope = resolveScopeForWorkspaceRole(membership.role);
    }
  }

  return {
    principal: {
      kind: "user",
      userId: ownerId,
      workspaceId,
      workspaceRole,
      scope,
      actorType: "human",
      actorId: ownerId,
    },
  };
}

/**
 * Re-evaluates the current scope for a long-lived subscriber (e.g. SSE) so hot scope edits,
 * workspace role changes, member removals, and token revocations apply immediately.
 */
export async function resolveCurrentPrincipalScope(
  principal: Principal,
  kernel: WorkspaceAuthKernel,
  now: () => number = Date.now,
): Promise<TokenScope | null> {
  if (principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User) {
    if (principal.userId === DEFAULT_LOCAL_OWNER_ID) {
      return resolveScopeForWorkspaceRole(principal.workspaceRole);
    }
    const membership = await kernel.workspaceAuth.getWorkspaceMembership(
      principal.workspaceId,
      principal.userId,
    );
    if (!membership) {
      return null;
    }
    return resolveScopeForWorkspaceRole(membership.role);
  }

  const latest = await kernel.workspaceAuth.getApiTokenById(
    principal.workspaceId,
    principal.tokenId,
  );
  if (!latest) return null;
  if (latest.revokedAt !== null) return null;
  if (latest.expiresAt !== null && Date.parse(latest.expiresAt) <= now()) {
    return null;
  }
  return latest.scope;
}

export function createPrincipalMiddleware(
  deps: PrincipalResolverDeps,
): MiddlewareHandler<InkadeAppEnv> {
  return async (c, next) => {
    const resolved = await resolvePrincipalContextFromRequest(c.req.raw, deps);
    c.set("principal", resolved.principal);
    c.set("workspaceId", resolved.principal.workspaceId);
    c.set("embedSessionId", resolved.embedSessionId ?? null);
    c.set("authSessionId", resolved.authSessionId ?? null);
    c.set("authUserEmail", resolved.authUserEmail ?? null);
    await next();
  };
}
