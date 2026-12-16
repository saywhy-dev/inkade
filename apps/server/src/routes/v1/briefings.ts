import type { Hono } from "hono";
import {
  briefingJobIdParamSchema,
  briefingRunIdParamSchema,
  createBriefingJobInputSchema,
  InkadeError,
  listBriefingRunsQuerySchema,
  runBriefingJobInputSchema,
  runBriefingJobQuerySchema,
  updateBriefingJobInputSchema,
} from "@inkade/core";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { parseOptionalJsonBody } from "../http-io.ts";
import { zValidate } from "../validation.ts";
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
      write: async (principal, input, execCtx) => {
        const { jobId, ...patch } = input;
        return { job: await briefing.updateJob(principal, jobId, patch, execCtx) };
      },
    }),

    deleteJob: restWriteCommand<
      { readonly jobId: Parameters<InkadeServices["briefing"]["deleteJob"]>[1] },
      { readonly deleted: true; readonly id: string }
    >({
      kind: "briefing.job.delete",
      auditAction: "delete_briefing_job",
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

  router.get("/briefings/jobs", async (c) => {
    const result = await services.briefing.listJobs(c.get("principal"));
    return c.json(result);
  });

  router.post("/briefings/jobs", zValidate("json", createBriefingJobInputSchema), async (c) => {
    const result = await commandPipeline.run(
      commands.createJob,
      c.get("principal"),
      c.req.valid("json"),
      c.get("execCtx"),
    );
    return c.json(result, 201);
  });

  router.get("/briefings/jobs/:id", zValidate("param", briefingJobIdParamSchema), async (c) => {
    const job = await services.briefing.getJob(c.get("principal"), c.req.valid("param").id);
    return c.json({ job });
  });

  router.patch(
    "/briefings/jobs/:id",
    zValidate("param", briefingJobIdParamSchema),
    zValidate("json", updateBriefingJobInputSchema),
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
      return c.json(result);
    },
  );

  router.delete("/briefings/jobs/:id", zValidate("param", briefingJobIdParamSchema), async (c) => {
    const result = await commandPipeline.run(
      commands.deleteJob,
      c.get("principal"),
      { jobId: c.req.valid("param").id },
      c.get("execCtx"),
    );
    return c.json(result);
  });

  router.post(
    "/briefings/jobs/:id/run",
    zValidate("param", briefingJobIdParamSchema),
    zValidate("query", runBriefingJobQuerySchema),
    async (c) => {
      const querySimulateError = c.req.valid("query").simulateError;
      const rawBody = await parseOptionalJsonBody<unknown>(c.req);
      let bodySimulateError: string | undefined;
      if (rawBody !== undefined) {
        const parsed = runBriefingJobInputSchema.safeParse(rawBody);
        if (!parsed.success) {
          throw new InkadeError("VALIDATION_ERROR", "Request validation failed", {
            target: "json",
            issues: parsed.error.issues.map((issue) => ({
              path: issue.path.join("."),
              message: issue.message,
              code: issue.code,
            })),
          });
        }
        bodySimulateError = parsed.data.simulateError;
      }

      const run = await services.briefing.runJobNow(
        c.get("principal"),
        c.req.valid("param").id,
        {
          simulateError: querySimulateError ?? bodySimulateError,
          triggerKind: "manual",
        },
        c.get("execCtx"),
      );
      return c.json({ run });
    },
  );

  router.get(
    "/briefings/runs",
    zValidate("query", listBriefingRunsQuerySchema),
    async (c) => {
      const query = c.req.valid("query");
      const runs = await services.briefing.listRuns(c.get("principal"), {
        ...(query.jobId ? { jobId: query.jobId } : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(query.undismissedOnly === true ? { includeDismissed: false } : {}),
        ...(query.limit !== undefined ? { limit: query.limit } : {}),
        ...(query.offset !== undefined ? { offset: query.offset } : {}),
      });
      return c.json({ runs });
    },
  );

  router.post(
    "/briefings/runs/:runId/dismiss",
    zValidate("param", briefingRunIdParamSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.dismissRun,
        c.get("principal"),
        { runId: c.req.valid("param").runId },
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );
}
