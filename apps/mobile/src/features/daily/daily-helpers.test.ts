import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  asWorkspaceId,
  type DocumentSummary,
  type OutlineNode,
  type RelatedDocumentHit,
  type TaskRecord,
} from "@inkade/core";
import {
  build12WeekHeatmapGrid,
  buildMonthCalendarGrid,
  buildResurfacingCandidates,
  collectPopulatedDailyDates,
  computeDailyFocusProgress,
  flattenDailyOutlineNodes,
  formatDailyHeaderDate,
  formatMonthYearLabel,
  formatShortCalendarDate,
  formatWeekdayShort,
  resolveDailyTaskDateBadge,
  selectResurfacingBatch,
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
    createdAt: "2026-12-08T08:00:00.000Z",
    updatedAt: "2026-12-08T08:00:00.000Z",
    deletedAt: null,
    noteMarkdown: "",
    noteText: "",
    mirrorOfNodeId: null,
    mirrorCount: null,
    rolledOverToDocId: null,
    embeddedEntity: null,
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
    expect(formatShortCalendarDate("2026-12-05", "zh-CN")).toBe("12月5日");
    expect(formatShortCalendarDate("2026-12-05", "en-US")).toBe("Dec 5");
  });

  test("resolves bare Things 3 task date badges for overdue, today, tomorrow, future, and checked states", () => {
    const labels = { today: "今日", yesterday: "昨天", tomorrow: "明天" };
    expect(
      resolveDailyTaskDateBadge({
        dueDate: "2026-12-08",
        todayDate: "2026-12-08",
        isChecked: false,
        locale: "zh-CN",
        labels,
      }),
    ).toEqual({ text: "今日", tone: "todayFlag" });

    expect(
      resolveDailyTaskDateBadge({
        dueDate: "2026-12-07",
        todayDate: "2026-12-08",
        isChecked: false,
        locale: "zh-CN",
        labels,
      }),
    ).toEqual({ text: "昨天", tone: "todayFlag" });

    expect(
      resolveDailyTaskDateBadge({
        scheduledDate: "2026-12-05",
        todayDate: "2026-12-08",
        isChecked: false,
        locale: "zh-CN",
        labels,
      }),
    ).toEqual({ text: "12月5日", tone: "todayFlag" });

    expect(
      resolveDailyTaskDateBadge({
        dueDate: "2026-12-09",
        todayDate: "2026-12-08",
        isChecked: false,
        locale: "zh-CN",
        labels,
      }),
    ).toEqual({ text: "明天", tone: "muted" });

    expect(
      resolveDailyTaskDateBadge({
        dueDate: "2026-12-14",
        todayDate: "2026-12-08",
        isChecked: false,
        locale: "en-US",
        labels: { today: "Today", yesterday: "Yesterday", tomorrow: "Tomorrow" },
      }),
    ).toEqual({ text: "Dec 14", tone: "muted" });

    expect(
      resolveDailyTaskDateBadge({
        dueDate: "2026-12-08",
        todayDate: "2026-12-08",
        isChecked: true,
        locale: "zh-CN",
        labels,
      }),
    ).toBeNull();

    expect(
      resolveDailyTaskDateBadge({
        todayDate: "2026-12-08",
        isChecked: false,
        locale: "zh-CN",
        labels,
      }),
    ).toBeNull();
  });

  test("emits exact needed week rows (28, 35, or 42 cells) in buildMonthCalendarGrid", () => {
    // Dec 2026 starts on Tue (offset 2) + 31 days = 33 -> 35 cells (5 rows, no trailing empty 6th row)
    const dec2026 = buildMonthCalendarGrid(2026, 11, "2026-12-08", "2026-12-08");
    expect(dec2026).toHaveLength(35);
    expect(dec2026.filter((c) => c.inCurrentMonth)).toHaveLength(31);
    expect(dec2026.find((c) => c.isoDate === "2026-12-08")?.isSelected).toBe(true);

    // Feb 2026 starts on Sun (offset 0) + 28 days = 28 -> 28 cells (4 rows)
    const feb2026 = buildMonthCalendarGrid(2026, 1, "2026-02-14", "2026-02-14");
    expect(feb2026).toHaveLength(28);
    expect(feb2026.filter((c) => c.inCurrentMonth)).toHaveLength(28);

    // Aug 2026 starts on Sat (offset 6) + 31 days = 37 -> 42 cells (6 rows when truly spanned)
    const aug2026 = buildMonthCalendarGrid(2026, 7, "2026-08-31", "2026-08-15");
    expect(aug2026).toHaveLength(42);
    expect(aug2026.filter((c) => c.inCurrentMonth)).toHaveLength(31);

    // Leap Feb 2024 starts on Thu (offset 4) + 29 days = 33 -> 35 cells with Feb 29 included
    const leapFeb = buildMonthCalendarGrid(2024, 1, "2024-02-29", "2024-02-15");
    expect(leapFeb).toHaveLength(35);
    expect(leapFeb.find((c) => c.isoDate === "2024-02-29")?.inCurrentMonth).toBe(true);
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

describe("daily-helpers 12-week activity heatmap grid", () => {
  test("builds 12x7 Sunday-first grid, marks today & future days, skips trash, and computes intensity levels", () => {
    // 2026-12-08 is a Tuesday (dayOfWeek = 2)
    const todayIso = "2026-12-08";
    const grid = build12WeekHeatmapGrid(
      [
        // 1 doc on today
        { dailyDate: "2026-12-08", createdAt: "2026-12-08", updatedAt: "2026-12-08", trashedAt: null },
        // 5 distinct docs on 2026-12-07 -> level 4
        { dailyDate: "2026-12-07", trashedAt: null },
        { dailyDate: "2026-12-07", trashedAt: null },
        { dailyDate: "2026-12-07", trashedAt: null },
        { dailyDate: "2026-12-07", trashedAt: null },
        { dailyDate: "2026-12-07", trashedAt: null },
        // 2 docs on 2026-11-20 -> level 2
        { createdAt: "2026-11-20", updatedAt: "2026-11-20", trashedAt: null },
        { createdAt: "2026-11-20", updatedAt: "2026-11-20", trashedAt: null },
        // Trashed doc must not contribute activity
        { dailyDate: "2026-12-06", trashedAt: "2026-12-06T10:00:00.000Z" },
        // Future doc inside the final week must stay zeroed
        { dailyDate: "2026-12-10", trashedAt: null },
      ],
      todayIso,
    );

    expect(grid.weeks).toHaveLength(12);
    for (const week of grid.weeks) {
      expect(week.days).toHaveLength(7);
      expect(week.days[0]?.dayOfWeek).toBe(0);
      expect(week.days[6]?.dayOfWeek).toBe(6);
    }

    const allCells = grid.weeks.flatMap((w) => w.days);
    expect(allCells).toHaveLength(84);

    const todayCell = allCells.find((c) => c.isoDate === "2026-12-08");
    expect(todayCell?.isToday).toBe(true);
    expect(todayCell?.isFuture).toBe(false);
    expect(todayCell?.count).toBe(1);
    expect(todayCell?.level).toBe(1);

    const heavyCell = allCells.find((c) => c.isoDate === "2026-12-07");
    expect(heavyCell?.count).toBe(5);
    expect(heavyCell?.level).toBe(4);

    const trashedCell = allCells.find((c) => c.isoDate === "2026-12-06");
    expect(trashedCell?.count).toBe(0);
    expect(trashedCell?.level).toBe(0);

    const futureCell = allCells.find((c) => c.isoDate === "2026-12-10");
    expect(futureCell?.isFuture).toBe(true);
    expect(futureCell?.count).toBe(0);
    expect(futureCell?.level).toBe(0);

    expect(grid.activeDays).toBe(3);
    expect(grid.maxCount).toBe(5);
  });
});

describe("daily-helpers resurfacing shuffle, keep & snooze triage", () => {
  function makeSummary(
    id: string,
    overrides: Partial<DocumentSummary> = {},
  ): DocumentSummary {
    return {
      id: asDocumentId(id),
      workspaceId: asWorkspaceId("ws_1"),
      spaceId: asSpaceId("spc_1"),
      kind: "article",
      title: `Note ${id}`,
      slug: id,
      dailyDate: null,
      excerpt: `Excerpt for ${id}`,
      tags: [],
      version: 1,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human",
      trashedAt: null,
      createdAt: "2026-10-01",
      updatedAt: "2026-10-02",
      visibility: "user",
      trustTier: "owner_authored",
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      triage: null,
      icon: null,
      docStatus: null,
      sourceUrl: null,
      sourceMeta: null,
      properties: null,
      trashGeneration: null,
      ...overrides,
    };
  }

  test("preserves creation dates, rotates batches on shuffle, pins kept items, and hides snoozed items", () => {
    const relatedHits: RelatedDocumentHit[] = [
      {
        documentId: asDocumentId("doc_a"),
        spaceId: asSpaceId("spc_1"),
        kind: "article",
        title: "Architecture ADR",
        excerpt: "Key tradeoff",
        tags: [],
        similarity: 0.9,
        updatedAt: "2026-12-01",
      },
    ];
    const workspaceDocs: DocumentSummary[] = [
      makeSummary("doc_a", { createdAt: "2026-09-12" }),
      makeSummary("doc_b", { createdAt: "2026-09-15" }),
      makeSummary("doc_c", { createdAt: "2026-09-20" }),
      makeSummary("doc_d", { createdAt: "2026-10-05" }),
      makeSummary("doc_e", { createdAt: "2026-10-10" }),
      makeSummary("doc_today", { dailyDate: "2026-12-08", createdAt: "2026-12-08" }),
      makeSummary("doc_trash", { trashedAt: "2026-11-01T00:00:00.000Z" }),
    ];

    const candidates = buildResurfacingCandidates({
      relatedHits,
      workspaceDocs,
      excludeDocumentId: asDocumentId("doc_today"),
      todayIso: "2026-12-08",
      untitledLabel: "Untitled",
    });

    expect(candidates.map((c) => [c.documentId, c.createdAtIso])).toEqual([
      [asDocumentId("doc_a"), "2026-09-12"],
      [asDocumentId("doc_b"), "2026-09-15"],
      [asDocumentId("doc_c"), "2026-09-20"],
      [asDocumentId("doc_d"), "2026-10-05"],
      [asDocumentId("doc_e"), "2026-10-10"],
    ]);

    const first = selectResurfacingBatch(candidates, {
      shuffleStep: 0,
      snoozedIds: new Set(),
      keptIds: new Set(),
    });
    expect(first.visible.map((c) => c.documentId)).toEqual([
      asDocumentId("doc_a"),
      asDocumentId("doc_b"),
      asDocumentId("doc_c"),
    ]);
    expect(first.canShuffle).toBe(true);

    // Shuffle rotates to next slice while pinning kept card doc_a
    const shuffledWithKeep = selectResurfacingBatch(candidates, {
      shuffleStep: 1,
      snoozedIds: new Set([asDocumentId("doc_b")]),
      keptIds: new Set([asDocumentId("doc_a")]),
    });
    expect(shuffledWithKeep.visible).toHaveLength(3);
    expect(shuffledWithKeep.visible[0]?.documentId).toBe(asDocumentId("doc_a"));
    expect(shuffledWithKeep.visible.some((c) => c.documentId === asDocumentId("doc_b"))).toBe(false);

    // Snoozing all candidates yields a clean empty batch
    const allSnoozed = selectResurfacingBatch(candidates, {
      shuffleStep: 0,
      snoozedIds: new Set(candidates.map((c) => c.documentId)),
      keptIds: new Set(),
    });
    expect(allSnoozed.visible).toEqual([]);
    expect(allSnoozed.canShuffle).toBe(false);
  });

  test("strips duplicate leading titles and prefers historical notes over same-day notes (falling back only when zero older notes exist)", () => {
    const todayIso = "2026-12-08";
    const historicalDoc = makeSummary("doc_old", {
      title: "Offline Sync ADR",
      excerpt: "# Offline Sync ADR\nDeterministic LWW merge strategy",
      createdAt: "2026-10-01",
      updatedAt: "2026-10-03",
    });
    const sameDayCreated = makeSummary("doc_new_today", {
      title: "Fresh Idea",
      excerpt: "Fresh Idea: Brand new note created today",
      createdAt: "2026-12-08",
      updatedAt: "2026-12-08",
    });
    const sameDayUpdated = makeSummary("doc_edited_today", {
      title: "Active Spec",
      excerpt: "Active Spec — edited earlier today",
      createdAt: "2026-11-01",
      updatedAt: "2026-12-08",
    });
    const todayDaily = makeSummary("doc_daily", {
      dailyDate: "2026-12-08",
      createdAt: "2026-12-08",
      updatedAt: "2026-12-08",
    });

    const mixed = buildResurfacingCandidates({
      relatedHits: [],
      workspaceDocs: [historicalDoc, sameDayCreated, sameDayUpdated, todayDaily],
      excludeDocumentId: todayDaily.id,
      todayIso,
      untitledLabel: "Untitled",
    });
    expect(mixed).toEqual([
      {
        documentId: asDocumentId("doc_old"),
        title: "Offline Sync ADR",
        excerpt: "Deterministic LWW merge strategy",
        createdAtIso: "2026-10-01",
      },
    ]);

    // When zero historical notes exist, fall back cleanly to same-day non-daily notes
    const fallbackOnly = buildResurfacingCandidates({
      relatedHits: [],
      workspaceDocs: [sameDayCreated, todayDaily],
      excludeDocumentId: todayDaily.id,
      todayIso,
      untitledLabel: "Untitled",
    });
    expect(fallbackOnly).toEqual([
      {
        documentId: asDocumentId("doc_new_today"),
        title: "Fresh Idea",
        excerpt: "Brand new note created today",
        createdAtIso: "2026-12-08",
      },
    ]);
  });
});

describe("daily-helpers 7-day presence dots & focus progress ring", () => {
  function makeTaskItem(overrides: {
    readonly id: string;
    readonly completed?: boolean;
    readonly dueDate?: string | null;
    readonly scheduledDate?: string | null;
  }): TaskRecord {
    const completedAt = overrides.completed ? "2026-12-08T08:30:00.000Z" : null;
    return {
      id: asTaskId(overrides.id),
      workspaceId: asWorkspaceId("ws_1"),
      spaceId: asSpaceId("spc_1"),
      projectId: null,
      milestoneId: null,
      parentTaskId: null,
      treeDepth: 0,
      sequenceNumber: null,
      taskKey: null,
      orderKey: "a0",
      title: `Task ${overrides.id}`,
      descriptionMarkdown: "",
      descriptionText: "",
      statusId: asWorkflowStateId("wst_todo"),
      cancelRevertStatusId: null,
      priority: "none",
      assigneeId: null,
      delegatedBindingId: null,
      reporterId: null,
      estimate: null,
      scheduledDate: overrides.scheduledDate ?? null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
      dueDate: overrides.dueDate ?? null,
      dueTimeMin: null,
      timezone: "UTC",
      recurrenceRule: null,
      recurrenceMode: "schedule",
      spawnedNextTaskId: null,
      sourceKind: "native",
      trustTier: "owner_authored",
      properties: null,
      tags: [],
      version: 1,
      completedAt,
      canceledAt: null,
      trashedAt: null,
      createdAt: "2026-12-08T08:00:00.000Z",
      updatedAt: "2026-12-08T08:00:00.000Z",
    };
  }

  test("collects populated daily dates while excluding trashed and non-daily documents", () => {
    const populated = collectPopulatedDailyDates([
      { dailyDate: "2026-12-08", trashedAt: null },
      { dailyDate: "2026-12-06", trashedAt: null },
      { dailyDate: "2026-12-05", trashedAt: "2026-12-07T00:00:00.000Z" },
      { dailyDate: null, trashedAt: null },
    ]);

    expect([...populated].sort()).toEqual(["2026-12-06", "2026-12-08"]);
  });

  test("computes focus ring ratio across overdue, today, completed-today, optimistic checks, and fallback tasks", () => {
    const today = "2026-12-08";
    const tasks: TaskRecord[] = [
      makeTaskItem({ id: "t_overdue", dueDate: "2026-12-06", completed: false }),
      makeTaskItem({ id: "t_today_open", dueDate: today, completed: false }),
      makeTaskItem({ id: "t_today_done", dueDate: today, completed: true }),
      makeTaskItem({ id: "t_past_done", dueDate: "2026-12-05", completed: true }),
      makeTaskItem({ id: "t_future", dueDate: "2026-12-12", completed: false }),
    ];

    expect(computeDailyFocusProgress(tasks, today)).toEqual({
      completed: 1,
      total: 3,
      ratio: 1 / 3,
    });

    // Optimistically checking an open overdue or today task increments completed immediately
    expect(
      computeDailyFocusProgress(tasks, today, new Set([asTaskId("t_today_open")])),
    ).toEqual({
      completed: 2,
      total: 3,
      ratio: 2 / 3,
    });

    // When zero tasks target the selected day, falls back to top open tasks
    const undatedOnly: TaskRecord[] = [
      makeTaskItem({ id: "t_u1", completed: false }),
      makeTaskItem({ id: "t_u2", completed: false }),
    ];
    expect(
      computeDailyFocusProgress(undatedOnly, today, new Set([asTaskId("t_u1")])),
    ).toEqual({
      completed: 1,
      total: 2,
      ratio: 0.5,
    });

    expect(computeDailyFocusProgress([], today)).toEqual({
      completed: 0,
      total: 0,
      ratio: 0,
    });
  });
});
