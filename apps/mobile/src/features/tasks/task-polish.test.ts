import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  type WorkspaceTaskItem,
} from "@inkade/core";
import {
  classifyTaskDateTone,
  resolveTaskRowMicroIndicators,
} from "./task-helpers.ts";

function makeTask(overrides: {
  readonly noteMarkdown?: string | undefined;
  readonly subtasksCount?: number | undefined;
} = {}): WorkspaceTaskItem {
  const subtasks = overrides.subtasksCount
    ? Array.from({ length: overrides.subtasksCount }, (_, idx) => ({
        id: asOutlineNodeId(`nd_sub_${idx}`),
        contentMarkdown: `Subtask ${idx}`,
        contentText: `Subtask ${idx}`,
        checked: false,
      }))
    : undefined;

  return {
    node: {
      id: asOutlineNodeId("nd_1"),
      documentId: asDocumentId("doc_1"),
      parentNodeId: null,
      orderKey: "a0",
      contentMarkdown: "Ship polish",
      contentText: "Ship polish",
      noteMarkdown: overrides.noteMarkdown,
      checked: false,
      collapsed: false,
      authorType: "human",
      authorId: null,
      sourceBindingId: null,
      createdAt: "2026-12-08T00:00:00.000Z",
      updatedAt: "2026-12-08T00:00:00.000Z",
      deletedAt: null,
    },
    document: {
      id: asDocumentId("doc_1"),
      title: "Launch Plan",
      spaceId: asSpaceId("spc_1"),
      dailyDate: null,
      tags: [],
    },
    bindings: [],
    subtasks,
  };
}

describe("Tasks visual date tone & row micro-indicator classification", () => {
  test("classifies overdue, today, upcoming, none, and completed past-date tasks cleanly", () => {
    const todayIso = "2026-12-07";

    expect(classifyTaskDateTone(null, todayIso, false)).toBe("none");
    expect(classifyTaskDateTone("2026-12-06", todayIso, false)).toBe("overdue");
    expect(classifyTaskDateTone("2026-12-07", todayIso, false)).toBe("today");
    expect(classifyTaskDateTone("2026-12-08", todayIso, false)).toBe("upcoming");

    // Completed tasks from past dates should not flash red as overdue.
    expect(classifyTaskDateTone("2026-12-05", todayIso, true)).toBe("upcoming");
    expect(classifyTaskDateTone("2026-12-07", todayIso, true)).toBe("today");
  });

  test("resolves compact trailing micro-indicators capped at 2 glyphs", () => {
    expect(resolveTaskRowMicroIndicators(makeTask())).toEqual([]);
    expect(resolveTaskRowMicroIndicators(makeTask(), { hasPriorityMeta: true })).toEqual([
      "linked_doc",
    ]);
    expect(
      resolveTaskRowMicroIndicators(
        makeTask({ noteMarkdown: "Context note", subtasksCount: 2 }),
        { hasPriorityMeta: true },
      ),
    ).toEqual(["note", "checklist"]);
    expect(
      resolveTaskRowMicroIndicators(makeTask({ noteMarkdown: "   " }), {
        hasPriorityMeta: false,
      }),
    ).toEqual([]);
  });
});
