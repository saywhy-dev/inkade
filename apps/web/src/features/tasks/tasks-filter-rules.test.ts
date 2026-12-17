import { describe, expect, it } from "bun:test";
import {
  asProjectId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  decodeFilterRulesFromParam,
  encodeFilterRulesToParam,
  type TaskRecord,
} from "@inkade/core";
import { makeTestTask, WEB_TEST_ISO } from "../../test-utils/factories.ts";
import type { ActiveFilterRule } from "../shell/unified-filter-logic.ts";
import {
  DEFAULT_TASK_FILTER_STATE,
  deserializeSavedViewTaskFilter,
  serializeTaskFilterToSavedView,
} from "./task-filters.ts";
import {
  buildTaskSeedRules,
  computeTaskFilterOptionCounts,
  deriveTaskRuleScalars,
  hasTopBarStatusFilter,
  parseTaskFilterUrlParam,
  resolveAgendaShowCompletedOverride,
  serializeTaskFilterUrlParam,
  TASK_PRIORITY_NONE_VALUE,
  TASK_RULE_PRIORITY,
  TASK_RULE_STATUS,
} from "./tasks-filter-rules.ts";

function statusRule(
  values: readonly string[],
  operator: ActiveFilterRule["operator"] = "is",
): ActiveFilterRule {
  return { dimensionId: TASK_RULE_STATUS, operator, values: [...values] };
}

function makeTaskFixture(overrides: {
  id: string;
  completed?: boolean;
  priority?: "p1" | "p2" | "p3" | "p4" | "none";
  spaceId?: string;
  projectId?: string | null;
  statusId?: string;
}): TaskRecord {
  return makeTestTask({
    id: asTaskId(overrides.id),
    spaceId: asSpaceId(overrides.spaceId ?? "spc_work"),
    projectId: overrides.projectId ? asProjectId(overrides.projectId) : null,
    statusId: asWorkflowStateId(overrides.statusId ?? "wfs_todo"),
    priority: overrides.priority ?? "none",
    completedAt: overrides.completed ? WEB_TEST_ISO : null,
  });
}

