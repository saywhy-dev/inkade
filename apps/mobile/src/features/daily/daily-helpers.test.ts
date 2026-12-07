import { describe, expect, test } from "bun:test";
import { asDocumentId, asOutlineNodeId, type OutlineNode } from "@inkade/core";
import {
  flattenDailyOutlineNodes,
  formatDailyHeaderDate,
  formatMonthYearLabel,
  formatWeekdayShort,
} from "./daily-helpers.ts";

function makeNode(
  overrides: Omit<Partial<OutlineNode>, "id"> & { readonly id: string },
): OutlineNode {
  const { id, ...rest } = overrides;
  return {
    id: asOutlineNodeId(id),
    documentId: asDocumentId("doc_daily_1"),
    parentNodeId: null,
    orderKey: "a0",
    contentMarkdown: `Item ${id}`,
    contentText: `Item ${id}`,
    checked: null,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    priority: null,
    dueDate: null,
    scheduledDate: null,
    createdAt: "2026-12-08T08:00:00.000Z",
    updatedAt: "2026-12-08T08:00:00.000Z",
    deletedAt: null,
    ...rest,
  };
}

describe("daily-helpers Hermes-safe localized date formatting", () => {
  test("formats deterministic zh-CN weekdays, month-year headers, and daily header dates", () => {
    expect(
      [0, 1, 2, 3, 4, 5, 6].map((idx) => formatWeekdayShort(idx, "zh-CN")),
    ).toEqual(["周日", "周一", "周二", "周三", "周四", "周五", "周六"]);
    expect(formatWeekdayShort(2, "zh-Hans-CN")).toBe("周二");
    expect(formatWeekdayShort(2, "en-US")).toBe("Tue");

    expect(formatMonthYearLabel(2026, 11, "zh-CN")).toBe("2026年12月");
    expect(formatMonthYearLabel(2026, 0, "zh-CN")).toBe("2026年1月");
    expect(formatMonthYearLabel(2026, 11, "en-US")).toBe("December 2026");

    // 2026-12-08 is a Tuesday
    expect(formatDailyHeaderDate("2026-12-08", "zh-CN")).toBe("12月8日 · 周二");
    expect(formatDailyHeaderDate("2026-12-08", "en-US")).toBe("Dec 8 · Tue");
  });
});

describe("daily-helpers phantom blank outline leaf filtering", () => {
  test("filters blank leaf nodes and all-blank subtrees while keeping parents of real children", () => {
    const nodes: OutlineNode[] = [
      makeNode({ id: "nod_real", orderKey: "a0", contentMarkdown: "Ship polish", contentText: "Ship polish" }),
      makeNode({ id: "nod_blank_leaf", orderKey: "a1", contentMarkdown: "   ", contentText: "" }),
      makeNode({ id: "nod_blank_parent_empty", orderKey: "a2", contentMarkdown: "", contentText: "" }),
      makeNode({
        id: "nod_blank_grandchild",
        parentNodeId: asOutlineNodeId("nod_blank_parent_empty"),
        orderKey: "a0",
        contentMarkdown: "\n\t",
        contentText: "",
      }),
      makeNode({ id: "nod_blank_parent_with_real", orderKey: "a3", contentMarkdown: "", contentText: "" }),
      makeNode({
        id: "nod_real_child",
        parentNodeId: asOutlineNodeId("nod_blank_parent_with_real"),
        orderKey: "a0",
        contentMarkdown: "Nested note",
        contentText: "Nested note",
      }),
    ];

    const rows = flattenDailyOutlineNodes(nodes);
    expect(rows.map((r) => [r.node.id, r.depth, r.hasChildren])).toEqual([
      [asOutlineNodeId("nod_real"), 0, false],
      [asOutlineNodeId("nod_blank_parent_with_real"), 0, true],
      [asOutlineNodeId("nod_real_child"), 1, false],
    ]);
  });
});
