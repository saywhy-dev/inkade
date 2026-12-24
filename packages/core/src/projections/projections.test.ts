import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  asDocumentId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asThreadBindingId,
  asWorkflowStateId,
  asWorkspaceId,
} from "../ids.ts";
import {
  BATCH_TRIAGE_DOCUMENTS_MAX_ITEMS,
  agentPendingApprovalSchema,
  batchTriageDocumentsInputSchema,
  type AdeThreadBinding,
  type DocumentSummary,
  type RelatedDocumentHit,
  type Space,
} from "../types/index.ts";
import { buildDailyActivityGrid, extractLocalIsoDate } from "./daily-activity-grid.ts";
import {
  buildHighlightSegments,
  buildMatchingSpaceIds,
  classifyTaskDateTone,
  computeInboxActionCount,
  computeTaskProjectionStats,
  computeTomorrowMorningIso,
  deriveBindingAttention,
  filterAndSortLibraryDocuments,
  formatHighlightSegmentsAsMarkdown,
  getDocumentInboxSnoozedUntil,
  getTaskEffectiveDate,
  groupProjectionTasks,
  groupProjectionTasksByBucket,
  INBOX_STALE_WINDOW_MS,
  isDocumentInboxUnread,
  isEmptyDailyDocument,
  isInboxArchivedDocument,
  isInboxDocumentStale,
  isInboxEligibleDocument,
  isInboxSnoozeActive,
  isSelfAuthoredInboxComment,
  isTaskOverdue,
  mergeUnifiedSearchHits,
  projectInboxDocuments,
  projectLibraryDocuments,
  resolveInboxSpaceId,
  SEARCH_MATCH_TIERS,
  classifySearchMatchTier,
  dedupeSearchHits,
  sortSearchHitsExactTitleFirst,
  selectResurfacingCandidates,
  tagMatchesHierarchyFilter,
  type TaskProjectionItem,
} from "./index.ts";

const WS_ID = asWorkspaceId("ws_proj");
const SPC_INBOX = asSpaceId("spc_inbox");
const SPC_ROOT = asSpaceId("spc_root");
const SPC_CHILD = asSpaceId("spc_child");
const SPC_GRANDCHILD = asSpaceId("spc_grandchild");
const SPC_OTHER = asSpaceId("spc_other");

function makeDoc(overrides: Partial<DocumentSummary> = {}): DocumentSummary {
  const base: DocumentSummary = {
    id: asDocumentId("doc_1"),
    workspaceId: WS_ID,
    spaceId: SPC_ROOT,
    visibility: "user",
    kind: "article",
    title: "Architecture Guide",
    slug: "architecture-guide",
    dailyDate: null,
    excerpt: "Detailed notes about distributed offline sync architecture.",
    tags: [],
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-12-01T08:00:00.000Z",
    updatedAt: "2026-12-05T10:00:00.000Z",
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
  };
  return { ...base, ...overrides };
}

function makeTask(
  overrides: {
    readonly id?: string;
    readonly spaceId?: ReturnType<typeof asSpaceId>;
    readonly projectId?: ReturnType<typeof asProjectId> | null;
    readonly statusId?: ReturnType<typeof asWorkflowStateId>;
    readonly statusCategory?: "backlog" | "unstarted" | "started" | "completed" | "canceled";
    readonly scheduledDate?: string | null;
    readonly dueDate?: string | null;
    readonly priority?: "p1" | "p2" | "p3" | "p4" | "none";
    readonly updatedAt?: string;
    readonly completedAt?: string | null;
    readonly canceledAt?: string | null;
    readonly title?: string;
    readonly sourceKind?: "native" | "markdown_mirror";
    readonly assignedBindingCount?: number;
  } = {},
): TaskProjectionItem {
  const id = asTaskId(overrides.id ?? "tsk_1");
  return {
    id,
    workspaceId: WS_ID,
    spaceId: overrides.spaceId ?? SPC_ROOT,
    projectId: overrides.projectId ?? null,
    milestoneId: null,
    parentTaskId: null,
    treeDepth: 0,
    sequenceNumber: null,
    taskKey: null,
    orderKey: "a0",
    title: overrides.title ?? "Ship projection module",
    descriptionMarkdown: "",
    descriptionText: "",
    statusId: overrides.statusId ?? asWorkflowStateId("wst_open"),
    cancelRevertStatusId: null,
    priority: overrides.priority ?? "none",
    assigneeId: null,
    delegatedBindingId: null,
    reporterId: null,
    estimate: null,
    scheduledDate: overrides.scheduledDate === undefined ? null : overrides.scheduledDate,
    scheduledSlot: null,
    scheduledStartMin: null,
    durationMin: null,
    dueDate: overrides.dueDate === undefined ? null : overrides.dueDate,
    dueTimeMin: null,
    timezone: "UTC",
    recurrenceRule: null,
    recurrenceMode: "schedule",
    spawnedNextTaskId: null,
    sourceKind: overrides.sourceKind ?? "native",
    trustTier: "owner_authored",
    properties: null,
    tags: ["work"],
    version: 1,
    completedAt: overrides.completedAt === undefined ? null : overrides.completedAt,
    canceledAt: overrides.canceledAt === undefined ? null : overrides.canceledAt,
    trashedAt: null,
    createdAt: "2026-12-01T08:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-05T08:00:00.000Z",
    statusCategory: overrides.statusCategory,
    assignedBindingCount: overrides.assignedBindingCount,
  };
}

