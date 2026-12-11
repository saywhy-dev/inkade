import { describe, expect, it } from "bun:test";
import {
  savedViewFilterRuleSchema,
  savedViewFilterSchema,
  savedViewTaskFilterSchema,
} from "./saved-view.ts";

describe("savedViewFilterRuleSchema & savedViewTaskFilterSchema", () => {
  it("preserves multi-select (is_any_of) and exclusion (is_not) task filter rules", () => {
    const parsed = savedViewFilterSchema.parse({
      target: "tasks",
      targetEntityType: "task",
      taskFilter: {
        viewMode: "list",
        status: "all",
        rules: [
          { dimId: "priority", operator: "is_any_of", values: ["p1", "p2"] },
          { dimId: "status", operator: "is_not", values: ["completed"] },
        ],
      },
    });

    expect(parsed.targetEntityType).toBe("task");
    expect(parsed.taskFilter?.rules).toEqual([
      { dimId: "priority", operator: "is_any_of", values: ["p1", "p2"] },
      { dimId: "status", operator: "is_not", values: ["completed"] },
    ]);
  });

  it("keeps saved views without rules valid and parses root-level rules", () => {
    const legacyTaskFilter = savedViewTaskFilterSchema.parse({
      viewMode: "board",
      priority: "p1",
    });
    expect(legacyTaskFilter.rules).toBeUndefined();

    const rootRulesFilter = savedViewFilterSchema.parse({
      target: "documents",
      targetEntityType: "document",
      rules: [{ dimId: "tag", operator: "is_any_of", values: ["roadmap", "ux"] }],
    });
    expect(rootRulesFilter.rules).toHaveLength(1);
  });

  it("rejects empty values or invalid operators on savedViewFilterRuleSchema", () => {
    expect(() =>
      savedViewFilterRuleSchema.parse({
        dimId: "priority",
        operator: "contains",
        values: ["p1"],
      }),
    ).toThrow();

    expect(() =>
      savedViewFilterRuleSchema.parse({
        dimId: "priority",
        operator: "is_any_of",
        values: [],
      }),
    ).toThrow();
  });
});
