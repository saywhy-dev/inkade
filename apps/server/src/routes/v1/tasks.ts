import type { Hono } from "hono";
import { z } from "zod";
import {
  batchUpdateTasksInputSchema,
  calendarSubIdSchema,
  createCalendarSubscriptionInputSchema,
  createTaskInputSchema,
  type DocumentRecord,
  type OutlineNode,
  listCalendarEventsQuerySchema,
  listTasksQuerySchema,
  rescheduleTaskInputSchema,
  taskTargetIdSchema,
  updateCalendarSubscriptionInputSchema,
  updateTaskInputSchema,
} from "@inkade/core";
import type { UseCaseDispatcher } from "../../application/dispatcher.ts";
import {
  computeRequestHash,
  readIdempotencyKey,
} from "../../services/idempotency-service.ts";
import type { InkadeServices } from "../../services/index.ts";
import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";

type TaskCreateResponse = {
  readonly node: OutlineNode;
  readonly document: DocumentRecord;
  readonly task?: unknown;
};

const taskParamSchema = z.object({
  taskId: taskTargetIdSchema,
});

const calendarSubParamSchema = z.object({
  subscriptionId: calendarSubIdSchema,
});

export function registerTaskRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  dispatcher: UseCaseDispatcher,
): void {
  router.get("/tasks", zValidate("query", listTasksQuerySchema), async (c) => {
    const result = await services.task.listTasksPage(
      c.get("principal"),
      c.req.valid("query"),
    );
    return c.json(result);
  });

  router.post("/tasks", zValidate("json", createTaskInputSchema), async (c) => {
    const principal = c.get("principal");
    const ctx = c.get("execCtx");
    const input = c.req.valid("json");
    const idempotencyKey = readIdempotencyKey(c.req.raw.headers);

    const runCreate = async (): Promise<TaskCreateResponse> =>
      services.task.createTask(principal, input, ctx);

    if (!idempotencyKey) {
      return c.json(await runCreate(), 201);
    }

    const outcome = await services.idempotency.run<TaskCreateResponse>({
      principal,
      scope: "create_task",
      key: idempotencyKey,
      requestHash: computeRequestHash(input),
      serializeResponse: (value) => value,
      create: async () => {
        const value = await runCreate();
        return { value, resourceId: value.node.id };
      },
    });
    if (outcome.value !== null) {
      return c.json(outcome.value, outcome.replayed ? 200 : 201);
    }
    return c.json(outcome.replayResponse ?? {}, 200);
  });

  router.patch(
    "/tasks/:taskId",
    zValidate("param", taskParamSchema),
    zValidate("json", updateTaskInputSchema),
    async (c) => {
      const { taskId } = c.req.valid("param");
      try {
        const result = await services.task.updateTask(
          c.get("principal"),
          taskId,
          c.req.valid("json"),
          c.get("execCtx"),
        );
        return c.json(result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
      }
    },
  );

  router.post(
    "/tasks/reschedule",
    zValidate("json", rescheduleTaskInputSchema),
    async (c) => {
      const result = await dispatcher.dispatch({
        op: "reschedule_task",
        principal: c.get("principal"),
        input: c.req.valid("json"),
        ctx: c.get("execCtx"),
      });
      return c.json(result);
    },
  );

  router.post(
    "/tasks/batch-update",
    zValidate("json", batchUpdateTasksInputSchema),
    async (c) => {
      const result = await services.task.batchUpdateTasks(
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.get("/calendar-subscriptions", async (c) => {
    const subscriptions = await services.calendar.listSubscriptions(c.get("principal"));
    return c.json({ subscriptions });
  });

  router.post(
    "/calendar-subscriptions",
    zValidate("json", createCalendarSubscriptionInputSchema),
    async (c) => {
      const result = await services.calendar.createSubscription(
        c.get("principal"),
        c.req.valid("json"),
      );
      return c.json(result, 201);
    },
  );

  router.patch(
    "/calendar-subscriptions/:subscriptionId",
    zValidate("param", calendarSubParamSchema),
    zValidate("json", updateCalendarSubscriptionInputSchema),
    async (c) => {
      const { subscriptionId } = c.req.valid("param");
      const subscription = await services.calendar.updateSubscription(
        c.get("principal"),
        subscriptionId,
        c.req.valid("json"),
      );
      return c.json({ subscription });
    },
  );

  router.delete(
    "/calendar-subscriptions/:subscriptionId",
    zValidate("param", calendarSubParamSchema),
    async (c) => {
      const { subscriptionId } = c.req.valid("param");
      await services.calendar.deleteSubscription(c.get("principal"), subscriptionId);
      return c.json({ deleted: true, subscriptionId });
    },
  );

  router.post(
    "/calendar-subscriptions/:subscriptionId/refresh",
    zValidate("param", calendarSubParamSchema),
    async (c) => {
      const { subscriptionId } = c.req.valid("param");
      const result = await services.calendar.refreshSubscription(
        c.get("principal"),
        subscriptionId,
      );
      return c.json(result);
    },
  );

  router.get(
    "/calendar-events",
    zValidate("query", listCalendarEventsQuerySchema),
    async (c) => {
      const events = await services.calendar.listEvents(c.get("principal"), c.req.valid("query"));
      return c.json({ events });
    },
  );
}
