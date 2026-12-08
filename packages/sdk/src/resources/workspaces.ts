import type {
  UserId,
  UserSessionSummary,
  Workspace,
  WorkspaceId,
  WorkspaceInvitation,
  WorkspaceInvitationId,
  WorkspaceInvitationPreview,
  WorkspaceMember,
  WorkspaceMembershipSummary,
  WorkspaceRole,
} from "@inkade/core";
import type { InkadeHttpTransport } from "../http-transport.ts";

export interface CreateWorkspaceInput {
  readonly name: string;
  readonly slug?: string | undefined;
}

export interface UpdateWorkspaceInput {
  readonly name: string;
}

export interface CreateWorkspaceInvitationRequestInput {
  readonly email?: string | undefined;
  readonly role: WorkspaceRole;
  readonly expiresInHours?: number | undefined;
  readonly expiresInDays?: number | undefined;
}

export interface ChangePasswordRequestInput {
  readonly currentPassword: string;
  readonly newPassword: string;
  readonly revokeOtherSessions?: boolean | undefined;
}

export interface ListWorkspacesResponse {
  readonly workspaces: readonly WorkspaceMembershipSummary[];
}

export interface CreateWorkspaceResponse {
  readonly workspace: WorkspaceMembershipSummary;
}

export interface UpdateWorkspaceResponse {
  readonly workspace: Workspace;
}

export interface DeleteWorkspaceResponse {
  readonly deleted: true;
  readonly workspaceId: WorkspaceId;
}

export interface ListWorkspaceMembersResponse {
  readonly members: readonly WorkspaceMember[];
}

export interface UpdateWorkspaceMemberRoleResponse {
  readonly member: WorkspaceMember;
}

export interface RemoveWorkspaceMemberResponse {
  readonly removed: true;
  readonly userId: UserId;
}

export interface ListWorkspaceInvitationsResponse {
  readonly invitations: readonly WorkspaceInvitation[];
}

export interface CreateWorkspaceInvitationResponse {
  readonly invitation: WorkspaceInvitation;
  readonly inviteToken: string;
}

export interface RevokeWorkspaceInvitationResponse {
  readonly revoked: true;
  readonly invitationId: WorkspaceInvitationId;
}

export interface PreviewWorkspaceInvitationResponse {
  readonly invitation: WorkspaceInvitationPreview;
}

export interface AcceptWorkspaceInvitationResponse {
  readonly workspace: WorkspaceMembershipSummary;
}

export interface ListAccountSessionsResponse {
  readonly sessions: readonly UserSessionSummary[];
}

export interface RevokeAccountSessionResponse {
  readonly revoked: true;
  readonly sessionId: string;
}

export interface ChangePasswordResponse {
  readonly changed: true;
}

export interface WorkspacesResource {
  list(): Promise<ListWorkspacesResponse>;
  create(input: CreateWorkspaceInput): Promise<CreateWorkspaceResponse>;
  update(workspaceId: WorkspaceId, input: UpdateWorkspaceInput): Promise<UpdateWorkspaceResponse>;
  delete(workspaceId: WorkspaceId): Promise<DeleteWorkspaceResponse>;
  listMembers(workspaceId: WorkspaceId): Promise<ListWorkspaceMembersResponse>;
  updateMemberRole(
    workspaceId: WorkspaceId,
    userId: UserId,
    role: WorkspaceRole,
  ): Promise<UpdateWorkspaceMemberRoleResponse>;
  removeMember(workspaceId: WorkspaceId, userId: UserId): Promise<RemoveWorkspaceMemberResponse>;
  listInvitations(workspaceId: WorkspaceId): Promise<ListWorkspaceInvitationsResponse>;
  createInvitation(
    workspaceId: WorkspaceId,
    input: CreateWorkspaceInvitationRequestInput,
  ): Promise<CreateWorkspaceInvitationResponse>;
  revokeInvitation(
    workspaceId: WorkspaceId,
    invitationId: WorkspaceInvitationId,
  ): Promise<RevokeWorkspaceInvitationResponse>;
}

