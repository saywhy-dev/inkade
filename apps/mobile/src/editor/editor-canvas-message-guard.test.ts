import { describe, expect, test } from "bun:test";
import { buildCrashDraftPreviewDiff } from "./crash-drafts.ts";
import { buildScopedCanvasMessageHandlers } from "./editor-canvas-message-guard.ts";

describe("buildScopedCanvasMessageHandlers", () => {
  test("drops stale cross-document events while permitting outgoing flush writes during switch", () => {
    const events: string[] = [];
    let activeDocId = "doc_b";
    let outgoingFlushDocId: string | null = "doc_a";

    const scoped = buildScopedCanvasMessageHandlers({
      getActiveDocId: () => activeDocId,
      getOutgoingFlushDocId: () => outgoingFlushDocId,
      getHandlers: () => ({
        onSaveMarkdown: (p) => events.push(`save:${p.documentId}`),
        onDraftSnapshot: (p) => events.push(`draft:${p.documentId}`),
        onOutlineBatch: (p) => events.push(`outline:${p.documentId}`),
        onDirtyState: (p) => events.push(`dirty:${p.documentId}:${p.dirty}`),
        onRewriteApplied: (p) => events.push(`rewrite:${p.documentId}`),
        onTocUpdated: (p) => events.push(`toc:${p.documentId}`),
        onReadSelectionChange: (p) => events.push(`sel:${p.documentId}`),
        onRequestEditMode: (p) => events.push(`edit:${p.documentId}`),
      }),
    });

    // Stale outgoing doc_a may flush save/draft/outline only during the switch window.
    scoped.onSaveMarkdown?.({ documentId: "doc_a", markdown: "A", expectedVersion: 1 });
    scoped.onDraftSnapshot?.({ documentId: "doc_a", markdown: "A", expectedVersion: 1 });
    scoped.onOutlineBatch?.({ documentId: "doc_a", operations: [] });
    // It must NEVER clear doc_b's dirty flag or mutate doc_b's UI state.
    scoped.onDirtyState?.({ documentId: "doc_a", dirty: false });
    scoped.onRewriteApplied?.({ documentId: "doc_a", applied: true });
    scoped.onTocUpdated?.({ documentId: "doc_a", headings: [] });
    scoped.onReadSelectionChange?.({ kind: "read_selection_change", documentId: "doc_a", active: true });
    scoped.onRequestEditMode?.({ kind: "request_edit_mode", documentId: "doc_a" });

    // Unrelated doc_c is always rejected.
    scoped.onSaveMarkdown?.({ documentId: "doc_c", markdown: "C", expectedVersion: 1 });

    // Once the outgoing flush finishes, late doc_a saves are dropped too.
    outgoingFlushDocId = null;
    scoped.onSaveMarkdown?.({ documentId: "doc_a", markdown: "stale", expectedVersion: 1 });

    // Active doc_b passes normally.
    scoped.onSaveMarkdown?.({ documentId: "doc_b", markdown: "B", expectedVersion: 2 });
    scoped.onDirtyState?.({ documentId: "doc_b", dirty: true });
    activeDocId = "doc_b";

    expect(events).toEqual([
      "save:doc_a",
      "draft:doc_a",
      "outline:doc_a",
      "save:doc_b",
      "dirty:doc_b:true",
    ]);
  });
});

describe("buildCrashDraftPreviewDiff", () => {
  test("summarizes added and removed non-empty lines with a compact preview snippet", () => {
    const diff = buildCrashDraftPreviewDiff(
      "# Title\n\nOriginal paragraph.\nShared line.",
      "# Title\n\nUpdated paragraph.\nExtra draft note.\nShared line.",
    );
    expect(diff.addedCount).toBe(2);
    expect(diff.removedCount).toBe(1);
    expect(diff.addedLines).toEqual(["Updated paragraph.", "Extra draft note."]);
    expect(diff.removedLines).toEqual(["Original paragraph."]);
    expect(diff.snippet).toBe("Updated paragraph.");
  });
});
