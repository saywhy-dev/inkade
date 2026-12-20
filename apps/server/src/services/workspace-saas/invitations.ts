import { randomBytes } from "node:crypto";
import {
  InkadeError,
  WORKSPACE_INVITATION_STATUSES,
  WORKSPACE_ROLES,
  type WorkspaceId,
  type WorkspaceInvitation,
  type WorkspaceInvitationId,
  type WorkspaceInvitationPreview,
  type WorkspaceMembershipSummary,
  type WorkspaceRole,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import { sha256Hex } from "../../auth/tokens.ts";
import type { Principal } from "../../types.ts";
import {
  DEFAULT_INVITATION_TTL_HOURS,
  maskInvitationEmail,
  requireTargetWorkspaceMember,
  requireUserPrincipal,
  resolveInvitationStatus,
} from "./helpers.ts";

export interface CreateInvitationInput {
  readonly email: string;
  readonly role: WorkspaceRole;
  readonly expiresInHours?: number | undefined;
  readonly expiresInDays?: number | undefined;
}

export interface CreateInvitationResult {
  readonly invitation: WorkspaceInvitation;
  readonly inviteToken: string;
}

export async function listWorkspaceInvitationsOp(
  kernel: Pick<InkadeDbKernel, "workspaceAuth">,
  principal: Principal,
  workspaceId: WorkspaceId,
): Promise<readonly WorkspaceInvitation[]> {
  await requireTargetWorkspaceMember(
    kernel,
    principal,
    workspaceId,
    "admin",
    "workspace.invitations.list",
  );
  return kernel.workspaceAuth.listWorkspaceInvitations(workspaceId);
}

export async function createWorkspaceInvitationOp(
  kernel: Pick<InkadeDbKernel, "workspaceAuth">,
  principal: Principal,
  workspaceId: WorkspaceId,
  input: CreateInvitationInput,
): Promise<CreateInvitationResult> {
  const actor = await requireTargetWorkspaceMember(
    kernel,
    principal,
    workspaceId,
    "admin",
    "workspace.invitations.create",
  );
  if (input.role === WORKSPACE_ROLES.byKey.Owner && actor.role !== WORKSPACE_ROLES.byKey.Owner) {
    throw new InkadeError("FORBIDDEN", "Only workspace owners can issue owner invitations");
  }

  const ttlHours =
    input.expiresInHours ??
    (input.expiresInDays !== undefined ? input.expiresInDays * 24 : DEFAULT_INVITATION_TTL_HOURS);
  const expiresAt = new Date(Date.now() + ttlHours * 3_600_000).toISOString();
  const inviteToken = `winv_${randomBytes(24).toString("base64url")}`;
  const tokenPrefix = inviteToken.slice(0, 12);
  const tokenHash = await sha256Hex(inviteToken);

  const invitation = await kernel.workspaceAuth.createWorkspaceInvitation({
    workspaceId,
    email: input.email.trim().toLowerCase(),
    role: input.role,
    tokenHash,
    tokenPrefix,
    invitedByUserId: actor.userId,
    expiresAt,
  });
  return { invitation, inviteToken };
}

export async function revokeWorkspaceInvitationOp(
  kernel: Pick<InkadeDbKernel, "workspaceAuth">,
  principal: Principal,
  workspaceId: WorkspaceId,
  invitationId: WorkspaceInvitationId,
): Promise<WorkspaceInvitation> {
  await requireTargetWorkspaceMember(
    kernel,
    principal,
    workspaceId,
    "admin",
    "workspace.invitations.revoke",
  );
  return kernel.workspaceAuth.revokeWorkspaceInvitation(workspaceId, invitationId);
}

export async function previewWorkspaceInvitationOp(
  kernel: Pick<InkadeDbKernel, "workspaceAuth">,
  rawToken: string,
): Promise<WorkspaceInvitationPreview> {
  const tokenHash = await sha256Hex(rawToken.trim());
  const invitation = await kernel.workspaceAuth.findWorkspaceInvitationByHash(tokenHash);
  if (!invitation) {
    throw new InkadeError("NOT_FOUND", "Workspace invitation not found");
  }
  const ws = await kernel.workspaceAuth.getWorkspaceById(invitation.workspaceId);
  if (!ws) {
    throw new InkadeError("NOT_FOUND", "Workspace not found");
  }
  return {
    workspaceId: ws.id,
    workspaceName: ws.name,
    workspaceSlug: ws.slug,
    role: invitation.role,
    email: maskInvitationEmail(invitation.email),
    expiresAt: invitation.expiresAt,
    status: resolveInvitationStatus(invitation),
  };
}

export async function acceptWorkspaceInvitationOp(
  kernel: Pick<InkadeDbKernel, "workspaceAuth">,
  principal: Principal,
  rawToken: string,
  currentUserEmail: string | null | undefined,
): Promise<WorkspaceMembershipSummary> {
  const user = requireUserPrincipal(principal, "workspace.invitations.accept");
  const tokenHash = await sha256Hex(rawToken.trim());
  const invitation = await kernel.workspaceAuth.findWorkspaceInvitationByHash(tokenHash);
  if (!invitation) {
    throw new InkadeError("NOT_FOUND", "Workspace invitation not found");
  }

  const status = resolveInvitationStatus(invitation);
  if (status === WORKSPACE_INVITATION_STATUSES.byKey.Revoked) {
    throw new InkadeError("CONFLICT", "Workspace invitation has been revoked");
  }
  if (status === WORKSPACE_INVITATION_STATUSES.byKey.Accepted) {
    throw new InkadeError("CONFLICT", "Workspace invitation has already been accepted");
  }
  if (status === WORKSPACE_INVITATION_STATUSES.byKey.Expired) {
    throw new InkadeError("CONFLICT", "Workspace invitation has expired");
  }

  const expectedEmail = invitation.email.trim().toLowerCase();
  if (expectedEmail.length > 0) {
    const actualEmail = currentUserEmail?.trim().toLowerCase() ?? "";
    if (!actualEmail || actualEmail !== expectedEmail) {
      throw new InkadeError(
        "FORBIDDEN",
        "This workspace invitation was issued for a different email address",
      );
    }
  }

  const accepted = await kernel.workspaceAuth.acceptWorkspaceInvitation(invitation.id, user.userId);
  if (!accepted) {
    throw new InkadeError("CONFLICT", "Workspace invitation is no longer valid");
  }

  const memberships = await kernel.workspaceAuth.listWorkspacesForUser(user.userId);
  const joined = memberships.find((m) => m.workspaceId === invitation.workspaceId);
  if (!joined) {
    throw new InkadeError("NOT_FOUND", "Joined workspace membership not found");
  }
  return joined;
}
