import type { Hono } from "hono";
import {
  createWorkspaceRequestSchema,
  updateWorkspaceMemberRoleInputSchema,
  updateWorkspaceRequestSchema,
} from "@inkade/core";
import {
  DELETE_WORKSPACE_ENDPOINT,
  DELETE_WORKSPACE_INVITATION_ENDPOINT,
  DELETE_WORKSPACE_MEMBER_ENDPOINT,
  GET_WORKSPACES_ENDPOINT,
  GET_WORKSPACE_INVITATIONS_ENDPOINT,
  GET_WORKSPACE_INVITATION_ENDPOINT,
  GET_WORKSPACE_MEMBERS_ENDPOINT,
  PATCH_WORKSPACE_ENDPOINT,
  PATCH_WORKSPACE_MEMBER_ENDPOINT,
  POST_WORKSPACES_ENDPOINT,
  POST_WORKSPACE_INVITATIONS_ENDPOINT,
  POST_WORKSPACE_INVITATION_ACCEPT_ENDPOINT,
} from "@inkade/core/contracts";
import {
  createWorkspaceInvitationBodySchema,
  invitationTokenParamSchema,
  workspaceIdParamSchema,
  workspaceInvitationParamSchema,
  workspaceMemberParamSchema,
} from "@inkade/core/validators";
import type { InkadeAuth } from "../../auth/better-auth.ts";
import { defineCommand } from "../../application/command-contract.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  contractJson,
  v1Subpath,
  validateContractJson,
  validateContractParam,
} from "../contract-route.ts";
import { restWriteCommand } from "./write-command.ts";

export function registerPublicInvitationRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.get(
    v1Subpath(GET_WORKSPACE_INVITATION_ENDPOINT),
    validateContractParam(GET_WORKSPACE_INVITATION_ENDPOINT, invitationTokenParamSchema),
    async (c) => {
      const invitation = await services.workspaceSaas.previewInvitation(
        c.req.valid("param").token,
      );
      return contractJson(c, GET_WORKSPACE_INVITATION_ENDPOINT, { invitation });
    },
  );
}

/**
 * Workspace lifecycle, membership and invitation writes, all funneled through the pipeline.
 * `auth.api.getSession` is a slow auth lookup, so it runs in the lock-free `prepare` of the
 * invitation-accept command while the commit keeps only the short membership transaction.
 */
