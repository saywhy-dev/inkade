import type {
  UserId,
  WorkspaceId,
  WorkspaceInvitationId,
  WorkspaceRole,
} from "@inkade/core";
import {
  DELETE_ACCOUNT_SESSION_ENDPOINT,
  DELETE_WORKSPACE_ENDPOINT,
  DELETE_WORKSPACE_INVITATION_ENDPOINT,
  DELETE_WORKSPACE_MEMBER_ENDPOINT,
  GET_ACCOUNT_SESSIONS_ENDPOINT,
  GET_WORKSPACES_ENDPOINT,
  GET_WORKSPACE_INVITATIONS_ENDPOINT,
  GET_WORKSPACE_INVITATION_ENDPOINT,
  GET_WORKSPACE_MEMBERS_ENDPOINT,
  PATCH_WORKSPACE_ENDPOINT,
  PATCH_WORKSPACE_MEMBER_ENDPOINT,
  POST_ACCOUNT_CHANGE_PASSWORD_ENDPOINT,
  POST_WORKSPACES_ENDPOINT,
  POST_WORKSPACE_INVITATIONS_ENDPOINT,
  POST_WORKSPACE_INVITATION_ACCEPT_ENDPOINT,
  type AcceptWorkspaceInvitationResponse,
  type ChangePasswordRequestInput as CoreChangePasswordRequestInput,
  type ChangePasswordResponse,
  type CreateWorkspaceInvitationRequestInput as CoreCreateWorkspaceInvitationRequestInput,
  type CreateWorkspaceInvitationResponse,
  type CreateWorkspaceRequest,
  type CreateWorkspaceResponse,
  type DeleteWorkspaceResponse,
  type ListAccountSessionsResponse,
  type ListWorkspaceInvitationsResponse,
  type ListWorkspaceMembersResponse,
  type ListWorkspacesResponse,
  type PreviewWorkspaceInvitationResponse,
  type RemoveWorkspaceMemberResponse,
  type RevokeAccountSessionResponse,
  type RevokeWorkspaceInvitationResponse,
  type UpdateWorkspaceInput as CoreUpdateWorkspaceInput,
  type UpdateWorkspaceMemberRoleResponse,
  type UpdateWorkspaceResponse,
} from "@inkade/core/contracts";
import type { InkadeHttpTransport } from "../http-transport.ts";

export type CreateWorkspaceInput = CreateWorkspaceRequest;
export type UpdateWorkspaceInput = CoreUpdateWorkspaceInput;
export type CreateWorkspaceInvitationRequestInput = CoreCreateWorkspaceInvitationRequestInput;
export type ChangePasswordRequestInput = CoreChangePasswordRequestInput;

export type {
  AcceptWorkspaceInvitationResponse,
  ChangePasswordResponse,
  CreateWorkspaceInvitationResponse,
  CreateWorkspaceResponse,
  DeleteWorkspaceResponse,
  ListAccountSessionsResponse,
  ListWorkspaceInvitationsResponse,
  ListWorkspaceMembersResponse,
  ListWorkspacesResponse,
  PreviewWorkspaceInvitationResponse,
  RemoveWorkspaceMemberResponse,
  RevokeAccountSessionResponse,
  RevokeWorkspaceInvitationResponse,
  UpdateWorkspaceMemberRoleResponse,
  UpdateWorkspaceResponse,
};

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
    list: () => transport.requestContract(GET_WORKSPACES_ENDPOINT, {}),

    create: (input) =>
      transport.requestContract(POST_WORKSPACES_ENDPOINT, { body: input }),

    update: (workspaceId, input) =>
      transport.requestContract(PATCH_WORKSPACE_ENDPOINT, {
        params: { id: workspaceId },
        body: input,
      }),

    delete: (workspaceId) =>
      transport.requestContract(DELETE_WORKSPACE_ENDPOINT, {
        params: { id: workspaceId },
      }),

    listMembers: (workspaceId) =>
      transport.requestContract(GET_WORKSPACE_MEMBERS_ENDPOINT, {
        params: { id: workspaceId },
      }),

    updateMemberRole: (workspaceId, userId, role) =>
      transport.requestContract(PATCH_WORKSPACE_MEMBER_ENDPOINT, {
        params: { id: workspaceId, userId },
        body: { role },
      }),

    removeMember: (workspaceId, userId) =>
      transport.requestContract(DELETE_WORKSPACE_MEMBER_ENDPOINT, {
        params: { id: workspaceId, userId },
      }),

    listInvitations: (workspaceId) =>
      transport.requestContract(GET_WORKSPACE_INVITATIONS_ENDPOINT, {
        params: { id: workspaceId },
      }),

    createInvitation: (workspaceId, input) =>
      transport.requestContract(POST_WORKSPACE_INVITATIONS_ENDPOINT, {
        params: { id: workspaceId },
        body: input,
      }),

    revokeInvitation: (workspaceId, invitationId) =>
      transport.requestContract(DELETE_WORKSPACE_INVITATION_ENDPOINT, {
        params: { id: workspaceId, invitationId },
      }),
  };
}

export function createInvitationsResource(transport: InkadeHttpTransport): InvitationsResource {
  return {
    preview: (token) =>
      transport.requestContract(GET_WORKSPACE_INVITATION_ENDPOINT, {
        params: { token },
      }),

    accept: (token) =>
      transport.requestContract(POST_WORKSPACE_INVITATION_ACCEPT_ENDPOINT, {
        params: { token },
        body: {},
      }),
  };
}

export function createAccountResource(transport: InkadeHttpTransport): AccountResource {
  return {
    listSessions: () => transport.requestContract(GET_ACCOUNT_SESSIONS_ENDPOINT, {}),

    revokeSession: (sessionId) =>
      transport.requestContract(DELETE_ACCOUNT_SESSION_ENDPOINT, {
        params: { sessionId },
      }),

    changePassword: (input) =>
      transport.requestContract(POST_ACCOUNT_CHANGE_PASSWORD_ENDPOINT, { body: input }),
  };
}
