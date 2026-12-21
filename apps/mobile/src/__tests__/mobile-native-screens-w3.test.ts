import { describe, expect, test } from "bun:test";
import {
  asApprovalId,
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asTaskId,
  asThreadBindingId,
  asWorkflowStateId,
  asWorkspaceId,
  userPreferencesPatchSchema,
  type AdeThreadBinding,
  type AdeThreadStatus,
  type OutlineNode,
  type TaskPriority,
  type TaskProjectionItem,
} from "@inkade/core";
import { enUS, zhCN } from "@inkade/i18n";
import type { OutboxMutationRecord } from "@inkade/sync-engine";
import {
  applyMarkdownInlineWrap,
  applyTriggerSuggestion,
  detectCaptureTrigger,
  filterDocSuggestions,
  filterTagSuggestions,
  insertChecklistLine,
  insertTriggerPrefix,
} from "../features/capture/capture-helpers.ts";
import { resolveKeyboardStickyView } from "../editor/keyboard-sticky-adapter.ts";
import {
  buildMonthCalendarGrid,
  buildSevenDayStrip,
  flattenDailyOutlineNodes,
  formatDailyHeaderDate,
  formatMonthYearLabel,
  formatWeekdayShort,
  resolveMobileSyncDotStatus,
  selectDailyFocusTasks,
  shiftCalendarMonth,
} from "../features/daily/daily-helpers.ts";
import {
  ACCENT_OPTIONS,
  buildConflictDiffViewModel,
  buildFontSizePreferencesPatch,
  buildPaperPreferencesPatch,
  buildReaderFontPreferencesPatch,
  FONT_SIZE_OPTIONS,
  PAPER_OPTIONS,
  READER_FONT_OPTIONS,
  resolveAccentLabelKey,
  resolveFontSizeLabelKey,
  resolvePaperLabelKey,
  resolveReaderFontLabelKey,
  resolveSurfaceLabelKey,
  resolveSyncPhaseLabelKey,
  SURFACE_OPTIONS,
} from "../features/settings/settings-helpers.ts";
import { themePrefFieldToPatch } from "../theme/preferences-sync-adapter.ts";
import { buildMobileTheme } from "../theme/tokens.ts";
import {
  buildThreadDiffViewModel,
  countThreadsByFilter,
  filterAndSortThreadBindings,
  matchesThreadFilter,
  parseUnifiedDiffFence,
  resolveThreadFilterLabelKey,
  resolveThreadStatusLabelKey,
  THREAD_FILTER_TABS,
} from "../components/threads/threads-helpers.ts";

