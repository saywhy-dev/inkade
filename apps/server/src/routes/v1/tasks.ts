import type { Hono } from "hono";
import {
  asTaskId,
  batchUpdateTasksInputSchema,
  createTaskInputSchema,
  delegateTaskInputSchema,
  deleteTaskQuerySchema,
  rescheduleTaskInputSchema,
  taskIdParamSchema,
  type TaskRecord,
  updateTaskInputSchema,
} from "@inkade/core";
import {
  TASKS_BATCH_UPDATE_ENDPOINT,
  TASKS_CANCEL_DELEGATE_ENDPOINT,
  TASKS_COMPLETE_ENDPOINT,
  TASKS_CREATE_ENDPOINT,
  TASKS_DELETE_ENDPOINT,
  TASKS_DELEGATE_ENDPOINT,
  TASKS_GET_ENDPOINT,
  TASKS_LIST_ENDPOINT,
  TASKS_RELEASE_DELEGATE_ENDPOINT,
  TASKS_REORDER_ENDPOINT,
  TASKS_RESCHEDULE_ENDPOINT,
  TASKS_RESTORE_ENDPOINT,
  TASKS_STATS_ENDPOINT,
  TASKS_SUBTASKS_ENDPOINT,
  TASKS_UPDATE_ENDPOINT,
} from "@inkade/core/contracts";
import {
  cancelTaskDelegateBodySchema,
  completeTaskBodySchema,
  listTasksRouteQuerySchema,
  releaseDelegateBodySchema,
  reorderTaskBodySchema,
  taskStatsRouteQuerySchema,
} from "@inkade/core/validators";
import { defineCommand } from "../../application/command-contract.ts";
import { computeRequestHash, readIdempotencyKey } from "../../services/idempotency-service.ts";
import type { InkadeServices } from "../../services/index.ts";
import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
import {
  prepareQuickSyntaxCreateInput,
  type PreparedQuickSyntaxCreate,
} from "../../services/task/mutations.ts";
import { canPrepareTaskCreate } from "../../services/task/types.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  contractJson,
  validateContractJson,
  validateContractParam,
  validateContractQuery,
  v1Subpath,
} from "../contract-route.ts";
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

