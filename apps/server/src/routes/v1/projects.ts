import type { Hono } from "hono";
import {
  asProjectId,
  createMilestoneInputSchema,
  createProjectInputSchema,
  listProjectsQuerySchema,
  milestoneIdParamSchema,
  projectIdParamSchema,
  updateMilestoneInputSchema,
  updateProjectInputSchema,
} from "@inkade/core";
import {
  DELETE_MILESTONE_ENDPOINT,
  DELETE_PROJECT_ENDPOINT,
  GET_PROJECTS_ENDPOINT,
  GET_PROJECT_ENDPOINT,
  GET_PROJECT_GUIDANCE_ENDPOINT,
  GET_PROJECT_MILESTONES_ENDPOINT,
  PATCH_MILESTONE_ENDPOINT,
  PATCH_PROJECT_ENDPOINT,
  POST_PROJECTS_ENDPOINT,
  POST_PROJECT_ARCHIVE_ENDPOINT,
  POST_PROJECT_MILESTONES_ENDPOINT,
} from "@inkade/core/contracts";
import { defineCommand } from "../../application/command-contract.ts";
import { computeRequestHash, readIdempotencyKey } from "../../services/idempotency-service.ts";
import type { InkadeServices } from "../../services/index.ts";
import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  contractJson,
  v1Subpath,
  validateContractJson,
  validateContractParam,
  validateContractQuery,
} from "../contract-route.ts";
import { replayOrNull, restWriteCommand } from "./write-command.ts";

interface ProjectCreateRestInput {
  readonly input: Parameters<InkadeServices["project"]["createProject"]>[1];
  readonly idempotencyKey?: string | null | undefined;
  readonly requestHash?: string | undefined;
}

interface ProjectCreateOutcome {
  readonly project: Awaited<ReturnType<InkadeServices["project"]["createProject"]>>;
  readonly replayed: boolean;
}

/**
 * Projects and milestones append `sync_changelog` rows, so every mutation asks the pipeline for
 * one coalesced `sync.poke`; the service keeps ownership of scope and audit capture.
 */