describe("tasks V2 status rule <-> scalar contract", () => {
  it("seeds a status rule only when the persisted status leaves the open default", () => {
    expect(buildTaskSeedRules(DEFAULT_TASK_FILTER_STATE)).toEqual([]);
    expect(buildTaskSeedRules({ ...DEFAULT_TASK_FILTER_STATE, status: "all" })).toEqual([
      statusRule(["all"]),
    ]);
    expect(buildTaskSeedRules({ ...DEFAULT_TASK_FILTER_STATE, status: "completed" })).toEqual([
      statusRule(["completed"]),
    ]);
  });

  it("derives the server status scalar: single `is` maps 1:1, multi/exclude widen to all", () => {
    expect(deriveTaskRuleScalars([]).statusFilter).toBe("open");
    expect(deriveTaskRuleScalars([statusRule(["open"])]).statusFilter).toBe("open");
    expect(deriveTaskRuleScalars([statusRule(["completed"])]).statusFilter).toBe("completed");
    expect(deriveTaskRuleScalars([statusRule(["all"])]).statusFilter).toBe("all");
    expect(deriveTaskRuleScalars([statusRule(["open", "completed"])]).statusFilter).toBe("all");
    expect(deriveTaskRuleScalars([statusRule(["open"], "is_not")]).statusFilter).toBe("all");
  });

  it("keeps priority=none out of scalar URL priority so ?filter= owns it", () => {
    const scalars = deriveTaskRuleScalars([
      { dimensionId: TASK_RULE_PRIORITY, operator: "is", values: [TASK_PRIORITY_NONE_VALUE] },
    ]);
    expect(scalars.priorityFilter).toBeNull();
    expect(scalars.extraRuleCount).toBe(1);
  });

  it("round-trips multi-select (is_any_of) and exclusion (is_not) rules through SavedView losslessly", () => {
    const multiAndExcludeRules: readonly ActiveFilterRule[] = [
      { dimensionId: TASK_RULE_PRIORITY, operator: "is_any_of", values: ["p1", "p2"] },
      { dimensionId: TASK_RULE_STATUS, operator: "is_not", values: ["completed"] },
    ];

    const saved = serializeTaskFilterToSavedView(DEFAULT_TASK_FILTER_STATE, {
      viewMode: "list",
      boardGroupBy: "schedule",
      groupFilter: "all",
      statusFilter: "open",
      filterRules: multiAndExcludeRules,
    });

    expect(saved.priority).toBeUndefined();
    expect(saved.status).toBe("open");
    expect(saved.rules).toEqual([
      { dimId: "priority", operator: "is_any_of", values: ["p1", "p2"] },
      { dimId: "status", operator: "is_not", values: ["completed"] },
    ]);

    const restored = deserializeSavedViewTaskFilter(saved);
    expect(restored.filterRules).toEqual(multiAndExcludeRules);
    expect(restored.resolvedStatus).toBe("open");
  });

  it("encodes and decodes ActiveFilterRule[] via canonical @inkade/core ?filter=", () => {
    const rules: readonly ActiveFilterRule[] = [
      { dimensionId: TASK_RULE_PRIORITY, operator: "is_any_of", values: ["p1", "p2"] },
      { dimensionId: "tag", operator: "is_not", values: ["ops:v1,hot"] },
    ];
    const encoded = serializeTaskFilterUrlParam(rules);
    expect(encoded).toBe(
      encodeFilterRulesToParam([
        { dimId: TASK_RULE_PRIORITY, operator: "is_any_of", values: ["p1", "p2"] },
        { dimId: "tag", operator: "is_not", values: ["ops:v1,hot"] },
      ]),
    );
    expect(decodeFilterRulesFromParam(encoded)).toEqual([
      { dimId: TASK_RULE_PRIORITY, operator: "is_any_of", values: ["p1", "p2"] },
      { dimId: "tag", operator: "is_not", values: ["ops:v1,hot"] },
    ]);
    expect(parseTaskFilterUrlParam(encoded)).toEqual(rules);
    expect(serializeTaskFilterUrlParam([statusRule(["open"])])).toBeUndefined();
    expect(parseTaskFilterUrlParam("[]")).toEqual([]);
  });

  it("computes real-time option counts across status, statusId, priority, project, and space", () => {
    const counts = computeTaskFilterOptionCounts([
      makeTaskFixture({ id: "tsk_1", priority: "p1", spaceId: "spc_a", projectId: "prj_1", statusId: "wfs_todo" }),
      makeTaskFixture({ id: "tsk_2", priority: "p2", completed: true, spaceId: "spc_b", projectId: "prj_2", statusId: "wfs_done" }),
      makeTaskFixture({ id: "tsk_3", priority: "none", spaceId: "spc_a", projectId: null, statusId: "wfs_todo" }),
    ]);

    expect(counts.status).toEqual({ open: 2, completed: 1, all: 3 });
    expect(counts.priority).toEqual({ p1: 1, p2: 1, p3: 0, p4: 0, none: 1 });
    expect(counts.space).toEqual({ spc_a: 2, spc_b: 1 });
    expect(counts.project).toEqual({ prj_1: 1, prj_2: 1 });
    expect(counts.statusId).toEqual({ wfs_todo: 2, wfs_done: 1 });
  });

  it("detects top-bar status filters and computes Agenda showCompleted override", () => {
    expect(hasTopBarStatusFilter([])).toBe(false);
    expect(hasTopBarStatusFilter([{ dimensionId: TASK_RULE_PRIORITY, operator: "is", values: ["p1"] }])).toBe(false);
    expect(hasTopBarStatusFilter([statusRule(["open"])])).toBe(true);
    expect(hasTopBarStatusFilter([statusRule(["completed"], "is_not")])).toBe(true);

    expect(resolveAgendaShowCompletedOverride([])).toBeUndefined();
    expect(resolveAgendaShowCompletedOverride([statusRule(["open"])])).toBe(false);
    expect(resolveAgendaShowCompletedOverride([statusRule(["completed"], "is_not")])).toBe(false);
    expect(resolveAgendaShowCompletedOverride([statusRule(["completed"])])).toBe(true);
    expect(resolveAgendaShowCompletedOverride([statusRule(["open", "completed"])])).toBe(true);
  });
});
