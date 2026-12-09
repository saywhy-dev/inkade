import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  sha256Hex,
  type DocumentRecord,
  type MobileHostToCanvasMessage,
} from "@inkade/core";
import { createActiveEditorRebaseRegistry } from "@inkade/sdk/react";
import type { ActiveEditorRebaseEvent } from "@inkade/sync-engine";
import {
  buildCrashDraftKey,
  clearCrashDraft,
  CRASH_DRAFT_KEY_PREFIX,
  createMobileEditorRebaseHandler,
  findRecoverableCrashDraft,
  readCrashDraft,
  resolveCrashDraftSnapshot,
  saveCrashDraft,
  type CrashDraftKvAdapter,
} from "./crash-drafts.ts";

function createMemoryKv(): {
  readonly adapter: CrashDraftKvAdapter;
  readonly map: Map<string, string>;
} {
  const map = new Map<string, string>();
  return {
    map,
    adapter: {
      read: (key) => map.get(key) ?? null,
      write: (key, value) => {
        map.set(key, value);
      },
      remove: (key) => {
        map.delete(key);
      },
    },
  };
}

function makeDoc(overrides: Partial<DocumentRecord> = {}): DocumentRecord {
  return {
    id: asDocumentId("doc_crash_1"),
    workspaceId: asWorkspaceId("ws_1"),
    spaceId: asSpaceId("spc_1"),
    kind: "article",
    title: "Crash Recovery Spec",
    slug: "crash-recovery-spec",
    dailyDate: null,
    excerpt: "Initial body",
    tags: [],
    version: 3,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-12-08T08:00:00.000Z",
    updatedAt: "2026-12-08T09:00:00.000Z",
    contentMarkdown: "# Crash Recovery Spec\n\nOriginal server body.",
    contentText: "Crash Recovery Spec Original server body.",
    ...overrides,
  };
}

describe("SQLite KV crash draft recovery", () => {
  test("saves, reads, and clears drafts using the canonical inkade.mobile.crashDraft:<docId> key prefix", () => {
    const { adapter, map } = createMemoryKv();
    const docId = "doc_mobile_99";
    const expectedKey = `${CRASH_DRAFT_KEY_PREFIX}${docId}`;
    expect(buildCrashDraftKey(docId)).toBe(expectedKey);

    saveCrashDraft(
      {
        docId,
        baseVersion: 4,
        markdown: "# Unsaved draft\n\nKeep this safe.",
        updatedAt: 1_700_000_000_000,
      },
      adapter,
    );

    expect(map.has(expectedKey)).toBe(true);
    expect(readCrashDraft(docId, { kv: adapter, now: 1_700_000_010_000 })).toEqual({
      docId,
      baseVersion: 4,
      markdown: "# Unsaved draft\n\nKeep this safe.",
      updatedAt: 1_700_000_000_000,
    });

    clearCrashDraft(docId, adapter);
    expect(map.has(expectedKey)).toBe(false);
    expect(readCrashDraft(docId, { kv: adapter, now: 1_700_000_010_000 })).toBeNull();
  });

  test("filters and evicts expired, corrupt, or content-identical drafts", () => {
    const { adapter, map } = createMemoryKv();
    const doc = makeDoc();
    const key = buildCrashDraftKey(doc.id);

    // 1. Expired draft (> maxAgeMs) is evicted
    saveCrashDraft(
      {
        docId: doc.id,
        baseVersion: doc.version,
        markdown: "Stale local edits",
        updatedAt: 1_000,
      },
      adapter,
    );
    expect(readCrashDraft(doc.id, { kv: adapter, maxAgeMs: 5_000, now: 10_000 })).toBeNull();
    expect(map.has(key)).toBe(false);

    // 2. Corrupt JSON payload is evicted safely
    map.set(key, "{not valid json");
    expect(readCrashDraft(doc.id, { kv: adapter, now: 10_000 })).toBeNull();
    expect(map.has(key)).toBe(false);

    // 3. Mismatched docId payload is evicted safely
    map.set(
      key,
      JSON.stringify({
        docId: "doc_other",
        baseVersion: 1,
        markdown: "Wrong doc",
        updatedAt: 9_000,
      }),
    );
    expect(readCrashDraft(doc.id, { kv: adapter, now: 10_000 })).toBeNull();
    expect(map.has(key)).toBe(false);

    // 4. Draft identical to canonical doc.contentMarkdown is auto-cleared
    saveCrashDraft(
      {
        docId: doc.id,
        baseVersion: doc.version,
        markdown: doc.contentMarkdown,
        updatedAt: 9_500,
      },
      adapter,
    );
    expect(findRecoverableCrashDraft(doc, { kv: adapter, now: 10_000 })).toBeNull();
    expect(map.has(key)).toBe(false);

    // 5. Fresh draft with different markdown is returned as recoverable
    saveCrashDraft(
      {
        docId: doc.id,
        baseVersion: doc.version,
        markdown: "# Crash Recovery Spec\n\nUnsaved mobile edits!",
        updatedAt: 9_800,
      },
      adapter,
    );
    const recoverable = findRecoverableCrashDraft(doc, { kv: adapter, now: 10_000 });
    expect(recoverable?.markdown).toBe("# Crash Recovery Spec\n\nUnsaved mobile edits!");
    expect(recoverable?.baseVersion).toBe(doc.version);
  });

  test("persists and clears cleanly through the default SQLite/memory KV module", () => {
    const docId = "doc_default_kv_roundtrip";
    clearCrashDraft(docId);
    saveCrashDraft({
      docId,
      baseVersion: 2,
      markdown: "Default KV draft",
      updatedAt: Date.now(),
    });
    expect(readCrashDraft(docId)?.markdown).toBe("Default KV draft");
    clearCrashDraft(docId);
    expect(readCrashDraft(docId)).toBeNull();
  });
});