function createProjectRouteCommands(services: InkadeServices) {
  const { project } = services;

  return {
    create: defineCommand<ProjectCreateRestInput, undefined, ProjectCreateOutcome>({
      kind: "project.create",
      auditAction: "create_project",
      mutatesSync: true,
      auditTarget: ({ input }) => ({ spaceId: input.input.spaceId }),
      idempotency: ({ principal, input }) => {
        if (input.idempotencyKey === undefined || input.idempotencyKey === null) return undefined;
        return {
          key: input.idempotencyKey,
          scope: "create_project",
          ...(input.requestHash !== undefined ? { requestHash: input.requestHash } : {}),
          resourceId: (outcome: ProjectCreateOutcome) => outcome.project.id,
          serializeResponse: (outcome: ProjectCreateOutcome) => ({
            resourceId: outcome.project.id,
            version: outcome.project.version,
          }),
          replay: async (record: { readonly resourceId: string | null }) => {
            const resourceId = record.resourceId;
            if (resourceId === null) return null;
            const existing = await replayOrNull(() =>
              project.getProject(principal, asProjectId(resourceId)),
            );
            if (existing === null) return null;
            const { taskStats: _taskStats, ...projectRecord } = existing;
            return { project: projectRecord, replayed: true };
          },
        };
      },
      commit: async ({ principal, input, execCtx }) => ({
        project: await project.createProject(principal, input.input, execCtx),
        replayed: false,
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

  router.get(
    v1Subpath(GET_PROJECTS_ENDPOINT),
    validateContractQuery(GET_PROJECTS_ENDPOINT, listProjectsQuerySchema),
    async (c) => {
      const projects = await services.project.listProjects(
        c.get("principal"),
        c.req.valid("query"),
      );
      return contractJson(c, GET_PROJECTS_ENDPOINT, { projects });
    },
  );

  router.get(
    v1Subpath(GET_PROJECT_ENDPOINT),
    validateContractParam(GET_PROJECT_ENDPOINT, projectIdParamSchema),
    async (c) => {
      const projectId = c.req.valid("param").id;
      try {
        const project = await services.project.getProject(c.get("principal"), projectId);
        return contractJson(c, GET_PROJECT_ENDPOINT, { project });
      } catch (err) {
        rethrowAsResourceNotFound(err, `Project "${projectId}" not found`);
      }
    },
  );

  router.post(
    v1Subpath(POST_PROJECTS_ENDPOINT),
    validateContractJson(POST_PROJECTS_ENDPOINT, createProjectInputSchema),
    async (c) => {
      const idempotencyKey = readIdempotencyKey(c.req.raw.headers);
      const input = c.req.valid("json");
      const outcome = await commandPipeline.run(
        commands.create,
        c.get("principal"),
        {
          input,
          ...(idempotencyKey !== null
            ? { idempotencyKey, requestHash: computeRequestHash(input) }
            : {}),
        },
        c.get("execCtx"),
      );
      return contractJson(
        c,
        POST_PROJECTS_ENDPOINT,
        { project: outcome.project },
        outcome.replayed ? 200 : 201,
      );
    },
  );

  router.patch(
    v1Subpath(PATCH_PROJECT_ENDPOINT),
    validateContractParam(PATCH_PROJECT_ENDPOINT, projectIdParamSchema),
    validateContractJson(PATCH_PROJECT_ENDPOINT, updateProjectInputSchema),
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
        return contractJson(c, PATCH_PROJECT_ENDPOINT, result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Project "${projectId}" not found`);
      }
    },
  );

  router.post(
    v1Subpath(POST_PROJECT_ARCHIVE_ENDPOINT),
    validateContractParam(POST_PROJECT_ARCHIVE_ENDPOINT, projectIdParamSchema),
    async (c) => {
      const projectId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.archive,
          c.get("principal"),
          { projectId },
          c.get("execCtx"),
        );
        return contractJson(c, POST_PROJECT_ARCHIVE_ENDPOINT, result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Project "${projectId}" not found`);
      }
    },
  );

  router.delete(
    v1Subpath(DELETE_PROJECT_ENDPOINT),
    validateContractParam(DELETE_PROJECT_ENDPOINT, projectIdParamSchema),
    async (c) => {
      const projectId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.remove,
          c.get("principal"),
          { projectId },
          c.get("execCtx"),
        );
        return contractJson(c, DELETE_PROJECT_ENDPOINT, result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Project "${projectId}" not found`);
      }
    },
  );

  router.get(
    v1Subpath(GET_PROJECT_MILESTONES_ENDPOINT),
    validateContractParam(GET_PROJECT_MILESTONES_ENDPOINT, projectIdParamSchema),
    async (c) => {
      const projectId = c.req.valid("param").id;
      try {
        const milestones = await services.project.listMilestones(
          c.get("principal"),
          projectId,
        );
        return contractJson(c, GET_PROJECT_MILESTONES_ENDPOINT, { milestones });
      } catch (err) {
        rethrowAsResourceNotFound(err, `Project "${projectId}" not found`);
      }
    },
  );

  router.post(
    v1Subpath(POST_PROJECT_MILESTONES_ENDPOINT),
    validateContractParam(POST_PROJECT_MILESTONES_ENDPOINT, projectIdParamSchema),
    validateContractJson(POST_PROJECT_MILESTONES_ENDPOINT, createMilestoneInputSchema),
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
        return contractJson(c, POST_PROJECT_MILESTONES_ENDPOINT, result, 201);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Project "${projectId}" not found`);
      }
    },
  );

  router.patch(
    v1Subpath(PATCH_MILESTONE_ENDPOINT),
    validateContractParam(PATCH_MILESTONE_ENDPOINT, milestoneIdParamSchema),
    validateContractJson(PATCH_MILESTONE_ENDPOINT, updateMilestoneInputSchema),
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
        return contractJson(c, PATCH_MILESTONE_ENDPOINT, result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Milestone "${milestoneId}" not found`);
      }
    },
  );

  router.delete(
    v1Subpath(DELETE_MILESTONE_ENDPOINT),
    validateContractParam(DELETE_MILESTONE_ENDPOINT, milestoneIdParamSchema),
    async (c) => {
      const milestoneId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.removeMilestone,
          c.get("principal"),
          { milestoneId },
          c.get("execCtx"),
        );
        return contractJson(c, DELETE_MILESTONE_ENDPOINT, result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Milestone "${milestoneId}" not found`);
      }
    },
  );

  router.get(
    v1Subpath(GET_PROJECT_GUIDANCE_ENDPOINT),
    validateContractParam(GET_PROJECT_GUIDANCE_ENDPOINT, projectIdParamSchema),
    async (c) => {
      const projectId = c.req.valid("param").id;
      try {
        const guidance = await services.guidance.resolveGuidance(c.get("principal"), {
          projectId,
        });
        return contractJson(c, GET_PROJECT_GUIDANCE_ENDPOINT, guidance);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Project "${projectId}" not found`);
      }
    },
  );
}