describe("projections/inbox-rules", () => {
  test("evaluates snooze deadlines, tomorrow morning computation, and inbox eligibility accurately", () => {
    const nowMs = Date.parse("2026-12-08T10:00:00.000Z");
    expect(isInboxSnoozeActive("2026-12-08T10:00:01.000Z", nowMs)).toBe(true);
    expect(isInboxSnoozeActive("2026-12-08T10:00:00.000Z", nowMs)).toBe(false);
    expect(isInboxSnoozeActive("2026-12-07T09:00:00.000Z", nowMs)).toBe(false);
    expect(isInboxSnoozeActive("not-a-date", nowMs)).toBe(false);
    expect(isInboxSnoozeActive(null, nowMs)).toBe(false);

    const ref = new Date(2026, 11, 8, 16, 45, 30, 500);
    const tomorrow = new Date(computeTomorrowMorningIso(ref));
    expect(tomorrow.getFullYear()).toBe(2026);
    expect(tomorrow.getMonth()).toBe(11);
    expect(tomorrow.getDate()).toBe(9);
    expect(tomorrow.getHours()).toBe(9);
    expect(tomorrow.getMinutes()).toBe(0);
    expect(tomorrow.getSeconds()).toBe(0);

    const spaces: readonly Pick<Space, "id" | "slug" | "archivedAt">[] = [
      { id: asSpaceId("spc_archived_inbox"), slug: "inbox", archivedAt: "2026-01-01T00:00:00Z" },
      { id: SPC_INBOX, slug: "inbox", archivedAt: null },
    ];
    expect(resolveInboxSpaceId(spaces)).toBe(SPC_INBOX);

    const clipDoc = makeDoc({
      id: asDocumentId("doc_clip"),
      kind: "clip",
      spaceId: SPC_OTHER,
      sourceUrl: "https://www.example.com/post",
      updatedAt: "2026-12-08T08:00:00.000Z",
    });
    const unreadDoc = makeDoc({
      id: asDocumentId("doc_unread"),
      spaceId: SPC_OTHER,
      unreadAgentUpdate: true,
      updatedAt: "2026-12-07T08:00:00.000Z",
    });
    const inboxDoc = makeDoc({
      id: asDocumentId("doc_inbox"),
      spaceId: SPC_INBOX,
      updatedAt: "2026-12-08T09:00:00.000Z",
    });
    const snoozedDoc = makeDoc({
      id: asDocumentId("doc_snoozed"),
      spaceId: SPC_INBOX,
      triage: { archived: false, snoozedUntil: "2026-12-09T09:00:00.000Z", markedUnread: false , noteMarkdown: null },
});
    const archivedDoc = makeDoc({
      id: asDocumentId("doc_archived"),
      spaceId: SPC_INBOX,
      triage: { archived: true, snoozedUntil: null, markedUnread: false , noteMarkdown: null },
});
    const hiddenDoc = makeDoc({
      id: asDocumentId("doc_hidden"),
      spaceId: SPC_INBOX,
      visibility: "system_hidden",
    });
    const trashedDoc = makeDoc({
      id: asDocumentId("doc_trashed"),
      spaceId: SPC_INBOX,
      trashedAt: "2026-12-08T01:00:00.000Z",
    });

    expect(isInboxArchivedDocument(archivedDoc)).toBe(true);
    expect(getDocumentInboxSnoozedUntil(snoozedDoc)).toBe("2026-12-09T09:00:00.000Z");
    expect(isDocumentInboxUnread(unreadDoc)).toBe(true);

    expect(isInboxEligibleDocument(clipDoc, SPC_INBOX, nowMs)).toBe(true);
    expect(isInboxEligibleDocument(unreadDoc, SPC_INBOX, nowMs)).toBe(true);
    expect(isInboxEligibleDocument(inboxDoc, SPC_INBOX, nowMs)).toBe(true);
    expect(isInboxEligibleDocument(snoozedDoc, SPC_INBOX, nowMs)).toBe(false);
    expect(isInboxEligibleDocument(archivedDoc, SPC_INBOX, nowMs)).toBe(false);
    expect(isInboxEligibleDocument(hiddenDoc, SPC_INBOX, nowMs)).toBe(false);
    expect(isInboxEligibleDocument(trashedDoc, SPC_INBOX, nowMs)).toBe(false);

    const projected = projectInboxDocuments(
      [clipDoc, inboxDoc, unreadDoc, snoozedDoc, archivedDoc, hiddenDoc, trashedDoc],
      { inboxSpaceId: SPC_INBOX, nowMs },
    );
    expect(projected.map((item) => item.doc.id)).toEqual([
      asDocumentId("doc_unread"),
      asDocumentId("doc_inbox"),
      asDocumentId("doc_clip"),
    ]);
    expect(projected[2]?.sourceHost).toBe("example.com");
  });

  test("handles whitespace triage fields, empty trashedAt, and deterministic updatedAt/id tie-breaking", () => {
    const nowMs = Date.parse("2026-12-08T10:00:00.000Z");

    expect(
      getDocumentInboxSnoozedUntil(
        makeDoc({ triage: { archived: false, snoozedUntil: "   ", markedUnread: false , noteMarkdown: null } ,  }),
      ),
    ).toBeNull();
    expect(
      getDocumentInboxSnoozedUntil(
        makeDoc({
          triage: { archived: false, snoozedUntil: "  2026-12-09T09:00:00.000Z  ", markedUnread: false , noteMarkdown: null },
}),
      ),
    ).toBe("2026-12-09T09:00:00.000Z");
    expect(isInboxSnoozeActive("   ", nowMs)).toBe(false);
    expect(isInboxSnoozeActive("", nowMs)).toBe(false);

    const emptyTrashedInboxDoc = makeDoc({
      id: asDocumentId("doc_empty_trash"),
      spaceId: SPC_INBOX,
      trashedAt: "",
    });
    expect(isInboxEligibleDocument(emptyTrashedInboxDoc, SPC_INBOX, nowMs)).toBe(true);

    const tieAlpha = makeDoc({
      id: asDocumentId("doc_tie_a"),
      spaceId: SPC_INBOX,
      updatedAt: "2026-12-08T09:00:00.000Z",
    });
    const tieZeta = makeDoc({
      id: asDocumentId("doc_tie_z"),
      spaceId: SPC_INBOX,
      updatedAt: "2026-12-08T09:00:00.000Z",
    });
    expect(
      projectInboxDocuments([tieZeta, tieAlpha], { inboxSpaceId: SPC_INBOX, nowMs }).map(
        (item) => item.doc.id,
      ),
    ).toEqual([asDocumentId("doc_tie_a"), asDocumentId("doc_tie_z")]);
    expect(
      projectInboxDocuments([tieAlpha, tieZeta], { inboxSpaceId: SPC_INBOX, nowMs }).map(
        (item) => item.doc.id,
      ),
    ).toEqual([asDocumentId("doc_tie_a"), asDocumentId("doc_tie_z")]);
  });

  test("enforces in-place archive exit, strict 336h stale boundary, space/archived/snoozed exclusions, and batch triage limits", () => {
    const nowMs = Date.parse("2026-12-15T12:00:00.000Z");
    const exactBoundaryIso = new Date(nowMs - INBOX_STALE_WINDOW_MS).toISOString();
    const strictlyStaleIso = new Date(nowMs - INBOX_STALE_WINDOW_MS - 1).toISOString();

    // In-place archive: document remains in Inbox space with markedUnread intact, yet exits active queue
    const archivedInPlace = makeDoc({
      id: asDocumentId("doc_archived_inplace"),
      spaceId: SPC_INBOX,
      triage: { archived: true, snoozedUntil: null, markedUnread: true , noteMarkdown: null },
      updatedAt: strictlyStaleIso,
});
    expect(archivedInPlace.spaceId).toBe(SPC_INBOX);
    expect(isDocumentInboxUnread(archivedInPlace)).toBe(true);
    expect(isInboxEligibleDocument(archivedInPlace, SPC_INBOX, nowMs)).toBe(false);

    // Strict 336-hour (14 * 24h) stale boundary
    const boundaryDoc = makeDoc({
      id: asDocumentId("doc_boundary"),
      spaceId: SPC_INBOX,
      updatedAt: exactBoundaryIso,
    });
    const staleInboxDoc = makeDoc({
      id: asDocumentId("doc_stale_inbox"),
      spaceId: SPC_INBOX,
      updatedAt: strictlyStaleIso,
    });
    const staleOtherSpaceClip = makeDoc({
      id: asDocumentId("doc_stale_other"),
      spaceId: SPC_OTHER,
      kind: "clip",
      updatedAt: strictlyStaleIso,
    });
    const staleSnoozedDoc = makeDoc({
      id: asDocumentId("doc_stale_snoozed"),
      spaceId: SPC_INBOX,
      triage: { archived: false, snoozedUntil: "2026-12-16T09:00:00.000Z", markedUnread: false , noteMarkdown: null },
      updatedAt: strictlyStaleIso,
});

    expect(isInboxDocumentStale(boundaryDoc, nowMs)).toBe(false);
    expect(isInboxDocumentStale(staleInboxDoc, nowMs)).toBe(true);
    expect(isInboxDocumentStale({ updatedAt: "not-a-timestamp" }, nowMs)).toBe(false);

    const projectedStaleInInbox = projectInboxDocuments(
      [archivedInPlace, boundaryDoc, staleInboxDoc, staleOtherSpaceClip, staleSnoozedDoc],
      { inboxSpaceId: SPC_INBOX, spaceId: SPC_INBOX, staleOnly: true, nowMs },
    );
    expect(projectedStaleInInbox.map((item) => item.doc.id)).toEqual([
      asDocumentId("doc_stale_inbox"),
    ]);

    // Batch triage schema contract & max items limit
    expect(
      batchTriageDocumentsInputSchema.safeParse({
        documentIds: [asDocumentId("doc_1")],
        triage: { archived: true },
      }).success,
    ).toBe(true);
    expect(
      batchTriageDocumentsInputSchema.safeParse({
        documentIds: [],
        triage: { archived: true },
      }).success,
    ).toBe(false);
    expect(
      batchTriageDocumentsInputSchema.safeParse({
        documentIds: [asDocumentId("doc_1")],
      }).success,
    ).toBe(false);
    expect(
      batchTriageDocumentsInputSchema.safeParse({
        documentIds: [asDocumentId("doc_1")],
        triage: {},
      }).success,
    ).toBe(false);

    const atCap = Array.from({ length: BATCH_TRIAGE_DOCUMENTS_MAX_ITEMS }, (_, i) =>
      asDocumentId(`doc_${i}`),
    );
    const overCap = [...atCap, asDocumentId("doc_overflow")];
    expect(
      batchTriageDocumentsInputSchema.safeParse({
        documentIds: atCap,
        triage: { archived: true },
      }).success,
    ).toBe(true);
    expect(
      batchTriageDocumentsInputSchema.safeParse({
        documentIds: overCap,
        triage: { archived: true },
      }).success,
    ).toBe(false);
  });

  test("computeInboxActionCount deduplicates by key, excludes snoozed/archived/running items, and isSelfAuthoredInboxComment distinguishes viewer notes", () => {
    const nowMs = Date.parse("2026-12-22T10:00:00.000Z");
    const summary = computeInboxActionCount(
      [
        { key: "doc:1", kind: "capture" },
        // Same key reported as both capture and exception -> counted once as exception
        { key: "doc:1", kind: "exception" },
        { key: "thr:wait", kind: "decision", needsAction: true },
        // Running thread does not inflate urgency
        { key: "thr:run", kind: "decision", running: true, needsAction: true },
        // Snoozed item excluded from actionable count
        { key: "doc:snoozed", kind: "capture", snoozedUntil: "2026-12-23T09:00:00.000Z" },
        // Expired snooze re-enters actionable count
        { key: "doc:expired", kind: "capture", snoozedUntil: "2026-12-22T09:00:00.000Z" },
        // Archived and non-actionable excluded
        { key: "doc:archived", kind: "exception", archived: true },
        { key: "doc:info", kind: "capture", needsAction: false },
      ],
      nowMs,
    );
    expect(summary).toEqual({
      actionableCount: 3,
      captureCount: 1,
      decisionCount: 1,
      exceptionCount: 1,
      snoozedCount: 1,
    });

    expect(
      isSelfAuthoredInboxComment(
        { authorType: "human", authorId: "usr_me", parentId: null },
        "usr_me",
      ),
    ).toBe(true);
    expect(
      isSelfAuthoredInboxComment(
        { authorType: "human", authorId: "usr_me", parentId: "cmt_root" },
        "usr_me",
      ),
    ).toBe(true);
    expect(
      isSelfAuthoredInboxComment(
        { authorType: "collaborator", authorId: "usr_me", parentId: null },
        "usr_me",
      ),
    ).toBe(true);
    expect(
      isSelfAuthoredInboxComment(
        { authorType: "human", authorId: null, parentId: null },
        "usr_me",
      ),
    ).toBe(false);
    expect(
      isSelfAuthoredInboxComment(
        { authorType: "human", authorId: "usr_other", parentId: "cmt_root" },
        "usr_me",
      ),
    ).toBe(false);
    expect(
      isSelfAuthoredInboxComment(
        { authorType: "collaborator", authorId: "usr_collab", parentId: "cmt_root" },
        "usr_me",
      ),
    ).toBe(false);
    expect(
      isSelfAuthoredInboxComment(
        { authorType: "agent", authorId: "tok_1", parentId: "cmt_root" },
        "usr_me",
      ),
    ).toBe(false);
  });
});

