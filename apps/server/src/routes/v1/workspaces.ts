import type { Hono } from "hono";
import { z } from "zod";
import {
  createWorkspaceRequestSchema,
  ID_PREFIXES,
  idSchema,
  updateWorkspaceMemberRoleInputSchema,
  updateWorkspaceRequestSchema,
  workspaceIdSchema,
  workspaceInvitationIdSchema,
  workspaceRoleSchema,
} from "@inkade/core";
import type { InkadeAuth } from "../../auth/better-auth.ts";
import { defineCommand } from "../../application/command-contract.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";
import { restWriteCommand } from "./write-command.ts";

const workspaceIdParamSchema = z.object({
  id: workspaceIdSchema,
});

const workspaceMemberParamSchema = z.object({
  id: workspaceIdSchema,
  userId: idSchema(ID_PREFIXES.user, { enforcePrefix: false }),
});

const workspaceInvitationParamSchema = z.object({
  id: workspaceIdSchema,
  invitationId: workspaceInvitationIdSchema,
});

const invitationTokenParamSchema = z.object({
  token: z.string().trim().min(8).max(256),
});

const createWorkspaceInvitationBodySchema = z.object({
  email: z
    .union([z.literal(""), z.string().trim().email().max(320)])
    .optional()
    .transform((value) => (value ? value.trim() : "")),
  role: workspaceRoleSchema.default("editor"),
  expiresInHours: z.number().int().min(1).max(24 * 30).optional(),
  expiresInDays: z.number().int().min(1).max(30).optional(),
});

export function registerPublicInvitationRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.get(
    "/invitations/:token",
    zValidate("param", invitationTokenParamSchema),
    async (c) => {
      const invitation = await services.workspaceSaas.previewInvitation(
        c.req.valid("param").token,
      );
      return c.json({ invitation });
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
      write: async (principal, input) => {
        const { workspaceId, ...patch } = input;
        return { workspace: await workspaceSaas.updateWorkspace(principal, workspaceId, patch) };
      },
    }),

    deleteWorkspace: restWriteCommand<
      { readonly workspaceId: Parameters<InkadeServices["workspaceSaas"]["deleteWorkspace"]>[1] },
      { readonly deleted: true; readonly workspaceId: string }
    >({
      kind: "workspace.delete",
      auditAction: "delete_workspace",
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
      { readonly removed: true; readonly userId: string }
    >({
      kind: "workspace.member.remove",
      auditAction: "remove_workspace_member",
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
      { readonly revoked: true; readonly invitationId: string }
    >({
      kind: "workspace.invitation.revoke",
      auditAction: "revoke_workspace_invitation",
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

  router.get("/workspaces", async (c) => {
    const workspaces = await services.workspaceSaas.listWorkspaces(c.get("principal"));
    return c.json({ workspaces });
  });

  router.post("/workspaces", zValidate("json", createWorkspaceRequestSchema), async (c) => {
    const result = await commandPipeline.run(
      commands.createWorkspace,
      c.get("principal"),
      c.req.valid("json"),
      c.get("execCtx"),
    );
    return c.json(result, 201);
  });

  router.patch(
    "/workspaces/:id",
    zValidate("param", workspaceIdParamSchema),
    zValidate("json", updateWorkspaceRequestSchema),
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
      return c.json(result);
    },
  );

  router.delete(
    "/workspaces/:id",
    zValidate("param", workspaceIdParamSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.deleteWorkspace,
        c.get("principal"),
        { workspaceId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.get(
    "/workspaces/:id/members",
    zValidate("param", workspaceIdParamSchema),
    async (c) => {
      const members = await services.workspaceSaas.listMembers(
        c.get("principal"),
        c.req.valid("param").id,
      );
      return c.json({ members });
    },
  );

  router.patch(
    "/workspaces/:id/members/:userId",
    zValidate("param", workspaceMemberParamSchema),
    zValidate("json", updateWorkspaceMemberRoleInputSchema),
    async (c) => {
      const { id, userId } = c.req.valid("param");
      const result = await commandPipeline.run(
        commands.updateMemberRole,
        c.get("principal"),
        { workspaceId: id, userId, role: c.req.valid("json").role },
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.delete(
    "/workspaces/:id/members/:userId",
    zValidate("param", workspaceMemberParamSchema),
    async (c) => {
      const { id, userId } = c.req.valid("param");
      const result = await commandPipeline.run(
        commands.removeMember,
        c.get("principal"),
        { workspaceId: id, userId },
        c.get("execCtx"),
      );
      return c.json(result);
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
    "/workspaces/:id/invitations",
    zValidate("param", workspaceIdParamSchema),
    async (c) => {
      const invitations = await services.workspaceSaas.listInvitations(
        c.get("principal"),
        c.req.valid("param").id,
      );
      return c.json({ invitations });
    },
  );

  router.post(
    "/workspaces/:id/invitations",
    zValidate("param", workspaceIdParamSchema),
    zValidate("json", createWorkspaceInvitationBodySchema),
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
      return c.json(created, 201);
    },
  );

  router.delete(
    "/workspaces/:id/invitations/:invitationId",
    zValidate("param", workspaceInvitationParamSchema),
    async (c) => {
      const { id, invitationId } = c.req.valid("param");
      const result = await commandPipeline.run(
        commands.revokeInvitation,
        c.get("principal"),
        { workspaceId: id, invitationId },
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.post(
    "/invitations/:token/accept",
    zValidate("param", invitationTokenParamSchema),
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
      return c.json(result);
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
