import {
  evaluateScopeAccess,
  summarizeEffectiveScope,
  type ApiTokenId,
  type ApiTokenRecord,
  type CreateApiTokenInput,
  type ScopeEffectiveSummary,
  type Space,
  type TokenScope,
  type UpdateApiTokenInput,
  type UserId,
  type WorkspaceId,
  type WorkspaceMembershipSummary,
  type WorkspaceRole,
} from "@inkade/core";
import { DEFAULT_LOCAL_OWNER_ID, InkadeError } from "@inkade/core";
import type {
  SpaceRepo,
  TokenRuleRepo,
  WorkspaceRepo,
} from "@inkade/db";
import { generateRawApiToken, sha256Hex } from "../auth/tokens.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import {
  assertAdminPrincipal,
  assertPrincipalGovernanceAllowed,
  getAllWorkspaceSpaces,
} from "./scope-guard.ts";
import { publishWorkspaceEntityChanged } from "../realtime/entity-events.ts";

export interface WhoAmIScopeResult {
  readonly workspaceId: WorkspaceId;
  readonly principalKind: "token" | "user";
  readonly tokenId: ApiTokenId | null;
  readonly tokenName: string;
  readonly userId: UserId | null;
  readonly scope: TokenScope;
  readonly visibleSpaces: readonly Space[];
  readonly effectiveSummary: ScopeEffectiveSummary;
  readonly workspaceRole?: WorkspaceRole | undefined;
  readonly workspaces?: readonly WorkspaceMembershipSummary[] | undefined;
}

export interface CreateApiTokenResult {
  readonly token: ApiTokenRecord;
  readonly rawToken: string;
}

export type TokenChangeListener = (
  tokenId: ApiTokenId,
  action: "updated" | "revoked",
) => void | Promise<void>;

export class TokenService {
  private readonly tokenChangeListeners = new Set<TokenChangeListener>();

  constructor(
    private readonly tokenRuleRepo: TokenRuleRepo,
    private readonly spaceRepo: SpaceRepo,
    private readonly sseHub: SseHub,
    private readonly workspaceRepo?: WorkspaceRepo,
  ) {}

  onTokenChanged(listener: TokenChangeListener): () => void {
    this.tokenChangeListeners.add(listener);
    return () => {
      this.tokenChangeListeners.delete(listener);
    };
  }

  private async notifyTokenChanged(
    tokenId: ApiTokenId,
    action: "updated" | "revoked",
  ): Promise<void> {
    for (const listener of this.tokenChangeListeners) {
      try {
        await listener(tokenId, action);
      } catch (err) {
        console.warn("Token change listener failed", err);
      }
    }
  }

