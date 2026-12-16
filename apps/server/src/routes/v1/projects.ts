import type { Hono } from "hono";
import {
  createMilestoneInputSchema,
  createProjectInputSchema,
  listProjectsQuerySchema,
  milestoneIdParamSchema,
  projectIdParamSchema,
  updateMilestoneInputSchema,
  updateProjectInputSchema,
} from "@inkade/core";
import type { InkadeServices } from "../../services/index.ts";
import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";
import { restWriteCommand } from "./write-command.ts";

/**
 * Projects and milestones append `sync_changelog` rows, so every mutation asks the pipeline for
 * one coalesced `sync.poke`; the service keeps ownership of scope and audit capture.
 */
function createProjectRouteCommands(services: InkadeServices) {
  const { project } = services;

  return {
    create: restWriteCommand<
      Parameters<InkadeServices["project"]["createProject"]>[1],
      { readonly project: Awaited<ReturnType<InkadeServices["project"]["createProject"]>> }
    >({
      kind: "project.create",
      auditAction: "create_project",
      mutatesSync: true,
      write: async (principal, input, execCtx) => ({
        project: await project.createProject(principal, input, execCtx),
      }),
    }),

    update: restWriteCommand<
      { readonly projectId: Parameters<InkadeServices["project"]["updateProject"]>[1] } & Parameters<
        InkadeServices["project"]["updateProject"]
      >[2],
      { readonly project: Awaited<ReturnType<InkadeServices["project"]["updateProject"]>> }
    >({
      kind: "project.update",
      auditAction: "update_project",
      mutatesSync: true,
      write: async (principal, input, execCtx) => {
        const { projectId, ...patch } = input;
        return { project: await project.updateProject(principal, projectId, patch, execCtx) };
      },
    }),

    archive: restWriteCommand<
      { readonly projectId: Parameters<InkadeServices["project"]["archiveProject"]>[1] },
      { readonly project: Awaited<ReturnType<InkadeServices["project"]["archiveProject"]>> }
    >({
      kind: "project.archive",
      auditAction: "archive_project",
      mutatesSync: true,
      write: async (principal, input, execCtx) => ({
        project: await project.archiveProject(principal, input.projectId, execCtx),
      }),
    }),

    remove: restWriteCommand<
      { readonly projectId: Parameters<InkadeServices["project"]["deleteProject"]>[1] },
      Awaited<ReturnType<InkadeServices["project"]["deleteProject"]>>
    >({
      kind: "project.delete",
      auditAction: "delete_project",
      mutatesSync: true,
      write: (principal, input, execCtx) => project.deleteProject(principal, input.projectId, execCtx),
    }),

    createMilestone: restWriteCommand<
      {
        readonly projectId: Parameters<InkadeServices["project"]["createMilestone"]>[1];
      } & Parameters<InkadeServices["project"]["createMilestone"]>[2],
      { readonly milestone: Awaited<ReturnType<InkadeServices["project"]["createMilestone"]>> }
    >({
      kind: "milestone.create",
      auditAction: "create_milestone",
      mutatesSync: true,
      write: async (principal, input, execCtx) => {
        const { projectId, ...payload } = input;
        return { milestone: await project.createMilestone(principal, projectId, payload, execCtx) };
      },
    }),

    updateMilestone: restWriteCommand<
      {
        readonly milestoneId: Parameters<InkadeServices["project"]["updateMilestone"]>[1];
      } & Parameters<InkadeServices["project"]["updateMilestone"]>[2],
      { readonly milestone: Awaited<ReturnType<InkadeServices["project"]["updateMilestone"]>> }
    >({
      kind: "milestone.update",
      auditAction: "update_milestone",
      mutatesSync: true,
      write: async (principal, input, execCtx) => {
        const { milestoneId, ...patch } = input;
        return { milestone: await project.updateMilestone(principal, milestoneId, patch, execCtx) };
      },
    }),

    removeMilestone: restWriteCommand<
      { readonly milestoneId: Parameters<InkadeServices["project"]["deleteMilestone"]>[1] },
      Awaited<ReturnType<InkadeServices["project"]["deleteMilestone"]>>
    >({
      kind: "milestone.delete",
      auditAction: "delete_milestone",
      mutatesSync: true,
      write: (principal, input, execCtx) =>
        project.deleteMilestone(principal, input.milestoneId, execCtx),
    }),
  };
}

