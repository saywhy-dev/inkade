import { queryOptions, useQuery, type UseQueryResult } from "@tanstack/react-query";
import type { WorkspaceId } from "@inkade/core";
import type {
  InkadeClient,
  ListAccountSessionsResponse,
  ListWorkspaceInvitationsResponse,
  ListWorkspaceMembersResponse,
  ListWorkspacesResponse,
  PreviewWorkspaceInvitationResponse,
} from "../../client.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useInkadeClient } from "../provider.tsx";
import { applyBaseOptions, nullableIdQuery, type BaseQueryOptions } from "./query-helpers.ts";

export const workspaceAccountQueryOptions = {
  workspaces: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.workspaces(),
      queryFn: () => client.workspaces.list(),
    }),

  workspaceMembers: (client: InkadeClient, workspaceId: WorkspaceId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.workspaceMembers(workspaceId),
      queryFn: () => client.workspaces.listMembers(workspaceId),
    }),

  workspaceInvitations: (client: InkadeClient, workspaceId: WorkspaceId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.workspaceInvitations(workspaceId),
      queryFn: () => client.workspaces.listInvitations(workspaceId),
    }),

  invitationPreview: (client: InkadeClient, token: string) =>
    queryOptions({
      queryKey: inkadeQueryKeys.invitationPreview(token),
      queryFn: () => client.invitations.preview(token),
    }),

  accountSessions: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.accountSessions(),
      queryFn: () => client.account.listSessions(),
    }),
};

export function useInkadeWorkspaces(
  options?: BaseQueryOptions,
): UseQueryResult<ListWorkspacesResponse> {
  const client = useInkadeClient();
  return useQuery({
    ...workspaceAccountQueryOptions.workspaces(client),
    ...applyBaseOptions(options),
  });
}

export function useInkadeWorkspaceMembers(
  workspaceId: WorkspaceId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<ListWorkspaceMembersResponse> {
  const client = useInkadeClient();
  return useQuery<ListWorkspaceMembersResponse>(
    nullableIdQuery<ListWorkspaceMembersResponse, WorkspaceId>(
      workspaceId,
      inkadeQueryKeys.workspaceMembersPrefix(),
      "workspaceId is required",
      (id) => workspaceAccountQueryOptions.workspaceMembers(client, id),
      options,
    ),
  );
}

export function useInkadeWorkspaceInvitations(
  workspaceId: WorkspaceId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<ListWorkspaceInvitationsResponse> {
  const client = useInkadeClient();
  return useQuery<ListWorkspaceInvitationsResponse>(
    nullableIdQuery<ListWorkspaceInvitationsResponse, WorkspaceId>(
      workspaceId,
      inkadeQueryKeys.workspaceInvitationsPrefix(),
      "workspaceId is required",
      (id) => workspaceAccountQueryOptions.workspaceInvitations(client, id),
      options,
    ),
  );
}

export function useInkadeInvitationPreview(
  token: string | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<PreviewWorkspaceInvitationResponse> {
  const client = useInkadeClient();
  const cleanToken = token?.trim() ?? "";
  return useQuery<PreviewWorkspaceInvitationResponse>({
    queryKey: cleanToken
      ? inkadeQueryKeys.invitationPreview(cleanToken)
      : [...inkadeQueryKeys.invitationPreviewPrefix(), null],
    queryFn: () =>
      cleanToken
        ? client.invitations.preview(cleanToken)
        : Promise.reject(new Error("invitation token is required")),
    ...applyBaseOptions(options, Boolean(cleanToken)),
  });
}

export function useInkadeAccountSessions(
  options?: BaseQueryOptions,
): UseQueryResult<ListAccountSessionsResponse> {
  const client = useInkadeClient();
  return useQuery({
    ...workspaceAccountQueryOptions.accountSessions(client),
    ...applyBaseOptions(options),
  });
}
