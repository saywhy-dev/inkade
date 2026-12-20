import { describe, expect, test } from "bun:test";
import {
  asBridgeSessionId,
  asCalendarSubId,
  asTaskAssignmentId,
  asTaskId,
  asThreadBindingId,
  asWorkflowStateId,
} from "../ids.ts";
import {
  appendThreadActivityBodySchema,
  assignTaskBodySchema,
  calendarIcsFeedRouteQuerySchema,
  calendarScheduleOverviewRouteQuerySchema,
  calendarSubParamSchema,
  cancelTaskDelegateBodySchema,
  cancelThreadBindingBodySchema,
  claimDueRemindersBodySchema,
  completeTaskBodySchema,
  deleteTaskReminderQuerySchema,
  listCommentThreadsRouteQuerySchema,
  listTasksRouteQuerySchema,
  releaseDelegateBodySchema,
  releaseThreadBindingBodySchema,
  reorderTaskBodySchema,
  reorderWorkflowStatesBodySchema,
  replyEntityCommentBodySchema,
  requestHumanDecisionBodySchema,
  startFocusSessionBodySchema,
  unassignTaskBodySchema,
} from "./index.ts";

describe("@inkade/core/validators Slice B (tasks, calendar, collaboration, workflows)", () => {
  test("tasks route schemas validate query/body transforms and defaults", () => {
    expect(
      listTasksRouteQuerySchema.parse({
        includeCompleted: "true",
        includeTrashed: "false",
        limit: "25",
      }),
    ).toMatchObject({
      includeCompleted: true,
      includeTrashed: false,
      limit: 25,
    });
    expect(listTasksRouteQuerySchema.safeParse({ offset: 0 }).success).toBe(false);
    expect(listTasksRouteQuerySchema.parse({}).includeCompleted).toBeUndefined();

    expect(completeTaskBodySchema.parse({})).toEqual({ completed: true });
    expect(completeTaskBodySchema.parse({ completed: false, expectedVersion: 2 })).toEqual({
      completed: false,
      expectedVersion: 2,
    });
    expect(completeTaskBodySchema.safeParse({ expectedVersion: 0 }).success).toBe(false);

    expect(
      reorderTaskBodySchema.parse({ orderKey: "a0", parentTaskId: "tsk_1", expectedVersion: 1 }),
    ).toEqual({ orderKey: "a0", parentTaskId: asTaskId("tsk_1"), expectedVersion: 1 });
    expect(reorderTaskBodySchema.safeParse({ orderKey: "!" }).success).toBe(false);

    expect(releaseDelegateBodySchema.parse({ reason: "handed back" })).toEqual({
      reason: "handed back",
    });
    expect(releaseDelegateBodySchema.safeParse({ reason: "   " }).success).toBe(false);

    expect(cancelTaskDelegateBodySchema.parse({ force: true })).toMatchObject({
      revertToPriorStatus: true,
      force: true,
    });
    expect(
      cancelTaskDelegateBodySchema.parse({
        reason: "stop",
        revertToPriorStatus: false,
        force: true,
        expectedVersion: 3,
      }),
    ).toEqual({
      reason: "stop",
      revertToPriorStatus: false,
      force: true,
      expectedVersion: 3,
    });
  });

  test("task tracking schemas validate focus sessions, reminders and assignments", () => {
    expect(startFocusSessionBodySchema.parse({})).toEqual({ mode: "pomodoro" });
    expect(
      startFocusSessionBodySchema.parse({
        taskId: "tsk_1",
        mode: "deep_work",
        plannedMinutes: 45,
        note: "flow",
      }),
    ).toEqual({ taskId: asTaskId("tsk_1"), mode: "deep_work", plannedMinutes: 45, note: "flow" });

    expect(claimDueRemindersBodySchema.parse(undefined)).toEqual({});
    expect(claimDueRemindersBodySchema.parse({})).toEqual({});
    expect(
      claimDueRemindersBodySchema.parse({ asOfIso: "2026-01-01T00:00:00.000Z" }),
    ).toEqual({ asOfIso: "2026-01-01T00:00:00.000Z" });
    expect(claimDueRemindersBodySchema.safeParse({ asOfIso: "not-iso" }).success).toBe(false);

    expect(assignTaskBodySchema.parse({ assigneeId: "usr_1", bindingId: "bnd_1" })).toEqual({
      assigneeId: "usr_1",
      bindingId: asThreadBindingId("bnd_1"),
    });
    expect(assignTaskBodySchema.parse({ assigneeId: null, bindingId: null })).toEqual({
      assigneeId: null,
      bindingId: null,
    });
    expect(assignTaskBodySchema.safeParse({ assigneeId: "   " }).success).toBe(false);

    expect(deleteTaskReminderQuerySchema.parse({ taskId: "tsk_1" })).toEqual({ taskId: asTaskId("tsk_1") });
    expect(deleteTaskReminderQuerySchema.parse({})).toEqual({});
    expect(deleteTaskReminderQuerySchema.safeParse({ taskId: "bad" }).success).toBe(false);

    expect(
      unassignTaskBodySchema.parse({
        assignmentId: "tas_1",
        releaseDelegate: true,
        reason: "reassigned",
        expectedVersion: 2,
      }),
    ).toEqual({
      assignmentId: asTaskAssignmentId("tas_1"),
      releaseDelegate: true,
      reason: "reassigned",
      expectedVersion: 2,
    });
    expect(unassignTaskBodySchema.safeParse({ reason: "unknown" }).success).toBe(false);
  });

  test("calendar route query validators coerce boolean strings and reject non-boolean values", () => {
    expect(calendarSubParamSchema.parse({ subscriptionId: "csub_1" })).toEqual({
      subscriptionId: asCalendarSubId("csub_1"),
    });
    expect(calendarSubParamSchema.safeParse({ subscriptionId: "bad" }).success).toBe(false);

    expect(
      calendarScheduleOverviewRouteQuerySchema.parse({
        start: "2026-01-01",
        end: "2026-01-31",
        includeCompleted: "true",
      }),
    ).toMatchObject({ includeCompleted: true });
    expect(
      calendarScheduleOverviewRouteQuerySchema.parse({
        start: "2026-01-01",
        end: "2026-01-31",
        includeCompleted: "false",
      }),
    ).toMatchObject({ includeCompleted: false });
    expect(
      calendarScheduleOverviewRouteQuerySchema.parse({
        start: "2026-01-01",
        end: "2026-01-31",
        includeCompleted: true,
      }),
    ).toMatchObject({ includeCompleted: true });
    expect(
      calendarScheduleOverviewRouteQuerySchema.safeParse({
        start: "2026-01-01",
        end: "2026-01-31",
        includeCompleted: "yes",
      }).success,
    ).toBe(false);

    expect(calendarIcsFeedRouteQuerySchema.parse({ includeCompleted: "true" })).toMatchObject({
      includeCompleted: true,
    });
    expect(calendarIcsFeedRouteQuerySchema.parse({ includeCompleted: "false" })).toMatchObject({
      includeCompleted: false,
    });
    expect(calendarIcsFeedRouteQuerySchema.parse({})).toEqual({});
    expect(calendarIcsFeedRouteQuerySchema.safeParse({ includeCompleted: "yes" }).success).toBe(
      false,
    );
    expect(calendarIcsFeedRouteQuerySchema.safeParse({ start: "invalid" }).success).toBe(false);
  });

  test("workflow and comment thread validators honor defaults and reject empty inputs", () => {
    expect(reorderWorkflowStatesBodySchema.parse({ stateIds: ["wst_1", "wst_2"] })).toEqual({
      stateIds: [asWorkflowStateId("wst_1"), asWorkflowStateId("wst_2")],
    });
    expect(reorderWorkflowStatesBodySchema.safeParse({ stateIds: [] }).success).toBe(false);

    expect(
      listCommentThreadsRouteQuerySchema.parse({ targetType: "task", targetId: "tsk_1" }),
    ).toEqual({ targetType: "task", targetId: "tsk_1", status: "all" });
    expect(
      listCommentThreadsRouteQuerySchema.parse({
        targetType: "document",
        targetId: "doc_1",
        status: "resolved",
      }),
    ).toEqual({ targetType: "document", targetId: "doc_1", status: "resolved" });
    expect(
      listCommentThreadsRouteQuerySchema.safeParse({ targetType: "task", targetId: "  " }).success,
    ).toBe(false);
  });

  test("replyEntityCommentBodySchema accepts mention/bridge binding fields and rejects empty bodyMarkdown", () => {
    expect(
      replyEntityCommentBodySchema.parse({
        bodyMarkdown: "  @agent please check  ",
        authorType: "human",
        authorName: "Owner",
        bindingId: "bnd_1",
        mentionBindingId: "bnd_2",
        bridgeSessionId: "bgs_1",
      }),
    ).toEqual({
      bodyMarkdown: "@agent please check",
      authorType: "human",
      authorName: "Owner",
      bindingId: asThreadBindingId("bnd_1"),
      mentionBindingId: asThreadBindingId("bnd_2"),
      bridgeSessionId: asBridgeSessionId("bgs_1"),
    });
    expect(
      replyEntityCommentBodySchema.parse({
        bodyMarkdown: "ok",
        mentionBindingId: null,
        bridgeSessionId: null,
      }),
    ).toEqual({ bodyMarkdown: "ok", mentionBindingId: null, bridgeSessionId: null });
    for (const invalid of ["", "   ", undefined]) {
      expect(replyEntityCommentBodySchema.safeParse({ bodyMarkdown: invalid }).success).toBe(false);
    }
  });

  test("thread binding activity/release/cancel validators enforce strict field constraints", () => {
    expect(
      appendThreadActivityBodySchema.parse({
        kind: "thought",
        summary: "Checking the kernel",
        meta: { attempt: 1 },
      }),
    ).toEqual({ kind: "thought", summary: "Checking the kernel", meta: { attempt: 1 } });
    expect(
      appendThreadActivityBodySchema.parse({
        id: "stp_1",
        kind: "action",
        summary: "Ran tests",
        createdAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toMatchObject({ id: "stp_1", kind: "action", summary: "Ran tests" });
    expect(
      appendThreadActivityBodySchema.safeParse({ kind: "invalid", summary: "x" }).success,
    ).toBe(false);

    expect(
      releaseThreadBindingBodySchema.parse({
        status: "completed",
        lastSummary: null,
        releasedAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toEqual({
      status: "completed",
      lastSummary: null,
      releasedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(releaseThreadBindingBodySchema.safeParse({ status: "unknown" }).success).toBe(false);

    expect(
      cancelThreadBindingBodySchema.parse({
        reason: "user stopped",
        lastSummary: "partial summary",
        force: true,
      }),
    ).toEqual({ reason: "user stopped", lastSummary: "partial summary", force: true });
    for (const invalid of [
      { reason: "" },
      { reason: "   " },
      { reason: "x".repeat(501) },
      { lastSummary: "   " },
      { force: "yes" },
    ]) {
      expect(cancelThreadBindingBodySchema.safeParse(invalid).success).toBe(false);
    }
  });

  test("requestHumanDecisionBodySchema accepts OpenEntityType (including custom:*) and enforces bounds", () => {
    expect(
      requestHumanDecisionBodySchema.parse({
        targetType: "custom:vendor_ticket",
        targetId: "obj_123",
        question: "Approve vendor invoice?",
        context: "Monthly bill",
        options: ["Approve", "Hold"],
      }),
    ).toEqual({
      targetType: "custom:vendor_ticket",
      targetId: "obj_123",
      question: "Approve vendor invoice?",
      context: "Monthly bill",
      options: ["Approve", "Hold"],
      urgency: "normal",
    });

    expect(
      requestHumanDecisionBodySchema.parse({
        bindingId: "bnd_1",
        question: "Proceed with release?",
        urgency: "high",
      }),
    ).toEqual({
      bindingId: asThreadBindingId("bnd_1"),
      question: "Proceed with release?",
      urgency: "high",
    });

    for (const invalid of [
      { targetType: "bogus_type", targetId: "obj_1", question: "q" },
      { targetType: "custom:BadCase", targetId: "obj_1", question: "q" },
      { bindingId: "bad_bnd", question: "q" },
      { question: "   " },
      { question: "q", options: [] },
      { question: "q", options: Array.from({ length: 9 }, (_, i) => `opt_${i}`) },
      { question: "q", urgency: "urgent" },
    ]) {
      expect(requestHumanDecisionBodySchema.safeParse(invalid).success).toBe(false);
    }
  });
});
