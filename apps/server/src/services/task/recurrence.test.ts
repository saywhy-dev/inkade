import { describe, expect, test } from "bun:test";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { reconcileTaskRecurrenceOnUpdate } from "./recurrence.ts";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";

registerAutoCleanup();

describe("reconcileTaskRecurrenceOnUpdate timezone anchoring (M-P1-38)", () => {
  test("anchors completion recurrence using task.timezone rather than server UTC date", async () => {
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-task-recurrence-tz-",
    });
    const owner = makeOwnerPrincipal();

    // Completed at 2026-06-14T16:30:00.000Z = 2026-06-15 00:30 in Asia/Shanghai (+08:00).
    // Next daily instance MUST be 2026-06-16 (not 2026-06-15 from UTC).
    const shanghaiTask = await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Morning checklist Shanghai",
      scheduledDate: "2026-06-10",
      timezone: "Asia/Shanghai",
      recurrenceRule: "daily",
      recurrenceMode: "completion",
    });
    const shanghaiCompleted = await instance.kernel.withTx(() =>
      instance.kernel.work.updateTask(
        DEFAULT_WORKSPACE_ID,
        shanghaiTask.id,
        {},
        { completedAt: "2026-06-14T16:30:00.000Z" },
      ),
    );
    const shanghaiRec = await instance.kernel.withTx(() =>
      reconcileTaskRecurrenceOnUpdate(
        instance.kernel,
        DEFAULT_WORKSPACE_ID,
        shanghaiTask,
        shanghaiCompleted,
        null,
      ),
    );
    expect(shanghaiRec.spawnedTask?.scheduledDate).toBe("2026-06-16");

    // Completed at 2026-06-15T03:30:00.000Z = 2026-06-14 20:30 in America/Los_Angeles (-07:00).
    // Next daily instance MUST be 2026-06-15 (not 2026-06-16 from UTC).
    const laTask = await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Evening checklist LA",
      scheduledDate: "2026-06-10",
      timezone: "America/Los_Angeles",
      recurrenceRule: "daily",
      recurrenceMode: "completion",
    });
    const laCompleted = await instance.kernel.withTx(() =>
      instance.kernel.work.updateTask(
        DEFAULT_WORKSPACE_ID,
        laTask.id,
        {},
        { completedAt: "2026-06-15T03:30:00.000Z" },
      ),
    );
    const laRec = await instance.kernel.withTx(() =>
      reconcileTaskRecurrenceOnUpdate(
        instance.kernel,
        DEFAULT_WORKSPACE_ID,
        laTask,
        laCompleted,
        null,
      ),
    );
    expect(laRec.spawnedTask?.scheduledDate).toBe("2026-06-15");
  });
});
