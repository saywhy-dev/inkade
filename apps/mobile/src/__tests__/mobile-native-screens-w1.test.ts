import { describe, expect, test } from "bun:test";
import {
  asApprovalId,
  asDocumentId,
  asDocumentTaskId,
  asHighlightId,
  asOutlineNodeId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  type AdeThreadBinding,
  type DocumentSummary,
  type Space,
  type WorkspaceHighlightItem,
  type WorkspaceTaskItem,
} from "@inkade/core";
import {
  buildMobileInboxItems,
  computeInboxBadgeCount,
  countWaitingThreads,
  filterInboxItemsBySegment,
  formatTabBadge,
  isInboxEligibleDocument,
  resolveInboxSpaceId,
} from "../features/inbox/inbox-helpers.ts";
import {
  buildDocumentMetaSignals,
  filterAndSortLibraryDocuments,
  filterLibraryHighlights,
} from "../features/library/library-helpers.ts";
import {
  highlightQueryInSnippet,
  mergeSearchResults,
} from "../features/search/search-helpers.ts";
import {
  buildTaskPatchTarget,
  computeTomorrowIsoDate,
  flattenTaskSections,
  getTaskEffectiveDate,
  groupMobileTasks,
  isTaskOverdue,
  resolveTaskPriorityLabelKey,
} from "../features/tasks/task-helpers.ts";
import type { MobileOfflineSearchResult } from "../storage/sync-sqlite-store.ts";

const WS_ID = asWorkspaceId("ws_test");
const SPACE_INBOX = asSpaceId("spc_inbox");
const SPACE_WORK = asSpaceId("spc_work");
const SPACE_READING = asSpaceId("spc_reading");

