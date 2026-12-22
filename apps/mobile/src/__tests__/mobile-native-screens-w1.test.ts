import { describe, expect, test } from "bun:test";
import {
  asApprovalId,
  asDocumentId,
  asEntityCommentId,
  asSpaceId,
  asTaskId,
  asThreadBindingId,
  asWorkflowStateId,
  asWorkspaceId,
  type AdeThreadBinding,
  type DocumentSummary,
  type EntityCommentListItem,
  type Space,
  type TaskPriority,
  type TaskRecord,
  type WorkflowStateRecord,
} from "@inkade/core";
import {
  buildMobileInboxItems,
  buildMobileUnifiedInbox,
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
  filterLibraryComments,
} from "../features/library/library-helpers.ts";
import {
  highlightQueryInSnippet,
  mergeSearchResults,
} from "../features/search/search-helpers.ts";
import {
  computeNextWeekIsoDate,
  computeTomorrowIsoDate,
  enrichTasksForProjection,
  flattenTaskSections,
  getTaskEffectiveDate,
  groupMobileTasks,
  isTaskOverdue,
  isTaskRecordDone,
  resolveTaskPriorityLabelKey,
  resolveTaskRowMicroIndicators,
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
    icon: null,
    defaultKind: null,
    guidanceDocId: null,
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
    trustTier: "owner_authored" as const,
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    icon: null,
    docStatus: null,
    sourceUrl: null,
    sourceMeta: null,
    properties: null,
    unreadAgentUpdate: false,
    lastEditedByType: "human" as const,
    trashedAt: null,
    trashGeneration: null,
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

function makeComment(
  id: string,
  overrides: Partial<EntityCommentListItem> = {},
): EntityCommentListItem {
  return {
    id: asEntityCommentId(id),
    workspaceId: WS_ID,
    spaceId: SPACE_WORK,
    targetType: "document",
    targetId: asDocumentId("doc_1"),
    parentId: null,
    anchorKind: "text_quote",
    color: "amber",
    anchor: { quote: `Quote ${id}`, anchorStatus: "anchored" },
    bodyMarkdown: "",
    authorType: "human",
    authorId: null,
    authorName: "Alice",
    trustTier: "owner_authored",
    bindingId: null,
    wakeEventId: null,
    sentToAgentAt: null,
    status: "open",
    resolvedAt: null,
    resolvedByType: null,
    version: 1,
    createdAt: "2026-12-05T10:00:00.000Z",
    updatedAt: "2026-12-05T10:00:00.000Z",
    deletedAt: null,
    targetTitle: "Source Doc",
    targetTags: [],
    ...overrides,
  };
}

const STATE_TODO: WorkflowStateRecord = {
  id: asWorkflowStateId("wst_todo"),
  workspaceId: WS_ID,
  scopeType: "workspace",
  scopeId: null,
  name: "Todo",
  category: "unstarted",
  color: "slate",
  position: 0,
  isDefault: true,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
};

const STATE_DONE: WorkflowStateRecord = {
  ...STATE_TODO,
  id: asWorkflowStateId("wst_done"),
  name: "Done",
  category: "completed",
  color: "emerald",
  position: 1,
  isDefault: false,
};

function makeTask(
  id: string,
  options: {
    readonly completed?: boolean;
    readonly scheduledDate?: string | null | undefined;
    readonly dueDate?: string | null | undefined;
    readonly priority?: TaskPriority;
    readonly spaceId?: ReturnType<typeof asSpaceId>;
    readonly updatedAt?: string;
    readonly completedAt?: string | null;
    readonly title?: string;
    readonly delegatedBindingId?: ReturnType<typeof asThreadBindingId> | null;
    readonly recurrenceRule?: string | null;
  } = {},
): TaskRecord {
  const updatedAt = options.updatedAt ?? "2026-12-05T10:00:00.000Z";
  const completed = options.completed ?? Boolean(options.completedAt);
  return {
    id: asTaskId(id),
    workspaceId: WS_ID,
    spaceId: options.spaceId ?? SPACE_WORK,
    projectId: null,
    milestoneId: null,
    parentTaskId: null,
    treeDepth: 0,
    sequenceNumber: 1,
    taskKey: null,
    orderKey: "a0",
    title: options.title ?? `Task ${id}`,
    descriptionMarkdown: "",
    descriptionText: "",
    statusId: completed ? STATE_DONE.id : STATE_TODO.id,
    cancelRevertStatusId: null,
    priority: options.priority ?? "none",
    assigneeId: null,
    delegatedBindingId: options.delegatedBindingId ?? null,
    reporterId: null,
    estimate: null,
    scheduledDate: options.scheduledDate ?? null,
    scheduledSlot: null,
    scheduledStartMin: null,
    durationMin: null,
    dueDate: options.dueDate ?? null,
    dueTimeMin: null,
    timezone: "UTC",
    recurrenceRule: options.recurrenceRule ?? null,
    recurrenceMode: "schedule",
    spawnedNextTaskId: null,
    sourceKind: "native",
    trustTier: "owner_authored",
    properties: null,
    tags: [],
    version: 1,
    completedAt: completed ? (options.completedAt ?? updatedAt) : null,
    canceledAt: null,
    trashedAt: null,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt,
  };
}

function makeThreadBinding(
  id: string,
  overrides: Partial<AdeThreadBinding> = {},
): AdeThreadBinding {
  return {
    id: asThreadBindingId(id),
    workspaceId: WS_ID,
    spaceId: SPACE_WORK,
    target: { entityType: "document", entityId: asDocumentId("doc_1") },
    targetTitle: "Doc 1",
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
        title: "Internal System Doc",
        visibility: "system_hidden",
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

    // Default active list: excludes system_hidden & trashed; pinned first then updatedAt desc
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

  test("filters Global Comments Feed by space and color in newest-first order", () => {
    const comments = [
      makeComment("cmt_1", {
        spaceId: SPACE_WORK,
        color: "amber",
        createdAt: "2026-12-01T10:00:00.000Z",
      }),
      makeComment("cmt_2", {
        spaceId: SPACE_WORK,
        color: "sky",
        createdAt: "2026-12-06T10:00:00.000Z",
      }),
      makeComment("cmt_3", {
        spaceId: SPACE_READING,
        color: "sky",
        createdAt: "2026-12-07T10:00:00.000Z",
      }),
    ];

    expect(filterLibraryComments(comments).map((c) => c.id)).toEqual([
      asEntityCommentId("cmt_3"),
      asEntityCommentId("cmt_2"),
      asEntityCommentId("cmt_1"),
    ]);

    expect(
      filterLibraryComments(comments, { spaceId: SPACE_WORK, color: "sky" }).map((c) => c.id),
    ).toEqual([asEntityCommentId("cmt_2")]);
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

describe("Task helpers: bucketing, defer calendar math & V2 workflow classification", () => {
  test("groups first-class TaskRecord items into Today (with overdue first), Upcoming, No Date, and Completed", () => {
    const todayIso = "2026-12-07";
    const statesById = new Map([
      [STATE_TODO.id, STATE_TODO],
      [STATE_DONE.id, STATE_DONE],
    ]);
    const records: readonly TaskRecord[] = [
      makeTask("overdue", { scheduledDate: "2026-12-05", priority: "p3" }),
      makeTask("today_p2", { scheduledDate: "2026-12-07", priority: "p2" }),
      makeTask("today_p1", { dueDate: "2026-12-07", priority: "p1" }),
      makeTask("upcoming_later", { scheduledDate: "2026-12-12" }),
      makeTask("upcoming_tomorrow", { scheduledDate: "2026-12-08" }),
      makeTask("no_date_p1", { priority: "p1" }),
      makeTask("done_old", { completed: true, completedAt: "2026-12-06T08:00:00.000Z" }),
      makeTask("done_new", { completed: true, completedAt: "2026-12-07T09:00:00.000Z" }),
    ];
    const tasks = enrichTasksForProjection(records, statesById);

    const sections = groupMobileTasks(tasks, { todayIso });
    expect(sections.map((s) => s.key)).toEqual(["today", "upcoming", "no_date", "completed"]);

    expect(sections[0]?.items.map((t) => t.id)).toEqual([
      asTaskId("overdue"),
      asTaskId("today_p1"),
      asTaskId("today_p2"),
    ]);
    expect(sections[1]?.items.map((t) => t.id)).toEqual([
      asTaskId("upcoming_tomorrow"),
      asTaskId("upcoming_later"),
    ]);
    expect(sections[2]?.items.map((t) => t.id)).toEqual([asTaskId("no_date_p1")]);
    expect(sections[3]?.items.map((t) => t.id)).toEqual([
      asTaskId("done_new"),
      asTaskId("done_old"),
    ]);

    expect(isTaskOverdue(tasks[0]!, todayIso)).toBe(true);
    expect(isTaskOverdue(tasks[1]!, todayIso)).toBe(false);
    expect(getTaskEffectiveDate(tasks[5]!)).toBeNull();
    expect(resolveTaskPriorityLabelKey("p1")).toBe("tasks.priorityShortP1");
    expect(resolveTaskPriorityLabelKey("none")).toBeNull();

    const flattened = flattenTaskSections(sections);
    expect(flattened.filter((r) => r.kind === "header")).toHaveLength(4);
    expect(flattened.filter((r) => r.kind === "task")).toHaveLength(8);
  });

  test("computes tomorrow ISO date cleanly across month-end, leap year, and year boundaries", () => {
    expect(computeTomorrowIsoDate("2026-12-07")).toBe("2026-12-08");
    expect(computeTomorrowIsoDate("2026-01-31")).toBe("2026-02-01");
    expect(computeTomorrowIsoDate("2026-02-28")).toBe("2026-03-01");
    expect(computeTomorrowIsoDate("2028-02-28")).toBe("2028-02-29");
    expect(computeTomorrowIsoDate("2028-02-29")).toBe("2028-03-01");
    expect(computeTomorrowIsoDate("2026-12-31")).toBe("2027-01-01");
  });

  test("computes next week as the coming Monday, shared with Web via @inkade/core", () => {
    expect(computeNextWeekIsoDate("2026-12-16")).toBe("2026-12-21");
    expect(computeNextWeekIsoDate("2026-12-18")).toBe("2026-12-21");
    expect(computeNextWeekIsoDate("2026-12-20")).toBe("2026-12-21");
    expect(computeNextWeekIsoDate("2026-12-21")).toBe("2026-12-28");
    expect(computeNextWeekIsoDate("2026-12-31")).toBe("2027-01-04");
  });

  test("resolves workflow state completion and micro-indicators on first-class tasks", () => {
    const delegated = makeTask("delegated_1", {
      delegatedBindingId: asThreadBindingId("thr_dev"),
      recurrenceRule: "weekly",
    });
    expect(resolveTaskRowMicroIndicators(delegated)).toEqual(["recurrence", "delegate"]);
    expect(isTaskRecordDone(delegated, STATE_TODO)).toBe(false);
    expect(isTaskRecordDone(delegated, STATE_DONE)).toBe(true);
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
        triage: { archived: true, snoozedUntil: null, markedUnread: false , noteMarkdown: null },
}),
      makeDoc("doc_snoozed_future", {
        spaceId: SPACE_INBOX,
        triage: {
          archived: false,
          snoozedUntil: "2026-12-08T09:00:00.000Z",
          markedUnread: false,
          noteMarkdown: null,
        },
}),
      makeDoc("doc_snoozed_expired", {
        spaceId: SPACE_INBOX,
        triage: {
          archived: false,
          snoozedUntil: "2026-12-07T08:00:00.000Z",
          markedUnread: false,
          noteMarkdown: null,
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

    const unified = buildMobileUnifiedInbox({
      docs,
      inboxSpaceId: SPACE_INBOX,
      nowMs,
    });
    expect(filterInboxItemsBySegment(unified.pending, "pending")).toHaveLength(1);
    expect(
      filterInboxItemsBySegment(
        [...unified.pending, ...unified.clips, ...unified.snoozed],
        "clips",
      ).map((entry) => (entry.kind === "clip" ? entry.doc.id : null)),
    ).toEqual([
      asDocumentId("doc_clip"),
      asDocumentId("doc_in_inbox"),
      asDocumentId("doc_snoozed_expired"),
    ]);
    expect(unified.snoozed).toHaveLength(1);
    expect(filterInboxItemsBySegment(unified.pending, "snoozed")).toHaveLength(0);

    expect(computeInboxBadgeCount(unified.pending, 2, 1)).toBe(4);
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
      asDocumentId("doc_remote_clip"),
      asDocumentId("doc_shared"),
      asDocumentId("doc_local_only"),
    ]);
    expect(merged[0]?.source).toBe("remote");
    expect(merged[1]?.source).toBe("both");
    expect(merged[1]?.title).toBe("Sync Architecture v2");
    expect(merged[1]?.spaceId).toBe(SPACE_WORK);
    expect(merged[1]?.tags).toEqual(["sync", "sqlite"]);
    expect(merged[1]?.snippetMarkdown).toContain("==FTS5==");
    expect(merged[2]?.source).toBe("local");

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
