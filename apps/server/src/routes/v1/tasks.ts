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
import { defineCommand } from "../../application/command-contract.ts";
import { computeRequestHash, readIdempotencyKey } from "../../services/idempotency-service.ts";
import type { InkadeServices } from "../../services/index.ts";
import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";
import { registerCalendarRoutes } from "./calendar.ts";
import { registerTaskTrackingRoutes } from "./task-tracking.ts";
import { replayOrNull, restWriteCommand } from "./write-command.ts";

/** Pipeline output: the wire body plus the replay flag the HTTP status code depends on. */
interface TaskCreateOutcome {
  readonly task: TaskRecord;
  readonly replayed: boolean;
}

interface TaskCreateRestInput {
  readonly input: Parameters<InkadeServices["task"]["createTask"]>[1];
  readonly idempotencyKey?: string | null | undefined;
  readonly requestHash?: string | undefined;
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

/**
 * Mutating task routes as domain commands. Task rows are sync-tracked, so each write asks the
 * pipeline for one coalesced `sync.poke` instead of the retired path-pattern middleware.
 */
function createTaskRouteCommands(services: InkadeServices) {
  const { task } = services;

  return {
    create: defineCommand<TaskCreateRestInput, undefined, TaskCreateOutcome>({
      kind: "task.create",
      auditAction: "create_task",
      mutatesSync: true,
      auditTarget: ({ input }) => ({ spaceId: input.input.spaceId ?? null }),
      idempotency: ({ principal, input }) => {
        if (input.idempotencyKey === undefined || input.idempotencyKey === null) return undefined;
        return {
          key: input.idempotencyKey,
          scope: "create_task",
          ...(input.requestHash !== undefined ? { requestHash: input.requestHash } : {}),
          resourceId: (outcome: TaskCreateOutcome) => outcome.task.id,
          serializeResponse: (outcome: TaskCreateOutcome) => ({
            resourceId: outcome.task.id,
            version: outcome.task.version,
          }),
          replay: async (record: { readonly resourceId: string | null }) => {
            const resourceId = record.resourceId;
            if (resourceId === null) return null;
            const existing = await replayOrNull(() =>
              task.getTask(principal, asTaskId(resourceId)),
            );
            return existing === null ? null : { task: existing, replayed: true };
          },
        };
      },
      commit: async ({ principal, input, execCtx }) => ({
        task: await task.createTask(principal, input.input, execCtx),
        replayed: false,
      }),
    }),

    batchUpdate: restWriteCommand<
      Parameters<InkadeServices["task"]["batchUpdateTasks"]>[1],
      Awaited<ReturnType<InkadeServices["task"]["batchUpdateTasks"]>>
    >({
      kind: "task.batch_update",
      auditAction: "batch_update_tasks",
      mutatesSync: true,
      write: (principal, input, execCtx) => task.batchUpdateTasks(principal, input, execCtx),
    }),

    reschedule: restWriteCommand<
      Parameters<InkadeServices["task"]["rescheduleTask"]>[1],
      { readonly task: TaskRecord }
    >({
      kind: "task.reschedule",
      auditAction: "reschedule_task",
      mutatesSync: true,
      write: async (principal, input, execCtx) => ({
        task: await task.rescheduleTask(principal, input, execCtx),
      }),
    }),

    update: restWriteCommand<
      { readonly taskId: Parameters<InkadeServices["task"]["updateTask"]>[1] } & Parameters<
        InkadeServices["task"]["updateTask"]
      >[2],
      { readonly task: TaskRecord }
    >({
      kind: "task.update",
      auditAction: "update_task",
      mutatesSync: true,
      write: async (principal, input, execCtx) => {
        const { taskId, ...patch } = input;
        try {
          return { task: await task.updateTask(principal, taskId, patch, execCtx) };
        } catch (err) {
          rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
        }
      },
    }),

    remove: restWriteCommand<
      {
        readonly taskId: Parameters<InkadeServices["task"]["deleteTask"]>[1];
        readonly hard: boolean;
      },
      Awaited<ReturnType<InkadeServices["task"]["deleteTask"]>>
    >({
      kind: "task.delete",
      auditAction: "delete_task",
      mutatesSync: true,
      write: async (principal, input, execCtx) => {
        const { taskId, hard } = input;
        try {
          return await task.deleteTask(principal, taskId, { hard }, execCtx);
        } catch (err) {
          rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
        }
      },
    }),

    restore: restWriteCommand<
      { readonly taskId: Parameters<InkadeServices["task"]["restoreTask"]>[1] },
      { readonly task: TaskRecord }
    >({
      kind: "task.restore",
      auditAction: "restore_task",
      mutatesSync: true,
      write: async (principal, input, execCtx) => {
        const { taskId } = input;
        try {
          return { task: await task.restoreTask(principal, taskId, execCtx) };
        } catch (err) {
          rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
        }
      },
    }),

    complete: restWriteCommand<
      {
        readonly taskId: Parameters<InkadeServices["task"]["completeTask"]>[1];
        readonly completed: boolean;
        readonly expectedVersion?: number | undefined;
      },
      { readonly task: TaskRecord }
    >({
      kind: "task.complete",
      auditAction: "complete_task",
      mutatesSync: true,
      write: async (principal, input, execCtx) => {
        const { taskId, completed, expectedVersion } = input;
        try {
          return {
            task: await task.completeTask(principal, taskId, completed, expectedVersion, execCtx),
          };
        } catch (err) {
          rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
        }
      },
    }),

    reorder: restWriteCommand<
      { readonly taskId: Parameters<InkadeServices["task"]["reorderTask"]>[1] } & Parameters<
        InkadeServices["task"]["reorderTask"]
      >[2],
      { readonly task: TaskRecord }
    >({
      kind: "task.reorder",
      auditAction: "reorder_task",
      mutatesSync: true,
      write: async (principal, input, execCtx) => {
        const { taskId, ...patch } = input;
        try {
          return { task: await task.reorderTask(principal, taskId, patch, execCtx) };
        } catch (err) {
          rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
        }
      },
    }),

    delegate: restWriteCommand<
      { readonly taskId: Parameters<InkadeServices["task"]["delegateToAgent"]>[1] } & Parameters<
        InkadeServices["task"]["delegateToAgent"]
      >[2],
      Awaited<ReturnType<InkadeServices["task"]["delegateToAgent"]>>
    >({
      kind: "task.delegate",
      auditAction: "delegate_task",
      mutatesSync: true,
      write: async (principal, input, execCtx) => {
        const { taskId, ...delegation } = input;
        try {
          return await task.delegateToAgent(principal, taskId, delegation, execCtx);
        } catch (err) {
          rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
        }
      },
    }),

    releaseDelegate: restWriteCommand<
      { readonly taskId: Parameters<InkadeServices["task"]["releaseDelegate"]>[1] } & Parameters<
        InkadeServices["task"]["releaseDelegate"]
      >[2],
      Awaited<ReturnType<InkadeServices["task"]["releaseDelegate"]>>
    >({
      kind: "task.release_delegate",
      auditAction: "release_task_delegate",
      mutatesSync: true,
      write: async (principal, input, execCtx) => {
        const { taskId, ...release } = input;
        try {
          return await task.releaseDelegate(principal, taskId, release, execCtx);
        } catch (err) {
          rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
        }
      },
    }),

    cancelDelegate: restWriteCommand<
      { readonly taskId: Parameters<InkadeServices["task"]["cancelDelegate"]>[1] } & Parameters<
        InkadeServices["task"]["cancelDelegate"]
      >[2],
      Awaited<ReturnType<InkadeServices["task"]["cancelDelegate"]>>
    >({
      kind: "task.cancel_delegate",
      auditAction: "cancel_task_delegate",
      mutatesSync: true,
      write: async (principal, input, execCtx) => {
        const { taskId, ...cancellation } = input;
        try {
          return await task.cancelDelegate(principal, taskId, cancellation, execCtx);
        } catch (err) {
          rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
        }
      },
    }),
  };
}

type TaskRouteCommands = ReturnType<typeof createTaskRouteCommands>;

function registerTaskListAndBatchRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  commands: TaskRouteCommands,
): void {
  const { commandPipeline } = services;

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
    return c.json({ task: outcome.task }, outcome.replayed ? 200 : 201);
  });

  router.post("/tasks/batch", zValidate("json", batchUpdateTasksInputSchema), async (c) => {
    const result = await commandPipeline.run(
      commands.batchUpdate,
      c.get("principal"),
      c.req.valid("json"),
      c.get("execCtx"),
    );
    return c.json(result);
  });

  router.post("/tasks/reschedule", zValidate("json", rescheduleTaskInputSchema), async (c) => {
    const result = await commandPipeline.run(
      commands.reschedule,
      c.get("principal"),
      c.req.valid("json"),
      c.get("execCtx"),
    );
    return c.json(result);
  });
}

function registerTaskCrudRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  commands: TaskRouteCommands,
): void {
  const { commandPipeline } = services;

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
      const result = await commandPipeline.run(
        commands.update,
        c.get("principal"),
        {
          taskId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.delete(
    "/tasks/:id",
    zValidate("param", taskIdParamSchema),
    zValidate("query", deleteDocumentQuerySchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.remove,
        c.get("principal"),
        { taskId: c.req.valid("param").id, hard: c.req.valid("query").hard ?? false },
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.post(
    "/tasks/:id/restore",
    zValidate("param", taskIdParamSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.restore,
        c.get("principal"),
        { taskId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.post(
    "/tasks/:id/complete",
    zValidate("param", taskIdParamSchema),
    zValidate("json", completeTaskBodySchema),
    async (c) => {
      const { completed, expectedVersion } = c.req.valid("json");
      const result = await commandPipeline.run(
        commands.complete,
        c.get("principal"),
        {
          taskId: c.req.valid("param").id,
          completed,
          ...(expectedVersion !== undefined ? { expectedVersion } : {}),
        },
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.post(
    "/tasks/:id/reorder",
    zValidate("param", taskIdParamSchema),
    zValidate("json", reorderTaskBodySchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.reorder,
        c.get("principal"),
        {
          taskId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );
}

function registerTaskDelegationRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  commands: TaskRouteCommands,
): void {
  const { commandPipeline } = services;

  router.post(
    "/tasks/:id/delegate",
    zValidate("param", taskIdParamSchema),
    zValidate("json", delegateTaskInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.delegate,
        c.get("principal"),
        {
          taskId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.post(
    "/tasks/:id/release-delegate",
    zValidate("param", taskIdParamSchema),
    zValidate("json", releaseDelegateBodySchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.releaseDelegate,
        c.get("principal"),
        {
          taskId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.post(
    "/tasks/:id/cancel-delegate",
    zValidate("param", taskIdParamSchema),
    zValidate("json", cancelTaskDelegateBodySchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.cancelDelegate,
        c.get("principal"),
        {
          taskId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return c.json(result);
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
): void {
  const commands = createTaskRouteCommands(services);
  registerTaskListAndBatchRoutes(router, services, commands);
  registerTaskCrudRoutes(router, services, commands);
  registerTaskDelegationRoutes(router, services, commands);
  registerTaskTrackingRoutes(router, services);
  registerCalendarRoutes(router, services);
}
