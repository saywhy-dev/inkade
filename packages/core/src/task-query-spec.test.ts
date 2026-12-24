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

  test("is_not matches tasks whose tag/project/assignee values are absent", () => {
    const noValues = { ...baseTask, projectId: null, assigneeId: null, tags: [] };
    const tagNot = buildTaskQuerySpec({
      filterRules: encodeFilterRulesToParam([
        { dimId: "tag", operator: "is_not", values: ["foo"] },
      ]),
      includeCompleted: true,
    });
    expect(matchesTaskQuerySpec(noValues, tagNot, { tags: [] })).toBe(true);

    const projectNot = buildTaskQuerySpec({
      filterRules: encodeFilterRulesToParam([
        { dimId: "project", operator: "is_not", values: ["p1"] },
      ]),
    });
    expect(matchesTaskQuerySpec(noValues, projectNot)).toBe(true);

    const assigneeNot = buildTaskQuerySpec({
      filterRules: encodeFilterRulesToParam([
        { dimId: "assignee", operator: "is_not", values: ["u1"] },
      ]),
    });
    expect(matchesTaskQuerySpec(noValues, assigneeNot)).toBe(true);
  });

  test("includeCompleted:false still honors an explicit status:completed rule", () => {
    const spec = buildTaskQuerySpec({
      filterRules: encodeFilterRulesToParam([
        { dimId: "status", operator: "is", values: ["completed"] },
      ]),
      includeCompleted: false,
    });
    const completed = { ...baseTask, completedAt: "2026-12-06T00:00:00.000Z" };
    expect(matchesTaskQuerySpec(completed, spec)).toBe(true);
  });

  test("date:overdue excludes tasks completed only through the workflow status category", () => {
    const spec = buildTaskQuerySpec({
      filterRules: encodeFilterRulesToParam([
        { dimId: "date", operator: "is", values: ["overdue"] },
      ]),
      today: "2026-12-10",
      includeCompleted: true,
    });
    const overdue = {
      ...baseTask,
      scheduledDate: "2026-12-09",
      completedAt: null,
      canceledAt: null,
    };
    expect(matchesTaskQuerySpec(overdue, spec, { statusCategory: "completed" })).toBe(false);
    expect(matchesTaskQuerySpec(overdue, spec)).toBe(true);
  });

  test("scheduledState filters scheduled and unscheduled tasks independently of dueDate", () => {
    const unschedSpec = buildTaskQuerySpec({ scheduledState: "unscheduled" });
    const schedSpec = buildTaskQuerySpec({ scheduledState: "scheduled" });
    const allSpec = buildTaskQuerySpec({ scheduledState: "all" });
    const unschedWithDue = { ...baseTask, scheduledDate: null, dueDate: "2026-12-30" };
    const schedTask = { ...baseTask, scheduledDate: "2026-12-20", dueDate: null };
    expect(matchesTaskQuerySpec(unschedWithDue, unschedSpec)).toBe(true);
    expect(matchesTaskQuerySpec(schedTask, unschedSpec)).toBe(false);
    expect(matchesTaskQuerySpec(schedTask, schedSpec)).toBe(true);
    expect(matchesTaskQuerySpec(unschedWithDue, schedSpec)).toBe(false);
    expect(matchesTaskQuerySpec(unschedWithDue, allSpec)).toBe(true);
    expect(matchesTaskQuerySpec(schedTask, allSpec)).toBe(true);
  });

  test("F-P2-09 normalizes positive status=all and open+completed while keeping is_not all fail-closed", () => {
    const openTask = { ...baseTask, completedAt: null, canceledAt: null };
    const doneTask = { ...baseTask, completedAt: "2026-12-06T00:00:00.000Z" };

    for (const values of [["all"], ["open", "all"], ["open", "completed"]] as const) {
      const spec = buildTaskQuerySpec({
        filterRules: encodeFilterRulesToParam([
          { dimId: "status", operator: values.length === 1 ? "is" : "is_any_of", values: [...values] },
        ]),
        includeCompleted: false,
      });
      expect(spec.includeCompleted).toBe(true);
      expect(matchesTaskQuerySpec(openTask, spec)).toBe(true);
      expect(matchesTaskQuerySpec(doneTask, spec)).toBe(true);
    }

    const negAll = buildTaskQuerySpec({
      filterRules: encodeFilterRulesToParam([
        { dimId: "status", operator: "is_not", values: ["all"] },
      ]),
      includeCompleted: true,
    });
    expect(matchesTaskQuerySpec(openTask, negAll)).toBe(false);
    expect(matchesTaskQuerySpec(doneTask, negAll)).toBe(false);
  });

  test("F-P2-11 trashedOnly takes precedence over includeTrashed", () => {
    const activeTask = { ...baseTask, trashedAt: null };
    const trashedTask = { ...baseTask, trashedAt: "2026-12-06T00:00:00.000Z" };
    const spec = buildTaskQuerySpec({ trashedOnly: true, includeTrashed: false });
    expect(spec.trashedOnly).toBe(true);
    expect(spec.includeTrashed).toBe(true);
    expect(matchesTaskQuerySpec(activeTask, spec)).toBe(false);
    expect(matchesTaskQuerySpec(trashedTask, spec)).toBe(true);
  });
});
