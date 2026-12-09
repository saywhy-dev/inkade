import {
  assertWorkspaceRole,
  InkadeError,
  type CreateWorkspaceRequestInput,
  type UpdateWorkspaceRequestInput,
  type UserId,
  type UserSessionSummary,
  type Workspace,
  type WorkspaceId,
  type WorkspaceInvitation,
  type WorkspaceInvitationId,
  type WorkspaceInvitationPreview,
  type WorkspaceMember,
  type WorkspaceMembershipSummary,
  type WorkspaceRole,
} from "@inkade/core";
import { DEFAULT_LOCAL_OWNER_ID } from "@inkade/core";
import type {
  SpaceRepo,
  TransactionRunner,
  WorkspaceRepo,
} from "@inkade/db";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import {
  generateUniqueWorkspaceSlug,
  requireTargetWorkspaceMember,
  requireUserPrincipal,
  resolveTokenDisplayRole,
  resolveValidatedWorkspaceSlug,
  seedStandardWorkspaceSpaces,
} from "./workspace-saas/helpers.ts";
import {
  acceptWorkspaceInvitationOp,
  createWorkspaceInvitationOp,
  listWorkspaceInvitationsOp,
  previewWorkspaceInvitationOp,
  revokeWorkspaceInvitationOp,
  type CreateInvitationInput,
  type CreateInvitationResult,
} from "./workspace-saas/invitations.ts";

export interface WorkspaceProvisionUserInfo {
  readonly userId: UserId;
  readonly name?: string | null | undefined;
  readonly email?: string | null | undefined;
}

export interface WorkspaceSaasServiceDeps {
  readonly tx: TransactionRunner;
  readonly workspaceRepo: WorkspaceRepo;
  readonly spaceRepo: SpaceRepo;
  readonly sseHub: SseHub;
}

export type { CreateInvitationInput, CreateInvitationResult };

export class WorkspaceSaasService {
  private readonly provisioningByUserId = new Map<string, Promise<WorkspaceMembershipSummary>>();

  constructor(private readonly deps: WorkspaceSaasServiceDeps) {}

  private async createOwnedWorkspaceWithSpaces(
    ownerUserId: UserId,
    name: string,
    slug: string,
  ): Promise<WorkspaceMembershipSummary> {
    const ws = await this.deps.tx.runInTx(async () => {
      const created = await this.deps.workspaceRepo.createWorkspace({
        name,
        slug,
        ownerUserId,
      });
      await seedStandardWorkspaceSpaces(this.deps.spaceRepo, created.id);
      return created;
    });
    return {
      workspaceId: ws.id,
      slug: ws.slug,
      name: ws.name,
      role: "owner",
      ownerUserId: ws.ownerUserId,
      memberCount: 1,
      createdAt: ws.createdAt,
    };
  }

  /**
   * Provisions an isolated personal workspace for a newly registered public user,
   * deduplicated per userId to stay idempotent under concurrent first-load requests.
   */
  provisionPersonalWorkspaceForUser(
    user: WorkspaceProvisionUserInfo,
  ): Promise<WorkspaceMembershipSummary> {
    const inflight = this.provisioningByUserId.get(user.userId);
    if (inflight) return inflight;

    const task = (async (): Promise<WorkspaceMembershipSummary> => {
      const existing = await this.deps.workspaceRepo.listWorkspacesForUser(user.userId);
      const existingWorkspace = existing[0];
      if (existingWorkspace) {
        return existingWorkspace;
      }
      const label = user.name?.trim();
      const workspaceName = (label ? `${label}'s Workspace` : "Personal Workspace").slice(0, 120);
      const slug = generateUniqueWorkspaceSlug(label || user.email?.split("@")[0] || "personal");
      return this.createOwnedWorkspaceWithSpaces(user.userId, workspaceName, slug);
    })().finally(() => {
      this.provisioningByUserId.delete(user.userId);
    });

    this.provisioningByUserId.set(user.userId, task);
    return task;
  }

