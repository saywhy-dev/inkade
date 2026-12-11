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

const startFocusSessionBodySchema = createFocusSessionInputSchema
  .omit({ taskId: true })
  .extend({ taskId: taskIdSchema.optional() });

const assignTaskBodySchema = z.object({
  assigneeId: z.string().trim().min(1).max(128).nullable().optional(),
  bindingId: threadBindingIdSchema.nullable().optional(),
  expectedVersion: z.number().int().positive().optional(),
});

const unassignTaskBodySchema = z.object({
  assignmentId: taskAssignmentIdSchema.optional(),
  releaseDelegate: z.boolean().optional(),
  reason: taskAssignmentReleaseReasonSchema.optional(),
  expectedVersion: z.number().int().positive().optional(),
});

function registerTaskReminderAndFocusRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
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
        const reminder = await services.task.createReminder(
          c.get("principal"),
          taskId,
          c.req.valid("json"),
        );
        return c.json({ reminder }, 201);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Task "${taskId}" not found`);
      }
    },
  );

  router.delete(
    "/task-reminders/:id",
    zValidate("param", taskReminderIdParamSchema),
    async (c) => {
      const reminderId = c.req.valid("param").id;
      try {
        const result = await services.task.deleteReminder(c.get("principal"), reminderId);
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
        const session = await services.task.startFocusSession(c.get("principal"), {
          ...c.req.valid("json"),
          taskId,
        });
        return c.json({ session }, 201);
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
        const session = await services.task.completeFocusSession(
          c.get("principal"),
          sessionId,
          c.req.valid("json"),
        );
        return c.json({ session });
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
        const result = await services.task.assignTask(
          c.get("principal"),
          taskId,
          {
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
        const task = await services.task.unassignTask(
          c.get("principal"),
          taskId,
          body,
          c.get("execCtx"),
        );
        return c.json({ task, released: true });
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