function makeSpace(id: ReturnType<typeof asSpaceId>, slug: string, name: string, color = "indigo"): Space {
  return {
    id,
    workspaceId: WS_ID,
    parentId: null,
    slug,
    name,
    color,
    sortOrder: 0,
    archivedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function makeDoc(
  id: string,
  overrides: Partial<DocumentSummary> = {},
): DocumentSummary {
  const kind = overrides.kind ?? "article";
  const base = {
    id: asDocumentId(id),
    workspaceId: WS_ID,
    spaceId: SPACE_WORK,
    visibility: "user" as const,
    title: `Doc ${id}`,
    slug: `doc-${id}`,
    dailyDate: null,
    excerpt: `Excerpt for ${id}`,
    tags: [] as readonly string[],
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human" as const,
    trashedAt: null,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-05T10:00:00.000Z",
    ...overrides,
  };
  if (kind === "clip") {
    return { ...base, kind: "clip" };
  }
  if (kind === "outline") {
    return { ...base, kind: "outline" };
  }
  return { ...base, kind: "article" };
}

function makeHighlight(
  id: string,
  overrides: Partial<WorkspaceHighlightItem> = {},
): WorkspaceHighlightItem {
  return {
    id: asHighlightId(id),
    workspaceId: WS_ID,
    documentId: asDocumentId("doc_1"),
    anchorKind: "quote",
    quote: `Quote ${id}`,
    prefixContext: "",
    suffixContext: "",
    color: "amber",
    noteMarkdown: "",
    bindingId: null,
    status: "open",
    anchorStatus: "anchored",
    resolvedAt: null,
    resolvedByType: null,
    createdAt: "2026-12-05T10:00:00.000Z",
    updatedAt: "2026-12-05T10:00:00.000Z",
    documentTitle: "Source Doc",
    documentKind: "article",
    spaceId: SPACE_WORK,
    documentTags: [],
    ...overrides,
  };
}

function makeTask(
  id: string,
  options: {
    readonly checked?: boolean;
    readonly scheduledDate?: string | null | undefined;
    readonly dueDate?: string | null | undefined;
    readonly dailyDate?: string | null;
    readonly priority?: "p1" | "p2" | "p3" | "p4" | null;
    readonly spaceId?: ReturnType<typeof asSpaceId>;
    readonly sourceEngine?: "outline" | "markdown";
    readonly blockKey?: string;
    readonly lineIndex?: number;
    readonly updatedAt?: string;
    readonly completedAt?: string | null;
    readonly title?: string;
  } = {},
): WorkspaceTaskItem {
  const docId = asDocumentId(`doc_${id}`);
  const nodeId = asOutlineNodeId(`nod_${id}`);
  const updatedAt = options.updatedAt ?? "2026-12-05T10:00:00.000Z";
  const text = options.title ?? `Task ${id}`;
  return {
    ...(options.sourceEngine === "markdown"
      ? {
          taskId: asDocumentTaskId(`tsk_${id}`),
          sourceEngine: "markdown" as const,
          blockKey: options.blockKey ?? `blk_${id}`,
          lineIndex: options.lineIndex ?? 4,
        }
      : {
          sourceEngine: "outline" as const,
        }),
    node: {
      id: nodeId,
      documentId: docId,
      parentNodeId: null,
      orderKey: "a0",
      contentMarkdown: text,
      contentText: text,
      checked: options.checked ?? false,
      collapsed: false,
      authorType: "human",
      authorId: null,
      sourceBindingId: null,
      priority: options.priority ?? null,
      ...("scheduledDate" in options ? { scheduledDate: options.scheduledDate } : {}),
      ...("dueDate" in options ? { dueDate: options.dueDate } : {}),
      completedAt: options.completedAt ?? null,
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt,
      deletedAt: null,
    },
    document: {
      id: docId,
      title: `Doc ${id}`,
      kind: options.sourceEngine === "markdown" ? "article" : "outline",
      spaceId: options.spaceId ?? SPACE_WORK,
      dailyDate: options.dailyDate ?? null,
      tags: [],
    },
    bindings: [],
  };
}

function makeThreadBinding(
  id: string,
  overrides: Partial<AdeThreadBinding> = {},
): AdeThreadBinding {
  return {
    id: asThreadBindingId(id),
    workspaceId: WS_ID,
    documentId: asDocumentId("doc_1"),
    nodeId: null,
    selectionAnchor: null,
    adeKind: "codex",
    externalWorkspaceId: null,
    externalThreadId: `ext_${id}`,
    deepLink: null,
    title: `Thread ${id}`,
    status: "running",
    lastSummary: null,
    unreadResult: false,
    lastSyncedAt: "2026-12-05T10:00:00.000Z",
    createdAt: "2026-12-05T09:00:00.000Z",
    ...overrides,
  };
}

describe("Library helpers: filtering, sorting, highlights feed & metadata cap", () => {
  test("filters system docs, separates active vs trash, filters by space/kind, and sorts cleanly", () => {
    const docs: readonly DocumentSummary[] = [
      makeDoc("doc_a", {
        title: "Beta Note",
        spaceId: SPACE_WORK,
        kind: "article",
        updatedAt: "2026-12-05T12:00:00.000Z",
        createdAt: "2026-12-01T08:00:00.000Z",
      }),
      makeDoc("doc_b", {
        title: "Alpha Pinned",
        spaceId: SPACE_WORK,
        kind: "outline",
        pinned: true,
        updatedAt: "2026-12-02T12:00:00.000Z",
        createdAt: "2026-12-04T08:00:00.000Z",
      }),
      makeDoc("doc_c", {
        title: "Clip in Reading",
        spaceId: SPACE_READING,
        kind: "clip",
        updatedAt: "2026-12-06T12:00:00.000Z",
        createdAt: "2026-12-06T08:00:00.000Z",
      }),
      makeDoc("doc_sys", {
        title: "Internal Tasks Inbox",
        visibility: "tasks_inbox",
        spaceId: SPACE_WORK,
      }),
      makeDoc("doc_trash_1", {
        title: "Old Trash",
        trashedAt: "2026-12-04T09:00:00.000Z",
      }),
      makeDoc("doc_trash_2", {
        title: "Newer Trash",
        trashedAt: "2026-12-06T09:00:00.000Z",
      }),
    ];

    // Default active list: excludes system_hidden/tasks_inbox & trashed; pinned first then updatedAt desc
    const activeByUpdated = filterAndSortLibraryDocuments(docs);
    expect(activeByUpdated.map((d) => d.id)).toEqual([
      asDocumentId("doc_b"),
      asDocumentId("doc_c"),
      asDocumentId("doc_a"),
    ]);

    // Sort by created: pinned first then createdAt desc
    const activeByCreated = filterAndSortLibraryDocuments(docs, { sort: "created" });
    expect(activeByCreated.map((d) => d.id)).toEqual([
      asDocumentId("doc_b"),
      asDocumentId("doc_c"),
      asDocumentId("doc_a"),
    ]);

    // Sort by title: strictly alphabetical
    const activeByTitle = filterAndSortLibraryDocuments(docs, { sort: "title" });
    expect(activeByTitle.map((d) => d.id)).toEqual([
      asDocumentId("doc_b"),
      asDocumentId("doc_a"),
      asDocumentId("doc_c"),
    ]);

    // Filter by spaceId + kind
    const workArticles = filterAndSortLibraryDocuments(docs, {
      spaceId: SPACE_WORK,
      kind: "article",
    });
    expect(workArticles.map((d) => d.id)).toEqual([asDocumentId("doc_a")]);

    // Trash view: sorted by trashedAt desc
    const trashed = filterAndSortLibraryDocuments(docs, { trashed: true });
    expect(trashed.map((d) => d.id)).toEqual([
      asDocumentId("doc_trash_2"),
      asDocumentId("doc_trash_1"),
    ]);
  });

  test("filters Global Highlights Feed (G2) by space and color in newest-first order", () => {
    const highlights = [
      makeHighlight("hl_1", {
        spaceId: SPACE_WORK,
        color: "amber",
        createdAt: "2026-12-01T10:00:00.000Z",
      }),
      makeHighlight("hl_2", {
        spaceId: SPACE_WORK,
        color: "blue",
        createdAt: "2026-12-06T10:00:00.000Z",
      }),
      makeHighlight("hl_3", {
        spaceId: SPACE_READING,
        color: "blue",
        createdAt: "2026-12-07T10:00:00.000Z",
      }),
    ];

    expect(filterLibraryHighlights(highlights).map((h) => h.id)).toEqual([
      asHighlightId("hl_3"),
      asHighlightId("hl_2"),
      asHighlightId("hl_1"),
    ]);

    expect(
      filterLibraryHighlights(highlights, { spaceId: SPACE_WORK, color: "blue" }).map((h) => h.id),
    ).toEqual([asHighlightId("hl_2")]);
  });

  test("caps document row metadata to <= 3 signals and prefers first tag over kind", () => {
    const spaceById = new Map<ReturnType<typeof asSpaceId>, Space>([
      [SPACE_WORK, makeSpace(SPACE_WORK, "work", "Work", "emerald")],
    ]);
    const kindLabels = { article: "Article", outline: "Outline", clip: "Clip" } as const;

    const tagged = makeDoc("doc_tagged", { spaceId: SPACE_WORK, tags: ["mobile", "design"] });
    const taggedMeta = buildDocumentMetaSignals(tagged, {
      spaceById,
      resolveColor: () => "#059669",
      kindLabels,
      nowMs: Date.parse("2026-12-05T11:00:00.000Z"),
      locale: "en-US",
    });
    expect(taggedMeta.length).toBeLessThanOrEqual(3);
    expect(taggedMeta.map((m) => m.key)).toEqual(["space", "time", "tag"]);
    expect(taggedMeta[0]?.dotColor).toBe("#059669");
    expect(taggedMeta[2]?.label).toBe("#mobile");

    const untagged = makeDoc("doc_plain", { spaceId: SPACE_WORK, kind: "clip", tags: [] });
    const untaggedMeta = buildDocumentMetaSignals(untagged, {
      spaceById,
      resolveColor: () => "#059669",
      kindLabels,
      nowMs: Date.parse("2026-12-05T11:00:00.000Z"),
      locale: "en-US",
    });
    expect(untaggedMeta.map((m) => m.key)).toEqual(["space", "time", "kind"]);
    expect(untaggedMeta[2]?.label).toBe("Clip");
  });
});

describe("Task helpers: bucketing, defer calendar math & dual-engine patch routing", () => {
  test("groups tasks into Today (with overdue first), Upcoming, No Date, and Completed", () => {
    const todayIso = "2026-12-07";
    const tasks: readonly WorkspaceTaskItem[] = [
      makeTask("overdue", { scheduledDate: "2026-12-05", priority: "p3" }),
      makeTask("today_p2", { scheduledDate: "2026-12-07", priority: "p2" }),
      makeTask("today_p1", { dueDate: "2026-12-07", priority: "p1" }),
      makeTask("daily_inherited", { dailyDate: "2026-12-07", priority: "p4" }),
      makeTask("upcoming_later", { scheduledDate: "2026-12-12" }),
      makeTask("upcoming_tomorrow", { scheduledDate: "2026-12-08" }),
      makeTask("anytime_explicit", { scheduledDate: null, dailyDate: "2026-12-07" }),
      makeTask("no_date_p1", { priority: "p1" }),
      makeTask("done_old", { checked: true, completedAt: "2026-12-06T08:00:00.000Z" }),
      makeTask("done_new", { checked: true, completedAt: "2026-12-07T09:00:00.000Z" }),
    ];

    const sections = groupMobileTasks(tasks, { todayIso });
    expect(sections.map((s) => s.key)).toEqual(["today", "upcoming", "no_date", "completed"]);

    expect(sections[0]?.items.map((t) => t.node.id)).toEqual([
      asOutlineNodeId("nod_overdue"),
      asOutlineNodeId("nod_today_p1"),
      asOutlineNodeId("nod_today_p2"),
      asOutlineNodeId("nod_daily_inherited"),
    ]);
    expect(sections[1]?.items.map((t) => t.node.id)).toEqual([
      asOutlineNodeId("nod_upcoming_tomorrow"),
      asOutlineNodeId("nod_upcoming_later"),
    ]);
    expect(sections[2]?.items.map((t) => t.node.id)).toEqual([
      asOutlineNodeId("nod_no_date_p1"),
      asOutlineNodeId("nod_anytime_explicit"),
    ]);
    expect(sections[3]?.items.map((t) => t.node.id)).toEqual([
      asOutlineNodeId("nod_done_new"),
      asOutlineNodeId("nod_done_old"),
    ]);

    expect(isTaskOverdue(tasks[0]!, todayIso)).toBe(true);
    expect(isTaskOverdue(tasks[1]!, todayIso)).toBe(false);
    expect(getTaskEffectiveDate(tasks[6]!)).toBeNull();
    expect(resolveTaskPriorityLabelKey("p1")).toBe("tasks.priorityShortP1");
    expect(resolveTaskPriorityLabelKey(null)).toBeNull();

    const flattened = flattenTaskSections(sections);
    expect(flattened.filter((r) => r.kind === "header")).toHaveLength(4);
    expect(flattened.filter((r) => r.kind === "task")).toHaveLength(10);
  });

  test("computes tomorrow ISO date cleanly across month-end, leap year, and year boundaries", () => {
    expect(computeTomorrowIsoDate("2026-12-07")).toBe("2026-12-08");
    expect(computeTomorrowIsoDate("2026-01-31")).toBe("2026-02-01");
    expect(computeTomorrowIsoDate("2026-02-28")).toBe("2026-03-01");
    expect(computeTomorrowIsoDate("2028-02-28")).toBe("2028-02-29");
    expect(computeTomorrowIsoDate("2028-02-29")).toBe("2028-03-01");
    expect(computeTomorrowIsoDate("2026-12-31")).toBe("2027-01-01");
  });

  test("routes markdown tasks vs outline tasks to their respective local-first mutation targets", () => {
    const mdTask = makeTask("md1", {
      sourceEngine: "markdown",
      blockKey: "blk_md_7",
      lineIndex: 11,
      title: "Ship native tasks",
    });
    const outlineTask = makeTask("out1", {
      sourceEngine: "outline",
      dailyDate: "2026-12-07",
    });

    expect(buildTaskPatchTarget(mdTask)).toEqual({
      engine: "markdown",
      documentId: asDocumentId("doc_md1"),
      selector: {
        blockKey: "blk_md_7",
        title: "Ship native tasks",
        lineIndex: 11,
      },
      taskId: asDocumentTaskId("tsk_md1"),
    });

    expect(buildTaskPatchTarget(outlineTask)).toEqual({
      engine: "outline",
      documentId: asDocumentId("doc_out1"),
      nodeId: asOutlineNodeId("nod_out1"),
      dailyDate: "2026-12-07",
    });
  });
});

describe("Inbox helpers: eligibility, triage state, segments & tab badge math", () => {
  test("classifies inbox docs, respects archived/snoozed triage state, and resurfaces expired snooze", () => {
    const nowMs = Date.parse("2026-12-07T12:00:00.000Z");
    const spaces = [
      makeSpace(SPACE_INBOX, "inbox", "Inbox"),
      makeSpace(SPACE_WORK, "work", "Work"),
    ];
    expect(resolveInboxSpaceId(spaces)).toBe(SPACE_INBOX);

    const docs: readonly DocumentSummary[] = [
      makeDoc("doc_in_inbox", {
        spaceId: SPACE_INBOX,
        updatedAt: "2026-12-07T10:00:00.000Z",
      }),
      makeDoc("doc_clip", {
        spaceId: SPACE_WORK,
        kind: "clip",
        sourceUrl: "https://docs.expo.dev/router/introduction",
        updatedAt: "2026-12-07T11:00:00.000Z",
      }),
      makeDoc("doc_unread_agent", {
        spaceId: SPACE_WORK,
        unreadAgentUpdate: true,
        updatedAt: "2026-12-07T09:00:00.000Z",
      }),
      makeDoc("doc_archived", {
        spaceId: SPACE_INBOX,
        triage: { archived: true, snoozedUntil: null, markedUnread: false },
      }),
      makeDoc("doc_snoozed_future", {
        spaceId: SPACE_INBOX,
        triage: {
          archived: false,
          snoozedUntil: "2026-12-08T09:00:00.000Z",
          markedUnread: false,
        },
      }),
      makeDoc("doc_snoozed_expired", {
        spaceId: SPACE_INBOX,
        triage: {
          archived: false,
          snoozedUntil: "2026-12-07T08:00:00.000Z",
          markedUnread: false,
        },
        updatedAt: "2026-12-07T08:30:00.000Z",
      }),
      makeDoc("doc_trashed", {
        spaceId: SPACE_INBOX,
        trashedAt: "2026-12-07T07:00:00.000Z",
      }),
      makeDoc("doc_regular_work", {
        spaceId: SPACE_WORK,
        kind: "article",
      }),
    ];

    expect(isInboxEligibleDocument(docs[3]!, SPACE_INBOX, nowMs)).toBe(false);
    expect(isInboxEligibleDocument(docs[4]!, SPACE_INBOX, nowMs)).toBe(false);
    expect(isInboxEligibleDocument(docs[5]!, SPACE_INBOX, nowMs)).toBe(true);
    expect(isInboxEligibleDocument(docs[7]!, SPACE_INBOX, nowMs)).toBe(false);

    const items = buildMobileInboxItems(docs, { inboxSpaceId: SPACE_INBOX, nowMs });
    // Unread agent update comes first, then updatedAt desc
    expect(items.map((i) => i.doc.id)).toEqual([
      asDocumentId("doc_unread_agent"),
      asDocumentId("doc_clip"),
      asDocumentId("doc_in_inbox"),
      asDocumentId("doc_snoozed_expired"),
    ]);
    expect(items[1]?.sourceHost).toBe("docs.expo.dev");

    expect(filterInboxItemsBySegment(items, "all")).toHaveLength(4);
    expect(filterInboxItemsBySegment(items, "clips").map((i) => i.doc.id)).toEqual([
      asDocumentId("doc_clip"),
    ]);
    expect(filterInboxItemsBySegment(items, "sync")).toHaveLength(0);

    expect(computeInboxBadgeCount(items, 2, 1)).toBe(7);
    expect(formatTabBadge(0)).toBeUndefined();
    expect(formatTabBadge(7)).toBe(7);
    expect(formatTabBadge(142)).toBe("99+");
  });

  test("counts waiting threads accurately across waiting_input and undecided approvals", () => {
    const bindings: readonly AdeThreadBinding[] = [
      makeThreadBinding("th_1", { status: "waiting_input" }),
      makeThreadBinding("th_2", {
        status: "running",
        pendingApproval: {
          id: asApprovalId("apr_1"),
          action: "Rewrite section",
          risk: "medium",
          decision: null,
        },
      }),
      makeThreadBinding("th_3", {
        status: "running",
        pendingApproval: {
          id: asApprovalId("apr_2"),
          action: "Already approved",
          risk: "low",
          decision: "approved",
        },
      }),
      makeThreadBinding("th_4", { status: "completed" }),
    ];

    expect(countWaitingThreads(bindings)).toBe(2);
  });
});

describe("Search helpers: FTS5 + remote deduplication & snippet highlighting", () => {
  test("deduplicates local FTS5 and remote hits, enriches overlap metadata, and filters by kind", () => {
    const localHits: readonly MobileOfflineSearchResult[] = [
      {
        id: asDocumentId("doc_shared"),
        spaceId: SPACE_WORK,
        updatedAt: "2026-12-07T14:00:00.000Z",
        score: 0.95,
        terms: ["fts5"],
        title: "Sync Architecture",
        slug: "sync-architecture",
        kind: "article",
        excerpt: "Local SQLite FTS5 sync architecture overview",
        tags: ["sync"],
      },
      {
        id: asDocumentId("doc_local_only"),
        spaceId: SPACE_WORK,
        updatedAt: "2026-12-07T13:00:00.000Z",
        score: 0.72,
        terms: ["fts5"],
        title: "Mobile Launch",
        slug: "mobile-launch",
        kind: "outline",
        excerpt: "Offline outline notes for mobile launch",
        tags: ["mobile"],
      },
    ];

    const remoteDocs: readonly DocumentSummary[] = [
      makeDoc("doc_shared", {
        title: "Sync Architecture v2",
        spaceId: SPACE_WORK,
        kind: "article",
        tags: ["sync", "sqlite"],
        updatedAt: "2026-12-07T15:00:00.000Z",
      }),
      makeDoc("doc_remote_clip", {
        title: "Web Clip on FTS5",
        spaceId: SPACE_READING,
        kind: "clip",
        excerpt: "Exploring FTS5 tokenizers for CJK search",
        updatedAt: "2026-12-07T14:00:00.000Z",
      }),
      makeDoc("doc_remote_trashed", {
        title: "Trashed FTS5",
        trashedAt: "2026-12-06T00:00:00.000Z",
      }),
    ];

    const merged = mergeSearchResults({
      localHits,
      remoteDocs,
      query: "FTS5",
      kindFilter: "all",
    });

    expect(merged.map((r) => r.id)).toEqual([
      asDocumentId("doc_shared"),
      asDocumentId("doc_local_only"),
      asDocumentId("doc_remote_clip"),
    ]);
    expect(merged[0]?.source).toBe("both");
    expect(merged[0]?.title).toBe("Sync Architecture v2");
    expect(merged[0]?.spaceId).toBe(SPACE_WORK);
    expect(merged[0]?.tags).toEqual(["sync", "sqlite"]);
    expect(merged[0]?.snippetMarkdown).toContain("==FTS5==");
    expect(merged[1]?.source).toBe("local");
    expect(merged[2]?.source).toBe("remote");

    const clipsOnly = mergeSearchResults({
      localHits,
      remoteDocs,
      query: "FTS5",
      kindFilter: "clip",
    });
    expect(clipsOnly.map((r) => r.id)).toEqual([asDocumentId("doc_remote_clip")]);
  });

  test("highlights multi-term, CJK, and regex-special queries safely in snippets", () => {
    expect(highlightQueryInSnippet("C++ & SQLite 离线检索体验极佳", "C++ 离线检索")).toBe(
      "==C++== & SQLite ==离线检索==体验极佳",
    );
    expect(highlightQueryInSnippet("Plain text without match", "")).toBe(
      "Plain text without match",
    );
  });
});
