import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asThreadBindingId,
  asUserId,
  asWorkspaceId,
  type DocumentId,
  type DocumentRecord,
  type OutlineNode,
  type OutlineNodeId,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { OutlineBatchChunkError } from "@inkade/sdk";
import {
  buildClonedSubtreeBatchOps,
  buildClonedSubtreesBatchOps,
  computeDeferTargetDate,
  computeDocumentReadingStats,
  extractDocumentHeadings,
  filterDocumentsCreatedOnDate,
  getDailyReviewedAt,
  isPendingAdeStatus,
  runDailyOutlineBatchWithRecovery,
  withDailyReviewedAt,
} from "./daily-studio.ts";

function makeDoc(overrides: Partial<DocumentRecord> & { readonly id: DocumentId }): DocumentRecord {
  return {
    workspaceId: asWorkspaceId("wks_1"),
    spaceId: asSpaceId("spc_1"),
    kind: "article",
    title: overrides.id,
    slug: overrides.id,
    dailyDate: null,
    contentMarkdown: "",
    contentText: "",
    excerpt: "",
    tags: [],
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-11-24T04:00:00.000Z",
    updatedAt: "2026-11-24T04:00:00.000Z",
    ...overrides,
  };
}

function makeOutlineNode(overrides: Partial<OutlineNode> & { readonly id: OutlineNodeId }): OutlineNode {
  return {
    documentId: asDocumentId("doc_daily"),
    parentNodeId: null,
    orderKey: "a0",
    contentMarkdown: overrides.id,
    contentText: overrides.id,
    noteMarkdown: "",
    noteText: "",
    checked: null,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    mirrorOfNodeId: null,
    rolledOverToDocId: null,
    createdAt: "2026-11-24T00:00:00.000Z",
    updatedAt: "2026-11-24T00:00:00.000Z",
    deletedAt: null,
    ...overrides,
  };
}

