import { describe, expect, test } from "bun:test";
import {
  asSpaceId,
  asTaskId,
  asThreadBindingId,
  asWorkflowStateId,
  asWorkspaceId,
  isTaskCompleted,
  type TaskRecord,
} from "@inkade/core";
import { enUS, zhCN } from "@inkade/i18n";
import {
  buildQuickSchedulePatch,
  classifyTaskDateTone,
  computeNextWeekIsoDate,
  computeTomorrowIsoDate,
  isTaskRecordDone,
  resolveTaskRowMicroIndicators,
} from "./task-helpers.ts";
import { buildLocalVaultTaskUpsertInput } from "./useMobileTaskActions.ts";

function makeTask(overrides: {
  readonly descriptionMarkdown?: string | undefined;
  readonly recurrenceRule?: string | null | undefined;
  readonly delegatedBindingId?: ReturnType<typeof asThreadBindingId> | null | undefined;
  readonly completedAt?: string | null | undefined;
} = {}): TaskRecord {
  return {
    id: asTaskId("tsk_1"),
    workspaceId: asWorkspaceId("ws_1"),
    spaceId: asSpaceId("spc_1"),
    projectId: null,
    milestoneId: null,
    parentTaskId: null,
    treeDepth: 0,
    sequenceNumber: 1,
    taskKey: "ENG-1",
    orderKey: "a0",
    title: "Ship polish",
    descriptionMarkdown: overrides.descriptionMarkdown ?? "",
    descriptionText: overrides.descriptionMarkdown ?? "",
    statusId: asWorkflowStateId("wst_1"),
    cancelRevertStatusId: null,
    priority: "none",
    assigneeId: null,
    delegatedBindingId: overrides.delegatedBindingId ?? null,
    reporterId: null,
    estimate: null,
    scheduledDate: null,
    scheduledSlot: null,
    scheduledStartMin: null,
    durationMin: null,
    dueDate: null,
    dueTimeMin: null,
    timezone: "UTC",
    recurrenceRule: overrides.recurrenceRule ?? null,
    recurrenceMode: "schedule",
    spawnedNextTaskId: null,
    sourceKind: "native",
    trustTier: "owner_authored",
    properties: null,
    tags: [],
    version: 1,
    completedAt: overrides.completedAt ?? null,
    canceledAt: null,
    trashedAt: null,
    createdAt: "2026-12-08T00:00:00.000Z",
    updatedAt: "2026-12-08T00:00:00.000Z",
  };
}

describe("Tasks visual date tone & row micro-indicator classification", () => {
  test("classifies overdue, today, upcoming, none, and completed past-date tasks cleanly", () => {
    const todayIso = "2026-12-07";

    expect(classifyTaskDateTone(null, todayIso, false)).toBe("none");
    expect(classifyTaskDateTone("2026-12-06", todayIso, false)).toBe("overdue");
    expect(classifyTaskDateTone("2026-12-07", todayIso, false)).toBe("today");
    expect(classifyTaskDateTone("2026-12-08", todayIso, false)).toBe("upcoming");

    // Completed tasks from past dates should not flash red as overdue.
    expect(classifyTaskDateTone("2026-12-05", todayIso, true)).toBe("upcoming");
    expect(classifyTaskDateTone("2026-12-07", todayIso, true)).toBe("today");
  });

  test("resolves compact trailing micro-indicators capped at 2 glyphs and completion status", () => {
    expect(resolveTaskRowMicroIndicators(makeTask())).toEqual([]);
    expect(
      resolveTaskRowMicroIndicators(
        makeTask({
          descriptionMarkdown: "Context note",
          recurrenceRule: "daily",
          delegatedBindingId: asThreadBindingId("bnd_1"),
        }),
      ),
    ).toEqual(["note", "recurrence"]);
    expect(
      resolveTaskRowMicroIndicators(makeTask({ delegatedBindingId: asThreadBindingId("bnd_1") })),
    ).toEqual(["delegate"]);
    expect(resolveTaskRowMicroIndicators(makeTask({ descriptionMarkdown: "   " }))).toEqual([]);
    expect(isTaskRecordDone(makeTask(), { category: "completed" })).toBe(true);
    expect(isTaskRecordDone(makeTask(), { category: "started" })).toBe(false);
  });
});