describe("projections/library-projection", () => {
  test("buildMatchingSpaceIds traverses nested descendants and terminates on cycles", () => {
    const spaces: readonly Pick<Space, "id" | "parentId" | "name">[] = [
      { id: SPC_ROOT, parentId: null, name: "Engineering" },
      { id: SPC_CHILD, parentId: SPC_ROOT, name: "Backend" },
      { id: SPC_GRANDCHILD, parentId: SPC_CHILD, name: "Storage" },
      { id: SPC_OTHER, parentId: null, name: "Design" },
    ];
    expect(buildMatchingSpaceIds(spaces, null)).toBeNull();
    const matched = buildMatchingSpaceIds(spaces, SPC_ROOT);
    expect([...(matched ?? [])].sort()).toEqual([SPC_CHILD, SPC_GRANDCHILD, SPC_ROOT].sort());

    const cyclic: readonly Pick<Space, "id" | "parentId">[] = [
      { id: SPC_ROOT, parentId: SPC_CHILD },
      { id: SPC_CHILD, parentId: SPC_ROOT },
    ];
    expect([...(buildMatchingSpaceIds(cyclic, SPC_ROOT) ?? [])].sort()).toEqual(
      [SPC_CHILD, SPC_ROOT].sort(),
    );
  });

  test("filters by recursive space, hierarchical tag, pinned/unread/query, collapses empty dailies, and sorts consistently", () => {
    const spaces: readonly Pick<Space, "id" | "parentId" | "name">[] = [
      { id: SPC_ROOT, parentId: null, name: "Engineering" },
      { id: SPC_CHILD, parentId: SPC_ROOT, name: "Sync" },
      { id: SPC_OTHER, parentId: null, name: "Personal" },
    ];
    const pinnedOld = makeDoc({
      id: asDocumentId("doc_pinned"),
      spaceId: SPC_CHILD,
      title: "Zeta Pinned",
      pinned: true,
      tags: ["eng/sync"],
      updatedAt: "2026-12-01T00:00:00.000Z",
    });
    const recent = makeDoc({
      id: asDocumentId("doc_recent"),
      spaceId: SPC_ROOT,
      title: "Alpha Recent",
      tags: ["eng/core"],
      updatedAt: "2026-12-08T00:00:00.000Z",
    });
    const emptyDaily = makeDoc({
      id: asDocumentId("doc_daily_empty"),
      spaceId: SPC_ROOT,
      kind: "outline",
      title: "Daily · 2026-12-07",
      dailyDate: "2026-12-07",
      excerpt: "# 2026-12-07\n",
      updatedAt: "2026-12-07T00:00:00.000Z",
    });
    const outside = makeDoc({
      id: asDocumentId("doc_other"),
      spaceId: SPC_OTHER,
      title: "Personal Note",
      tags: ["english"],
    });
    const systemDoc = makeDoc({
      id: asDocumentId("doc_sys"),
      spaceId: SPC_ROOT,
      visibility: "system_hidden",
    });
    const trashed = makeDoc({
      id: asDocumentId("doc_trashed"),
      spaceId: SPC_ROOT,
      trashedAt: "2026-12-08T05:00:00.000Z",
    });

    expect(tagMatchesHierarchyFilter("eng/sync", "#eng")).toBe(true);
    expect(tagMatchesHierarchyFilter("english", "eng")).toBe(false);
    expect(isEmptyDailyDocument(emptyDaily)).toBe(true);

    const projected = projectLibraryDocuments(
      [recent, pinnedOld, emptyDaily, outside, systemDoc, trashed],
      {
        spaces,
        spaceId: SPC_ROOT,
        showEmptyDailies: false,
      },
    );
    expect(projected.hasEmptyDailyDocs).toBe(true);
    expect(projected.hiddenEmptyDailyCount).toBe(1);
    expect(projected.documents.map((d) => d.id)).toEqual([
      asDocumentId("doc_pinned"),
      asDocumentId("doc_recent"),
    ]);

    const byTitle = filterAndSortLibraryDocuments([recent, pinnedOld], {
      sortBy: "title",
      sortDir: "asc",
    });
    expect(byTitle.map((d) => d.id)).toEqual([
      asDocumentId("doc_recent"),
      asDocumentId("doc_pinned"),
    ]);

    const byTag = filterAndSortLibraryDocuments([recent, pinnedOld, outside], { tag: "eng" });
    expect(byTag.map((d) => d.id)).toEqual([
      asDocumentId("doc_pinned"),
      asDocumentId("doc_recent"),
    ]);

    const trashList = filterAndSortLibraryDocuments([recent, trashed], { trashed: true });
    expect(trashList.map((d) => d.id)).toEqual([asDocumentId("doc_trashed")]);

    // F-P2-10: ASCII-only fold, Unicode codepoint order, empty title as "", unified pinnedFirst, space sort
    const docEmpty = makeDoc({ id: asDocumentId("doc_empty"), title: "", spaceId: SPC_OTHER });
    const docUpperE = makeDoc({ id: asDocumentId("doc_e_upper"), title: "Éclair", spaceId: SPC_CHILD });
    const docLowerE = makeDoc({ id: asDocumentId("doc_e_lower"), title: "élan", spaceId: SPC_ROOT });
    const docAsciiB = makeDoc({ id: asDocumentId("doc_ascii_b"), title: "Banana", spaceId: SPC_CHILD });
    const docAsciiA = makeDoc({ id: asDocumentId("doc_ascii_a"), title: "apple", spaceId: SPC_ROOT });
    const docPrivateUse = makeDoc({ id: asDocumentId("doc_pua"), title: "\uE000PUA", spaceId: SPC_ROOT });
    const docEmoji = makeDoc({ id: asDocumentId("doc_emoji"), title: "🚀Rocket", spaceId: SPC_ROOT });
    const sortedTitle = filterAndSortLibraryDocuments(
      [docEmoji, docPrivateUse, docLowerE, docUpperE, docAsciiB, docAsciiA, docEmpty],
      { sortBy: "title", sortDir: "asc", untitledFallback: "Untitled" },
    );
    // Codepoint order: "" < "apple" < "Banana" < "Éclair"(U+00C9) < "élan"(U+00E9) < U+E000 < U+1F680
    expect(sortedTitle.map((d) => d.id)).toEqual([
      asDocumentId("doc_empty"),
      asDocumentId("doc_ascii_a"),
      asDocumentId("doc_ascii_b"),
      asDocumentId("doc_e_upper"),
      asDocumentId("doc_e_lower"),
      asDocumentId("doc_pua"),
      asDocumentId("doc_emoji"),
    ]);

    const sortedSpace = filterAndSortLibraryDocuments([pinnedOld, recent, outside], {
      spaces,
      sortBy: "space",
      sortDir: "asc",
    });
    // Engineering (recent, pinnedOld) precedes Personal (outside) when pinnedFirst=false for space sort
    expect(sortedSpace.map((d) => d.spaceId)).toEqual([SPC_ROOT, SPC_OTHER, SPC_CHILD]);
  });
});

