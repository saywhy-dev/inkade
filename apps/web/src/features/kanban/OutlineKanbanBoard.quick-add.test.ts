import { describe, expect, test } from "bun:test";
import { asDocumentId, asOutlineNodeId } from "@inkade/core";
import { buildKanbanQuickAddInput } from "./OutlineKanbanBoard.tsx";
import type { KanbanColumnModel } from "./kanban-columns.ts";

const column: KanbanColumnModel = {
  id: "status:todo",
  title: "Todo",
  count: 0,
  accentClass: "bg-warning",
  cards: [],
  targetParentId: null,
  targetChecked: false,
};

describe("buildKanbanQuickAddInput pure outline contract", () => {
  test("creates pure outline node inputs with checked state and parentNodeId", () => {
    const input = buildKanbanQuickAddInput({
      documentId: asDocumentId("doc_daily_yesterday"),
      groupBy: "status",
      column,
      text: "  写周报  ",
      childrenMap: new Map(),
    });

    expect(input.contentMarkdown).toBe("写周报");
    expect(input.checked).toBe(false);
    expect(input.parentNodeId).toBeNull();
  });

  test("preserves branch targetParentId when adding inside branch column", () => {
    const rootId = asOutlineNodeId("nod_branch_1");
    const branchColumn: KanbanColumnModel = {
      ...column,
      id: `branch:${rootId}`,
      targetParentId: rootId,
      targetChecked: undefined,
    };
    const input = buildKanbanQuickAddInput({
      documentId: asDocumentId("doc_daily_yesterday"),
      groupBy: "branch",
      column: branchColumn,
      text: "Subtask outline bullet",
      childrenMap: new Map(),
    });

    expect(input.parentNodeId).toBe(rootId);
    expect(input.checked).toBe(false);
    expect(input.contentMarkdown).toBe("Subtask outline bullet");
  });
});