function createTaskDelegationCommands(services: InkadeServices) {
  const { task } = services;

  return {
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

/**
 * Mutating task routes as domain commands. Task rows are sync-tracked, so each write asks the
 * pipeline for one coalesced `sync.poke` instead of the retired path-pattern middleware.
 */
function createTaskRouteCommands(services: InkadeServices) {
  const { task } = services;

  return {
    create: defineCommand<TaskCreateRestInput, PreparedQuickSyntaxCreate, TaskCreateOutcome>({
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
      // Resolve quick syntax outside the idempotent write transaction using immutable principal checks only.
      prepare: async ({ principal, input }) => {
        if (input.input.parseQuickSyntax === false || !canPrepareTaskCreate(principal)) {
          return { input: input.input };
        }
        return prepareQuickSyntaxCreateInput(input.input);
      },
      commit: async ({ principal, prepared, execCtx }) => ({
        task: await task.createTask(
          principal,
          prepared.input,
          execCtx,
          prepared.scheduleSpanError !== undefined
            ? { scheduleSpanError: prepared.scheduleSpanError }
            : undefined,
        ),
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
      write: (principal, input, execCtx) =>
        task.batchUpdateTasks(principal, input, execCtx),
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
          return {
            task: await task.updateTask(principal, taskId, patch, execCtx),
          };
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

    ...createTaskDelegationCommands(services),
  };
}

type TaskRouteCommands = ReturnType<typeof createTaskRouteCommands>;

function registerTaskListAndBatchRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  commands: TaskRouteCommands,
): void {
  const { commandPipeline } = services;

  router.get(
    v1Subpath(TASKS_LIST_ENDPOINT),
    validateContractQuery(TASKS_LIST_ENDPOINT, listTasksRouteQuerySchema),
    async (c) => {
    const query = c.req.valid("query");
    const result = await services.task.listTasksPage(c.get("principal"), {
      ...query,
      includeCompleted: query.includeCompleted ?? false,
      includeTrashed: query.includeTrashed ?? false,
      trashedOnly: query.trashedOnly ?? false,
    });
    return contractJson(c, TASKS_LIST_ENDPOINT, result);
  });

  // Register before `GET /api/v1/tasks/:id` so "stats" is never captured as a task ID.
  router.get(
    v1Subpath(TASKS_STATS_ENDPOINT),
    validateContractQuery(TASKS_STATS_ENDPOINT, taskStatsRouteQuerySchema),
    async (c) => {
    const query = c.req.valid("query");
    const stats = await services.task.getTaskStats(c.get("principal"), {
      ...query,
      includeCompleted:
        query.includeCompleted ?? (query.statusId === undefined && query.statusCategory === undefined),
      includeTrashed: false,
      trashedOnly: false,
    });
    return contractJson(c, TASKS_STATS_ENDPOINT, { stats });
  });

  router.post(
    v1Subpath(TASKS_CREATE_ENDPOINT),
    validateContractJson(TASKS_CREATE_ENDPOINT, createTaskInputSchema),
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
    return contractJson(c, TASKS_CREATE_ENDPOINT, { task: outcome.task }, outcome.replayed ? 200 : 201);
  });

  router.post(
    v1Subpath(TASKS_BATCH_UPDATE_ENDPOINT),
    validateContractJson(TASKS_BATCH_UPDATE_ENDPOINT, batchUpdateTasksInputSchema),
    async (c) => {
    const result = await commandPipeline.run(
      commands.batchUpdate,
      c.get("principal"),
      c.req.valid("json"),
      c.get("execCtx"),
    );
    return contractJson(c, TASKS_BATCH_UPDATE_ENDPOINT, result);
  });

  router.post(
    v1Subpath(TASKS_RESCHEDULE_ENDPOINT),
    validateContractJson(TASKS_RESCHEDULE_ENDPOINT, rescheduleTaskInputSchema),
    async (c) => {
    const result = await commandPipeline.run(
      commands.reschedule,
      c.get("principal"),
      c.req.valid("json"),
      c.get("execCtx"),
    );
    return contractJson(c, TASKS_RESCHEDULE_ENDPOINT, result);
  });
}

function registerTaskCrudRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  commands: TaskRouteCommands,
): void {
  const { commandPipeline } = services;

  router.get(
    v1Subpath(TASKS_GET_ENDPOINT),
    validateContractParam(TASKS_GET_ENDPOINT, taskIdParamSchema),
    async (c) => {
    const taskId = c.req.valid("param").id;
    try {
      const task = await services.task.getTask(c.get("principal"), taskId);
      return contractJson(c, TASKS_GET_ENDPOINT, { task });
    } catch (err) {
      rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
    }
  });

  router.patch(
    v1Subpath(TASKS_UPDATE_ENDPOINT),
    validateContractParam(TASKS_UPDATE_ENDPOINT, taskIdParamSchema),
    validateContractJson(TASKS_UPDATE_ENDPOINT, updateTaskInputSchema),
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
      return contractJson(c, TASKS_UPDATE_ENDPOINT, result);
    },
  );

  router.delete(
    v1Subpath(TASKS_DELETE_ENDPOINT),
    validateContractParam(TASKS_DELETE_ENDPOINT, taskIdParamSchema),
    validateContractQuery(TASKS_DELETE_ENDPOINT, deleteTaskQuerySchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.remove,
        c.get("principal"),
        { taskId: c.req.valid("param").id, hard: c.req.valid("query").hard ?? false },
        c.get("execCtx"),
      );
      return contractJson(c, TASKS_DELETE_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(TASKS_RESTORE_ENDPOINT),
    validateContractParam(TASKS_RESTORE_ENDPOINT, taskIdParamSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.restore,
        c.get("principal"),
        { taskId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return contractJson(c, TASKS_RESTORE_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(TASKS_COMPLETE_ENDPOINT),
    validateContractParam(TASKS_COMPLETE_ENDPOINT, taskIdParamSchema),
    validateContractJson(TASKS_COMPLETE_ENDPOINT, completeTaskBodySchema),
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
      return contractJson(c, TASKS_COMPLETE_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(TASKS_REORDER_ENDPOINT),
    validateContractParam(TASKS_REORDER_ENDPOINT, taskIdParamSchema),
    validateContractJson(TASKS_REORDER_ENDPOINT, reorderTaskBodySchema),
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
      return contractJson(c, TASKS_REORDER_ENDPOINT, result);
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
    v1Subpath(TASKS_DELEGATE_ENDPOINT),
    validateContractParam(TASKS_DELEGATE_ENDPOINT, taskIdParamSchema),
    validateContractJson(TASKS_DELEGATE_ENDPOINT, delegateTaskInputSchema),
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
      return contractJson(c, TASKS_DELEGATE_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(TASKS_RELEASE_DELEGATE_ENDPOINT),
    validateContractParam(TASKS_RELEASE_DELEGATE_ENDPOINT, taskIdParamSchema),
    validateContractJson(TASKS_RELEASE_DELEGATE_ENDPOINT, releaseDelegateBodySchema),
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
      return contractJson(c, TASKS_RELEASE_DELEGATE_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(TASKS_CANCEL_DELEGATE_ENDPOINT),
    validateContractParam(TASKS_CANCEL_DELEGATE_ENDPOINT, taskIdParamSchema),
    validateContractJson(TASKS_CANCEL_DELEGATE_ENDPOINT, cancelTaskDelegateBodySchema),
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
      return contractJson(c, TASKS_CANCEL_DELEGATE_ENDPOINT, result);
    },
  );

  router.get(
    v1Subpath(TASKS_SUBTASKS_ENDPOINT),
    validateContractParam(TASKS_SUBTASKS_ENDPOINT, taskIdParamSchema),
    async (c) => {
    const taskId = c.req.valid("param").id;
    try {
      const subtasks = await services.task.listSubtasks(c.get("principal"), taskId);
      return contractJson(c, TASKS_SUBTASKS_ENDPOINT, { subtasks });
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
