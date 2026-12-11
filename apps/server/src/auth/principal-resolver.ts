import type { MiddlewareHandler } from "hono";
import {
  apiTokenIdSchema,
  asApiTokenId,
  asUserId,
  DEFAULT_LOCAL_OWNER_ID,
  ID_PREFIXES,
  InkadeError,
  resolveScopeForWorkspaceRole,
  type ApiTokenId,
  type TokenScope,
  type WorkspaceId,
  type WorkspaceMembershipSummary,
} from "@inkade/core";

import type { TokenRuleRepo, WorkspaceRepo } from "@inkade/db";
import type { InkadeAppEnv, Principal } from "../types.ts";
import type { InkadeAuth } from "./better-auth.ts";
import type { EmbedTicketManager } from "./embed-ticket.ts";
import {
  resolveCurrentPrincipalScope,
  resolvePrincipalContextFromRequest,
  type PrincipalResolutionResult,
  type WorkspaceProvisionRequest,
} from "./principal.ts";

export interface PrincipalIdentityResolverDeps {
  readonly tokenRuleRepo: TokenRuleRepo;
  readonly workspaceRepo?: WorkspaceRepo | undefined;
}

export interface PrincipalResolverConfig extends PrincipalIdentityResolverDeps {
  readonly provisionPersonalWorkspace?:
    | ((user: WorkspaceProvisionRequest) => Promise<WorkspaceMembershipSummary>)
    | undefined;
  readonly auth?: InkadeAuth | undefined;
  readonly embedTickets?: EmbedTicketManager | undefined;
  readonly lastTouchedByTokenId?: Map<string, number> | undefined;
  readonly defaultWorkspaceId?: WorkspaceId | undefined;
  readonly localAutoAuth?: boolean | undefined;
}

/**
 * Unified server principal resolver reused by HTTP middleware, SSE subscribers, and scheduled jobs
 * (`BriefingService`) to resolve request credentials or fail-closed re-verify stored creators.
 */
export class PrincipalResolver {
  constructor(private readonly config: PrincipalResolverConfig) {}

  resolveFromRequest(req: Request): Promise<PrincipalResolutionResult> {
    if (!this.config.auth || !this.config.defaultWorkspaceId) {
      throw new InkadeError(
        "INTERNAL_ERROR",
        "PrincipalResolver HTTP request resolution requires auth and defaultWorkspaceId",
      );
    }
    return resolvePrincipalContextFromRequest(req, {
      tokenRuleRepo: this.config.tokenRuleRepo,
      workspaceRepo: this.config.workspaceRepo,
      provisionPersonalWorkspace: this.config.provisionPersonalWorkspace,
      auth: this.config.auth,
      embedTickets: this.config.embedTickets,
      lastTouchedByTokenId: this.config.lastTouchedByTokenId,
      defaultWorkspaceId: this.config.defaultWorkspaceId,
      localAutoAuth: this.config.localAutoAuth ?? false,
    });
  }

  resolveCurrentScope(principal: Principal): Promise<TokenScope | null> {
    return resolveCurrentPrincipalScope(
      principal,
      this.config.tokenRuleRepo,
      this.config.workspaceRepo,
    );
  }

  /**
   * Re-resolves a persisted creator principal (`"user:<id>"`, `"token:<id>"`, or raw token ID)
   * against live token revocation/expiry and workspace membership records, failing closed with `null`
   * when no longer active.
   */
  async resolveStoredPrincipal(
    workspaceId: WorkspaceId,
    input: {
      readonly creatorPrincipalId?: string | null | undefined;
      readonly createdByTokenId?: ApiTokenId | null | undefined;
    },
  ): Promise<Principal | null> {
    const tokenIdCandidate =
      input.createdByTokenId ??
      (input.creatorPrincipalId?.startsWith("token:")
        ? input.creatorPrincipalId.slice("token:".length)
        : input.creatorPrincipalId?.startsWith(`${ID_PREFIXES.apiToken}_`)
          ? input.creatorPrincipalId
          : null);

    if (tokenIdCandidate) {
      const parsedToken = apiTokenIdSchema.safeParse(tokenIdCandidate);
      if (!parsedToken.success) {
        return null;
      }
      const tokenId = asApiTokenId(parsedToken.data);
      const tokenRecord = await this.config.tokenRuleRepo.getApiTokenById(workspaceId, tokenId);
      if (
        !tokenRecord ||
        tokenRecord.revokedAt !== null ||
        (tokenRecord.expiresAt !== null && Date.parse(tokenRecord.expiresAt) <= Date.now())
      ) {
        return null;
      }
      return {
        kind: "token",
        tokenId: tokenRecord.id,
        tokenName: tokenRecord.name,
        workspaceId: tokenRecord.workspaceId,
        scope: tokenRecord.scope,
        actorType: "agent",
        actorId: tokenRecord.id,
      };
    }

    const rawUserCandidate = (
      input.creatorPrincipalId?.startsWith("user:")
        ? input.creatorPrincipalId.slice("user:".length)
        : input.creatorPrincipalId
    )?.trim();
    if (!rawUserCandidate || rawUserCandidate.length > 128 || /[\\/\r\n\0]/.test(rawUserCandidate)) {
      return null;
    }
    const userId = asUserId(rawUserCandidate);
    if (userId === DEFAULT_LOCAL_OWNER_ID || !this.config.workspaceRepo) {
      return {
        kind: "user",
        userId,
        workspaceId,
        workspaceRole: "owner",
        scope: resolveScopeForWorkspaceRole("owner"),
        actorType: "human",
        actorId: userId,
      };
    }

    const membership = await this.config.workspaceRepo.getWorkspaceMembership(workspaceId, userId);
    if (!membership) {
      return null;
    }
    return {
      kind: "user",
      userId,
      workspaceId,
      workspaceRole: membership.role,
      scope: resolveScopeForWorkspaceRole(membership.role),
      actorType: "human",
      actorId: userId,
    };
  }

  createMiddleware(): MiddlewareHandler<InkadeAppEnv> {
    return async (c, next) => {
      const resolved = await this.resolveFromRequest(c.req.raw);
      c.set("principal", resolved.principal);
      c.set("workspaceId", resolved.principal.workspaceId);
      c.set("embedSessionId", resolved.embedSessionId ?? null);
      c.set("authSessionId", resolved.authSessionId ?? null);
      c.set("authUserEmail", resolved.authUserEmail ?? null);
      await next();
    };
  }
}