describe("createMobileEditorRebaseHandler & ActiveEditorRebaseRegistry integration", () => {
  test("applies matching remote rebase to EditorCanvasWebView, updates cache, clears crash draft, and returns new SHA-256", async () => {
    const { adapter, map } = createMemoryKv();
    const doc = makeDoc();
    let activeMarkdown = doc.contentMarkdown;
    let cachedDoc: DocumentRecord | undefined = doc;
    const sentMessages: MobileHostToCanvasMessage[] = [];
    const appliedEvents: ActiveEditorRebaseEvent[] = [];

    saveCrashDraft(
      { docId: doc.id, baseVersion: doc.version, markdown: activeMarkdown, updatedAt: Date.now() },
      adapter,
    );

    const registry = createActiveEditorRebaseRegistry();
    const unregister = registry.register(
      doc.id,
      createMobileEditorRebaseHandler({
        documentId: doc.id,
        getActiveMarkdown: () => activeMarkdown,
        getDocument: () => cachedDoc,
        sendCanvasMessage: (msg) => sentMessages.push(msg),
        updateDocumentCache: (_docId, mergedMarkdown, mergedVersion) => {
          cachedDoc = cachedDoc
            ? { ...cachedDoc, contentMarkdown: mergedMarkdown, version: mergedVersion }
            : undefined;
          return cachedDoc;
        },
        onApplied: (ev) => {
          activeMarkdown = ev.mergedContentMarkdown;
          appliedEvents.push(ev);
        },
        kv: adapter,
      }),
    );

    const mergedMarkdown = "# Crash Recovery Spec\n\nOriginal server body.\n\nMerged remote line.";
    const event: ActiveEditorRebaseEvent = {
      documentId: doc.id,
      expectedBaseSha256: sha256Hex(doc.contentMarkdown),
      mergedContentMarkdown: mergedMarkdown,
      mergedVersion: 4,
      orphanedHighlightIds: [],
    };

    const result = await registry.bridge.applyNonDestructiveRebase(event);
    expect(result).toEqual({
      applied: true,
      currentSha256: sha256Hex(mergedMarkdown),
    });
    expect(cachedDoc?.version).toBe(4);
    expect(cachedDoc?.contentMarkdown).toBe(mergedMarkdown);
    expect(sentMessages).toHaveLength(1);
    expect(sentMessages[0]?.kind).toBe("document_update");
    if (sentMessages[0]?.kind === "document_update") {
      expect(sentMessages[0].markdown).toBe(mergedMarkdown);
      expect(sentMessages[0].version).toBe(4);
    }
    expect(appliedEvents).toHaveLength(1);
    expect(map.has(buildCrashDraftKey(doc.id))).toBe(false);

    unregister();
  });

  test("rejects rebase cleanly without clobbering diverged active keystrokes or wrong document IDs", async () => {
    const { adapter, map } = createMemoryKv();
    const doc = makeDoc();
    const divergedMarkdown = "# Crash Recovery Spec\n\nLive user keystrokes in progress";
    const sentMessages: MobileHostToCanvasMessage[] = [];
    let cacheUpdates = 0;

    saveCrashDraft(
      { docId: doc.id, baseVersion: doc.version, markdown: divergedMarkdown, updatedAt: Date.now() },
      adapter,
    );

    const handler = createMobileEditorRebaseHandler({
      documentId: doc.id,
      getActiveMarkdown: () => divergedMarkdown,
      getDocument: () => doc,
      sendCanvasMessage: (msg) => sentMessages.push(msg),
      updateDocumentCache: () => {
        cacheUpdates += 1;
        return doc;
      },
      kv: adapter,
    });

    // Diverged active draft returns applied: false + currentSha256
    const divergedResult = await handler({
      documentId: doc.id,
      expectedBaseSha256: sha256Hex(doc.contentMarkdown),
      mergedContentMarkdown: "Remote merge",
      mergedVersion: 4,
      orphanedHighlightIds: [],
    });
    expect(divergedResult).toEqual({
      applied: false,
      currentSha256: sha256Hex(divergedMarkdown),
    });
    expect(sentMessages).toHaveLength(0);
    expect(cacheUpdates).toBe(0);
    expect(map.has(buildCrashDraftKey(doc.id))).toBe(true);

    // Wrong documentId returns applied: false cleanly
    const wrongDocResult = await handler({
      documentId: asDocumentId("doc_unrelated"),
      expectedBaseSha256: sha256Hex(divergedMarkdown),
      mergedContentMarkdown: "Remote merge",
      mergedVersion: 4,
      orphanedHighlightIds: [],
    });
    expect(wrongDocResult).toEqual({ applied: false });
  });
});

