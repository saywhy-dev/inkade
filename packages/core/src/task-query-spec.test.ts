import { describe, expect, test } from "bun:test";
import { encodeFilterRulesToParam } from "./filter-rules.ts";
import { buildTaskQuerySpec, matchesTaskQuerySpec } from "./task-query-spec.ts";

const baseTask = {
  spaceId: "spc_p110",
  projectId: "prj_p110",
  milestoneId: null,
  parentTaskId: null,
  statusId: "wfs_p110_open",
  priority: "p1",
  assigneeId: null,
  delegatedBindingId: null,
  taskKey: "RD-207",
  title: "RD-207 unique P1",
  descriptionText: "",
  descriptionMarkdown: "late body needle",
  tags: ["engineering"],
  scheduledDate: "2026-12-06",
  dueDate: null,
  completedAt: null,
  canceledAt: null,
  trashedAt: null,
};

describe("P1-10 task query spec", () => {
  test("normalizes encoded rules plus scalars and matches the same semantics as SQL pushdown", () => {
    const filterRules = encodeFilterRulesToParam([
      { dimId: "priority", operator: "is", values: ["p1"] },
      { dimId: "status", operator: "is", values: ["open"] },
      { dimId: "tag", operator: "is", values: ["engineering"] },
      { dimId: "date", operator: "is", values: ["today"] },
    ]);
    const spec = buildTaskQuerySpec({ filterRules, today: "2026-12-06" });
    expect(matchesTaskQuerySpec(baseTask, spec)).toBe(true);
    expect(matchesTaskQuerySpec({ ...baseTask, priority: "p3" }, spec)).toBe(false);
    expect(matchesTaskQuerySpec({ ...baseTask, canceledAt: "2026-12-06T00:00:00.000Z" }, spec)).toBe(false);
    expect(matchesTaskQuerySpec({ ...baseTask, tags: [] }, spec)).toBe(false);
  });

  test("supports search, exclusions, hierarchy tags, and partial status categories", () => {
    const exclusion = buildTaskQuerySpec({
      filterRules: encodeFilterRulesToParam([
        { dimId: "priority", operator: "is_not", values: ["p3"] },
        { dimId: "tag", operator: "is", values: ["eng"] },
      ]),
      q: "late body",
      includeCompleted: true,
    });
    expect(matchesTaskQuerySpec(baseTask, exclusion, { tags: ["eng/search"], projectName: "RD" })).toBe(
      true,
    );
    expect(matchesTaskQuerySpec({ ...baseTask, priority: "p3" }, exclusion)).toBe(false);
    expect(matchesTaskQuerySpec(baseTask, exclusion, { tags: ["ops"] })).toBe(false);
    expect(matchesTaskQuerySpec(baseTask, exclusion, { statusCategory: "canceled" })).toBe(false);
  });

  test("normalizes scalar project/assignee/date filters for local replica parity", () => {
    const spec = buildTaskQuerySpec({
      projectId: "prj_p110",
      assigneeId: null,
      dateBucket: "today",
      today: "2026-12-06",
      includeCompleted: true,
    });
    expect(matchesTaskQuerySpec(baseTask, spec)).toBe(true);
    expect(matchesTaskQuerySpec({ ...baseTask, projectId: "prj_other" }, spec)).toBe(false);
    expect(matchesTaskQuerySpec({ ...baseTask, scheduledDate: null, dueDate: "2026-12-05" }, spec)).toBe(
      false,
    );
  });
});
