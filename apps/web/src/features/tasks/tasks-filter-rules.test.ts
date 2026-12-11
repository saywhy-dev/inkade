import { describe, expect, it } from "bun:test";
import {
  asSpaceId,
  decodeFilterRulesFromParam,
  encodeFilterRulesToParam,
  type WorkspaceTaskItem,
} from "@inkade/core";
import type { ActiveFilterRule } from "../shell/unified-filter-logic.ts";
import {
  DEFAULT_TASK_FILTER_STATE,
  deserializeSavedViewTaskFilter,
  serializeTaskFilterToSavedView,
  type TaskFilterState,
} from "./task-filters.ts";
import {
  buildTaskSeedRules,
  computeTaskFilterOptionCounts,
  deriveTaskRuleScalars,
  parseTaskFilterUrlParam,
  serializeTaskFilterUrlParam,
  TASK_PRIORITY_NONE_VALUE,
  TASK_RULE_PRIORITY,
  TASK_RULE_STATUS,
} from "./tasks-filter-rules.ts";

const BASE_FILTER_STATE: TaskFilterState = {
  status: "open",
  priority: null,
  sourceEngine: null,
  spaceId: null,
  tag: null,
  query: "",
};

function statusRule(
  values: readonly string[],
  operator: ActiveFilterRule["operator"] = "is",
): ActiveFilterRule {
  return { dimensionId: TASK_RULE_STATUS, operator, values: [...values] };
}

function makeTaskFixture(overrides: {
  id: string;
  checked?: boolean;
  priority?: "p1" | "p2" | "p3" | "p4" | null;
  spaceId?: string;
  sourceEngine?: "outline" | "markdown";
}): WorkspaceTaskItem {
  return {
    node: {
      id: overrides.id,
      documentId: "doc_1",
      parentNodeId: null,
      orderKey: "a0",
      contentMarkdown: "Task item",
      contentText: "Task item",
      checked: overrides.checked ?? false,
      priority: overrides.priority ?? null,
      scheduledDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
      dueDate: null,
      recurrenceRule: null,
      noteMarkdown: null,
      subtasks: [],
      rolledOverFromNodeId: null,
      rolledOverToDocId: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
    document: {
      id: "doc_1",
      spaceId: asSpaceId(overrides.spaceId ?? "spc_work"),
      kind: overrides.sourceEngine === "markdown" ? "article" : "outline",
      title: "Sprint Plan",
      slug: "sprint-plan",
      dailyDate: null,
      tags: [],
    },
    sourceEngine: overrides.sourceEngine ?? "outline",
    bindings: [],
  } as unknown as WorkspaceTaskItem;
}

describe("tasks status rule <-> scalar contract", () => {
  it("seeds a status rule only when the persisted status leaves the open default", () => {
    expect(buildTaskSeedRules(BASE_FILTER_STATE)).toEqual([]);
    expect(buildTaskSeedRules({ ...BASE_FILTER_STATE, status: "all" })).toEqual([
      statusRule(["all"]),
    ]);
    expect(buildTaskSeedRules({ ...BASE_FILTER_STATE, status: "completed" })).toEqual([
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
      statusFilter: "all",
      filterRules: multiAndExcludeRules,
    });

    expect(saved.priority).toBeUndefined();
    expect(saved.status).toBe("all");
    expect(saved.rules).toEqual([
      { dimId: "priority", operator: "is_any_of", values: ["p1", "p2"] },
      { dimId: "status", operator: "is_not", values: ["completed"] },
    ]);

    const restored = deserializeSavedViewTaskFilter(saved);
    expect(restored.filterRules).toEqual(multiAndExcludeRules);
    expect(restored.resolvedStatus).toBe("all");
  });

  it("encodes and decodes ActiveFilterRule[] via canonical @inkade/core ?filter= while keeping legacy semicolon decode compatible", () => {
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
    expect(parseTaskFilterUrlParam("priority:is_any_of:p1,p2;tag:is_not:ops%3Av1%2Chot")).toEqual(
      rules,
    );
    expect(serializeTaskFilterUrlParam([statusRule(["open"])])).toBeUndefined();
    expect(parseTaskFilterUrlParam("[]")).toEqual([]);
  });

  it("computes real-time option counts across status, priority, space, and engine", () => {
    const counts = computeTaskFilterOptionCounts([
      makeTaskFixture({ id: "t1", priority: "p1", spaceId: "spc_a", sourceEngine: "outline" }),
      makeTaskFixture({ id: "t2", priority: "p2", checked: true, spaceId: "spc_b", sourceEngine: "markdown" }),
      makeTaskFixture({ id: "t3", priority: null, spaceId: "spc_a", sourceEngine: "outline" }),
    ]);

    expect(counts.status).toEqual({ open: 2, completed: 1, all: 3 });
    expect(counts.priority).toEqual({ p1: 1, p2: 1, p3: 0, p4: 0, none: 1 });
    expect(counts.space).toEqual({ spc_a: 2, spc_b: 1 });
    expect(counts.engine).toEqual({ outline: 2, markdown: 1 });
  });
});
