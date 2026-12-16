import { describe, expect, test } from "bun:test";
import { asProjectId, asSpaceId, asTaskId, asWorkspaceId, asWorkflowStateId } from "./ids.ts";
import { computeProjectTaskStats, EMPTY_PROJECT_TASK_STATS } from "./project-task-stats.ts";
import type { TaskRecord } from "./types/task.ts";

const TS = "2026-12-20T00:00:00.000Z";

function task(index: number, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: asTaskId(`tsk_p1_11_core_${index}`),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_research"),
    projectId: asProjectId("prj_p1_11_core"),
    milestoneId: null,
    parentTaskId: null,
    treeDepth: 0,
    sequenceNumber: null,
    taskKey: null,
    orderKey: `a${String(index).padStart(6, "0")}`,
    title: `Task ${index}`,
    descriptionMarkdown: "",
    descriptionText: "",
    statusId: overrides.statusId ?? asWorkflowStateId("wfs_todo"),
    cancelRevertStatusId: null,
    priority: "none",
    assigneeId: null,
    delegatedBindingId: null,
    reporterId: null,
    estimate: null,
    scheduledDate: null,
    scheduledSlot: null,
    scheduledStartMin: null,
    durationMin: null,
    dueDate: null,
    dueTimeMin: null,
    timezone: "UTC",
    recurrenceRule: null,
    recurrenceMode: "schedule",
    spawnedNextTaskId: null,
    sourceKind: "native",
    trustTier: "owner_authored",
    properties: null,
    tags: [],
    version: 1,
    completedAt: null,
    canceledAt: null,
    trashedAt: null,
    createdAt: TS,
    updatedAt: TS,
    ...overrides,
  };
}

describe("P1-11 computeProjectTaskStats", () => {
  test("counts all boundary sizes without truncation and ignores trashed tasks", () => {
    for (const total of [0, 99, 100, 101, 199, 200, 207]) {
      const tasks = Array.from({ length: total }, (_, index) =>
        task(index + 1, index >= total - 3 ? { completedAt: TS } : {}),
      );
      expect(computeProjectTaskStats(tasks)).toEqual({
        totalTaskCount: total,
        completedTaskCount: total === 0 ? 0 : 3,
      });
    }
    const withTrash = [task(1), task(2, { trashedAt: TS }), task(3, { canceledAt: TS })];
    expect(computeProjectTaskStats(withTrash)).toEqual({
      totalTaskCount: 2,
      completedTaskCount: 0,
    });
    expect(EMPTY_PROJECT_TASK_STATS).toEqual({ totalTaskCount: 0, completedTaskCount: 0 });
  });
});