function resolveNestedCatalogValue(catalog: Record<string, unknown>, dottedKey: string): unknown {
  let cursor: unknown = catalog;
  for (const segment of dottedKey.split(".")) {
    if (!cursor || typeof cursor !== "object") return undefined;
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  return cursor;
}

function makeOutlineNode(
  overrides: Omit<Partial<OutlineNode>, "id"> & { readonly id: string },
): OutlineNode {
  return {
    id: asOutlineNodeId(overrides.id),
    documentId: overrides.documentId ?? asDocumentId("doc_daily_20261207"),
    parentNodeId: overrides.parentNodeId ?? null,
    orderKey: overrides.orderKey ?? "a0",
    contentMarkdown: overrides.contentMarkdown ?? "Item",
    contentText: overrides.contentText ?? overrides.contentMarkdown ?? "Item",
    checked: overrides.checked ?? null,
    collapsed: overrides.collapsed ?? false,
    authorType: overrides.authorType ?? "human",
    authorId: null,
    sourceBindingId: null,
    createdAt: "2026-12-07T08:00:00.000Z",
    updatedAt: "2026-12-07T08:00:00.000Z",
    deletedAt: overrides.deletedAt ?? null,
    noteMarkdown: "",
    noteText: "",
    mirrorOfNodeId: null,
    mirrorCount: null,
    rolledOverToDocId: null,
    embeddedEntity: null,
  };
}

function makeTaskItem(
  id: string,
  opts: {
    readonly completed?: boolean;
    readonly priority?: TaskPriority;
    readonly scheduledDate?: string | null;
    readonly dueDate?: string | null;
  } = {},
): TaskProjectionItem {
  const done = opts.completed ?? false;
  return {
    id: asTaskId(id),
    workspaceId: asWorkspaceId("ws_test"),
    spaceId: asSpaceId("spc_daily"),
    projectId: null,
    milestoneId: null,
    parentTaskId: null,
    treeDepth: 0,
    sequenceNumber: 1,
    taskKey: null,
    orderKey: id,
    title: `Task ${id}`,
    descriptionMarkdown: "",
    descriptionText: "",
    statusId: asWorkflowStateId(done ? "wst_done" : "wst_todo"),
    cancelRevertStatusId: null,
    priority: opts.priority ?? "none",
    assigneeId: null,
    delegatedBindingId: null,
    reporterId: null,
    estimate: null,
    scheduledDate: opts.scheduledDate ?? null,
    scheduledSlot: null,
    scheduledStartMin: null,
    durationMin: null,
    dueDate: opts.dueDate ?? null,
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
    completedAt: done ? "2026-12-07T08:00:00.000Z" : null,
    canceledAt: null,
    trashedAt: null,
    createdAt: "2026-12-07T08:00:00.000Z",
    updatedAt: "2026-12-07T08:00:00.000Z",
    statusCategory: done ? "completed" : "unstarted",
  };
}

function makeThreadBinding(
  id: string,
  status: AdeThreadStatus,
  overrides: Partial<AdeThreadBinding> = {},
): AdeThreadBinding {
  return {
    id: asThreadBindingId(id),
    workspaceId: asWorkspaceId("ws_test"),
    spaceId: asSpaceId("spc_work"),
    target: { entityType: "document", entityId: asDocumentId("doc_target") },
    targetTitle: "Architecture Spec",
    adeKind: "codex",
    externalWorkspaceId: null,
    externalThreadId: `ext_${id}`,
    deepLink: null,
    title: `Thread ${id}`,
    status,
    lastSummary: overrides.lastSummary ?? "Updated section overview.",
    unreadResult: overrides.unreadResult ?? false,
    lastSyncedAt: overrides.lastSyncedAt ?? "2026-12-07T10:00:00.000Z",
    createdAt: "2026-12-07T09:00:00.000Z",
    lastAckAt: null,
    cancelRequestedAt: null,
    leaseExpiresAt: null,
    releasedAt: null,
    activities: [],
    anchor: null,
    createdByTokenId: null,
    tokenScopeSummary: null,
    runningSince: null,
    parentBindingId: null,
    progressSteps: [],
    pendingApproval: null,
    steeringQueue: [],
    ...overrides,
  };
}

describe("Wave 3 Daily helpers: date strip, month calendar, focus tasks & outline tree", () => {
  test("builds 7-day strip centered on selected date across year boundaries", () => {
    const strip = buildSevenDayStrip("2026-12-31", "2027-01-01");
    expect(strip).toHaveLength(7);
    expect(strip[0]?.isoDate).toBe("2026-12-28");
    expect(strip[3]?.isoDate).toBe("2026-12-31");
    expect(strip[3]?.isSelected).toBe(true);
    expect(strip[3]?.isToday).toBe(false);
    expect(strip[4]?.isoDate).toBe("2027-01-01");
    expect(strip[4]?.isToday).toBe(true);
    expect(strip[6]?.isoDate).toBe("2027-01-03");
  });

  test("builds exact-week Sunday-first calendar grid and handles leap years and month shifts", () => {
    const leapFeb = buildMonthCalendarGrid(2024, 1, "2024-02-29", "2024-02-15");
    expect(leapFeb).toHaveLength(35);
    const feb29 = leapFeb.find((cell) => cell.isoDate === "2024-02-29");
    expect(feb29).toBeDefined();
    expect(feb29?.inCurrentMonth).toBe(true);
    expect(feb29?.isSelected).toBe(true);

    const febInMonth = leapFeb.filter((cell) => cell.inCurrentMonth);
    expect(febInMonth).toHaveLength(29);

    expect(shiftCalendarMonth(2026, 11, 1)).toEqual({ year: 2027, monthIndex0: 0 });
    expect(shiftCalendarMonth(2026, 0, -1)).toEqual({ year: 2025, monthIndex0: 11 });

    expect(formatDailyHeaderDate("2026-12-07", "en-US").length).toBeGreaterThan(0);
    expect(formatWeekdayShort(0, "zh-CN").length).toBeGreaterThan(0);
    expect(formatMonthYearLabel(2026, 11, "en-US")).toContain("2026");
  });

  test("prioritizes overdue & due-today open focus tasks by priority and caps at limit", () => {
    const tasks: TaskProjectionItem[] = [
      makeTaskItem("nod_done", { completed: true, dueDate: "2026-12-07", priority: "p1" }),
      makeTaskItem("nod_future", { scheduledDate: "2026-12-10", priority: "p1" }),
      makeTaskItem("nod_today_p3", { scheduledDate: "2026-12-07", priority: "p3" }),
      makeTaskItem("nod_today_p1", { dueDate: "2026-12-07", priority: "p1" }),
      makeTaskItem("nod_overdue_p2", { dueDate: "2026-12-05", priority: "p2" }),
      makeTaskItem("nod_overdue_p1", { scheduledDate: "2026-12-06", priority: "p1" }),
      makeTaskItem("nod_today_p2", { scheduledDate: "2026-12-07", priority: "p2" }),
      makeTaskItem("nod_today_none", { scheduledDate: "2026-12-07" }),
    ];

    const selected = selectDailyFocusTasks(tasks, "2026-12-07", 5);
    expect(selected.map((t) => t.id)).toEqual([
      asTaskId("nod_overdue_p1"),
      asTaskId("nod_overdue_p2"),
      asTaskId("nod_today_p1"),
      asTaskId("nod_today_p2"),
      asTaskId("nod_today_p3"),
    ]);

    // Falls back to upcoming open tasks when nothing is overdue or due today
    const fallback = selectDailyFocusTasks(
      [makeTaskItem("nod_upcoming", { scheduledDate: "2026-12-20", priority: "p2" })],
      "2026-12-07",
      5,
    );
    expect(fallback.map((t) => t.id)).toEqual([asTaskId("nod_upcoming")]);
  });

  test("flattens outline hierarchy with depth cap at 4, collapsed skipping, and subtree focus", () => {
    const nodes: OutlineNode[] = [
      makeOutlineNode({ id: "nod_0", orderKey: "a0" }),
      makeOutlineNode({ id: "nod_1", parentNodeId: asOutlineNodeId("nod_0"), orderKey: "a0" }),
      makeOutlineNode({ id: "nod_2", parentNodeId: asOutlineNodeId("nod_1"), orderKey: "a0" }),
      makeOutlineNode({ id: "nod_3", parentNodeId: asOutlineNodeId("nod_2"), orderKey: "a0" }),
      makeOutlineNode({ id: "nod_4", parentNodeId: asOutlineNodeId("nod_3"), orderKey: "a0" }),
      makeOutlineNode({ id: "nod_5", parentNodeId: asOutlineNodeId("nod_4"), orderKey: "a0" }),
      makeOutlineNode({ id: "nod_collapsed", orderKey: "a1", collapsed: true }),
      makeOutlineNode({
        id: "nod_hidden_child",
        parentNodeId: asOutlineNodeId("nod_collapsed"),
        orderKey: "a0",
      }),
    ];

    const flat = flattenDailyOutlineNodes(nodes);
    expect(flat.map((r) => [r.node.id, r.depth, r.visualDepth])).toEqual([
      [asOutlineNodeId("nod_0"), 0, 0],
      [asOutlineNodeId("nod_1"), 1, 1],
      [asOutlineNodeId("nod_2"), 2, 2],
      [asOutlineNodeId("nod_3"), 3, 3],
      [asOutlineNodeId("nod_4"), 4, 4],
      [asOutlineNodeId("nod_5"), 5, 4],
      [asOutlineNodeId("nod_collapsed"), 0, 0],
    ]);

    const zoomed = flattenDailyOutlineNodes(nodes, { focusRootId: asOutlineNodeId("nod_2") });
    expect(zoomed.map((r) => [r.node.id, r.depth])).toEqual([
      [asOutlineNodeId("nod_3"), 0],
      [asOutlineNodeId("nod_4"), 1],
      [asOutlineNodeId("nod_5"), 2],
    ]);

    expect(
      resolveMobileSyncDotStatus({
        isOnline: true,
        syncPhase: "idle",
        conflictCount: 2,
        isSyncingQueue: false,
      }),
    ).toBe("conflicts");
    expect(
      resolveMobileSyncDotStatus({
        isOnline: false,
        syncPhase: "offline",
        conflictCount: 0,
        isSyncingQueue: false,
      }),
    ).toBe("offline");
    expect(
      resolveMobileSyncDotStatus({
        isOnline: true,
        syncPhase: "syncing",
        conflictCount: 0,
        isSyncingQueue: false,
      }),
    ).toBe("syncing");
    expect(
      resolveMobileSyncDotStatus({
        isOnline: true,
        syncPhase: "idle",
        conflictCount: 0,
        isSyncingQueue: false,
      }),
    ).toBe("synced");
  });
});

describe("Wave 3 Threads helpers: status filtering, sorting & diff tokenization", () => {
  test("filters, counts, and prioritizes ADE thread bindings deterministically", () => {
    const bindings: AdeThreadBinding[] = [
      makeThreadBinding("th_done", "completed", { lastSyncedAt: "2026-12-07T12:00:00.000Z" }),
      makeThreadBinding("th_run", "running", { lastSyncedAt: "2026-12-07T11:00:00.000Z" }),
      makeThreadBinding("th_wait_read", "waiting_input", {
        unreadResult: false,
        lastSyncedAt: "2026-12-07T13:00:00.000Z",
      }),
      makeThreadBinding("th_wait_unread", "waiting_input", {
        unreadResult: true,
        lastSyncedAt: "2026-12-07T10:00:00.000Z",
      }),
      makeThreadBinding("th_queue", "queued", { lastSyncedAt: "2026-12-07T09:00:00.000Z" }),
      makeThreadBinding("th_fail", "failed", { lastSyncedAt: "2026-12-07T08:00:00.000Z" }),
    ];

    expect(countThreadsByFilter(bindings)).toEqual({
      waiting: 3,
      running: 1,
      done: 2,
      all: 6,
    });

    expect(matchesThreadFilter("waiting_input", "waiting")).toBe(true);
    expect(matchesThreadFilter("queued", "waiting")).toBe(true);
    expect(matchesThreadFilter("failed", "done")).toBe(true);

    const waitingList = filterAndSortThreadBindings(bindings, "waiting");
    expect(waitingList.map((b) => b.id)).toEqual([
      asThreadBindingId("th_wait_unread"),
      asThreadBindingId("th_wait_read"),
      asThreadBindingId("th_queue"),
    ]);

    const allSorted = filterAndSortThreadBindings(bindings, "all");
    expect(allSorted[0]?.id).toBe(asThreadBindingId("th_wait_unread"));
    expect(allSorted[allSorted.length - 1]?.id).toBe(asThreadBindingId("th_done"));

    for (const tab of THREAD_FILTER_TABS) {
      const key = resolveThreadFilterLabelKey(tab);
      expect(typeof resolveNestedCatalogValue(zhCN, key)).toBe("string");
      expect(typeof resolveNestedCatalogValue(enUS, key)).toBe("string");
    }
    const statuses: readonly AdeThreadStatus[] = [
      "queued",
      "running",
      "waiting_input",
      "completed",
      "failed",
      "canceled",
      "expired",
      "archived",
    ];
    for (const status of statuses) {
      const key = resolveThreadStatusLabelKey(status);
      expect(typeof resolveNestedCatalogValue(zhCN, key)).toBe("string");
      expect(typeof resolveNestedCatalogValue(enUS, key)).toBe("string");
    }
  });

  test("builds native diff tokens and hunks from pendingApproval.diffPreview and fenced diff summaries", () => {
    const approvalBinding = makeThreadBinding("th_diff", "waiting_input", {
      pendingApproval: {
        id: asApprovalId("apr_1"),
        action: "Update sync timeout",
        risk: "low",
        diffPreview: {
          oldSnippet: "const timeoutMs = 4000;\nconst retries = 2;",
          newSnippet: "const timeoutMs = 8000;\nconst retries = 2;",
        },
      },
    });

    const diffVm = buildThreadDiffViewModel(approvalBinding);
    expect(diffVm).not.toBeNull();
    expect(diffVm?.hunks.length).toBeGreaterThan(0);
    expect(diffVm?.tokens.some((tok) => tok.kind === "delete" && tok.text.includes("4000"))).toBe(
      true,
    );
    expect(diffVm?.tokens.some((tok) => tok.kind === "insert" && tok.text.includes("8000"))).toBe(
      true,
    );
    expect(diffVm?.additions).toBeGreaterThan(0);
    expect(diffVm?.deletions).toBeGreaterThan(0);

    const fencedBinding = makeThreadBinding("th_fence", "completed", {
      lastSummary: "Summary:\n```diff\n line 1\n-old line\n+new line\n```",
    });
    const parsedFence = parseUnifiedDiffFence(fencedBinding.lastSummary ?? "");
    expect(parsedFence).toEqual({
      oldText: "line 1\nold line",
      newText: "line 1\nnew line",
    });
    const fenceVm = buildThreadDiffViewModel(fencedBinding);
    expect(fenceVm?.tokens.some((tok) => tok.kind === "insert" && tok.text.includes("new"))).toBe(
      true,
    );

    const plainBinding = makeThreadBinding("th_plain", "completed", {
      lastSummary: "All checks passed with no diff.",
    });
    expect(buildThreadDiffViewModel(plainBinding)).toBeNull();
  });
});

describe("Capture helpers: live triggers and markdown formatting", () => {
  test("detects [[ wikilink and # tag triggers and inserts replacements at caret", () => {
    const wikiText = "Review [[Arch";
    const wikiTrigger = detectCaptureTrigger(wikiText, wikiText.length);
    expect(wikiTrigger).toEqual({
      kind: "wikilink",
      query: "Arch",
      rangeFrom: 7,
      rangeTo: 13,
    });
    if (wikiTrigger) {
      const applied = applyTriggerSuggestion(wikiText, wikiTrigger, "Architecture Spec");
      expect(applied.text).toBe("Review [[Architecture Spec]] ");
      expect(applied.selection).toEqual({
        start: applied.text.length,
        end: applied.text.length,
      });
    }

    const tagText = "Idea about #mob";
    const tagTrigger = detectCaptureTrigger(tagText, tagText.length);
    expect(tagTrigger).toEqual({
      kind: "tag",
      query: "mob",
      rangeFrom: 11,
      rangeTo: 15,
    });
    if (tagTrigger) {
      const applied = applyTriggerSuggestion(tagText, tagTrigger, "#mobile/native");
      expect(applied.text).toBe("Idea about #mobile/native ");
    }

    // Closed wikilinks and markdown headings do not falsely trigger
    expect(detectCaptureTrigger("See [[Done]] next", 17)).toBeNull();
    expect(detectCaptureTrigger("# Heading title", 15)).toBeNull();
  });

  test("applies inline bold/italic wrap, checklist insertion and trigger prefix", () => {
    const boldSelected = applyMarkdownInlineWrap("hello world", { start: 6, end: 11 }, "**");
    expect(boldSelected.text).toBe("hello **world**");
    expect(boldSelected.selection).toEqual({ start: 8, end: 13 });

    const italicCollapsed = applyMarkdownInlineWrap("note ", { start: 5, end: 5 }, "*");
    expect(italicCollapsed.text).toBe("note **");
    expect(italicCollapsed.selection).toEqual({ start: 6, end: 6 });

    const checklistMid = insertChecklistLine("First line", { start: 10, end: 10 });
    expect(checklistMid.text).toBe("First line\n- [ ] ");

    const prefixed = insertTriggerPrefix("Hello", { start: 5, end: 5 }, "[[");
    expect(prefixed.text).toBe("Hello [[");

    expect(
      filterDocSuggestions(
        [
          { id: "d1", title: "Alpha Design" },
          { id: "d1", title: "Alpha Design" },
          { id: "d2", title: "Beta Notes" },
        ],
        "alpha",
      ),
    ).toEqual([{ id: "d1", title: "Alpha Design" }]);

    expect(filterTagSuggestions(["mobile", "#Mobile", "research"], "mob")).toEqual(["mobile"]);

    // Bun runtime degrades KeyboardStickyView adapter safely to null
    expect(resolveKeyboardStickyView()).toBeNull();
  });
});

describe("Wave 3 Settings helpers: preference patch mapping & conflict diffs", () => {
  test("maps synced reader controls into schema-valid UserPreferencesPatch payloads while keeping appearance device-local", () => {
    for (const surface of SURFACE_OPTIONS) {
      expect(themePrefFieldToPatch("surface", surface)).toBeNull();
      const labelKey = resolveSurfaceLabelKey(surface);
      expect(typeof resolveNestedCatalogValue(zhCN, labelKey)).toBe("string");
      expect(typeof resolveNestedCatalogValue(enUS, labelKey)).toBe("string");
    }

    for (const accent of ACCENT_OPTIONS) {
      expect(themePrefFieldToPatch("accent", accent)).toBeNull();
      expect(typeof resolveNestedCatalogValue(zhCN, resolveAccentLabelKey(accent))).toBe("string");
      expect(typeof resolveNestedCatalogValue(enUS, resolveAccentLabelKey(accent))).toBe("string");
    }

    expect(themePrefFieldToPatch("typeset", "relaxed")).toBeNull();
    expect(themePrefFieldToPatch("motionProfile", "reduced-pulse")).toBeNull();

    for (const size of FONT_SIZE_OPTIONS) {
      expect(userPreferencesPatchSchema.safeParse(buildFontSizePreferencesPatch(size)).success).toBe(
        true,
      );
      expect(typeof resolveNestedCatalogValue(zhCN, resolveFontSizeLabelKey(size))).toBe("string");
      expect(typeof resolveNestedCatalogValue(enUS, resolveFontSizeLabelKey(size))).toBe("string");
    }

    expect(READER_FONT_OPTIONS).toEqual(["sans", "serif", "mono"]);
    for (const font of READER_FONT_OPTIONS) {
      expect(userPreferencesPatchSchema.safeParse(buildReaderFontPreferencesPatch(font)).success).toBe(
        true,
      );
      expect(typeof resolveNestedCatalogValue(zhCN, resolveReaderFontLabelKey(font))).toBe("string");
      expect(typeof resolveNestedCatalogValue(enUS, resolveReaderFontLabelKey(font))).toBe("string");
    }
    expect(buildReaderFontPreferencesPatch("serif")).toEqual({ reader: { fontFamily: "serif" } });
    expect(buildReaderFontPreferencesPatch("mono")).toEqual({ reader: { fontFamily: "mono" } });

    for (const paper of PAPER_OPTIONS) {
      expect(userPreferencesPatchSchema.safeParse(buildPaperPreferencesPatch(paper)).success).toBe(
        true,
      );
      expect(typeof resolveNestedCatalogValue(zhCN, resolvePaperLabelKey(paper))).toBe("string");
    }

    expect(typeof resolveNestedCatalogValue(zhCN, resolveSyncPhaseLabelKey("syncing"))).toBe(
      "string",
    );
    expect(typeof resolveNestedCatalogValue(enUS, resolveSyncPhaseLabelKey("offline"))).toBe(
      "string",
    );
  });

  test("locks single Inkade Native radii, spacing, and four-domain tokens across settings surfaces", () => {
    const light = buildMobileTheme({ preference: "light" });
    const dark = buildMobileTheme({ preference: "dark" });
    const expectedRadii = { control: 10, card: 14, group: 16, sheet: 24, pill: 999 };

    expect(light.radii).toEqual(expectedRadii);
    expect(dark.radii).toEqual(expectedRadii);
    expect(light.spacing.screenX).toBe(18);
    expect(light.spacing.sectionGap).toBe(28);
    expect(light.spacing.rowMinHeight).toBeGreaterThanOrEqual(56);
    expect(light.colors.trough).toBe(light.colors.subtleSurface);
    expect(dark.colors.trough).toBe(dark.colors.subtleSurface);
    expect(light.colors.elevated).toBe(light.colors.elevatedSurface);
    expect(dark.colors.elevated).toBe(dark.colors.elevatedSurface);
    expect(Object.hasOwn(light, "uiSkinId")).toBe(false);
    expect(Object.hasOwn(dark, "uiSkinId")).toBe(false);
  });

  test("tokenizes sync conflict diffs cleanly", () => {
    const conflictRecord: OutboxMutationRecord = {
      mutationId: "mut_conflict_1",
      clientId: "cli_mobile",
      clientSeq: 12,
      partitionKey: "doc:doc_abc",
      dependsOn: [],
      op: {
        op: "prose.patch",
        documentId: asDocumentId("doc_abc"),
        baseVersion: 3,
        baseContentSha256: "b".repeat(64),
        contentMarkdown: "Local offline paragraph\nShared line",
        contentSha256: "a".repeat(64),
        referencedAttachmentIds: [],
      },
      status: "conflict",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-07T10:00:00.000Z",
      updatedAt: "2026-12-07T10:01:00.000Z",
      conflictDetail: {
        entityId: asDocumentId("doc_abc"),
        baseVersion: 3,
        serverVersion: 4,
        serverContentMarkdown: "Remote server paragraph\nShared line",
        localContentMarkdown: "Local offline paragraph\nShared line",
        reason: "overlapping_edit",
        detectedAt: "2026-12-07T10:01:00.000Z",
      },
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
    };

    const conflictVm = buildConflictDiffViewModel(conflictRecord);
    expect(conflictVm).not.toBeNull();
    expect(conflictVm?.documentId).toBe("doc_abc");
    expect(conflictVm?.baseVersion).toBe(3);
    expect(conflictVm?.serverVersion).toBe(4);
    expect(conflictVm?.localExcerpt).toContain("Local offline");
    expect(conflictVm?.serverExcerpt).toContain("Remote server");
    expect(conflictVm?.tokens.some((tok) => tok.kind === "insert" && tok.text.includes("Local"))).toBe(
      true,
    );
    expect(conflictVm?.tokens.some((tok) => tok.kind === "delete" && tok.text.includes("Remote"))).toBe(
      true,
    );

    const noDetailRecord: OutboxMutationRecord = {
      ...conflictRecord,
      conflictDetail: null,
    };
    expect(buildConflictDiffViewModel(noDetailRecord)).toBeNull();
  });
});