describe("resolveCrashDraftSnapshot (unmount crash-draft fallback)", () => {
  const documentMarkdown = "# Saved body";

  test("persists the newest latestDraftMarkdownRef instead of an older throttled pending snapshot", () => {
    const snapshot = resolveCrashDraftSnapshot({
      documentId: "doc_unmount",
      documentMarkdown,
      baseVersion: 7,
      latestDraftMarkdown: "# Saved body\n\nLast words typed in the debounce window",
      pendingDraft: {
        docId: "doc_unmount",
        baseVersion: 7,
        markdown: "# Saved body\n\nStale throttled snapshot",
      },
      isDirty: true,
      updatedAt: 1_700_000_000_000,
    });

    expect(snapshot).toEqual({
      docId: "doc_unmount",
      baseVersion: 7,
      markdown: "# Saved body\n\nLast words typed in the debounce window",
      updatedAt: 1_700_000_000_000,
    });
  });

  test("falls back to the pending snapshot markdown when no latest draft is known", () => {
    const snapshot = resolveCrashDraftSnapshot({
      documentId: "doc_unmount",
      documentMarkdown,
      baseVersion: 3,
      latestDraftMarkdown: null,
      pendingDraft: { docId: "doc_unmount", baseVersion: 3, markdown: "# Pending body" },
      isDirty: true,
      updatedAt: 1_700_000_000_001,
    });

    expect(snapshot?.markdown).toBe("# Pending body");
  });

  test("persists a pending snapshot that belongs to a previously open document", () => {
    const snapshot = resolveCrashDraftSnapshot({
      documentId: "doc_next",
      documentMarkdown: "",
      baseVersion: 1,
      latestDraftMarkdown: null,
      pendingDraft: { docId: "doc_previous", baseVersion: 9, markdown: "# Previous body" },
      isDirty: false,
      updatedAt: 5,
    });

    expect(snapshot).toEqual({
      docId: "doc_previous",
      baseVersion: 9,
      markdown: "# Previous body",
      updatedAt: 5,
    });
  });

  test("skips clean documents whose draft equals the saved body", () => {
    expect(
      resolveCrashDraftSnapshot({
        documentId: "doc_clean",
        documentMarkdown,
        baseVersion: 2,
        latestDraftMarkdown: documentMarkdown,
        pendingDraft: null,
        isDirty: false,
        updatedAt: 1,
      }),
    ).toBeNull();

    expect(
      resolveCrashDraftSnapshot({
        documentId: "doc_clean",
        documentMarkdown,
        baseVersion: 2,
        latestDraftMarkdown: documentMarkdown,
        pendingDraft: null,
        isDirty: true,
        updatedAt: 1,
      }),
    ).toBeNull();
  });

  test("returns null without a document id and clamps the timestamp", () => {
    expect(
      resolveCrashDraftSnapshot({
        documentId: null,
        documentMarkdown: "",
        baseVersion: 1,
        latestDraftMarkdown: "# Draft",
        pendingDraft: null,
        isDirty: true,
        updatedAt: 0,
      }),
    ).toBeNull();

    expect(
      resolveCrashDraftSnapshot({
        documentId: "doc_ts",
        documentMarkdown: "",
        baseVersion: 1,
        latestDraftMarkdown: "# Draft",
        pendingDraft: null,
        isDirty: true,
        updatedAt: 0,
      })?.updatedAt,
    ).toBe(1);
  });
});