describe("daily-studio helpers", () => {
  test("computeDeferTargetDate computes tomorrow and next Monday from Mon, Fri, and Sun", () => {
    // Monday 2026-11-23
    expect(computeDeferTargetDate("2026-11-23", "tomorrow")).toBe("2026-11-24");
    expect(computeDeferTargetDate("2026-11-23", "next_monday")).toBe("2026-11-30");

    // Friday 2026-11-27
    expect(computeDeferTargetDate("2026-11-27", "tomorrow")).toBe("2026-11-28");
    expect(computeDeferTargetDate("2026-11-27", "next_monday")).toBe("2026-11-30");

    // Sunday 2026-11-29 -> tomorrow & next Monday are both 2026-11-30
    expect(computeDeferTargetDate("2026-11-29", "tomorrow")).toBe("2026-11-30");
    expect(computeDeferTargetDate("2026-11-29", "next_monday")).toBe("2026-11-30");

    // Year boundary rollover: 2026-12-31 (Thu)
    expect(computeDeferTargetDate("2026-12-31", "tomorrow")).toBe("2027-01-01");
    expect(computeDeferTargetDate("2026-12-31", "next_monday")).toBe("2027-01-04");
  });

  test("reviewedAt property helpers preserve unrelated document properties", () => {
    const initial = { customStatus: "active", priority: 2 };
    const reviewed = withDailyReviewedAt(initial, "2026-11-24T10:00:00.000Z");
    expect(reviewed).toEqual({
      customStatus: "active",
      priority: 2,
      reviewedAt: "2026-11-24T10:00:00.000Z",
    });
    expect(getDailyReviewedAt({ properties: reviewed })).toBe("2026-11-24T10:00:00.000Z");

    const cleared = withDailyReviewedAt(reviewed, null);
    expect(cleared).toEqual({
      customStatus: "active",
      priority: 2,
      reviewedAt: null,
    });
    expect(getDailyReviewedAt({ properties: cleared })).toBeNull();
  });

  test("filterDocumentsCreatedOnDate matches target date, deduplicates IDs, and excludes daily/trashed docs", () => {
    const targetIsoEarly = "2026-11-24T12:00:00.000Z";
    const targetIsoMid = "2026-11-24T12:30:00.000Z";
    const targetIsoLate = "2026-11-24T13:00:00.000Z";
    const prevDayIso = "2026-11-22T12:00:00.000Z";
    const docs: DocumentRecord[] = [
      makeDoc({ id: asDocumentId("doc_daily"), kind: "outline", dailyDate: "2026-11-24", createdAt: targetIsoEarly }),
      makeDoc({ id: asDocumentId("doc_art_1"), kind: "article", createdAt: targetIsoEarly }),
      makeDoc({ id: asDocumentId("doc_art_1"), kind: "article", createdAt: targetIsoEarly }),
      makeDoc({ id: asDocumentId("doc_art_2"), kind: "article", createdAt: targetIsoMid }),
      makeDoc({ id: asDocumentId("doc_clip"), kind: "clip", createdAt: targetIsoLate }),
      makeDoc({ id: asDocumentId("doc_trashed"), kind: "article", trashedAt: targetIsoEarly, createdAt: targetIsoEarly }),
      makeDoc({ id: asDocumentId("doc_prev"), kind: "article", createdAt: prevDayIso }),
    ];

    const filtered = filterDocumentsCreatedOnDate(docs, "2026-11-24", asDocumentId("doc_daily"));
    expect(filtered.map((d) => d.id)).toEqual([
      asDocumentId("doc_clip"),
      asDocumentId("doc_art_2"),
      asDocumentId("doc_art_1"),
    ]);
  });

  test("extractDocumentHeadings extracts H1-H3 slugs and strips duplicate leading H1 title", () => {
    const md = [
      "# Research Overview",
      "",
      "## Architecture Details",
      "",
      "### Concurrency Control",
      "",
      "#### Deep Detail Ignored",
      "",
      "## Summary",
    ].join("\n");

    const headings = extractDocumentHeadings(md, "Research Overview", 3);
    expect(headings.map((h) => ({ depth: h.depth, text: h.text, slug: h.slug }))).toEqual([
      { depth: 2, text: "Architecture Details", slug: "architecture-details" },
      { depth: 3, text: "Concurrency Control", slug: "concurrency-control" },
      { depth: 2, text: "Summary", slug: "summary" },
    ]);
  });

  test("computeDocumentReadingStats counts mixed CJK and English words and minutes", () => {
    expect(computeDocumentReadingStats("")).toEqual({
      wordCount: 0,
      charCount: 0,
      minutes: 0,
    });

    const sample = "# Title\n\n你好世界 hello world\n\n```ts\nconst ignored = 1;\n```";
    const stats = computeDocumentReadingStats(sample);
    // Title (1) + 你好世界 (4 CJK) + hello world (2) = 7 words
    expect(stats.wordCount).toBe(7);
    expect(stats.charCount).toBeGreaterThan(10);
    expect(stats.minutes).toBe(1);

    const longText = "word ".repeat(520);
    expect(computeDocumentReadingStats(longText).minutes).toBe(2);
  });

  test("buildClonedSubtreeBatchOps clones subtree hierarchy in order", () => {
    const rootId = asOutlineNodeId("n1");
    const root = makeOutlineNode({
      id: rootId,
      contentMarkdown: "Task 1",
      noteMarkdown: "Context note",
      checked: false,
      sourceBindingId: asThreadBindingId("bnd_keep_on_source_only"),
    });
    const child = makeOutlineNode({
      id: asOutlineNodeId("n1_1"),
      parentNodeId: rootId,
      orderKey: "a0",
      contentMarkdown: "Subtask",
      checked: false,
    });
    const deletedChild = makeOutlineNode({
      id: asOutlineNodeId("n1_2"),
      parentNodeId: rootId,
      orderKey: "a1",
      deletedAt: "2026-11-24T01:00:00.000Z",
    });

    const ops = buildClonedSubtreeBatchOps([root, child, deletedChild], root);
    expect(ops).toHaveLength(2);
    expect(ops[0]).toMatchObject({
      op: "create",
      tempId: "defer_1",
      parentNodeId: null,
      contentMarkdown: "Task 1",
      noteMarkdown: "Context note",
      checked: false,
    });
    expect(ops[1]).toMatchObject({
      op: "create",
      tempId: "defer_2",
      parentNodeId: "defer_1",
      contentMarkdown: "Subtask",
      checked: false,
    });
    expect(isPendingAdeStatus("waiting_input")).toBe(true);
    expect(isPendingAdeStatus("failed")).toBe(true);
    expect(isPendingAdeStatus("completed")).toBe(false);
  });

  test("buildClonedSubtreesBatchOps preserves all task metadata, sourceBindingId, authorId, and deduplicates overlapping parent/child selection", () => {
    const parentId = asOutlineNodeId("n_parent");
    const childTaskId = asOutlineNodeId("n_child_task");
    const childNoteId = asOutlineNodeId("n_child_note");
    const standaloneId = asOutlineNodeId("n_standalone");

    const parent = makeOutlineNode({
      id: parentId,
      orderKey: "a0",
      contentMarkdown: "Parent deliverable",
      noteMarkdown: "Detailed specs",
      checked: false,
      collapsed: true,
      authorType: "agent",
      authorId: asUserId("usr_1"),
      sourceBindingId: asThreadBindingId("bnd_parent"),
      mirrorOfNodeId: asOutlineNodeId("n_mirror_src"),
      priority: "p1",
      scheduledDate: "2026-11-24",
      scheduledSlot: "morning",
      scheduledStartMin: 570,
      dueDate: "2026-11-30",
      durationMin: 90,
      recurrenceRule: "weekly",
    });
    const childTask = makeOutlineNode({
      id: childTaskId,
      parentNodeId: parentId,
      orderKey: "a0",
      contentMarkdown: "Subtask with binding",
      checked: false,
      sourceBindingId: asThreadBindingId("bnd_child"),
      priority: "p2",
      scheduledDate: null,
      dueDate: "2026-11-28",
      durationMin: 30,
    });
    const childNote = makeOutlineNode({
      id: childNoteId,
      parentNodeId: parentId,
      orderKey: "a1",
      contentMarkdown: "Context reference note",
      checked: null,
    });
    const standalone = makeOutlineNode({
      id: standaloneId,
      orderKey: "a1",
      contentMarkdown: "Second root todo",
      checked: false,
    });

    const { operations, clonedSourceNodeIds } = buildClonedSubtreesBatchOps(
      [parent, childTask, childNote, standalone],
      [childTaskId, parentId, standaloneId],
      { targetScheduledDate: "2026-11-25", tempIdPrefix: "rollover" },
    );

    expect(clonedSourceNodeIds).toEqual([parentId, childTaskId, childNoteId, standaloneId]);
    expect(operations).toHaveLength(4);
    expect(operations[0]).toEqual({
      op: "create",
      tempId: "rollover_1",
      parentNodeId: null,
      contentMarkdown: "Parent deliverable",
      noteMarkdown: "Detailed specs",
      checked: false,
      collapsed: true,
      authorType: "agent",
      authorId: asUserId("usr_1"),
      sourceBindingId: asThreadBindingId("bnd_parent"),
      mirrorOfNodeId: asOutlineNodeId("n_mirror_src"),
      priority: "p1",
      scheduledDate: "2026-11-25",
      scheduledSlot: "morning",
      scheduledStartMin: 570,
      dueDate: "2026-11-30",
      durationMin: 90,
      recurrenceRule: "weekly",
    });
    expect(operations[1]).toEqual({
      op: "create",
      tempId: "rollover_2",
      parentNodeId: "rollover_1",
      contentMarkdown: "Subtask with binding",
      checked: false,
      collapsed: false,
      authorType: "human",
      sourceBindingId: asThreadBindingId("bnd_child"),
      priority: "p2",
      scheduledDate: "2026-11-25",
      dueDate: "2026-11-28",
      durationMin: 30,
    });
    expect(operations[2]).toEqual({
      op: "create",
      tempId: "rollover_3",
      parentNodeId: "rollover_1",
      contentMarkdown: "Context reference note",
      checked: null,
      collapsed: false,
      authorType: "human",
    });
    expect(operations[3]).toMatchObject({
      op: "create",
      tempId: "rollover_4",
      parentNodeId: null,
      contentMarkdown: "Second root todo",
      checked: false,
      scheduledDate: "2026-11-25",
    });
  });

  test("runDailyOutlineBatchWithRecovery handles partial chunk commits, chunk-0 failures, and non-chunk failures", async () => {
    const t = ((key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key) as unknown as ReturnType<
      typeof useInkadeTranslation
    >["t"];
    const docId = asDocumentId("doc_daily");
    const committedNode = makeOutlineNode({ id: asOutlineNodeId("n_chunk1"), documentId: docId });

    let cached: readonly OutlineNode[] = [];
    let partialInvalidated = 0;
    let fullInvalidated = 0;
    const toasts: string[] = [];

    const partialResult = await runDailyOutlineBatchWithRecovery({
      execute: () =>
        Promise.reject(
          new OutlineBatchChunkError("Chunk 2/3 failed", {
            cause: new Error("500"),
            failedChunkIndex: 1,
            totalChunks: 3,
            operationCount: 450,
            partialResult: {
              documentId: docId,
              tempIdMap: { temp_1: committedNode.id },
              created: [committedNode],
              updated: [],
              moved: [],
              deletedIds: [],
              nodes: [committedNode],
            },
          }),
        ),
      applyNodesToCache: (nodes) => {
        cached = nodes;
      },
      onPartialOrSuccessInvalidate: () => {
        partialInvalidated += 1;
      },
      onFullFailureInvalidate: () => {
        fullInvalidated += 1;
      },
      onErrorToast: (msg) => {
        toasts.push(msg);
      },
      t,
    });

    expect(partialResult).toMatchObject({
      documentId: docId,
      tempIdMap: { temp_1: committedNode.id },
      nodes: [committedNode],
    });
    expect(cached).toEqual([committedNode]);
    expect(partialInvalidated).toBe(1);
    expect(fullInvalidated).toBe(0);
    expect(toasts[0]).toContain("daily.batchPartialSaveFailed");

    // Chunk 0 failure must NOT overwrite cache
    toasts.length = 0;
    const zeroResult = await runDailyOutlineBatchWithRecovery({
      execute: () =>
        Promise.reject(
          new OutlineBatchChunkError("Chunk 1/2 failed", {
            cause: new Error("500"),
            failedChunkIndex: 0,
            totalChunks: 2,
            operationCount: 300,
            partialResult: {
              documentId: null,
              tempIdMap: {},
              created: [],
              updated: [],
              moved: [],
              deletedIds: [],
              nodes: [],
            },
          }),
        ),
      applyNodesToCache: (nodes) => {
        cached = nodes;
      },
      onPartialOrSuccessInvalidate: () => {
        partialInvalidated += 1;
      },
      onFullFailureInvalidate: () => {
        fullInvalidated += 1;
      },
      onErrorToast: (msg) => {
        toasts.push(msg);
      },
      t,
    });

    expect(zeroResult).toBeUndefined();
    expect(cached).toEqual([committedNode]);
    expect(toasts[0]).toContain("daily.batchSaveFailed");

    // Non-chunk error triggers full failure invalidation
    toasts.length = 0;
    const nonChunkRes = await runDailyOutlineBatchWithRecovery({
      execute: () => Promise.reject(new Error("Network down")),
      applyNodesToCache: (nodes) => {
        cached = nodes;
      },
      onFullFailureInvalidate: () => {
        fullInvalidated += 1;
      },
      onErrorToast: (msg) => {
        toasts.push(msg);
      },
      t,
    });

    expect(nonChunkRes).toBeUndefined();
    expect(fullInvalidated).toBe(1);
    expect(toasts[0]).toContain("daily.batchSaveFailed");
  });
});