describe("Tasks quick-action date helpers stay orthogonal to dueDate", () => {
  test("schedule patches carry only scheduling fields and never dueDate", () => {
    const scheduled = buildQuickSchedulePatch(
      { scheduledStartMin: 10 * 60, durationMin: 45 },
      "2026-12-09",
    );
    expect(scheduled).toEqual({
      scheduledDate: "2026-12-09",
      scheduledStartMin: 10 * 60,
      durationMin: 45,
    });
    expect(Object.keys(scheduled)).not.toContain("dueDate");

    const unscheduled = buildQuickSchedulePatch(
      { scheduledStartMin: 10 * 60, durationMin: 45 },
      null,
    );
    expect(unscheduled).toEqual({
      scheduledDate: null,
      scheduledEndDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
    });
    expect(Object.keys(unscheduled)).not.toContain("dueDate");
    expect(Object.keys(unscheduled)).not.toContain("dueTimeMin");
  });

  test("computes tomorrow and next-week preset dates relative to today", () => {
    // 2026-12-08 is a Tuesday; next week resolves to the coming Monday 2026-12-14.
    expect(computeTomorrowIsoDate("2026-12-08")).toBe("2026-12-09");
    expect(computeNextWeekIsoDate("2026-12-08")).toBe("2026-12-14");
  });
});

describe("Tasks zero-task empty state copy", () => {
  test("stays symmetric across zh-CN and en-US with a distinct description and CTA", () => {
    expect(zhCN.mobile.library.tasksEmpty.trim().length).toBeGreaterThan(0);
    expect(enUS.mobile.library.tasksEmpty.trim().length).toBeGreaterThan(0);
    for (const key of ["emptyDescription", "emptyCreateCta"] as const) {
      expect(zhCN.mobile.tasks[key].trim().length).toBeGreaterThan(0);
      expect(enUS.mobile.tasks[key].trim().length).toBeGreaterThan(0);
    }
    expect(enUS.mobile.tasks.emptyDescription).not.toBe(enUS.mobile.tasks.emptyCreateCta);
  });
});

describe("EXT-42: buildLocalVaultTaskUpsertInput keeps completedAt aligned with statusId", () => {
  test("sets ISO completedAt on done/completed status, clears on open status, honors explicit completedAt, and matches isTaskCompleted", () => {
    const fixedNow = "2026-12-23T08:00:00.000Z";
    const openTask = makeTask({ completedAt: null });

    const movedDone = buildLocalVaultTaskUpsertInput(
      openTask,
      { statusId: asWorkflowStateId("done") },
      { nowIso: fixedNow },
    );
    expect(movedDone.completedAt).toBe(fixedNow);
    expect(movedDone.canceledAt).toBeNull();
    expect(isTaskCompleted(movedDone)).toBe(true);

    const movedCustomCompleted = buildLocalVaultTaskUpsertInput(
      openTask,
      { statusId: asWorkflowStateId("wst_shipped") },
      { statusCategory: "completed", nowIso: fixedNow },
    );
    expect(movedCustomCompleted.completedAt).toBe(fixedNow);
    expect(isTaskCompleted(movedCustomCompleted)).toBe(true);

    const explicitNullOverride = buildLocalVaultTaskUpsertInput(
      openTask,
      { statusId: asWorkflowStateId("done"), completedAt: null },
      { nowIso: fixedNow },
    );
    expect(explicitNullOverride.completedAt).toBeNull();
    expect(isTaskCompleted(explicitNullOverride)).toBe(false);

    const completedTask = makeTask({ completedAt: "2026-12-20T00:00:00.000Z" });
    const reopened = buildLocalVaultTaskUpsertInput(
      completedTask,
      { statusId: asWorkflowStateId("todo") },
      { nowIso: fixedNow },
    );
    expect(reopened.completedAt).toBeNull();
    expect(reopened.canceledAt).toBeNull();
    expect(isTaskCompleted(reopened)).toBe(false);

    const untouched = buildLocalVaultTaskUpsertInput(
      completedTask,
      { dueDate: "2026-12-30" },
      { nowIso: fixedNow },
    );
    expect(untouched.completedAt).toBe("2026-12-20T00:00:00.000Z");

    const canceled = buildLocalVaultTaskUpsertInput(
      completedTask,
      { statusId: asWorkflowStateId("canceled") },
      { nowIso: fixedNow },
    );
    expect(canceled.completedAt).toBeNull();
    expect(canceled.canceledAt).toBe(fixedNow);
    expect(isTaskCompleted(canceled)).toBe(true);

    const uncanceled = buildLocalVaultTaskUpsertInput(
      { ...completedTask, completedAt: null, canceledAt: fixedNow },
      { statusId: asWorkflowStateId("in_progress") },
      { nowIso: fixedNow },
    );
    expect(uncanceled.completedAt).toBeNull();
    expect(uncanceled.canceledAt).toBeNull();
    expect(isTaskCompleted(uncanceled)).toBe(false);
  });
});
