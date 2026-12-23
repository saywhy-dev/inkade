import {
  AUDIT_PRINCIPAL_KINDS,
  evaluateScopeAccess,
  summarizeEffectiveScope,
  type ApiTokenId,
  type ApiTokenRecord,
  type AuditPrincipalKind,
  type CreateApiTokenInput,
  type ScopeEffectiveSummary,
  type Space,
  type TokenScope,
  type UpdateApiTokenInput,
  type UserId,
  type WorkspaceId,
  type WorkspaceMembershipSummary,
  type WorkspaceRole,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { DEFAULT_LOCAL_OWNER_ID, InkadeError } from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import { CALENDAR_FEED_TOKEN_PREFIX, generateRawApiToken, sha256Hex } from "../auth/tokens.ts";
import { publishWorkspaceEntityChanged, type EntityChange } from "../realtime/entity-events.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import {
  assertAdminPrincipal,
  assertPrincipalGovernanceAllowed,
  getAllWorkspaceSpaces,
} from "./scope-guard.ts";

export interface WhoAmIScopeResult {
  readonly workspaceId: WorkspaceId;
  readonly principalKind: AuditPrincipalKind;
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
    private readonly kernel: Pick<
      InkadeDbKernel,
      "workspaceAuth" | "getCachedWorkspaceSpaces"
    >,
    private readonly sseHub: SseHub,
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

  /**
   * Publishes one token entity-change frame. Inside a `CommandPipeline` the frame is queued on
   * `ctx.postCommit`, so a rolled-back token write revokes no live subscriptions and tells no
   * subscriber anything; direct calls outside the pipeline keep the synchronous publish.
   */
  private publishTokenChange(
    principal: Principal,
    change: EntityChange,
    ctx?: ExecutionContext,
  ): void {
    if (ctx?.suppressSse === true) return;
    const publish = (): void => {
      publishWorkspaceEntityChanged(this.sseHub, principal, change);
    };
    const postCommit = ctx?.postCommit;
    if (postCommit !== undefined) {
      postCommit.enqueueSse(publish);
      return;
    }
    publish();
  }

  /**
   * Notifies revocation listeners (live subscription teardown). Deferred onto `ctx.postCommit` when
   * present so a rolled-back `updateToken`/`revokeToken` never kills a still-valid credential.
   */
  private async notifyTokenChangedAfterCommit(
    tokenId: ApiTokenId,
    action: "updated" | "revoked",
    ctx?: ExecutionContext,
  ): Promise<void> {
    const postCommit = ctx?.postCommit;
    if (postCommit !== undefined) {
      postCommit.enqueueCleanup("token.notify_changed", () =>
        this.notifyTokenChanged(tokenId, action),
      );
      return;
    }
    await this.notifyTokenChanged(tokenId, action);
  }