function createWorkspaceRouteCommands(services: InkadeServices, auth: InkadeAuth) {
  const { workspaceSaas } = services;

  return {
    createWorkspace: restWriteCommand<
      Parameters<InkadeServices["workspaceSaas"]["createWorkspace"]>[1],
      { readonly workspace: Awaited<ReturnType<InkadeServices["workspaceSaas"]["createWorkspace"]>> }
    >({
      kind: "workspace.create",
      auditAction: "create_workspace",
      mutatesSync: true,
      write: async (principal, input) => ({
        workspace: await workspaceSaas.createWorkspace(principal, input),
      }),
    }),

    updateWorkspace: restWriteCommand<
      {
        readonly workspaceId: Parameters<InkadeServices["workspaceSaas"]["updateWorkspace"]>[1];
      } & Parameters<InkadeServices["workspaceSaas"]["updateWorkspace"]>[2],
      { readonly workspace: Awaited<ReturnType<InkadeServices["workspaceSaas"]["updateWorkspace"]>> }
    >({
      kind: "workspace.update",
      auditAction: "update_workspace",
      mutatesSync: true,
      write: async (principal, input) => {
        const { workspaceId, ...patch } = input;
        return { workspace: await workspaceSaas.updateWorkspace(principal, workspaceId, patch) };
      },
    }),

    deleteWorkspace: restWriteCommand<
      { readonly workspaceId: Parameters<InkadeServices["workspaceSaas"]["deleteWorkspace"]>[1] },
      {
        readonly deleted: true;
        readonly workspaceId: Parameters<InkadeServices["workspaceSaas"]["deleteWorkspace"]>[1];
      }
    >({
      kind: "workspace.delete",
      auditAction: "delete_workspace",
      mutatesSync: false,
      write: async (principal, input, execCtx) => {
        await workspaceSaas.deleteWorkspace(principal, input.workspaceId, execCtx);
        return { deleted: true, workspaceId: input.workspaceId };
      },
    }),

    updateMemberRole: restWriteCommand<
      {
        readonly workspaceId: Parameters<
          InkadeServices["workspaceSaas"]["updateMemberRole"]
        >[1];
        readonly userId: Parameters<InkadeServices["workspaceSaas"]["updateMemberRole"]>[2];
        readonly role: Parameters<InkadeServices["workspaceSaas"]["updateMemberRole"]>[3];
      },
      { readonly member: Awaited<ReturnType<InkadeServices["workspaceSaas"]["updateMemberRole"]>> }
    >({
      kind: "workspace.member.update",
      auditAction: "update_workspace_member",
      mutatesSync: false,
      write: async (principal, input) => ({
        member: await workspaceSaas.updateMemberRole(
          principal,
          input.workspaceId,
          input.userId,
          input.role,
        ),
      }),
    }),

    removeMember: restWriteCommand<
      {
        readonly workspaceId: Parameters<InkadeServices["workspaceSaas"]["removeMember"]>[1];
        readonly userId: Parameters<InkadeServices["workspaceSaas"]["removeMember"]>[2];
      },
      {
        readonly removed: true;
        readonly userId: Parameters<InkadeServices["workspaceSaas"]["removeMember"]>[2];
      }
    >({
      kind: "workspace.member.remove",
      auditAction: "remove_workspace_member",
      mutatesSync: false,
      write: async (principal, input, execCtx) => {
        await workspaceSaas.removeMember(principal, input.workspaceId, input.userId, execCtx);
        return { removed: true, userId: input.userId };
      },
    }),

    createInvitation: restWriteCommand<
      {
        readonly workspaceId: Parameters<InkadeServices["workspaceSaas"]["createInvitation"]>[1];
      } & Parameters<InkadeServices["workspaceSaas"]["createInvitation"]>[2],
      Awaited<ReturnType<InkadeServices["workspaceSaas"]["createInvitation"]>>
    >({
      kind: "workspace.invitation.create",
      auditAction: "create_workspace_invitation",
      mutatesSync: false,
      write: (principal, input) => {
        const { workspaceId, ...rest } = input;
        return workspaceSaas.createInvitation(principal, workspaceId, rest);
      },
    }),

    revokeInvitation: restWriteCommand<
      {
        readonly workspaceId: Parameters<InkadeServices["workspaceSaas"]["revokeInvitation"]>[1];
        readonly invitationId: Parameters<
          InkadeServices["workspaceSaas"]["revokeInvitation"]
        >[2];
      },
      {
        readonly revoked: true;
        readonly invitationId: Parameters<
          InkadeServices["workspaceSaas"]["revokeInvitation"]
        >[2];
      }
    >({
      kind: "workspace.invitation.revoke",
      auditAction: "revoke_workspace_invitation",
      mutatesSync: false,
      write: async (principal, input) => {
        await workspaceSaas.revokeInvitation(principal, input.workspaceId, input.invitationId);
        return { revoked: true, invitationId: input.invitationId };
      },
    }),

    acceptInvitation: defineCommand<
      {
        readonly token: string;
        readonly headers: Headers;
        readonly resolvedUserEmail: string | null;
      },
      { readonly userEmail: string | null },
      { readonly workspace: Awaited<ReturnType<InkadeServices["workspaceSaas"]["acceptInvitation"]>> }
    >({
      kind: "workspace.invitation.accept",
      auditAction: "accept_workspace_invitation",
      mutating: true,
      mutatesSync: false,
      prepare: async ({ input }) => {
        if (input.resolvedUserEmail) return { userEmail: input.resolvedUserEmail };
        const session = await auth.api.getSession({ headers: input.headers });
        return { userEmail: session?.user?.email ?? null };
      },
      commit: async ({ principal, input, prepared }) => ({
        workspace: await workspaceSaas.acceptInvitation(
          principal,
          input.token,
          prepared.userEmail,
        ),
      }),
    }),
  };
}

