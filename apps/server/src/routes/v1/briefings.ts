import type { Hono } from "hono";
import {
  briefingJobIdParamSchema,
  briefingRunIdParamSchema,
  createBriefingJobInputSchema,
  listBriefingRunsQuerySchema,
  runBriefingJobInputSchema,
  runBriefingJobQuerySchema,
  type BriefingJobId,
  updateBriefingJobInputSchema,
  BRIEFING_TRIGGER_KINDS,
} from "@inkade/core";
import {
  DELETE_BRIEFING_JOB_ENDPOINT,
  GET_BRIEFING_JOBS_ENDPOINT,
  GET_BRIEFING_JOB_ENDPOINT,
  GET_BRIEFING_RUNS_ENDPOINT,
  PATCH_BRIEFING_JOB_ENDPOINT,
  POST_BRIEFING_JOBS_ENDPOINT,
  POST_BRIEFING_JOB_RUN_ENDPOINT,
  POST_BRIEFING_RUN_DISMISS_ENDPOINT,
} from "@inkade/core/contracts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  contractJson,
  parseContractOptionalJson,
  v1Subpath,
  validateContractJson,
  validateContractParam,
  validateContractQuery,
} from "../contract-route.ts";
import { restWriteCommand } from "./write-command.ts";

/**
 * Briefing job CRUD through the pipeline. Cron scheduling is deferred onto `ctx.postCommit` by
 * `briefing/job-ops.ts`, so a rolled-back job write never leaves an orphan timer behind.
 * `POST /briefings/jobs/:id/run` deliberately stays outside the pipeline: `runJobNow` already
 * executes its `builtin_rag` / `external_ade` paths as lock-free `DomainCommand`s.
 */
function createBriefingRouteCommands(services: InkadeServices) {
  const { briefing } = services;

  return {
    createJob: restWriteCommand<
      Parameters<InkadeServices["briefing"]["createJob"]>[1],
      { readonly job: Awaited<ReturnType<InkadeServices["briefing"]["createJob"]>> }
    >({
      kind: "briefing.job.create",
      auditAction: "create_briefing_job",
      mutatesSync: false,
      write: async (principal, input, execCtx) => ({
        job: await briefing.createJob(principal, input, execCtx),
      }),
    }),

    updateJob: restWriteCommand<
      { readonly jobId: Parameters<InkadeServices["briefing"]["updateJob"]>[1] } & Parameters<
        InkadeServices["briefing"]["updateJob"]
      >[2],
      { readonly job: Awaited<ReturnType<InkadeServices["briefing"]["updateJob"]>> }
    >({
      kind: "briefing.job.update",
      auditAction: "update_briefing_job",
      mutatesSync: false,
      write: async (principal, input, execCtx) => {
        const { jobId, ...patch } = input;
        return { job: await briefing.updateJob(principal, jobId, patch, execCtx) };
      },
    }),

    deleteJob: restWriteCommand<
      { readonly jobId: Parameters<InkadeServices["briefing"]["deleteJob"]>[1] },
      { readonly deleted: true; readonly id: BriefingJobId }
    >({
      kind: "briefing.job.delete",
      auditAction: "delete_briefing_job",
      mutatesSync: false,
      write: async (principal, input, execCtx) => {
        await briefing.deleteJob(principal, input.jobId, execCtx);
        return { deleted: true, id: input.jobId };
      },
    }),

    dismissRun: restWriteCommand<
      { readonly runId: Parameters<InkadeServices["briefing"]["dismissRun"]>[1] },
      { readonly run: Awaited<ReturnType<InkadeServices["briefing"]["dismissRun"]>> }
    >({
      kind: "briefing.run.dismiss",
      auditAction: "dismiss_briefing_run",
      mutatesSync: false,
      write: async (principal, input, execCtx) => ({
        run: await briefing.dismissRun(principal, input.runId, execCtx),
      }),
    }),
  };
}