describe("projections/daily-projection", () => {
  test("buildDailyActivityGrid supports Sunday (0) and Monday (1) starts, dailyActivity primary, and offline doc fallback", () => {
    // 2026-12-08 is a Tuesday (getDay() === 2)
    const sundayGrid = buildDailyActivityGrid({
      todayIso: "2026-12-08",
      weeksCount: 2,
      weekStartsOn: 0,
      dailyActivity: [
        { date: "2026-12-08", nodeCount: 5, openTaskCount: 2, completedTaskCount: 1 },
        { date: "2026-12-06", nodeCount: 2 },
        { date: "2026-12-09", nodeCount: 9 }, // future date must be masked to 0
      ],
    });
    expect(sundayGrid.source).toBe("dailyActivity");
    expect(sundayGrid.weeks).toHaveLength(2);
    expect(sundayGrid.weeks[0]?.days[0]?.dayOfWeek).toBe(0);
    expect(sundayGrid.weeks[1]?.days[0]?.isoDate).toBe("2026-12-06");
    expect(sundayGrid.weeks[1]?.days[2]?.isToday).toBe(true);
    expect(sundayGrid.weeks[1]?.days[2]?.level).toBe(4);
    expect(sundayGrid.weeks[1]?.days[2]?.openTaskCount).toBe(2);
    expect(sundayGrid.weeks[1]?.days[3]?.isFuture).toBe(true);
    expect(sundayGrid.weeks[1]?.days[3]?.count).toBe(0);
    expect(sundayGrid.activeDays).toBe(2);
    expect(sundayGrid.maxCount).toBe(5);

    const mondayGrid = buildDailyActivityGrid({
      todayIso: "2026-12-08",
      weeksCount: 2,
      weekStartsOn: 1,
      fallbackDocs: [
        { dailyDate: "2026-12-07", createdAt: "2026-12-07T09:00:00Z", trashedAt: null },
        { dailyDate: "2026-12-07", createdAt: "2026-12-07T10:00:00Z", trashedAt: "2026-12-08T00:00:00Z" },
      ],
    });
    expect(mondayGrid.source).toBe("documents");
    expect(mondayGrid.weeks[0]?.days[0]?.dayOfWeek).toBe(1);
    expect(mondayGrid.weeks[1]?.days[0]?.isoDate).toBe("2026-12-07");
    expect(mondayGrid.weeks[1]?.days[0]?.count).toBe(1);
    expect(mondayGrid.weeks[1]?.days[1]?.isToday).toBe(true);
    expect(extractLocalIsoDate("2026-12-08")).toBe("2026-12-08");
    expect(extractLocalIsoDate("invalid")).toBeNull();
  });

  test("selectResurfacingCandidates deterministically scores, fuses related hits, and prefers historical notes", () => {
    const oldNote = makeDoc({
      id: asDocumentId("doc_old"),
      title: "SQLite WAL Notes",
      excerpt: "SQLite WAL Notes — Write-ahead logging checkpoints and crash recovery semantics.",
      tags: ["sqlite"],
      pinned: true,
      createdAt: "2026-11-10T10:00:00.000Z",
      updatedAt: "2026-11-12T10:00:00.000Z",
    });
    const sameDayNote = makeDoc({
      id: asDocumentId("doc_today"),
      title: "Today Scratch",
      excerpt: "Fresh note written today with more than twenty four characters.",
      createdAt: "2026-12-08T08:00:00.000Z",
      updatedAt: "2026-12-08T09:00:00.000Z",
    });
    const relatedHit: RelatedDocumentHit = {
      documentId: asDocumentId("doc_rel"),
      spaceId: SPC_ROOT,
      kind: "article",
      title: "CRDT vs State-Based Sync",
      excerpt: "CRDT vs State-Based Sync: Comparing causal ordering strategies across offline clients.",
      tags: ["sync"],
      similarity: 0.92,
      updatedAt: "2026-11-20T10:00:00.000Z",
    };

    const first = selectResurfacingCandidates({
      dateKey: "2026-12-08",
      docs: [oldNote, sameDayNote],
      relatedHits: [relatedHit],
      themeHints: ["sqlite"],
      seedOffset: 0,
      requireMeaningfulBody: true,
    });
    const second = selectResurfacingCandidates({
      dateKey: "2026-12-08",
      docs: [sameDayNote, oldNote],
      relatedHits: [relatedHit],
      themeHints: ["sqlite"],
      seedOffset: 0,
      requireMeaningfulBody: true,
    });

    expect(first).toEqual(second);
    expect(first.map((c) => c.documentId)).toEqual([
      asDocumentId("doc_rel"),
      asDocumentId("doc_old"),
    ]);
    expect(first[0]?.reason).toBe("related");
    expect(first[0]?.excerpt).not.toStartWith("CRDT vs State-Based Sync");
    expect(first[1]?.reason).toBe("thematic");
  });
});

