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

export function registerProjectRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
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
    const project = await services.project.createProject(
      c.get("principal"),
      c.req.valid("json"),
      c.get("execCtx"),
    );
    return c.json({ project }, 201);
  });

  router.patch(
    "/projects/:id",
    zValidate("param", projectIdParamSchema),
    zValidate("json", updateProjectInputSchema),
    async (c) => {
      const projectId = c.req.valid("param").id;
      try {
        const project = await services.project.updateProject(
          c.get("principal"),
          projectId,
          c.req.valid("json"),
          c.get("execCtx"),
        );
        return c.json({ project });
      } catch (err) {
        rethrowAsResourceNotFound(err, `Project "${projectId}" not found`);
      }
    },
  );

  router.post("/projects/:id/archive", zValidate("param", projectIdParamSchema), async (c) => {
    const projectId = c.req.valid("param").id;
    try {
      const project = await services.project.archiveProject(
        c.get("principal"),
        projectId,
        c.get("execCtx"),
      );
      return c.json({ project });
    } catch (err) {
      rethrowAsResourceNotFound(err, `Project "${projectId}" not found`);
    }
  });

  router.delete("/projects/:id", zValidate("param", projectIdParamSchema), async (c) => {
    const projectId = c.req.valid("param").id;
    try {
      const result = await services.project.deleteProject(
        c.get("principal"),
        projectId,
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
        const milestone = await services.project.createMilestone(
          c.get("principal"),
          projectId,
          c.req.valid("json"),
          c.get("execCtx"),
        );
        return c.json({ milestone }, 201);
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
        const milestone = await services.project.updateMilestone(
          c.get("principal"),
          milestoneId,
          c.req.valid("json"),
          c.get("execCtx"),
        );
        return c.json({ milestone });
      } catch (err) {
        rethrowAsResourceNotFound(err, `Milestone "${milestoneId}" not found`);
      }
    },
  );

  router.delete("/milestones/:id", zValidate("param", milestoneIdParamSchema), async (c) => {
    const milestoneId = c.req.valid("param").id;
    try {
      const result = await services.project.deleteMilestone(
        c.get("principal"),
        milestoneId,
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