export function registerProjectRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  const commands = createProjectRouteCommands(services);
  const { commandPipeline } = services;

  router.get("/projects", zValidate("query", listProjectsQuerySchema), async (c) => {
    const projects = await services.project.listProjects(
      c.get("principal"),
      c.req.valid("query"),
    );
    return c.json({ projects });
  });

  router.get("/projects/:id", zValidate("param", projectIdParamSchema), async (c) => {
    const projectId = c.req.valid("param").id;
    try {
      const project = await services.project.getProject(c.get("principal"), projectId);
      return c.json({ project });
    } catch (err) {
      rethrowAsResourceNotFound(err, `Project "${projectId}" not found`);
    }
  });

  router.post("/projects", zValidate("json", createProjectInputSchema), async (c) => {
    const result = await commandPipeline.run(
      commands.create,
      c.get("principal"),
      c.req.valid("json"),
      c.get("execCtx"),
    );
    return c.json(result, 201);
  });

  router.patch(
    "/projects/:id",
    zValidate("param", projectIdParamSchema),
    zValidate("json", updateProjectInputSchema),
    async (c) => {
      const projectId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.update,
          c.get("principal"),
          {
            ...c.req.valid("json"),
            projectId,
          },
          c.get("execCtx"),
        );
        return c.json(result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Project "${projectId}" not found`);
      }
    },
  );

  router.post("/projects/:id/archive", zValidate("param", projectIdParamSchema), async (c) => {
    const projectId = c.req.valid("param").id;
    try {
      const result = await commandPipeline.run(
        commands.archive,
        c.get("principal"),
        { projectId },
        c.get("execCtx"),
      );
      return c.json(result);
    } catch (err) {
      rethrowAsResourceNotFound(err, `Project "${projectId}" not found`);
    }
  });

  router.delete("/projects/:id", zValidate("param", projectIdParamSchema), async (c) => {
    const projectId = c.req.valid("param").id;
    try {
      const result = await commandPipeline.run(
        commands.remove,
        c.get("principal"),
        { projectId },
        c.get("execCtx"),
      );
      return c.json(result);
    } catch (err) {
      rethrowAsResourceNotFound(err, `Project "${projectId}" not found`);
    }
  });

  router.get(
    "/projects/:id/milestones",
    zValidate("param", projectIdParamSchema),
    async (c) => {
      const projectId = c.req.valid("param").id;
      try {
        const milestones = await services.project.listMilestones(
          c.get("principal"),
          projectId,
        );
        return c.json({ milestones });
      } catch (err) {
        rethrowAsResourceNotFound(err, `Project "${projectId}" not found`);
      }
    },
  );

  router.post(
    "/projects/:id/milestones",
    zValidate("param", projectIdParamSchema),
    zValidate("json", createMilestoneInputSchema),
    async (c) => {
      const projectId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.createMilestone,
          c.get("principal"),
          {
            ...c.req.valid("json"),
            projectId,
          },
          c.get("execCtx"),
        );
        return c.json(result, 201);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Project "${projectId}" not found`);
      }
    },
  );

  router.patch(
    "/milestones/:id",
    zValidate("param", milestoneIdParamSchema),
    zValidate("json", updateMilestoneInputSchema),
    async (c) => {
      const milestoneId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.updateMilestone,
          c.get("principal"),
          {
            milestoneId,
            ...c.req.valid("json"),
          },
          c.get("execCtx"),
        );
        return c.json(result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Milestone "${milestoneId}" not found`);
      }
    },
  );

  router.delete("/milestones/:id", zValidate("param", milestoneIdParamSchema), async (c) => {
    const milestoneId = c.req.valid("param").id;
    try {
      const result = await commandPipeline.run(
        commands.removeMilestone,
        c.get("principal"),
        { milestoneId },
        c.get("execCtx"),
      );
      return c.json(result);
    } catch (err) {
      rethrowAsResourceNotFound(err, `Milestone "${milestoneId}" not found`);
    }
  });

  router.get(
    "/projects/:id/guidance",
    zValidate("param", projectIdParamSchema),
    async (c) => {
      const projectId = c.req.valid("param").id;
      try {
        const guidance = await services.guidance.resolveGuidance(c.get("principal"), {
          projectId,
        });
        return c.json(guidance);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Project "${projectId}" not found`);
      }
    },
  );
}