describe("projections/task-projection", () => {
  test("groups first-class TaskRecords deterministically, honors Anytime null, projectId/statusId filters, and stats", () => {
    const overdue = makeTask({
      id: "tsk_overdue",
      scheduledDate: "2026-12-05",
      priority: "p2",
      title: "Fix overdue regression",
    });
    const canceled = makeTask({
      id: "tsk_canceled",
      scheduledDate: "2026-12-05",
      canceledAt: "2026-12-06T00:00:00.000Z",
    });
    const todayP1 = makeTask({
      id: "tsk_today",
      projectId: asProjectId("prj_kernel"),
      scheduledDate: "2026-12-08",
      priority: "p1",
      assignedBindingCount: 1,
    });
    const upcoming = makeTask({
      id: "tsk_upcoming",
      scheduledDate: "2026-12-10",
      priority: "p3",
    });
    const anytimeExplicit = makeTask({
      id: "tsk_anytime",
      scheduledDate: null,
    });
    const completed = makeTask({
      id: "tsk_done",
      completedAt: "2026-12-08T11:00:00.000Z",
    });

    expect(getTaskEffectiveDate(anytimeExplicit)).toBeNull();
    expect(isTaskOverdue(overdue, "2026-12-08")).toBe(true);
    expect(isTaskOverdue(canceled, "2026-12-08")).toBe(false);
    expect(isTaskOverdue(completed, "2026-12-08")).toBe(false);
    expect(classifyTaskDateTone("2026-12-05", "2026-12-08", false)).toBe("overdue");
    expect(classifyTaskDateTone("2026-12-08", "2026-12-08", false)).toBe("today");
    expect(classifyTaskDateTone("2026-12-10", "2026-12-08", false)).toBe("upcoming");

    const sections = groupProjectionTasks(
      [completed, upcoming, todayP1, anytimeExplicit, overdue],
      { todayIso: "2026-12-08" },
    );
    expect(sections.map((s) => s.key)).toEqual(["today", "upcoming", "no_date", "completed"]);
    expect(sections[0]?.items.map((t) => t.id)).toEqual([
      asTaskId("tsk_overdue"),
      asTaskId("tsk_today"),
    ]);

    const projectFiltered = groupProjectionTasks([overdue, todayP1], {
      todayIso: "2026-12-08",
      projectId: asProjectId("prj_kernel"),
    });
    expect(projectFiltered.flatMap((s) => s.items.map((t) => t.id))).toEqual([asTaskId("tsk_today")]);

    const buckets = groupProjectionTasksByBucket(
      [overdue, todayP1, upcoming, anytimeExplicit, completed],
      "2026-12-08",
    );
    expect(buckets.overdue).toHaveLength(1);
    expect(buckets.today).toHaveLength(1);
    expect(buckets.week).toHaveLength(1);
    expect(buckets.anytime).toHaveLength(1);
    expect(buckets.completed).toHaveLength(1);

    const stats = computeTaskProjectionStats(
      [overdue, todayP1, upcoming, anytimeExplicit, completed],
      "2026-12-08",
    );
    expect(stats).toEqual({
      open: 4,
      completed: 1,
      total: 5,
      completionPercent: 20,
      today: 1,
      overdue: 1,
      anytime: 1,
      ade: 1,
    });
  });
});