  async whoamiScope(principal: Principal): Promise<WhoAmIScopeResult> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.kernel,
      principal.workspaceId,
    );
    const activeSpaces = allSpaces.filter((s) => s.archivedAt === null);
    const visibleSpaces = activeSpaces.filter(
      (space) =>
        evaluateScopeAccess(
          principal.scope,
          "read",
          { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: space.id },
          allSpaces,
        ).allowed,
    );

    let workspaces: readonly WorkspaceMembershipSummary[] | undefined;
    if (principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User) {
      const listed = await this.kernel.workspaceAuth.listWorkspacesForUser(principal.userId);
      if (listed.length > 0 || principal.userId !== DEFAULT_LOCAL_OWNER_ID) {
        workspaces = listed;
      } else {
        const ws = await this.kernel.workspaceAuth.getWorkspaceById(principal.workspaceId);
        if (ws) {
          const members = await this.kernel.workspaceAuth.listWorkspaceMembers(ws.id);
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
      tokenId: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token ? principal.tokenId : null,
      tokenName: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token ? principal.tokenName : "Owner Session",
      userId: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User ? principal.userId : null,
      scope: principal.scope,
      visibleSpaces,
      effectiveSummary: summarizeEffectiveScope(principal.scope, allSpaces),
      ...(principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User
        ? {
            workspaceRole: principal.workspaceRole,
            ...(workspaces !== undefined ? { workspaces } : {}),
          }
        : {}),
    };
  }

  async listTokens(principal: Principal): Promise<readonly ApiTokenRecord[]> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.kernel,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);
    return this.kernel.workspaceAuth.listApiTokens(principal.workspaceId);
  }

  async createToken(
    principal: Principal,
    input: CreateApiTokenInput,
    ctx?: ExecutionContext,
  ): Promise<CreateApiTokenResult> {
    assertPrincipalGovernanceAllowed(principal, "token.create");
    const allSpaces = await getAllWorkspaceSpaces(
      this.kernel,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);

    const { rawToken, tokenPrefix } = generateRawApiToken();
    const tokenHash = await sha256Hex(rawToken);
    const token = await this.kernel.workspaceAuth.createApiToken(principal.workspaceId, {
      ...input,
      tokenHash,
      tokenPrefix,
    });

    this.publishTokenChange(
      principal,
      {
        entity: "workspace",
        entitySubtype: "token",
        action: "created",
        entityId: token.id,
      },
      ctx,
    );

    return { token, rawToken };
  }

  async updateToken(
    principal: Principal,
    tokenId: ApiTokenId,
    input: UpdateApiTokenInput,
    ctx?: ExecutionContext,
  ): Promise<ApiTokenRecord> {
    assertPrincipalGovernanceAllowed(principal, "token.update");
    const allSpaces = await getAllWorkspaceSpaces(
      this.kernel,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);

    const current = await this.kernel.workspaceAuth.getApiTokenById(principal.workspaceId, tokenId);
    if (current?.tokenPrefix.startsWith(CALENDAR_FEED_TOKEN_PREFIX)) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        "Calendar ICS feed credentials cannot be renamed or modified; revoke and issue a new feed token instead",
      );
    }

    const token = await this.kernel.workspaceAuth.updateApiToken(principal.workspaceId, tokenId, input);
    this.publishTokenChange(
      principal,
      {
        entity: "workspace",
        entitySubtype: "token",
        action: "updated",
        entityId: token.id,
      },
      ctx,
    );
    await this.notifyTokenChangedAfterCommit(token.id, "updated", ctx);

    return token;
  }

  async revokeSelfToken(principal: Principal, ctx?: ExecutionContext): Promise<ApiTokenRecord> {
    // Self-revocation is intentionally not a governance operation: the credential ID comes only
    // from the authenticated principal, so no caller can target another token or gain admin power.
    if (principal.kind !== AUDIT_PRINCIPAL_KINDS.byKey.Token) {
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

    const token = await this.kernel.workspaceAuth.getApiTokenById(principal.workspaceId, principal.tokenId);
    if (!token || token.revokedAt !== null) {
      throw new InkadeError("TOKEN_REVOKED", "API token has been revoked");
    }
    if (token.expiresAt !== null && Date.parse(token.expiresAt) <= Date.now()) {
      throw new InkadeError("UNAUTHORIZED", "API token has expired");
    }

    const revoked = await this.kernel.workspaceAuth.revokeApiToken(principal.workspaceId, principal.tokenId);
    this.publishTokenChange(
      principal,
      {
        entity: "workspace",
        entitySubtype: "token",
        action: "revoked",
        entityId: revoked.id,
      },
      ctx,
    );
    await this.notifyTokenChangedAfterCommit(revoked.id, "revoked", ctx);
    return revoked;
  }

  async revokeToken(
    principal: Principal,
    tokenId: ApiTokenId,
    ctx?: ExecutionContext,
  ): Promise<ApiTokenRecord> {
    assertPrincipalGovernanceAllowed(principal, "token.revoke");
    const allSpaces = await getAllWorkspaceSpaces(
      this.kernel,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);

    const token = await this.kernel.workspaceAuth.revokeApiToken(principal.workspaceId, tokenId);
    this.publishTokenChange(
      principal,
      {
        entity: "workspace",
        entitySubtype: "token",
        action: "revoked",
        entityId: token.id,
      },
      ctx,
    );
    await this.notifyTokenChangedAfterCommit(token.id, "revoked", ctx);

    return token;
  }
}