export interface InvitationsResource {
  preview(token: string): Promise<PreviewWorkspaceInvitationResponse>;
  accept(token: string): Promise<AcceptWorkspaceInvitationResponse>;
}

export interface AccountResource {
  listSessions(): Promise<ListAccountSessionsResponse>;
  revokeSession(sessionId: string): Promise<RevokeAccountSessionResponse>;
  changePassword(input: ChangePasswordRequestInput): Promise<ChangePasswordResponse>;
}

export function createWorkspacesResource(transport: InkadeHttpTransport): WorkspacesResource {
  return {
    list: () => transport.requestJson<ListWorkspacesResponse>("/api/v1/workspaces"),

    create: (input) =>
      transport.requestJson<CreateWorkspaceResponse>("/api/v1/workspaces", {
        method: "POST",
        body: JSON.stringify(input),
      }),

    update: (workspaceId, input) =>
      transport.requestJson<UpdateWorkspaceResponse>(
        `/api/v1/workspaces/${encodeURIComponent(workspaceId)}`,
        {
          method: "PATCH",
          body: JSON.stringify(input),
        },
      ),

    delete: (workspaceId) =>
      transport.requestJson<DeleteWorkspaceResponse>(
        `/api/v1/workspaces/${encodeURIComponent(workspaceId)}`,
        { method: "DELETE" },
      ),

    listMembers: (workspaceId) =>
      transport.requestJson<ListWorkspaceMembersResponse>(
        `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/members`,
      ),

    updateMemberRole: (workspaceId, userId, role) =>
      transport.requestJson<UpdateWorkspaceMemberRoleResponse>(
        `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(userId)}`,
        {
          method: "PATCH",
          body: JSON.stringify({ role }),
        },
      ),

    removeMember: (workspaceId, userId) =>
      transport.requestJson<RemoveWorkspaceMemberResponse>(
        `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(userId)}`,
        { method: "DELETE" },
      ),

    listInvitations: (workspaceId) =>
      transport.requestJson<ListWorkspaceInvitationsResponse>(
        `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/invitations`,
      ),

    createInvitation: (workspaceId, input) =>
      transport.requestJson<CreateWorkspaceInvitationResponse>(
        `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/invitations`,
        {
          method: "POST",
          body: JSON.stringify(input),
        },
      ),

    revokeInvitation: (workspaceId, invitationId) =>
      transport.requestJson<RevokeWorkspaceInvitationResponse>(
        `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/invitations/${encodeURIComponent(invitationId)}`,
        { method: "DELETE" },
      ),
  };
}

export function createInvitationsResource(transport: InkadeHttpTransport): InvitationsResource {
  return {
    preview: (token) =>
      transport.requestJson<PreviewWorkspaceInvitationResponse>(
        `/api/v1/invitations/${encodeURIComponent(token)}`,
      ),

    accept: (token) =>
      transport.requestJson<AcceptWorkspaceInvitationResponse>(
        `/api/v1/invitations/${encodeURIComponent(token)}/accept`,
        {
          method: "POST",
          body: JSON.stringify({}),
        },
      ),
  };
}

export function createAccountResource(transport: InkadeHttpTransport): AccountResource {
  return {
    listSessions: () => transport.requestJson<ListAccountSessionsResponse>("/api/v1/account/sessions"),

    revokeSession: (sessionId) =>
      transport.requestJson<RevokeAccountSessionResponse>(
        `/api/v1/account/sessions/${encodeURIComponent(sessionId)}`,
        { method: "DELETE" },
      ),

    changePassword: (input) =>
      transport.requestJson<ChangePasswordResponse>("/api/v1/account/change-password", {
        method: "POST",
        body: JSON.stringify(input),
      }),
  };
}