describe("projections/search-merge", () => {
  test("buildHighlightSegments produces lossless, XSS-safe pure data segments without RegExp", () => {
    const xssText = '<img src=x onerror="alert(1)"> Sync [Engine]+(v2) sync';
    const segments = buildHighlightSegments(xssText, "sync [engine]");
    expect(segments.map((s) => s.text).join("")).toBe(xssText);
    expect(segments.filter((s) => s.highlighted).map((s) => s.text)).toEqual([
      "Sync",
      "[Engine]",
      "sync",
    ]);
    expect(formatHighlightSegmentsAsMarkdown(segments)).toContain("==Sync==");
    expect(buildHighlightSegments("", "sync")).toEqual([]);
    expect(buildHighlightSegments("plain", "   ")).toEqual([{ text: "plain", highlighted: false }]);

    fc.assert(
      fc.property(fc.string({ maxLength: 80 }), fc.string({ maxLength: 30 }), (text, query) => {
        const segs = buildHighlightSegments(text, query);
        expect(segs.map((s) => s.text).join("")).toBe(text);
        for (const seg of segs) {
          expect(seg.text.length).toBeGreaterThan(0);
        }
      }),
      { seed: 101, numRuns: 100 },
    );
  });

  test("mergeUnifiedSearchHits deduplicates local + remote hits, boosts overlap, filters system/trashed/kind", () => {
    const merged = mergeUnifiedSearchHits({
      query: "offline sync",
      localHits: [
        {
          id: asDocumentId("doc_both"),
          title: "Offline Sync Local",
          kind: "article",
          excerpt: "Offline Sync Local — Local FTS excerpt",
          spaceId: SPC_ROOT,
          tags: ["local"],
          updatedAt: "2026-12-07T00:00:00.000Z",
          score: 0.8,
        },
        {
          id: asDocumentId("doc_local_only"),
          title: "Local Draft",
          kind: "outline",
          excerpt: "Offline draft bullet",
          spaceId: SPC_ROOT,
          tags: [],
          updatedAt: "2026-12-06T00:00:00.000Z",
          score: 0.9,
        },
      ],
      remoteHits: [
        {
          documentId: asDocumentId("doc_both"),
          title: "Offline Sync Canonical",
          kind: "article",
          snippet: "Offline Sync Canonical: Server FTS5 snippet",
          spaceId: SPC_ROOT,
          tags: ["sync", "canonical"],
          updatedAt: "2026-12-08T00:00:00.000Z",
          score: 1.0,
        },
        {
          documentId: asDocumentId("doc_sys"),
          title: "Hidden System",
          kind: "outline",
          visibility: "system_hidden",
          spaceId: SPC_ROOT,
          score: 99,
        },
        {
          documentId: asDocumentId("doc_trash"),
          title: "Trashed",
          kind: "article",
          trashedAt: "2026-12-08T00:00:00.000Z",
          spaceId: SPC_ROOT,
          score: 99,
        },
      ],
    });

    expect(merged).toHaveLength(2);
    expect(merged[0]?.id).toBe(asDocumentId("doc_both"));
    expect(merged[0]?.source).toBe("both");
    expect(merged[0]?.title).toBe("Offline Sync Canonical");
    expect(merged[0]?.tags).toEqual(["sync", "canonical"]);
    expect(merged[0]?.score).toBeCloseTo(1.4, 5);
    expect(merged[0]?.titleSegments.some((s) => s.highlighted)).toBe(true);
    expect(merged[1]?.id).toBe(asDocumentId("doc_local_only"));
    expect(merged[1]?.source).toBe("local");
  });

  test("strips server SQLite FTS5 <mark> tags so excerpts and highlight segments stay pure data", () => {
    const merged = mergeUnifiedSearchHits({
      query: "architecture",
      localHits: [],
      remoteHits: [
        {
          documentId: asDocumentId("doc_fts_mark"),
          title: "Sync Engine Notes",
          kind: "article",
          snippet: "<mark>Architecture</mark> decisions across the offline sync engine",
          spaceId: SPC_ROOT,
          score: 1,
        },
        {
          documentId: asDocumentId("doc_fts_mark_title"),
          title: "Architecture Decisions",
          kind: "article",
          // FTS5 also marks the duplicated leading title, including a stray closing tag.
          snippet: "<mark>Architecture Decisions</mark>: causal ordering</mark> review",
          spaceId: SPC_ROOT,
          score: 0.5,
        },
      ],
    });

    expect(merged).toHaveLength(2);
    const plain = merged.find((item) => item.id === asDocumentId("doc_fts_mark"));
    expect(plain?.excerpt).toBe("Architecture decisions across the offline sync engine");
    expect(formatHighlightSegmentsAsMarkdown(plain?.snippetSegments ?? [])).toBe(
      "==Architecture== decisions across the offline sync engine",
    );

    const deduped = merged.find((item) => item.id === asDocumentId("doc_fts_mark_title"));
    expect(deduped?.excerpt).toBe("causal ordering review");
    expect(formatHighlightSegmentsAsMarkdown(deduped?.snippetSegments ?? [])).toBe(
      "causal ordering review",
    );

    for (const item of merged) {
      expect(item.excerpt).not.toContain("<mark>");
      expect(item.excerpt).not.toContain("</mark>");
      expect(formatHighlightSegmentsAsMarkdown(item.snippetSegments)).not.toContain("mark");
    }
  });

  test("ranks exact title > prefix > substring > body FTS > semantic-only and resists async semantic displacement", () => {
    expect(classifySearchMatchTier({ title: "  Roadmap  ", matchSource: "keyword" }, "roadmap")).toBe(
      SEARCH_MATCH_TIERS.exactTitle,
    );
    expect(classifySearchMatchTier({ title: "Roadmap 2026", matchSource: "keyword" }, "roadmap")).toBe(
      SEARCH_MATCH_TIERS.prefixTitle,
    );
    expect(classifySearchMatchTier({ title: "Q4 Roadmap", matchSource: "keyword" }, "roadmap")).toBe(
      SEARCH_MATCH_TIERS.substringTitle,
    );
    expect(classifySearchMatchTier({ title: "Daily Notes", matchSource: "keyword" }, "roadmap")).toBe(
      SEARCH_MATCH_TIERS.bodyOrKeyword,
    );
    expect(classifySearchMatchTier({ title: "Related Plan", matchSource: "semantic" }, "roadmap")).toBe(
      SEARCH_MATCH_TIERS.semantic,
    );

    const merged = mergeUnifiedSearchHits({
      query: "  Roadmap ",
      limit: 4,
      localHits: [
        { id: asDocumentId("doc_body"), title: "Weekly Notes", excerpt: "roadmap mention", spaceId: SPC_ROOT, score: 50, matchSource: "keyword" },
        { id: asDocumentId("doc_sub"), title: "Q4 Roadmap", spaceId: SPC_ROOT, score: 30, matchSource: "keyword" },
        { id: asDocumentId("doc_prefix"), title: "Roadmap 2027", spaceId: SPC_ROOT, score: 20, matchSource: "keyword" },
        { id: asDocumentId("doc_exact_kw"), title: "Roadmap", spaceId: SPC_ROOT, score: 0.5, matchSource: "keyword" },
      ],
      remoteHits: [
        { id: asDocumentId("doc_exact_sem"), title: "roadmap", spaceId: SPC_ROOT, score: 999, matchSource: "semantic" },
        { id: asDocumentId("doc_sem_only"), title: "AI Related Plan", spaceId: SPC_ROOT, score: 999, matchSource: "semantic" },
        { id: asDocumentId("doc_exact_kw"), title: "Roadmap", spaceId: SPC_ROOT, score: 0.2, matchSource: "semantic" },
      ],
    });

    // Exact keyword match stays strictly first despite lower numeric score; duplicate is collapsed once.
    expect(merged.map((item) => item.id)).toEqual([
      asDocumentId("doc_exact_kw"),
      asDocumentId("doc_exact_sem"),
      asDocumentId("doc_prefix"),
      asDocumentId("doc_sub"),
    ]);
    expect(merged[0]?.source).toBe("both");

    const sorted = sortSearchHitsExactTitleFirst(
      [
        { entityType: "document", entityId: "doc_s", title: "Semantic Idea", score: 100, matchSource: "semantic" },
        { entityType: "document", entityId: "doc_b", title: "Body Only", score: 50, matchSource: "keyword" },
        { entityType: "document", entityId: "doc_sub", title: "My Roadmap", score: 10, matchSource: "keyword" },
        { entityType: "document", entityId: "doc_p", title: "Roadmap Spec", score: 5, matchSource: "keyword" },
        { entityType: "document", entityId: "doc_e", title: "ROADMAP", score: 1, matchSource: "keyword" },
      ],
      "roadmap",
    );
    expect(sorted.map((h) => h.entityId)).toEqual(["doc_e", "doc_p", "doc_sub", "doc_b", "doc_s"]);

    const deduped = dedupeSearchHits([
      { entityType: "document", entityId: "doc_dup", title: "Roadmap", score: 99, matchSource: "semantic" },
      { entityType: "document", entityId: "doc_dup", title: "Roadmap", score: 1, matchSource: "keyword" },
      { entityType: "document", entityId: "doc_other", title: "Other", score: 5, matchSource: "keyword" },
    ]);
    expect(deduped).toHaveLength(2);
    expect(deduped[0]?.matchSource).toBe("keyword");
  });
});

