import type { MiddlewareHandler } from "hono";
import {
  ADMIN_USER_SCOPE,
  asUserId,
  ID_PREFIXES,
  InkadeError,
  isPrefixedId,
  resolveScopeForWorkspaceRole,
  safeDecodeUriComponent,
  type TokenScope,
  type UserId,
  type WorkspaceId,
  type WorkspaceMembershipSummary,
  type WorkspaceRole,
} from "@inkade/core";
import { DEFAULT_LOCAL_OWNER_ID } from "@inkade/core";
import type { TokenRuleRepo, WorkspaceRepo } from "@inkade/db";
import type { InkadeAppEnv, Principal } from "../types.ts";
import type { InkadeAuth } from "./better-auth.ts";
import { assertEmbedPrincipalActive } from "./embed-session-guard.ts";
import type { EmbedTicketManager } from "./embed-ticket.ts";
import { sha256Hex } from "./tokens.ts";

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

export function extractRequestedWorkspaceId(req: Request): string | null {
  const fromHeader = req.headers.get("x-inkade-workspace")?.trim();
  if (fromHeader) return fromHeader;
  return parseCookieValue(req.headers.get("cookie"), WORKSPACE_COOKIE_NAME);
}

function shouldTouchLastUsed(
  lastTouchedByTokenId: Map<string, number> | undefined,
  tokenId: string,
): boolean {
  const tracker = lastTouchedByTokenId ?? defaultLastTouchedByTokenId;
  const now = Date.now();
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
  readonly tokenRuleRepo: TokenRuleRepo;
  readonly workspaceRepo?: WorkspaceRepo | undefined;
  readonly provisionPersonalWorkspace?:
    | ((user: WorkspaceProvisionRequest) => Promise<WorkspaceMembershipSummary>)
    | undefined;
  readonly auth: InkadeAuth;
  readonly embedTickets?: EmbedTicketManager | undefined;
  readonly lastTouchedByTokenId?: Map<string, number> | undefined;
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
      const activePrincipal = await assertEmbedPrincipalActive(
        details.principal,
        deps.tokenRuleRepo,
        deps.workspaceRepo,
      );
      return {
        principal: activePrincipal,
        embedSessionId: details.embedSessionId,
      };
    }

    const tokenHash = await sha256Hex(bearerToken);
    const found = await deps.tokenRuleRepo.findApiTokenByHash(tokenHash);
    if (!found) {
      throw new InkadeError("UNAUTHORIZED", "Invalid API token");
    }
    const { token } = found;
    if (token.revokedAt !== null) {
      throw new InkadeError("TOKEN_REVOKED", "API token has been revoked");
    }
    if (token.expiresAt !== null && Date.parse(token.expiresAt) <= Date.now()) {
      throw new InkadeError("UNAUTHORIZED", "API token has expired");
    }

    if (shouldTouchLastUsed(deps.lastTouchedByTokenId, token.id)) {
      void deps.tokenRuleRepo.touchApiTokenLastUsed(token.id).catch((err) => {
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

  const sessionResult = await deps.auth.api.getSession({ headers: req.headers });
  if (sessionResult?.user) {
    return resolveAuthenticatedUserPrincipal(req, sessionResult, deps);
  }

  if (
    req.method.toUpperCase() === "POST" &&
    new URL(req.url).pathname.endsWith("/embed/command")
  ) {
    const clonedBody = (await req.clone().json().catch(() => null)) as {
      readonly embedSessionId?: unknown;
    } | null;
    const rawEmbedSessionId =
      typeof clonedBody?.embedSessionId === "string" ? clonedBody.embedSessionId.trim() : "";
    if (rawEmbedSessionId) {
      const embedSession = deps.embedTickets?.resolveSessionById(rawEmbedSessionId);
      if (!embedSession) {
        throw new InkadeError("UNAUTHORIZED", "Invalid or expired embed session");
      }
      const activePrincipal = await assertEmbedPrincipalActive(
        embedSession.principal,
        deps.tokenRuleRepo,
        deps.workspaceRepo,
      );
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
  const workspaceRepo = deps.workspaceRepo;
  if (!workspaceRepo) {
    throw new InkadeError(
      "INTERNAL_ERROR",
      "Workspace repository is required for user session authentication",
    );
  }

  const userId = asUserId(sessionResult.user.id);
  let memberships = await workspaceRepo.listWorkspacesForUser(userId);
  if (memberships.length === 0) {
    const defaultWs = await workspaceRepo.getWorkspaceById(deps.defaultWorkspaceId);
    const realMemberCount = defaultWs
      ? await workspaceRepo.countRealWorkspaceMembers(deps.defaultWorkspaceId)
      : 1;
    if (defaultWs && realMemberCount === 0) {
      await workspaceRepo.claimWorkspaceOwnerIfUnset(deps.defaultWorkspaceId, userId);
      memberships = await workspaceRepo.listWorkspacesForUser(userId);
    }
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
  let workspaceRole: WorkspaceRole = "owner";
  let scope: TokenScope = ADMIN_USER_SCOPE;

  if (
    requestedWorkspaceId !== null &&
    isPrefixedId(ID_PREFIXES.workspace, requestedWorkspaceId) &&
    requestedWorkspaceId !== deps.defaultWorkspaceId
  ) {
    const membership = deps.workspaceRepo
      ? await deps.workspaceRepo.getWorkspaceMembership(requestedWorkspaceId, ownerId)
      : null;
    if (!membership) {
      throw new InkadeError("FORBIDDEN", "Access to requested workspace is forbidden");
    }
    workspaceId = membership.workspaceId;
    workspaceRole = membership.role;
    scope = resolveScopeForWorkspaceRole(membership.role);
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
  tokenRuleRepo: TokenRuleRepo,
  workspaceRepo?: WorkspaceRepo,
): Promise<TokenScope | null> {
  if (principal.kind === "user") {
    if (principal.userId === DEFAULT_LOCAL_OWNER_ID || !workspaceRepo) {
      return resolveScopeForWorkspaceRole(principal.workspaceRole);
    }
    const membership = await workspaceRepo.getWorkspaceMembership(
      principal.workspaceId,
      principal.userId,
    );
    if (!membership) {
      return null;
    }
    return resolveScopeForWorkspaceRole(membership.role);
  }

  const latest = await tokenRuleRepo.getApiTokenById(principal.workspaceId, principal.tokenId);
  if (!latest) return null;
  if (latest.revokedAt !== null) return null;
  if (latest.expiresAt !== null && Date.parse(latest.expiresAt) <= Date.now()) {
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
