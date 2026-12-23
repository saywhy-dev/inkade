import type { UseMutationResult } from "@tanstack/react-query";
import type { UserId, WorkspaceId, WorkspaceInvitationId, WorkspaceRole } from "@inkade/core";
import type {
  AcceptWorkspaceInvitationResponse,
  ChangePasswordRequestInput,
  ChangePasswordResponse,
  CreateWorkspaceInvitationRequestInput,
  CreateWorkspaceInvitationResponse,
  CreateWorkspaceRequest,
  CreateWorkspaceResponse,
  DeleteWorkspaceResponse,
  RemoveWorkspaceMemberResponse,
  RevokeAccountSessionResponse,
  RevokeWorkspaceInvitationResponse,
  UpdateWorkspaceInput,
  UpdateWorkspaceMemberRoleResponse,
  UpdateWorkspaceResponse,
} from "@inkade/core/contracts";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { useInkadeMutation, type InkadeMutationOptions } from "./mutation-helpers.ts";

export interface UpdateWorkspaceVariables {
  readonly workspaceId: WorkspaceId;
  readonly input: UpdateWorkspaceInput;
}

export interface UpdateWorkspaceMemberRoleVariables {
  readonly workspaceId: WorkspaceId;
  readonly userId: UserId;
  readonly role: WorkspaceRole;
}

export interface RemoveWorkspaceMemberVariables {
  readonly workspaceId: WorkspaceId;
  readonly userId: UserId;
}

export interface CreateWorkspaceInvitationVariables {
  readonly workspaceId: WorkspaceId;
  readonly input: CreateWorkspaceInvitationRequestInput;
}

export interface RevokeWorkspaceInvitationVariables {
  readonly workspaceId: WorkspaceId;
  readonly invitationId: WorkspaceInvitationId;
}

export function useCreateWorkspaceMutation(
  options?: InkadeMutationOptions<CreateWorkspaceResponse, CreateWorkspaceRequest>,
): UseMutationResult<CreateWorkspaceResponse, Error, CreateWorkspaceRequest> {
  return useInkadeMutation(
    {
      mutationFn: (client, input) => client.workspaces.create(input),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.workspacesChanged(queryClient),
    },
    options,
  );
}

export function useUpdateWorkspaceMutation(
  options?: InkadeMutationOptions<UpdateWorkspaceResponse, UpdateWorkspaceVariables>,
): UseMutationResult<UpdateWorkspaceResponse, Error, UpdateWorkspaceVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { workspaceId, input }) => client.workspaces.update(workspaceId, input),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.workspacesChanged(queryClient),
    },
    options,
  );
}

export function useDeleteWorkspaceMutation(
  options?: InkadeMutationOptions<DeleteWorkspaceResponse, WorkspaceId>,
): UseMutationResult<DeleteWorkspaceResponse, Error, WorkspaceId> {
  return useInkadeMutation(
    {
      mutationFn: (client, workspaceId) => client.workspaces.delete(workspaceId),
      // Switch active workspace before invalidating whoami so refetches do not carry a deleted workspace ID.
      invalidateOrder: "afterOnSuccess",
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.workspacesChanged(queryClient),
    },
    options,
  );
}

export function useUpdateWorkspaceMemberRoleMutation(
  options?: InkadeMutationOptions<
    UpdateWorkspaceMemberRoleResponse,
    UpdateWorkspaceMemberRoleVariables
  >,
): UseMutationResult<
  UpdateWorkspaceMemberRoleResponse,
  Error,
  UpdateWorkspaceMemberRoleVariables
> {
  return useInkadeMutation(
    {
      mutationFn: (client, { workspaceId, userId, role }) =>
        client.workspaces.updateMemberRole(workspaceId, userId, role),
      onSuccessInvalidate: ({ variables, queryClient }) =>
        inkadeInvalidations.workspaceMembersChanged(queryClient, variables.workspaceId),
    },
    options,
  );
}

export function useRemoveWorkspaceMemberMutation(
  options?: InkadeMutationOptions<RemoveWorkspaceMemberResponse, RemoveWorkspaceMemberVariables>,
): UseMutationResult<RemoveWorkspaceMemberResponse, Error, RemoveWorkspaceMemberVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { workspaceId, userId }) =>
        client.workspaces.removeMember(workspaceId, userId),
      onSuccessInvalidate: ({ variables, queryClient }) =>
        inkadeInvalidations.workspaceMembersChanged(queryClient, variables.workspaceId),
    },
    options,
  );
}

export function useCreateWorkspaceInvitationMutation(
  options?: InkadeMutationOptions<
    CreateWorkspaceInvitationResponse,
    CreateWorkspaceInvitationVariables
  >,
): UseMutationResult<
  CreateWorkspaceInvitationResponse,
  Error,
  CreateWorkspaceInvitationVariables
> {
  return useInkadeMutation(
    {
      mutationFn: (client, { workspaceId, input }) =>
        client.workspaces.createInvitation(workspaceId, input),
      onSuccessInvalidate: ({ variables, queryClient }) =>
        inkadeInvalidations.workspaceInvitationsChanged(queryClient, variables.workspaceId),
    },
    options,
  );
}

export function useRevokeWorkspaceInvitationMutation(
  options?: InkadeMutationOptions<
    RevokeWorkspaceInvitationResponse,
    RevokeWorkspaceInvitationVariables
  >,
): UseMutationResult<
  RevokeWorkspaceInvitationResponse,
  Error,
  RevokeWorkspaceInvitationVariables
> {
  return useInkadeMutation(
    {
      mutationFn: (client, { workspaceId, invitationId }) =>
        client.workspaces.revokeInvitation(workspaceId, invitationId),
      onSuccessInvalidate: ({ variables, queryClient }) =>
        inkadeInvalidations.workspaceInvitationsChanged(queryClient, variables.workspaceId),
    },
    options,
  );
}

export function useAcceptWorkspaceInvitationMutation(
  options?: InkadeMutationOptions<AcceptWorkspaceInvitationResponse, string>,
): UseMutationResult<AcceptWorkspaceInvitationResponse, Error, string> {
  return useInkadeMutation(
    {
      mutationFn: (client, token) => client.invitations.accept(token),
      // Switch active workspace and clear cache before invalidating whoami/workspaces so refetches target the joined workspace.
      invalidateOrder: "afterOnSuccess",
      onSuccessInvalidate: ({ data, variables: token, queryClient }) => [
        ...inkadeInvalidations.workspacesChanged(queryClient),
        ...inkadeInvalidations.workspaceInvitationsChanged(
          queryClient,
          data.workspace.workspaceId,
          token,
        ),
      ],
    },
    options,
  );
}

export function useRevokeAccountSessionMutation(
  options?: InkadeMutationOptions<RevokeAccountSessionResponse, string>,
): UseMutationResult<RevokeAccountSessionResponse, Error, string> {
  return useInkadeMutation(
    {
      mutationFn: (client, sessionId) => client.account.revokeSession(sessionId),
      onSuccessInvalidate: ({ queryClient }) =>
        inkadeInvalidations.accountSessionsChanged(queryClient),
    },
    options,
  );
}

export function useChangePasswordMutation(
  options?: InkadeMutationOptions<ChangePasswordResponse, ChangePasswordRequestInput>,
): UseMutationResult<ChangePasswordResponse, Error, ChangePasswordRequestInput> {
  return useInkadeMutation(
    {
      mutationFn: (client, input) => client.account.changePassword(input),
      onSuccessInvalidate: ({ queryClient }) =>
        inkadeInvalidations.accountSessionsChanged(queryClient),
    },
    options,
  );
}
