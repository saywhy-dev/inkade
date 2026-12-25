import { afterEach, describe, expect, test } from "bun:test";
import { asWorkflowStateId } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  cleanupAllTestServers,
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";
import type { AuditService } from "../audit-service.ts";
import { batchUpdateTasksOp, deleteTaskOp } from "./batch-reschedule.ts";

afterEach(cleanupAllTestServers);
registerAutoCleanup();

describe("task batch-reschedule mutation hardening", () => {
  test("validates statusId, spawns recurring child with reporterId, and sets recordImmediately only for >1 records", async () => {
    const harness = await createTestApp({
      prefix: "inkade-batch-resched-mut-",
      inMemory: true,
      seedMode: "structure_only",
    });
    const { kernel, sseHub } = harness.instance;
    const owner = makeOwnerPrincipal();
    if (owner.kind !== "user") throw new Error("Expected user principal");
    const ws = owner.workspaceId;
    const states = await kernel.work.listWorkflowStates(ws);
    const doneState = states.find((s) => s.category === "completed");
    const todoState = states.find((s) => s.category === "unstarted" || s.category === "backlog");
    expect(doneState).toBeDefined();
    expect(todoState).toBeDefined();

    const auditCalls: Array<{
      readonly action: string;
      readonly reversible: boolean;
      readonly recordImmediately?: boolean | undefined;
      readonly undoPayload?: unknown;
    }> = [];
    const auditService = {
      captureOrRecord: (_principal: unknown, input: (typeof auditCalls)[number]) => {
        auditCalls.push({
          action: input.action,
          reversible: input.reversible,
          recordImmediately: input.recordImmediately,
          undoPayload: input.undoPayload,
        });
        return Promise.resolve(null);
      },
      recordCapturedEvent: (_principal: unknown, input: (typeof auditCalls)[number]) => {
        auditCalls.push({
          action: input.action,
          reversible: input.reversible,
          recordImmediately: true,
          undoPayload: input.undoPayload,
        });
        return Promise.resolve(null);
      },
    } as unknown as AuditService;

    const deps = { kernel, sseHub, auditService };

    const t1 = await kernel.work.createTask(ws, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Single non-recurring",
      statusId: todoState!.id,
    });
    const t2 = await kernel.work.createTask(ws, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Recurring task",
      statusId: todoState!.id,
      dueDate: "2026-12-20",
      recurrenceRule: "FREQ=DAILY",
    });

    // L72: missing statusId throws NOT_FOUND.
    await expectInkadeError(
      batchUpdateTasksOp(deps, owner, {
        taskIds: [t1.id],
        statusId: asWorkflowStateId("wst_missing_state_xyz"),
      }),
      { code: "NOT_FOUND" },
    );

    // L127 & L140: single non-recurring update has recordImmediately !== true and reversible === true.
    auditCalls.length = 0;
    const single = await batchUpdateTasksOp(deps, owner, {
      taskIds: [t1.id],
      statusId: todoState!.id,
      priority: "p1",
    });
    expect(single.updatedCount).toBe(1);
    expect(auditCalls).toHaveLength(1);
    expect(auditCalls[0]?.recordImmediately).toBeUndefined();
    expect(auditCalls[0]?.reversible).toBe(true);
    expect(auditCalls[0]?.undoPayload).toBeDefined();

    // L79 & L95 & L127: completing recurring task spawns child with user reporterId and records immediately.
    auditCalls.length = 0;
    const recur = await batchUpdateTasksOp(deps, owner, {
      taskIds: [t2.id],
      statusId: doneState!.id,
    });
    expect(recur.updatedCount).toBe(1);
    const allTasks = await kernel.work.listTasks(ws, { spaceId: DEFAULT_SPACE_IDS.research });
    const spawned = allTasks.tasks.find((t) => t.id !== t1.id && t.id !== t2.id);
    expect(spawned).toBeDefined();
    expect(spawned?.reporterId).toBe(owner.userId);
    expect(auditCalls.length).toBe(2);
    expect(auditCalls.every((c) => c.recordImmediately === true)).toBe(true);

    // L219/L238/L250: soft delete vs hard delete audit contract.
    auditCalls.length = 0;
    const soft = await deleteTaskOp(deps, owner, t1.id, { hard: false });
    expect(soft).toEqual({ deleted: true, hard: false, id: t1.id });
    expect(auditCalls[0]?.action).toBe("task.trash");
    expect(auditCalls[0]?.reversible).toBe(true);
    expect(auditCalls[0]?.undoPayload).toBeDefined();

    auditCalls.length = 0;
    const hard = await deleteTaskOp(deps, owner, t1.id, { hard: true });
    expect(hard).toEqual({ deleted: true, hard: true, id: t1.id });
    expect(auditCalls[0]?.action).toBe("task.hard_delete");
    expect(auditCalls[0]?.reversible).toBe(false);
    expect(auditCalls[0]?.undoPayload).toBeUndefined();
  });
});
