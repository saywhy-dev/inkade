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
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";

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

function registerWorkspaceLifecycleAndMemberRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.get("/workspaces", async (c) => {
    const workspaces = await services.workspaceSaas.listWorkspaces(c.get("principal"));
    return c.json({ workspaces });
  });

  router.post("/workspaces", zValidate("json", createWorkspaceRequestSchema), async (c) => {
    const workspace = await services.workspaceSaas.createWorkspace(
      c.get("principal"),
      c.req.valid("json"),
    );
    return c.json({ workspace }, 201);
  });

  router.patch(
    "/workspaces/:id",
    zValidate("param", workspaceIdParamSchema),
    zValidate("json", updateWorkspaceRequestSchema),
    async (c) => {
      const workspace = await services.workspaceSaas.updateWorkspace(
        c.get("principal"),
        c.req.valid("param").id,
        c.req.valid("json"),
      );
      return c.json({ workspace });
    },
  );

  router.delete(
    "/workspaces/:id",
    zValidate("param", workspaceIdParamSchema),
    async (c) => {
      const workspaceId = c.req.valid("param").id;
      await services.workspaceSaas.deleteWorkspace(c.get("principal"), workspaceId);
      return c.json({ deleted: true, workspaceId });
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
      const member = await services.workspaceSaas.updateMemberRole(
        c.get("principal"),
        id,
        userId,
        c.req.valid("json").role,
      );
      return c.json({ member });
    },
  );

  router.delete(
    "/workspaces/:id/members/:userId",
    zValidate("param", workspaceMemberParamSchema),
    async (c) => {
      const { id, userId } = c.req.valid("param");
      await services.workspaceSaas.removeMember(c.get("principal"), id, userId);
      return c.json({ removed: true, userId });
    },
  );
}

function registerWorkspaceInvitationRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  auth: InkadeAuth,
): void {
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
      const created = await services.workspaceSaas.createInvitation(
        c.get("principal"),
        c.req.valid("param").id,
        c.req.valid("json"),
      );
      return c.json(created, 201);
    },
  );

  router.delete(
    "/workspaces/:id/invitations/:invitationId",
    zValidate("param", workspaceInvitationParamSchema),
    async (c) => {
      const { id, invitationId } = c.req.valid("param");
      await services.workspaceSaas.revokeInvitation(c.get("principal"), id, invitationId);
      return c.json({ revoked: true, invitationId });
    },
  );

  router.post(
    "/invitations/:token/accept",
    zValidate("param", invitationTokenParamSchema),
    async (c) => {
      let userEmail = c.get("authUserEmail") ?? null;
      if (!userEmail) {
        const session = await auth.api.getSession({ headers: c.req.raw.headers });
        userEmail = session?.user?.email ?? null;
      }
      const workspace = await services.workspaceSaas.acceptInvitation(
        c.get("principal"),
        c.req.valid("param").token,
        userEmail,
      );
      return c.json({ workspace });
    },
  );
}

export function registerWorkspaceSaasRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  auth: InkadeAuth,
): void {
  registerWorkspaceLifecycleAndMemberRoutes(router, services);
  registerWorkspaceInvitationRoutes(router, services, auth);
}
