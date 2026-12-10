import { describe, expect, it } from "bun:test";
import type { ActiveFilterRule } from "../shell/unified-filter-logic.ts";
import type { TaskFilterState } from "./task-filters.ts";
import {
  buildTaskSeedRules,
  deriveTaskRuleScalars,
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
});
