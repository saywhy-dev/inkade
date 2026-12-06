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
import { zValidate } from "../validation.ts";

export function registerBriefingRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.get("/briefings/jobs", async (c) => {
    const result = await services.briefing.listJobs(c.get("principal"));
    return c.json(result);
  });

  router.post("/briefings/jobs", zValidate("json", createBriefingJobInputSchema), async (c) => {
    const job = await services.briefing.createJob(c.get("principal"), c.req.valid("json"));
    return c.json({ job }, 201);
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
      const job = await services.briefing.updateJob(
        c.get("principal"),
        c.req.valid("param").id,
        c.req.valid("json"),
      );
      return c.json({ job });
    },
  );

  router.delete("/briefings/jobs/:id", zValidate("param", briefingJobIdParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    await services.briefing.deleteJob(c.get("principal"), id);
    return c.json({ deleted: true, id });
  });

  router.post(
    "/briefings/jobs/:id/run",
    zValidate("param", briefingJobIdParamSchema),
    zValidate("query", runBriefingJobQuerySchema),
    async (c) => {
      const querySimulateError = c.req.valid("query").simulateError;
      let bodySimulateError: string | undefined;

      const rawBody = await c.req.text();
      if (rawBody.trim().length > 0) {
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(rawBody);
        } catch {
          throw new InkadeError("VALIDATION_ERROR", "Invalid JSON body");
        }
        const parsed = runBriefingJobInputSchema.safeParse(parsedJson);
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
      const run = await services.briefing.dismissRun(
        c.get("principal"),
        c.req.valid("param").runId,
      );
      return c.json({ run });
    },
  );
}
