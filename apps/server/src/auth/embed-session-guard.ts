import { InkadeError } from "@inkade/core";
import type { TokenRuleRepo } from "@inkade/db";
import type { Principal } from "../types.ts";
import type { EmbedTicketManager } from "./embed-ticket.ts";

/**
 * Verifies that an embed principal backed by an API token has not been revoked or expired,
 * returning the refreshed Principal with its latest live scope.
 */
export async function assertEmbedPrincipalActive(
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
 * Resolves and verifies ownership + live token validity for an `embedSessionId` supplied on
 * `/embed/command` or `/embed/shell-event`.
 */
export async function resolveAuthorizedEmbedSessionId(params: {
  readonly embedTickets?: EmbedTicketManager | undefined;
  readonly tokenRuleRepo: TokenRuleRepo;
  readonly principal: Principal;
  readonly authenticatedEmbedSessionId: string | null;
  readonly requestedEmbedSessionId?: string | null | undefined;
}): Promise<string | null> {
  const {
    embedTickets,
    tokenRuleRepo,
    principal,
    authenticatedEmbedSessionId,
    requestedEmbedSessionId,
  } = params;

  const requested = requestedEmbedSessionId?.trim() || null;
  if (!requested) {
    return authenticatedEmbedSessionId;
  }

  if (authenticatedEmbedSessionId && authenticatedEmbedSessionId !== requested) {
    throw new InkadeError("FORBIDDEN", "Embed session mismatch for bearer session");
  }

  if (!embedTickets) {
    return authenticatedEmbedSessionId ?? requested;
  }

  const bound = embedTickets.resolveSessionById(requested);
  if (!bound) {
    throw new InkadeError("UNAUTHORIZED", "Invalid or expired embed session");
  }
  if (bound.principal.workspaceId !== principal.workspaceId) {
    throw new InkadeError("FORBIDDEN", "Embed session belongs to another workspace");
  }
  if (
    principal.kind === "token" &&
    (bound.principal.kind !== "token" || bound.principal.tokenId !== principal.tokenId)
  ) {
    throw new InkadeError("FORBIDDEN", "Embed session belongs to another token");
  }
  if (
    principal.kind === "user" &&
    (bound.principal.kind !== "user" || bound.principal.userId !== principal.userId)
  ) {
    throw new InkadeError("FORBIDDEN", "Embed session belongs to another user");
  }

  await assertEmbedPrincipalActive(bound.principal, tokenRuleRepo);
  return bound.embedSessionId;
}