  async listWorkspaces(principal: Principal): Promise<readonly WorkspaceMembershipSummary[]> {
    if (principal.kind === "user") {
      const list = await this.deps.workspaceRepo.listWorkspacesForUser(principal.userId);
      if (list.length > 0 || principal.userId !== DEFAULT_LOCAL_OWNER_ID) {
        return list;
      }
      const ws = await this.deps.workspaceRepo.getWorkspaceById(principal.workspaceId);
      if (!ws) return [];
      const members = await this.deps.workspaceRepo.listWorkspaceMembers(ws.id);
      return [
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
    }

    const ws = await this.deps.workspaceRepo.getWorkspaceById(principal.workspaceId);
    if (!ws) return [];
    const members = await this.deps.workspaceRepo.listWorkspaceMembers(ws.id);
    return [
      {
        workspaceId: ws.id,
        slug: ws.slug,
        name: ws.name,
        role: resolveTokenDisplayRole(principal.scope.permission),
        ownerUserId: ws.ownerUserId,
        memberCount: members.length,
        createdAt: ws.createdAt,
      },
    ];
  }

  async createWorkspace(
    principal: Principal,
    input: CreateWorkspaceRequestInput,
  ): Promise<WorkspaceMembershipSummary> {
    const user = requireUserPrincipal(principal, "workspace.create");
    const name = input.name.trim();
    const slug = resolveValidatedWorkspaceSlug(input.slug, name);
    return this.createOwnedWorkspaceWithSpaces(user.userId, name, slug);
  }

  async updateWorkspace(
    principal: Principal,
    workspaceId: WorkspaceId,
    input: UpdateWorkspaceRequestInput,
  ): Promise<Workspace> {
    await requireTargetWorkspaceMember(
      this.deps.workspaceRepo,
      principal,
      workspaceId,
      "admin",
      "workspace.update",
    );
    return this.deps.workspaceRepo.updateWorkspace(workspaceId, { name: input.name.trim() });
  }

  async deleteWorkspace(principal: Principal, workspaceId: WorkspaceId): Promise<void> {
    const user = requireUserPrincipal(principal, "workspace.delete");
    await requireTargetWorkspaceMember(
      this.deps.workspaceRepo,
      principal,
      workspaceId,
      "owner",
      "workspace.delete",
    );

    await this.deps.tx.runInTx(async () => {
      const memberships = await this.deps.workspaceRepo.listWorkspacesForUser(user.userId);
      if (memberships.length <= 1) {
        throw new InkadeError("VALIDATION_ERROR", "Cannot delete your last remaining workspace");
      }
      await this.deps.workspaceRepo.deleteWorkspace(workspaceId);
    });

    this.deps.sseHub.revokeWorkspaceSubscribers(workspaceId);
  }

  async listMembers(
    principal: Principal,
    workspaceId: WorkspaceId,
  ): Promise<readonly WorkspaceMember[]> {
    await requireTargetWorkspaceMember(
      this.deps.workspaceRepo,
      principal,
      workspaceId,
      "viewer",
      "workspace.members.list",
    );
    return this.deps.workspaceRepo.listWorkspaceMembers(workspaceId);
  }

  async updateMemberRole(
    principal: Principal,
    workspaceId: WorkspaceId,
    targetUserId: UserId,
    nextRole: WorkspaceRole,
  ): Promise<WorkspaceMember> {
    const actor = await requireTargetWorkspaceMember(
      this.deps.workspaceRepo,
      principal,
      workspaceId,
      "admin",
      "workspace.members.update_role",
    );

    return this.deps.tx.runInTx(async () => {
      const target = await this.deps.workspaceRepo.getWorkspaceMembership(
        workspaceId,
        targetUserId,
      );
      if (!target) {
        throw new InkadeError("NOT_FOUND", `Workspace member "${targetUserId}" not found`);
      }
      if (actor.role !== "owner" && (target.role === "owner" || nextRole === "owner")) {
        throw new InkadeError(
          "FORBIDDEN",
          "Only workspace owners can assign or modify the owner role",
        );
      }
      if (target.role === "owner" && nextRole !== "owner") {
        const ownerCount = await this.deps.workspaceRepo.countWorkspaceOwners(workspaceId);
        if (ownerCount <= 1) {
          throw new InkadeError("VALIDATION_ERROR", "Cannot demote the last workspace owner");
        }
      }
      return this.deps.workspaceRepo.updateWorkspaceMemberRole(workspaceId, targetUserId, nextRole);
    });
  }

  async removeMember(
    principal: Principal,
    workspaceId: WorkspaceId,
    targetUserId: UserId,
  ): Promise<void> {
    const user = requireUserPrincipal(principal, "workspace.members.remove");
    const actor = await this.deps.workspaceRepo.getWorkspaceMembership(workspaceId, user.userId);
    if (!actor) {
      throw new InkadeError("FORBIDDEN", "Access to requested workspace is forbidden");
    }
    const isSelfLeave = user.userId === targetUserId;
    if (!isSelfLeave) {
      assertWorkspaceRole(actor.role, "admin", "workspace.members.remove");
    }

    await this.deps.tx.runInTx(async () => {
      const target = await this.deps.workspaceRepo.getWorkspaceMembership(
        workspaceId,
        targetUserId,
      );
      if (!target) {
        throw new InkadeError("NOT_FOUND", `Workspace member "${targetUserId}" not found`);
      }
      if (!isSelfLeave && target.role === "owner" && actor.role !== "owner") {
        throw new InkadeError("FORBIDDEN", "Only workspace owners can remove another owner");
      }
      if (target.role === "owner") {
        const ownerCount = await this.deps.workspaceRepo.countWorkspaceOwners(workspaceId);
        if (ownerCount <= 1) {
          throw new InkadeError("VALIDATION_ERROR", "Cannot remove the last workspace owner");
        }
      }
      await this.deps.workspaceRepo.removeWorkspaceMember(workspaceId, targetUserId);
    });

    this.deps.sseHub.revokeUserSubscribers(workspaceId, targetUserId);
  }

  listInvitations(
    principal: Principal,
    workspaceId: WorkspaceId,
  ): Promise<readonly WorkspaceInvitation[]> {
    return listWorkspaceInvitationsOp(this.deps.workspaceRepo, principal, workspaceId);
  }

  createInvitation(
    principal: Principal,
    workspaceId: WorkspaceId,
    input: CreateInvitationInput,
  ): Promise<CreateInvitationResult> {
    return createWorkspaceInvitationOp(this.deps.workspaceRepo, principal, workspaceId, input);
  }

  revokeInvitation(
    principal: Principal,
    workspaceId: WorkspaceId,
    invitationId: WorkspaceInvitationId,
  ): Promise<WorkspaceInvitation> {
    return revokeWorkspaceInvitationOp(
      this.deps.workspaceRepo,
      principal,
      workspaceId,
      invitationId,
    );
  }

  previewInvitation(rawToken: string): Promise<WorkspaceInvitationPreview> {
    return previewWorkspaceInvitationOp(this.deps.workspaceRepo, rawToken);
  }

  acceptInvitation(
    principal: Principal,
    rawToken: string,
    currentUserEmail: string | null | undefined,
  ): Promise<WorkspaceMembershipSummary> {
    return acceptWorkspaceInvitationOp(
      this.deps.workspaceRepo,
      principal,
      rawToken,
      currentUserEmail,
    );
  }

  async listAccountSessions(
    principal: Principal,
    currentSessionId?: string | null,
  ): Promise<readonly UserSessionSummary[]> {
    const user = requireUserPrincipal(principal, "account.sessions.list");
    return this.deps.workspaceRepo.listUserSessions(user.userId, currentSessionId);
  }

  async revokeAccountSession(principal: Principal, sessionId: string): Promise<void> {
    const user = requireUserPrincipal(principal, "account.sessions.revoke");
    const revoked = await this.deps.workspaceRepo.revokeUserSession(user.userId, sessionId);
    if (!revoked) {
      throw new InkadeError("NOT_FOUND", `Session "${sessionId}" not found`);
    }
  }
}
