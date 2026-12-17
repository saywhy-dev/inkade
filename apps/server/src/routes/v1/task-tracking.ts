import type { Hono } from "hono";
import { z } from "zod";
import {
  asUserId,
  completeFocusSessionInputSchema,
  createFocusSessionInputSchema,
  createTaskReminderInputSchema,
  focusSessionIdParamSchema,
  taskAssignmentIdSchema,
  taskAssignmentReleaseReasonSchema,
  taskIdParamSchema,
  taskIdSchema,
  taskReminderIdParamSchema,
  threadBindingIdSchema,
} from "@inkade/core";
import type { InkadeServices } from "../../services/index.ts";
import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";
import { restWriteCommand } from "./write-command.ts";

const startFocusSessionBodySchema = createFocusSessionInputSchema
  .omit({ taskId: true })
  .extend({ taskId: taskIdSchema.optional() });

const claimDueRemindersBodySchema = z
  .object({
    asOfIso: z.string().datetime().optional(),
    catchupSinceIso: z.string().datetime().optional(),
  })
  .default({});

const assignTaskBodySchema = z.object({
  assigneeId: z.string().trim().min(1).max(128).nullable().optional(),
  bindingId: threadBindingIdSchema.nullable().optional(),
  expectedVersion: z.number().int().positive().optional(),
});

const deleteTaskReminderQuerySchema = z.object({
  taskId: taskIdSchema.optional(),
});

const unassignTaskBodySchema = z.object({
  assignmentId: taskAssignmentIdSchema.optional(),
  releaseDelegate: z.boolean().optional(),
  reason: taskAssignmentReleaseReasonSchema.optional(),
  expectedVersion: z.number().int().positive().optional(),
});

/**
 * Task sub-resource writes. Mutations addressed through `/tasks/:id/*` keep the historical
 * "task write" sync signal; standalone reminder/focus-session endpoints never poked peers.
 */
function createTaskTrackingRouteCommands(services: InkadeServices) {
  const { task } = services;

  return {
    claimDue: restWriteCommand<
      Parameters<InkadeServices["task"]["claimDueReminders"]>[1],
      Awaited<ReturnType<InkadeServices["task"]["claimDueReminders"]>>
    >({
      kind: "task_reminders.claim_due",
      auditAction: "claim_due_reminders",
      write: (principal, input) => task.claimDueReminders(principal, input),
    }),

    createReminder: restWriteCommand<
      {
        readonly taskId: Parameters<InkadeServices["task"]["createReminder"]>[1];
      } & Parameters<InkadeServices["task"]["createReminder"]>[2],
      { readonly reminder: Awaited<ReturnType<InkadeServices["task"]["createReminder"]>> }
    >({
      kind: "task_reminder.create",
      auditAction: "create_task_reminder",
      mutatesSync: true,
      write: async (principal, input) => {
        const { taskId, ...reminder } = input;
        return { reminder: await task.createReminder(principal, taskId, reminder) };
      },
    }),

    deleteReminder: restWriteCommand<
      {
        readonly reminderId: Parameters<InkadeServices["task"]["deleteReminder"]>[1];
        readonly taskId?: Parameters<InkadeServices["task"]["deleteReminder"]>[2];
      },
      Awaited<ReturnType<InkadeServices["task"]["deleteReminder"]>>
    >({
      kind: "task_reminder.delete",
      auditAction: "delete_task_reminder",
      mutatesSync: true,
      write: (principal, input) => task.deleteReminder(principal, input.reminderId, input.taskId),
    }),

    startFocusSession: restWriteCommand<
      Parameters<InkadeServices["task"]["startFocusSession"]>[1],
      { readonly session: Awaited<ReturnType<InkadeServices["task"]["startFocusSession"]>> }
    >({
      kind: "focus_session.start",
      auditAction: "start_focus_session",
      mutatesSync: true,
      write: async (principal, input) => ({
        session: await task.startFocusSession(principal, input),
      }),
    }),

    completeFocusSession: restWriteCommand<
      {
        readonly sessionId: Parameters<InkadeServices["task"]["completeFocusSession"]>[1];
      } & Parameters<InkadeServices["task"]["completeFocusSession"]>[2],
      { readonly session: Awaited<ReturnType<InkadeServices["task"]["completeFocusSession"]>> }
    >({
      kind: "focus_session.complete",
      auditAction: "complete_focus_session",
      write: async (principal, input) => {
        const { sessionId, ...completion } = input;
        return { session: await task.completeFocusSession(principal, sessionId, completion) };
      },
    }),

    assign: restWriteCommand<
      {
        readonly taskId: Parameters<InkadeServices["task"]["assignTask"]>[1];
      } & Parameters<InkadeServices["task"]["assignTask"]>[2],
      Awaited<ReturnType<InkadeServices["task"]["assignTask"]>>
    >({
      kind: "task.assign",
      auditAction: "assign_task",
      mutatesSync: true,
      write: (principal, input, execCtx) => {
        const { taskId, ...assignment } = input;
        return task.assignTask(principal, taskId, assignment, execCtx);
      },
    }),

    unassign: restWriteCommand<
      {
        readonly taskId: Parameters<InkadeServices["task"]["unassignTask"]>[1];
      } & Parameters<InkadeServices["task"]["unassignTask"]>[2],
      { readonly task: Awaited<ReturnType<InkadeServices["task"]["unassignTask"]>>; readonly released: true }
    >({
      kind: "task.unassign",
      auditAction: "unassign_task",
      mutatesSync: true,
      write: async (principal, input, execCtx) => {
        const { taskId, ...release } = input;
        return { task: await task.unassignTask(principal, taskId, release, execCtx), released: true };
      },
    }),
  };
}

function registerTaskReminderAndFocusRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  const commands = createTaskTrackingRouteCommands(services);
  const { commandPipeline } = services;

  router.post(
    "/task-reminders/claim-due",
    zValidate("json", claimDueRemindersBodySchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.claimDue,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.get("/tasks/:id/reminders", zValidate("param", taskIdParamSchema), async (c) => {
    const taskId = c.req.valid("param").id;
    try {
      const reminders = await services.task.listReminders(c.get("principal"), taskId);
      return c.json({ reminders });
    } catch (err) {
      rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
    }
  });

  router.post(
    "/tasks/:id/reminders",
    zValidate("param", taskIdParamSchema),
    zValidate("json", createTaskReminderInputSchema),
    async (c) => {
      const taskId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.createReminder,
          c.get("principal"),
          {
            ...c.req.valid("json"),
            taskId,
          },
          c.get("execCtx"),
        );
        return c.json(result, 201);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
      }
    },
  );

  router.delete(
    "/task-reminders/:id",
    zValidate("param", taskReminderIdParamSchema),
    zValidate("query", deleteTaskReminderQuerySchema),
    async (c) => {
      const reminderId = c.req.valid("param").id;
      const { taskId } = c.req.valid("query");
      try {
        const result = await commandPipeline.run(
          commands.deleteReminder,
          c.get("principal"),
          { reminderId, ...(taskId !== undefined ? { taskId } : {}) },
          c.get("execCtx"),
        );
        return c.json(result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Task reminder "${reminderId}" not found`);
      }
    },
  );

  router.get(
    "/tasks/:id/focus-sessions",
    zValidate("param", taskIdParamSchema),
    async (c) => {
      const taskId = c.req.valid("param").id;
      try {
        const sessions = await services.task.listFocusSessions(c.get("principal"), taskId);
        return c.json({ sessions });
      } catch (err) {
        rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
      }
    },
  );

  router.post(
    "/tasks/:id/focus-sessions",
    zValidate("param", taskIdParamSchema),
    zValidate("json", startFocusSessionBodySchema),
    async (c) => {
      const taskId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.startFocusSession,
          c.get("principal"),
          {
            ...c.req.valid("json"),
            taskId,
          },
          c.get("execCtx"),
        );
        return c.json(result, 201);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
      }
    },
  );

  router.post(
    "/focus-sessions/:id/stop",
    zValidate("param", focusSessionIdParamSchema),
    zValidate("json", completeFocusSessionInputSchema),
    async (c) => {
      const sessionId = c.req.valid("param").id;
      try {
        const result = await commandPipeline.run(
          commands.completeFocusSession,
          c.get("principal"),
          {
            sessionId,
            ...c.req.valid("json"),
          },
          c.get("execCtx"),
        );
        return c.json(result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Focus session "${sessionId}" not found`);
      }
    },
  );
}

function registerTaskAssignmentRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  const commands = createTaskTrackingRouteCommands(services);
  const { commandPipeline } = services;

  router.get("/tasks/:id/assignments", zValidate("param", taskIdParamSchema), async (c) => {
    const taskId = c.req.valid("param").id;
    try {
      const assignments = await services.task.listAssignments(c.get("principal"), taskId);
      return c.json({ assignments });
    } catch (err) {
      rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
    }
  });

  router.post(
    "/tasks/:id/assignments",
    zValidate("param", taskIdParamSchema),
    zValidate("json", assignTaskBodySchema),
    async (c) => {
      const taskId = c.req.valid("param").id;
      const body = c.req.valid("json");
      try {
        const result = await commandPipeline.run(
          commands.assign,
          c.get("principal"),
          {
            taskId,
            ...(body.assigneeId !== undefined
              ? { assigneeId: body.assigneeId === null ? null : asUserId(body.assigneeId) }
              : {}),
            ...(body.bindingId != null ? { bindingId: body.bindingId } : {}),
            ...(body.expectedVersion !== undefined
              ? { expectedVersion: body.expectedVersion }
              : {}),
          },
          c.get("execCtx"),
        );
        return c.json(result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
      }
    },
  );

  router.post(
    "/tasks/:id/unassign",
    zValidate("param", taskIdParamSchema),
    zValidate("json", unassignTaskBodySchema),
    async (c) => {
      const taskId = c.req.valid("param").id;
      const body = c.req.valid("json");
      try {
        const result = await commandPipeline.run(
          commands.unassign,
          c.get("principal"),
          {
            ...body,
            taskId,
          },
          c.get("execCtx"),
        );
        return c.json(result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
      }
    },
  );
}

export function registerTaskTrackingRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  registerTaskReminderAndFocusRoutes(router, services);
  registerTaskAssignmentRoutes(router, services);
}
