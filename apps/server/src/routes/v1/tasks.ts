import type { Hono } from "hono";
import { z } from "zod";
import {
  asTaskId,
  batchUpdateTasksInputSchema,
  cancelTaskDelegationInputSchema,
  createTaskInputSchema,
  delegateTaskInputSchema,
  deleteDocumentQuerySchema,
  listTasksQuerySchema,
  optionalBooleanQuerySchema,
  rescheduleTaskInputSchema,
  taskIdParamSchema,
  taskIdSchema,
  taskOrderKeySchema,
  type TaskRecord,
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
import { registerCalendarRoutes } from "./calendar.ts";
import { registerTaskTrackingRoutes } from "./task-tracking.ts";

interface TaskCreateResponse {
  readonly task: TaskRecord;
}

const listTasksRouteQuerySchema = listTasksQuerySchema.extend({
  includeCompleted: optionalBooleanQuerySchema,
  includeTrashed: optionalBooleanQuerySchema,
});

const completeTaskBodySchema = z.object({
  completed: z.boolean().default(true),
  expectedVersion: z.number().int().positive().optional(),
});

const reorderTaskBodySchema = z.object({
  orderKey: taskOrderKeySchema,
  parentTaskId: taskIdSchema.nullable().optional(),
  expectedVersion: z.number().int().positive().optional(),
});

const releaseDelegateBodySchema = z.object({
  reason: z.string().trim().min(1).max(500).optional(),
  expectedVersion: z.number().int().positive().optional(),
});

const cancelTaskDelegateBodySchema = cancelTaskDelegationInputSchema.extend({
  force: z.boolean().optional(),
});

function registerTaskListAndBatchRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  dispatcher: UseCaseDispatcher,
): void {
  router.get("/tasks", zValidate("query", listTasksRouteQuerySchema), async (c) => {
    const query = c.req.valid("query");
    const result = await services.task.listTasksPage(c.get("principal"), {
      ...query,
      includeCompleted: query.includeCompleted ?? false,
      includeTrashed: query.includeTrashed ?? false,
    });
    return c.json(result);
  });

  router.post("/tasks", zValidate("json", createTaskInputSchema), async (c) => {
    const principal = c.get("principal");
    const ctx = c.get("execCtx");
    const input = c.req.valid("json");
    const idempotencyKey = readIdempotencyKey(c.req.raw.headers);

    const runCreate = async (): Promise<TaskCreateResponse> => ({
      task: await services.task.createTask(principal, input, ctx),
    });

    if (!idempotencyKey) {
      return c.json(await runCreate(), 201);
    }

    const outcome = await services.idempotency.run<TaskCreateResponse>({
      principal,
      scope: "create_task",
      key: idempotencyKey,
      requestHash: computeRequestHash(input),
      serializeResponse: (value) => value,
      replay: async (resourceId) => ({
        task: await services.task.getTask(principal, asTaskId(resourceId)),
      }),
      create: async () => {
        const value = await runCreate();
        return { value, resourceId: value.task.id };
      },
    });
    if (outcome.value !== null) {
      return c.json(outcome.value, outcome.replayed ? 200 : 201);
    }
    return c.json(outcome.replayResponse ?? {}, 200);
  });

  router.post("/tasks/batch", zValidate("json", batchUpdateTasksInputSchema), async (c) => {
    const result = await services.task.batchUpdateTasks(
      c.get("principal"),
      c.req.valid("json"),
      c.get("execCtx"),
    );
    return c.json(result);
  });

  router.post("/tasks/reschedule", zValidate("json", rescheduleTaskInputSchema), async (c) => {
    const result = await dispatcher.dispatch({
      op: "reschedule_task",
      principal: c.get("principal"),
      input: c.req.valid("json"),
      ctx: c.get("execCtx"),
    });
    return c.json(result);
  });
}

function registerTaskCrudRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.get("/tasks/:id", zValidate("param", taskIdParamSchema), async (c) => {
    const taskId = c.req.valid("param").id;
    try {
      const task = await services.task.getTask(c.get("principal"), taskId);
      return c.json({ task });
    } catch (err) {
      rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
    }
  });

  router.patch(
    "/tasks/:id",
    zValidate("param", taskIdParamSchema),
    zValidate("json", updateTaskInputSchema),
    async (c) => {
      const taskId = c.req.valid("param").id;
      try {
        const task = await services.task.updateTask(
          c.get("principal"),
          taskId,
          c.req.valid("json"),
          c.get("execCtx"),
        );
        return c.json({ task });
      } catch (err) {
        rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
      }
    },
  );

  router.delete(
    "/tasks/:id",
    zValidate("param", taskIdParamSchema),
    zValidate("query", deleteDocumentQuerySchema),
    async (c) => {
      const taskId = c.req.valid("param").id;
      const { hard } = c.req.valid("query");
      try {
        const result = await services.task.deleteTask(
          c.get("principal"),
          taskId,
          { hard },
          c.get("execCtx"),
        );
        return c.json(result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
      }
    },
  );

  router.post(
    "/tasks/:id/complete",
    zValidate("param", taskIdParamSchema),
    zValidate("json", completeTaskBodySchema),
    async (c) => {
      const taskId = c.req.valid("param").id;
      const { completed, expectedVersion } = c.req.valid("json");
      try {
        const task = await services.task.completeTask(
          c.get("principal"),
          taskId,
          completed,
          expectedVersion,
          c.get("execCtx"),
        );
        return c.json({ task });
      } catch (err) {
        rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
      }
    },
  );

  router.post(
    "/tasks/:id/reorder",
    zValidate("param", taskIdParamSchema),
    zValidate("json", reorderTaskBodySchema),
    async (c) => {
      const taskId = c.req.valid("param").id;
      try {
        const task = await services.task.reorderTask(
          c.get("principal"),
          taskId,
          c.req.valid("json"),
          c.get("execCtx"),
        );
        return c.json({ task });
      } catch (err) {
        rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
      }
    },
  );
}

function registerTaskDelegationRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.post(
    "/tasks/:id/delegate",
    zValidate("param", taskIdParamSchema),
    zValidate("json", delegateTaskInputSchema),
    async (c) => {
      const taskId = c.req.valid("param").id;
      try {
        const result = await services.task.delegateToAgent(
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
    "/tasks/:id/release-delegate",
    zValidate("param", taskIdParamSchema),
    zValidate("json", releaseDelegateBodySchema),
    async (c) => {
      const taskId = c.req.valid("param").id;
      try {
        const result = await services.task.releaseDelegate(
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
    "/tasks/:id/cancel-delegate",
    zValidate("param", taskIdParamSchema),
    zValidate("json", cancelTaskDelegateBodySchema),
    async (c) => {
      const taskId = c.req.valid("param").id;
      try {
        const result = await services.task.cancelDelegate(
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

  router.get("/tasks/:id/subtasks", zValidate("param", taskIdParamSchema), async (c) => {
    const taskId = c.req.valid("param").id;
    try {
      const subtasks = await services.task.listSubtasks(c.get("principal"), taskId);
      return c.json({ subtasks });
    } catch (err) {
      rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
    }
  });
}

export function registerTaskRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  dispatcher: UseCaseDispatcher,
): void {
  registerTaskListAndBatchRoutes(router, services, dispatcher);
  registerTaskCrudRoutes(router, services);
  registerTaskDelegationRoutes(router, services);
  registerTaskTrackingRoutes(router, services);
  registerCalendarRoutes(router, services);
}
