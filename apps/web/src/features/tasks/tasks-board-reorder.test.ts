import "../../test-utils/bootstrap-dom.ts";
import { describe, expect, test } from "bun:test";
import { asTaskId, type TaskRecord } from "@inkade/core";
import { makeTestTask } from "../../test-utils/factories.ts";
import {
  computeBoardDropPlan,
  resolveBoardReorderOrderKey,
  sortTasksByOrderKey,
} from "./tasks-board-helpers.ts";

function task(id: string, orderKey: string): TaskRecord {
  return makeTestTask({ id: asTaskId(id), title: id, orderKey });
}

describe("tasks board orderKey reordering", () => {
  test("column items follow fractional orderKey, not array insertion order", () => {
    const items = [task("c", "a2"), task("a", "a0"), task("b", "a1")];
    expect(sortTasksByOrderKey(items).map((entry) => String(entry.id))).toEqual(["a", "b", "c"]);
    expect(items.map((entry) => String(entry.id))).toEqual(["c", "a", "b"]);
  });

  test("dropping above a card generates a key strictly between its neighbors", () => {
    const items = [task("a", "a0"), task("b", "a1"), task("c", "a2")];
    const key = resolveBoardReorderOrderKey({
      edge: "top",
      items,
      sourceTaskId: asTaskId("c"),
      targetTaskId: asTaskId("b"),
    });
    expect(key).not.toBeNull();
    expect(key! > items[0]!.orderKey && key! < items[1]!.orderKey).toBe(true);
  });

  test("dropping below a card inserts after it, and tail drops append", () => {
    const items = [task("a", "a0"), task("b", "a1"), task("c", "a2")];
    const afterFirst = resolveBoardReorderOrderKey({
      edge: "bottom",
      items,
      sourceTaskId: asTaskId("c"),
      targetTaskId: asTaskId("a"),
    });
    expect(afterFirst! > items[0]!.orderKey && afterFirst! < items[1]!.orderKey).toBe(true);

    const tail = resolveBoardReorderOrderKey({
      edge: "bottom",
      items,
      sourceTaskId: asTaskId("a"),
      targetTaskId: null,
    });
    expect(tail! > items[2]!.orderKey).toBe(true);
  });

  test("drop plan combines the column patch with the computed orderKey", () => {
    const first = task("a", "a0");
    const second = task("b", "a1");
    const plannerColumn = {
      accentClass: "bg-warning",
      droppable: true,
      id: "schedule:today",
      items: [first, second],
      targetScheduledDate: "2026-12-01",
      title: "Today",
    };
    const moving = makeTestTask({
      id: asTaskId("moving"),
      orderKey: "a5",
      scheduledDate: null,
      title: "moving",
    });
    const plan = computeBoardDropPlan({
      column: plannerColumn,
      edge: "top",
      groupBy: "schedule",
      targetTaskId: first.id,
      task: moving,
      todayDate: "2026-12-01",
    });
    expect(plan.patch).toEqual({ scheduledDate: "2026-12-01" });
    expect(plan.orderKey).not.toBeNull();
    expect(plan.orderKey! < first.orderKey).toBe(true);
  });

  test("same-slot drops are no-ops and cross-column drops still get a key", () => {
    const items = [task("a", "a0"), task("b", "a1")];
    expect(
      resolveBoardReorderOrderKey({
        edge: "top",
        items,
        sourceTaskId: asTaskId("b"),
        targetTaskId: asTaskId("b"),
      }),
    ).toBeNull();
    expect(
      resolveBoardReorderOrderKey({
        edge: "top",
        items,
        sourceTaskId: asTaskId("a"),
        targetTaskId: asTaskId("b"),
      }),
    ).toBeNull();

    const crossColumn = resolveBoardReorderOrderKey({
      edge: "top",
      items,
      sourceTaskId: asTaskId("other"),
      targetTaskId: asTaskId("b"),
    });
    expect(crossColumn! > "a0" && crossColumn! < "a1").toBe(true);
  });
});