describe("deriveBindingAttention", () => {
  const nowMs = Date.parse("2026-12-10T12:00:00.000Z");
  function makeBinding(overrides: Partial<AdeThreadBinding> = {}): AdeThreadBinding {
    return {
      id: asThreadBindingId("thr_1"),
      workspaceId: WS_ID,
      spaceId: SPC_ROOT,
      target: { entityType: "document", entityId: "doc_1" },
      adeKind: "codex",
      externalWorkspaceId: null,
      externalThreadId: "ext_1",
      deepLink: null,
      title: "Worker Thread",
      status: "running",
      lastSummary: null,
      unreadResult: false,
      lastSyncedAt: "2026-12-10T12:00:00.000Z",
      createdAt: "2026-12-10T10:00:00.000Z",
      activities: [],
      lastAckAt: null,
      cancelRequestedAt: null,
      leaseExpiresAt: null,
      releasedAt: null,
      targetTitle: null,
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

  test("classifies stalled, stuck, quiet bindings and ignores terminal or approval-gated ones", () => {
    const items = deriveBindingAttention(
      [
        makeBinding({
          id: asThreadBindingId("thr_stalled"),
          status: "running",
          runningSince: new Date(nowMs - 46 * 60 * 1000).toISOString(),
        }),
        makeBinding({
          id: asThreadBindingId("thr_stuck"),
          status: "waiting_input",
          lastSyncedAt: new Date(nowMs - 125 * 60 * 1000).toISOString(),
        }),
        makeBinding({
          id: asThreadBindingId("thr_quiet"),
          status: "queued",
          lastSyncedAt: new Date(nowMs - 8 * 24 * 60 * 60 * 1000).toISOString(),
        }),
        makeBinding({
          id: asThreadBindingId("thr_completed"),
          status: "completed",
          lastSyncedAt: new Date(nowMs - 10 * 24 * 60 * 60 * 1000).toISOString(),
        }),
        makeBinding({
          id: asThreadBindingId("thr_pending_approval"),
          status: "running",
          runningSince: new Date(nowMs - 2 * 60 * 60 * 1000).toISOString(),
          pendingApproval: agentPendingApprovalSchema.parse({
            id: "apr_1",
            action: "Approve write",
            risk: "low",
          }),
        }),
      ],
      nowMs,
    );

    expect(items.map((i) => [i.binding.id, i.reason])).toEqual([
      [asThreadBindingId("thr_stalled"), "stalled"],
      [asThreadBindingId("thr_stuck"), "stuck"],
      [asThreadBindingId("thr_quiet"), "quiet"],
    ]);
  });
});