  async whoamiScope(principal: Principal): Promise<WhoAmIScopeResult> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.spaceRepo,
      principal.workspaceId,
    );
    const activeSpaces = allSpaces.filter((s) => s.archivedAt === null);
    const visibleSpaces = activeSpaces.filter(
      (space) =>
        evaluateScopeAccess(
          principal.scope,
          "read",
          { entityType: "space", spaceId: space.id },
          allSpaces,
        ).allowed,
    );

    let workspaces: readonly WorkspaceMembershipSummary[] | undefined;
    if (principal.kind === "user" && this.workspaceRepo) {
      const listed = await this.workspaceRepo.listWorkspacesForUser(principal.userId);
      if (listed.length > 0 || principal.userId !== DEFAULT_LOCAL_OWNER_ID) {
        workspaces = listed;
      } else {
        const ws = await this.workspaceRepo.getWorkspaceById(principal.workspaceId);
        if (ws) {
          const members = await this.workspaceRepo.listWorkspaceMembers(ws.id);
          workspaces = [
            {
              workspaceId: ws.id,
              slug: ws.slug,
              name: ws.name,
              role: principal.workspaceRole,
              ownerUserId: ws.ownerUserId,
              memberCount: Math.max(1, members.length),
              createdAt: ws.createdAt,
            },
          ];
        } else {
          workspaces = [];
        }
      }
    }

    return {
      workspaceId: principal.workspaceId,
      principalKind: principal.kind,
      tokenId: principal.kind === "token" ? principal.tokenId : null,
      tokenName: principal.kind === "token" ? principal.tokenName : "Owner Session",
      userId: principal.kind === "user" ? principal.userId : null,
      scope: principal.scope,
      visibleSpaces,
      effectiveSummary: summarizeEffectiveScope(principal.scope, allSpaces),
      ...(principal.kind === "user"
        ? {
            workspaceRole: principal.workspaceRole,
            ...(workspaces !== undefined ? { workspaces } : {}),
          }
        : {}),
    };
  }

  async listTokens(principal: Principal): Promise<readonly ApiTokenRecord[]> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.spaceRepo,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);
    return this.tokenRuleRepo.listApiTokens(principal.workspaceId);
  }

  async createToken(
    principal: Principal,
    input: CreateApiTokenInput,
  ): Promise<CreateApiTokenResult> {
    assertPrincipalGovernanceAllowed(principal, "token.create");
    const allSpaces = await getAllWorkspaceSpaces(
      this.spaceRepo,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);

    const { rawToken, tokenPrefix } = generateRawApiToken();
    const tokenHash = await sha256Hex(rawToken);
    const token = await this.tokenRuleRepo.createApiToken(principal.workspaceId, {
      ...input,
      tokenHash,
      tokenPrefix,
    });

    publishWorkspaceEntityChanged(this.sseHub, principal, {
      entity: "workspace",
      entitySubtype: "token",
      action: "created",
      entityId: token.id,
    });

    return { token, rawToken };
  }

  async updateToken(
    principal: Principal,
    tokenId: ApiTokenId,
    input: UpdateApiTokenInput,
  ): Promise<ApiTokenRecord> {
    assertPrincipalGovernanceAllowed(principal, "token.update");
    const allSpaces = await getAllWorkspaceSpaces(
      this.spaceRepo,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);

    const token = await this.tokenRuleRepo.updateApiToken(principal.workspaceId, tokenId, input);
    publishWorkspaceEntityChanged(this.sseHub, principal, {
      entity: "workspace",
      entitySubtype: "token",
      action: "updated",
      entityId: token.id,
    });
    await this.notifyTokenChanged(token.id, "updated");

    return token;
  }

  async revokeSelfToken(principal: Principal): Promise<ApiTokenRecord> {
    // Self-revocation is intentionally not a governance operation: the credential ID comes only
    // from the authenticated principal, so no caller can target another token or gain admin power.
    if (principal.kind !== "token") {
      throw new InkadeError(
        "FORBIDDEN",
        "User sessions must use auth.sign-out; token self-revoke requires a bearer token",
        { requiresOwner: false, selfRevokeSupported: false },
      );
    }
    if (principal.scope.allowGovernanceMutation === true) {
      throw new InkadeError(
        "FORBIDDEN",
        "Owner-governed API tokens require an owner to revoke them from the admin surface",
        { requiresOwner: true, selfRevokeSupported: false },
      );
    }

    const token = await this.tokenRuleRepo.getApiTokenById(principal.workspaceId, principal.tokenId);
    if (!token || token.revokedAt !== null) {
      throw new InkadeError("TOKEN_REVOKED", "API token has been revoked");
    }
    if (token.expiresAt !== null && Date.parse(token.expiresAt) <= Date.now()) {
      throw new InkadeError("UNAUTHORIZED", "API token has expired");
    }

    const revoked = await this.tokenRuleRepo.revokeApiToken(principal.workspaceId, principal.tokenId);
    publishWorkspaceEntityChanged(this.sseHub, principal, {
      entity: "workspace",
      entitySubtype: "token",
      action: "revoked",
      entityId: revoked.id,
    });
    await this.notifyTokenChanged(revoked.id, "revoked");
    return revoked;
  }

  async revokeToken(principal: Principal, tokenId: ApiTokenId): Promise<ApiTokenRecord> {
    assertPrincipalGovernanceAllowed(principal, "token.revoke");
    const allSpaces = await getAllWorkspaceSpaces(
      this.spaceRepo,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);

    const token = await this.tokenRuleRepo.revokeApiToken(principal.workspaceId, tokenId);
    publishWorkspaceEntityChanged(this.sseHub, principal, {
      entity: "workspace",
      entitySubtype: "token",
      action: "revoked",
      entityId: token.id,
    });
    await this.notifyTokenChanged(token.id, "revoked");

    return token;
  }
}
