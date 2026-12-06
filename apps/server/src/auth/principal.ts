import type { MiddlewareHandler } from "hono";
import {
  ADMIN_USER_SCOPE,
  asUserId,
  InkadeError,
  type TokenScope,
  type WorkspaceId,
} from "@inkade/core";
import type { TokenRuleRepo } from "@inkade/db";
import type { InkadeAppEnv, Principal } from "../types.ts";
import type { InkadeAuth } from "./better-auth.ts";
import type { EmbedTicketManager } from "./embed-ticket.ts";
import { sha256Hex } from "./tokens.ts";

const LAST_USED_TOUCH_INTERVAL_MS = 30_000;
const lastTouchedByTokenId = new Map<string, number>();

function shouldTouchLastUsed(tokenId: string): boolean {
  const now = Date.now();
  const prev = lastTouchedByTokenId.get(tokenId) ?? 0;
  if (now - prev < LAST_USED_TOUCH_INTERVAL_MS) {
    return false;
  }
  if (lastTouchedByTokenId.size >= 1000 && !lastTouchedByTokenId.has(tokenId)) {
    const oldest = lastTouchedByTokenId.keys().next().value;
    if (oldest !== undefined) lastTouchedByTokenId.delete(oldest);
  }
  lastTouchedByTokenId.set(tokenId, now);
  return true;
}

export interface PrincipalResolverDeps {
  readonly tokenRuleRepo: TokenRuleRepo;
  readonly auth: InkadeAuth;
  readonly embedTickets?: EmbedTicketManager | undefined;
  readonly defaultWorkspaceId: WorkspaceId;
  readonly localAutoAuth: boolean;
}

export interface PrincipalResolutionResult {
  readonly principal: Principal;
  readonly embedSessionId?: string | null | undefined;
}

function parseBearerHeader(authorization: string | null): string | null {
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

async function refreshEmbedPrincipal(
  embedPrincipal: Principal,
  tokenRuleRepo: TokenRuleRepo,
): Promise<Principal> {
  if (embedPrincipal.kind !== "token") {
    return embedPrincipal;
  }
  const latest = await tokenRuleRepo.getApiTokenById(
    embedPrincipal.workspaceId,
    embedPrincipal.tokenId,
  );
  if (
    !latest ||
    latest.revokedAt !== null ||
    (latest.expiresAt !== null && Date.parse(latest.expiresAt) <= Date.now())
  ) {
    throw new InkadeError("UNAUTHORIZED", "Underlying API token is no longer active");
  }
  return {
    ...embedPrincipal,
    scope: latest.scope,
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
      const refreshedPrincipal = await refreshEmbedPrincipal(
        details.principal,
        deps.tokenRuleRepo,
      );
      return {
        principal: refreshedPrincipal,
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
      throw new InkadeError("UNAUTHORIZED", "API token has been revoked");
    }
    if (token.expiresAt !== null && Date.parse(token.expiresAt) <= Date.now()) {
      throw new InkadeError("UNAUTHORIZED", "API token has expired");
    }

    if (shouldTouchLastUsed(token.id)) {
      void deps.tokenRuleRepo.touchApiTokenLastUsed(token.id).catch(() => {});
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
    const userId = asUserId(sessionResult.user.id);
    return {
      principal: {
        kind: "user",
        userId,
        workspaceId: deps.defaultWorkspaceId,
        scope: ADMIN_USER_SCOPE,
        actorType: "human",
        actorId: userId,
      },
    };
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
      const refreshedPrincipal = await refreshEmbedPrincipal(
        embedSession.principal,
        deps.tokenRuleRepo,
      );
      return {
        principal: refreshedPrincipal,
        embedSessionId: embedSession.embedSessionId,
      };
    }
  }

  if (deps.localAutoAuth) {
    const ownerId = asUserId("usr_local_owner");
    return {
      principal: {
        kind: "user",
        userId: ownerId,
        workspaceId: deps.defaultWorkspaceId,
        scope: ADMIN_USER_SCOPE,
        actorType: "human",
        actorId: ownerId,
      },
    };
  }

  throw new InkadeError("UNAUTHORIZED", "Authentication required");
}

/**
 * Resolves the authenticated Principal directly from SQLite/session/embed state.
 */
export async function resolvePrincipalFromRequest(
  req: Request,
  deps: PrincipalResolverDeps,
): Promise<Principal> {
  const resolved = await resolvePrincipalContextFromRequest(req, deps);
  return resolved.principal;
}

/**
 * Re-evaluates the current scope for a long-lived subscriber (e.g. SSE) so hot scope edits
 * and token revocations apply immediately to subsequent events.
 */
export async function resolveCurrentPrincipalScope(
  principal: Principal,
  tokenRuleRepo: TokenRuleRepo,
): Promise<TokenScope | null> {
  if (principal.kind === "user") {
    return ADMIN_USER_SCOPE;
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
    const { principal, embedSessionId } = await resolvePrincipalContextFromRequest(c.req.raw, deps);
    c.set("principal", principal);
    c.set("workspaceId", principal.workspaceId);
    c.set("embedSessionId", embedSessionId ?? null);
    await next();
  };
}
