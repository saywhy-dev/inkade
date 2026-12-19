import type { Hono } from "hono";
import {
  asUserId,
  completeFocusSessionInputSchema,
  createTaskReminderInputSchema,
  focusSessionIdParamSchema,
  taskIdParamSchema,
  taskReminderIdParamSchema,
} from "@inkade/core";
import {
  FOCUS_SESSIONS_STOP_ENDPOINT,
  TASK_ASSIGNMENTS_ASSIGN_ENDPOINT,
  TASK_ASSIGNMENTS_LIST_ENDPOINT,
  TASK_ASSIGNMENTS_UNASSIGN_ENDPOINT,
  TASK_FOCUS_SESSIONS_LIST_ENDPOINT,
  TASK_FOCUS_SESSIONS_START_ENDPOINT,
  TASK_REMINDERS_CLAIM_DUE_ENDPOINT,
  TASK_REMINDERS_CREATE_ENDPOINT,
  TASK_REMINDERS_DELETE_ENDPOINT,
  TASK_REMINDERS_LIST_ENDPOINT,
} from "@inkade/core/contracts";
import {
  assignTaskBodySchema,
  claimDueRemindersBodySchema,
  deleteTaskReminderQuerySchema,
  startFocusSessionBodySchema,
  unassignTaskBodySchema,
} from "@inkade/core/validators";
import type { InkadeServices } from "../../services/index.ts";
import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  contractJson,
  validateContractJson,
  validateContractParam,
  validateContractQuery,
  v1Subpath,
} from "../contract-route.ts";
import { restWriteCommand } from "./write-command.ts";

/**
 * Task sub-resource writes. Mutations that append `sync_changelog` rows (reminders, focus
 * sessions, assignments, and `claimDue` when reminders are claimed or expired) emit a `sync.poke`.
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
      mutatesSync: (_input, _prepared, output) => output.mutatedSync,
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
      mutatesSync: true,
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
    v1Subpath(TASK_REMINDERS_CLAIM_DUE_ENDPOINT),
    validateContractJson(TASK_REMINDERS_CLAIM_DUE_ENDPOINT, claimDueRemindersBodySchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.claimDue,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, TASK_REMINDERS_CLAIM_DUE_ENDPOINT, { reminders: result.reminders });
    },
  );

  router.get(
    v1Subpath(TASK_REMINDERS_LIST_ENDPOINT),
    validateContractParam(TASK_REMINDERS_LIST_ENDPOINT, taskIdParamSchema),
    async (c) => {
    const taskId = c.req.valid("param").id;
    try {
      const reminders = await services.task.listReminders(c.get("principal"), taskId);
      return contractJson(c, TASK_REMINDERS_LIST_ENDPOINT, { reminders });
    } catch (err) {
      rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
    }
  });

  router.post(
    v1Subpath(TASK_REMINDERS_CREATE_ENDPOINT),
    validateContractParam(TASK_REMINDERS_CREATE_ENDPOINT, taskIdParamSchema),
    validateContractJson(TASK_REMINDERS_CREATE_ENDPOINT, createTaskReminderInputSchema),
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
        return contractJson(c, TASK_REMINDERS_CREATE_ENDPOINT, result, 201);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
      }
    },
  );

  router.delete(
    v1Subpath(TASK_REMINDERS_DELETE_ENDPOINT),
    validateContractParam(TASK_REMINDERS_DELETE_ENDPOINT, taskReminderIdParamSchema),
    validateContractQuery(TASK_REMINDERS_DELETE_ENDPOINT, deleteTaskReminderQuerySchema),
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
        return contractJson(c, TASK_REMINDERS_DELETE_ENDPOINT, result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Task reminder "${reminderId}" not found`);
      }
    },
  );

  router.get(
    v1Subpath(TASK_FOCUS_SESSIONS_LIST_ENDPOINT),
    validateContractParam(TASK_FOCUS_SESSIONS_LIST_ENDPOINT, taskIdParamSchema),
    async (c) => {
      const taskId = c.req.valid("param").id;
      try {
        const sessions = await services.task.listFocusSessions(c.get("principal"), taskId);
        return contractJson(c, TASK_FOCUS_SESSIONS_LIST_ENDPOINT, { sessions });
      } catch (err) {
        rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
      }
    },
  );

  router.post(
    v1Subpath(TASK_FOCUS_SESSIONS_START_ENDPOINT),
    validateContractParam(TASK_FOCUS_SESSIONS_START_ENDPOINT, taskIdParamSchema),
    validateContractJson(TASK_FOCUS_SESSIONS_START_ENDPOINT, startFocusSessionBodySchema),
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
        return contractJson(c, TASK_FOCUS_SESSIONS_START_ENDPOINT, result, 201);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
      }
    },
  );

  router.post(
    v1Subpath(FOCUS_SESSIONS_STOP_ENDPOINT),
    validateContractParam(FOCUS_SESSIONS_STOP_ENDPOINT, focusSessionIdParamSchema),
    validateContractJson(FOCUS_SESSIONS_STOP_ENDPOINT, completeFocusSessionInputSchema),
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
        return contractJson(c, FOCUS_SESSIONS_STOP_ENDPOINT, result);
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

  router.get(
    v1Subpath(TASK_ASSIGNMENTS_LIST_ENDPOINT),
    validateContractParam(TASK_ASSIGNMENTS_LIST_ENDPOINT, taskIdParamSchema),
    async (c) => {
    const taskId = c.req.valid("param").id;
    try {
      const assignments = await services.task.listAssignments(c.get("principal"), taskId);
      return contractJson(c, TASK_ASSIGNMENTS_LIST_ENDPOINT, { assignments });
    } catch (err) {
      rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
    }
  });

  router.post(
    v1Subpath(TASK_ASSIGNMENTS_ASSIGN_ENDPOINT),
    validateContractParam(TASK_ASSIGNMENTS_ASSIGN_ENDPOINT, taskIdParamSchema),
    validateContractJson(TASK_ASSIGNMENTS_ASSIGN_ENDPOINT, assignTaskBodySchema),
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
        return contractJson(c, TASK_ASSIGNMENTS_ASSIGN_ENDPOINT, result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
      }
    },
  );

  router.post(
    v1Subpath(TASK_ASSIGNMENTS_UNASSIGN_ENDPOINT),
    validateContractParam(TASK_ASSIGNMENTS_UNASSIGN_ENDPOINT, taskIdParamSchema),
    validateContractJson(TASK_ASSIGNMENTS_UNASSIGN_ENDPOINT, unassignTaskBodySchema),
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
        return contractJson(c, TASK_ASSIGNMENTS_UNASSIGN_ENDPOINT, result);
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
