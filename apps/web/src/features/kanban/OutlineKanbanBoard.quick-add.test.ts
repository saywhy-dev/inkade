import { describe, expect, test } from "bun:test";
import { asDocumentId } from "@inkade/core";
import { buildKanbanQuickAddInput } from "./OutlineKanbanBoard.tsx";
import type { KanbanColumnModel } from "./kanban-columns.ts";

const column = {
  id: "col_todo",
  labelKey: "x",
  targetParentId: null,
  targetChecked: false,
  targetPriority: undefined,
} as unknown as KanbanColumnModel;

describe("buildKanbanQuickAddInput reference date", () => {
  test("relative quick-add phrases resolve against the viewed day, not the real today", () => {
    const input = buildKanbanQuickAddInput({
      documentId: asDocumentId("doc_daily_yesterday"),
      groupBy: "status",
      currentDate: "2026-12-09",
      column,
      text: "写周报 tomorrow",
      childrenMap: new Map(),
    });

    // "tomorrow" relative to the 2026-12-09 board.
    expect(input.scheduledDate).toBe("2026-12-10");
    expect(input.contentMarkdown).toBe("写周报");
  });

  test("keeps the viewed day when the text carries no date phrase", () => {
    const input = buildKanbanQuickAddInput({
      documentId: asDocumentId("doc_daily_yesterday"),
      groupBy: "status",
      currentDate: "2026-12-09",
      column,
      text: "写周报",
      childrenMap: new Map(),
    });

    expect(input.scheduledDate).toBe("2026-12-09");
  });
});