export function registerBriefingRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  const commands = createBriefingRouteCommands(services);
  const { commandPipeline } = services;

  router.get(v1Subpath(GET_BRIEFING_JOBS_ENDPOINT), async (c) => {
    const result = await services.briefing.listJobs(c.get("principal"));
    return contractJson(c, GET_BRIEFING_JOBS_ENDPOINT, result);
  });

  router.post(
    v1Subpath(POST_BRIEFING_JOBS_ENDPOINT),
    validateContractJson(POST_BRIEFING_JOBS_ENDPOINT, createBriefingJobInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.createJob,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, POST_BRIEFING_JOBS_ENDPOINT, result, 201);
    },
  );

  router.get(
    v1Subpath(GET_BRIEFING_JOB_ENDPOINT),
    validateContractParam(GET_BRIEFING_JOB_ENDPOINT, briefingJobIdParamSchema),
    async (c) => {
      const job = await services.briefing.getJob(c.get("principal"), c.req.valid("param").id);
      return contractJson(c, GET_BRIEFING_JOB_ENDPOINT, { job });
    },
  );

  router.patch(
    v1Subpath(PATCH_BRIEFING_JOB_ENDPOINT),
    validateContractParam(PATCH_BRIEFING_JOB_ENDPOINT, briefingJobIdParamSchema),
    validateContractJson(PATCH_BRIEFING_JOB_ENDPOINT, updateBriefingJobInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.updateJob,
        c.get("principal"),
        {
          jobId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return contractJson(c, PATCH_BRIEFING_JOB_ENDPOINT, result);
    },
  );

  router.delete(
    v1Subpath(DELETE_BRIEFING_JOB_ENDPOINT),
    validateContractParam(DELETE_BRIEFING_JOB_ENDPOINT, briefingJobIdParamSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.deleteJob,
        c.get("principal"),
        { jobId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return contractJson(c, DELETE_BRIEFING_JOB_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(POST_BRIEFING_JOB_RUN_ENDPOINT),
    validateContractParam(POST_BRIEFING_JOB_RUN_ENDPOINT, briefingJobIdParamSchema),
    validateContractQuery(POST_BRIEFING_JOB_RUN_ENDPOINT, runBriefingJobQuerySchema),
    async (c) => {
      const querySimulateError = c.req.valid("query").simulateError;
      const body = await parseContractOptionalJson(
        c,
        POST_BRIEFING_JOB_RUN_ENDPOINT,
        runBriefingJobInputSchema,
      );

      const run = await services.briefing.runJobNow(
        c.get("principal"),
        c.req.valid("param").id,
        {
          simulateError: querySimulateError ?? body.simulateError,
          triggerKind: BRIEFING_TRIGGER_KINDS.byKey.Manual,
        },
        c.get("execCtx"),
      );
      return contractJson(c, POST_BRIEFING_JOB_RUN_ENDPOINT, { run });
    },
  );

  router.get(
    v1Subpath(GET_BRIEFING_RUNS_ENDPOINT),
    validateContractQuery(GET_BRIEFING_RUNS_ENDPOINT, listBriefingRunsQuerySchema),
    async (c) => {
      const query = c.req.valid("query");
      const runs = await services.briefing.listRuns(c.get("principal"), {
        ...(query.jobId ? { jobId: query.jobId } : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(query.undismissedOnly === true ? { includeDismissed: false } : {}),
        ...(query.limit !== undefined ? { limit: query.limit } : {}),
        ...(query.offset !== undefined ? { offset: query.offset } : {}),
      });
      return contractJson(c, GET_BRIEFING_RUNS_ENDPOINT, { runs });
    },
  );

  router.post(
    v1Subpath(POST_BRIEFING_RUN_DISMISS_ENDPOINT),
    validateContractParam(POST_BRIEFING_RUN_DISMISS_ENDPOINT, briefingRunIdParamSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.dismissRun,
        c.get("principal"),
        { runId: c.req.valid("param").runId },
        c.get("execCtx"),
      );
      return contractJson(c, POST_BRIEFING_RUN_DISMISS_ENDPOINT, result);
    },
  );
}