function registerWorkspaceLifecycleAndMemberRoutes(
  router: Hono<InkadeAppEnv>,
  commands: ReturnType<typeof createWorkspaceRouteCommands>,
  services: InkadeServices,
): void {
  const { commandPipeline } = services;

  router.get(v1Subpath(GET_WORKSPACES_ENDPOINT), async (c) => {
    const workspaces = await services.workspaceSaas.listWorkspaces(c.get("principal"));
    return contractJson(c, GET_WORKSPACES_ENDPOINT, { workspaces });
  });

  router.post(
    v1Subpath(POST_WORKSPACES_ENDPOINT),
    validateContractJson(POST_WORKSPACES_ENDPOINT, createWorkspaceRequestSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.createWorkspace,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, POST_WORKSPACES_ENDPOINT, result, 201);
    },
  );

  router.patch(
    v1Subpath(PATCH_WORKSPACE_ENDPOINT),
    validateContractParam(PATCH_WORKSPACE_ENDPOINT, workspaceIdParamSchema),
    validateContractJson(PATCH_WORKSPACE_ENDPOINT, updateWorkspaceRequestSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.updateWorkspace,
        c.get("principal"),
        {
          workspaceId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return contractJson(c, PATCH_WORKSPACE_ENDPOINT, result);
    },
  );

  router.delete(
    v1Subpath(DELETE_WORKSPACE_ENDPOINT),
    validateContractParam(DELETE_WORKSPACE_ENDPOINT, workspaceIdParamSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.deleteWorkspace,
        c.get("principal"),
        { workspaceId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return contractJson(c, DELETE_WORKSPACE_ENDPOINT, result);
    },
  );

  router.get(
    v1Subpath(GET_WORKSPACE_MEMBERS_ENDPOINT),
    validateContractParam(GET_WORKSPACE_MEMBERS_ENDPOINT, workspaceIdParamSchema),
    async (c) => {
      const members = await services.workspaceSaas.listMembers(
        c.get("principal"),
        c.req.valid("param").id,
      );
      return contractJson(c, GET_WORKSPACE_MEMBERS_ENDPOINT, { members });
    },
  );

  router.patch(
    v1Subpath(PATCH_WORKSPACE_MEMBER_ENDPOINT),
    validateContractParam(PATCH_WORKSPACE_MEMBER_ENDPOINT, workspaceMemberParamSchema),
    validateContractJson(PATCH_WORKSPACE_MEMBER_ENDPOINT, updateWorkspaceMemberRoleInputSchema),
    async (c) => {
      const { id, userId } = c.req.valid("param");
      const result = await commandPipeline.run(
        commands.updateMemberRole,
        c.get("principal"),
        { workspaceId: id, userId, role: c.req.valid("json").role },
        c.get("execCtx"),
      );
      return contractJson(c, PATCH_WORKSPACE_MEMBER_ENDPOINT, result);
    },
  );

  router.delete(
    v1Subpath(DELETE_WORKSPACE_MEMBER_ENDPOINT),
    validateContractParam(DELETE_WORKSPACE_MEMBER_ENDPOINT, workspaceMemberParamSchema),
    async (c) => {
      const { id, userId } = c.req.valid("param");
      const result = await commandPipeline.run(
        commands.removeMember,
        c.get("principal"),
        { workspaceId: id, userId },
        c.get("execCtx"),
      );
      return contractJson(c, DELETE_WORKSPACE_MEMBER_ENDPOINT, result);
    },
  );
}

function registerWorkspaceInvitationRoutes(
  router: Hono<InkadeAppEnv>,
  commands: ReturnType<typeof createWorkspaceRouteCommands>,
  services: InkadeServices,
): void {
  const { commandPipeline } = services;

  router.get(
    v1Subpath(GET_WORKSPACE_INVITATIONS_ENDPOINT),
    validateContractParam(GET_WORKSPACE_INVITATIONS_ENDPOINT, workspaceIdParamSchema),
    async (c) => {
      const invitations = await services.workspaceSaas.listInvitations(
        c.get("principal"),
        c.req.valid("param").id,
      );
      return contractJson(c, GET_WORKSPACE_INVITATIONS_ENDPOINT, { invitations });
    },
  );

  router.post(
    v1Subpath(POST_WORKSPACE_INVITATIONS_ENDPOINT),
    validateContractParam(POST_WORKSPACE_INVITATIONS_ENDPOINT, workspaceIdParamSchema),
    validateContractJson(POST_WORKSPACE_INVITATIONS_ENDPOINT, createWorkspaceInvitationBodySchema),
    async (c) => {
      const created = await commandPipeline.run(
        commands.createInvitation,
        c.get("principal"),
        {
          workspaceId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return contractJson(c, POST_WORKSPACE_INVITATIONS_ENDPOINT, created, 201);
    },
  );

  router.delete(
    v1Subpath(DELETE_WORKSPACE_INVITATION_ENDPOINT),
    validateContractParam(DELETE_WORKSPACE_INVITATION_ENDPOINT, workspaceInvitationParamSchema),
    async (c) => {
      const { id, invitationId } = c.req.valid("param");
      const result = await commandPipeline.run(
        commands.revokeInvitation,
        c.get("principal"),
        { workspaceId: id, invitationId },
        c.get("execCtx"),
      );
      return contractJson(c, DELETE_WORKSPACE_INVITATION_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(POST_WORKSPACE_INVITATION_ACCEPT_ENDPOINT),
    validateContractParam(POST_WORKSPACE_INVITATION_ACCEPT_ENDPOINT, invitationTokenParamSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.acceptInvitation,
        c.get("principal"),
        {
          token: c.req.valid("param").token,
          headers: c.req.raw.headers,
          resolvedUserEmail: c.get("authUserEmail") ?? null,
        },
        c.get("execCtx"),
      );
      return contractJson(c, POST_WORKSPACE_INVITATION_ACCEPT_ENDPOINT, result);
    },
  );
}

export function registerWorkspaceSaasRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  auth: InkadeAuth,
): void {
  const commands = createWorkspaceRouteCommands(services, auth);
  registerWorkspaceLifecycleAndMemberRoutes(router, commands, services);
  registerWorkspaceInvitationRoutes(router, commands, services);
}
