import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  sha256Hex,
  type DocumentRecord,
} from "@inkade/core";
import type { MobileHostToCanvasMessage } from "@inkade/core/pure";
import { DraftSafetyController } from "@inkade/sdk";
import { createActiveEditorRebaseRegistry } from "@inkade/client-runtime";
import {
  MemoryOutboxStore,
  MemoryReplicaStore,
  type ActiveEditorRebaseEvent,
} from "@inkade/sync-engine";
import {
  buildMobileCrashDraftKvKey,
  collectMobileRevocationDraftCandidates,
  createMobileCrashDraftStorageAdapter,
  createMobileDraftSafetyController,
  readIsolatedOwnerDrafts,
  reconcileSettledCrashDraftsForOwner,
  registerMobileDraftFlushErrorListener,
  saveIsolatedOwnerDrafts,
  type MobileSafetyDraftPayload,
} from "../storage/draft-safety-store.ts";
import {
  emitMockAppStateChange,
  ensureRnModuleMocks,
  resetRnMocks,
} from "../test-utils/rn-module-mocks.ts";
import { MOBILE_KV_PREFIXES } from "../storage/keys.ts";
import {
  buildCrashDraftKey,
  clearCrashDraft,
  CRASH_DRAFT_KEY_PREFIX,
  createMobileEditorRebaseHandler,
  findRecoverableCrashDraft,
  inspectCrashDraft,
  readCrashDraft,
  resolveCrashDraftSnapshot,
  saveCrashDraft,
  shouldClearCrashDraftAfterSaveSettlement,
  type CorruptCrashDraftDiagnostic,
  type CrashDraftKvAdapter,
} from "./crash-drafts.ts";

const TEST_OWNER_KEY = "https://inkade.test::user:alice";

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

describe("SQLite KV crash draft recovery", () => {
  test("saves, reads, and clears drafts using the owner-isolated inkade.mobile.crashDraft:o:<hash>:<docId> key prefix", () => {
    const { adapter, map } = createMemoryKv();
    const docId = "doc_mobile_99";
    const expectedKey = buildMobileCrashDraftKvKey(docId, TEST_OWNER_KEY);
    expect(expectedKey.startsWith(`${CRASH_DRAFT_KEY_PREFIX}o:`)).toBe(true);
    expect(expectedKey.endsWith(`:${docId}`)).toBe(true);
    expect(buildCrashDraftKey(docId, TEST_OWNER_KEY)).toBe(expectedKey);

    saveCrashDraft(
      {
        docId,
        baseVersion: 4,
        markdown: "# Unsaved draft\n\nKeep this safe.",
        updatedAt: 1_700_000_000_000,
        ownerKey: TEST_OWNER_KEY,
      },
      adapter,
    );

    expect(map.has(expectedKey)).toBe(true);
    expect(
      readCrashDraft(docId, { kv: adapter, ownerKey: TEST_OWNER_KEY, now: 1_700_000_010_000 }),
    ).toEqual({
      docId,
      baseVersion: 4,
      markdown: "# Unsaved draft\n\nKeep this safe.",
      updatedAt: 1_700_000_000_000,
      ownerKey: TEST_OWNER_KEY,
    });

    // Reading without ownerKey or with another ownerKey fails closed.
    expect(readCrashDraft(docId, { kv: adapter, now: 1_700_000_010_000 })).toBeNull();
    expect(
      readCrashDraft(docId, {
        kv: adapter,
        ownerKey: "https://inkade.test::user:mallory",
        now: 1_700_000_010_000,
      }),
    ).toBeNull();

    // Clearing without ownerKey or with another ownerKey is a no-op.
    clearCrashDraft(docId, undefined, adapter);
    clearCrashDraft(docId, "https://inkade.test::user:mallory", adapter);
    expect(map.has(expectedKey)).toBe(true);

    clearCrashDraft(docId, TEST_OWNER_KEY, adapter);
    expect(map.has(expectedKey)).toBe(false);
    expect(
      readCrashDraft(docId, { kv: adapter, ownerKey: TEST_OWNER_KEY, now: 1_700_000_010_000 }),
    ).toBeNull();
  });

  test("retains corrupt and field-drifted drafts for recovery while still evicting expired or content-identical drafts", () => {
    const { adapter, map } = createMemoryKv();
    const doc = makeDoc();
    const key = buildCrashDraftKey(doc.id, TEST_OWNER_KEY);

    // 1. Expired valid draft (> maxAgeMs) is evicted
    saveCrashDraft(
      {
        docId: doc.id,
        baseVersion: doc.version,
        markdown: "Stale local edits",
        updatedAt: 1_000,
        ownerKey: TEST_OWNER_KEY,
      },
      adapter,
    );
    expect(
      readCrashDraft(doc.id, {
        kv: adapter,
        ownerKey: TEST_OWNER_KEY,
        maxAgeMs: 5_000,
        now: 10_000,
      }),
    ).toBeNull();
    expect(map.has(key)).toBe(false);

    // 2. Corrupt JSON payload is retained intact (never auto-removed) and exposes diagnostics
    const corruptRaw = "{bad";
    const diagnostics: CorruptCrashDraftDiagnostic[] = [];
    map.set(key, corruptRaw);
    expect(
      readCrashDraft(doc.id, {
        kv: adapter,
        ownerKey: TEST_OWNER_KEY,
        now: 10_000,
        onCorrupt: (diag) => diagnostics.push(diag),
      }),
    ).toBeNull();
    expect(map.has(key)).toBe(true);
    expect(map.get(key)).toBe(corruptRaw);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.reason).toBe("invalid_json");
    expect(diagnostics[0]?.raw).toBe(corruptRaw);

    // 3. Field-drifted payloads (missing markdown, invalid updatedAt, mismatched docId) are retained intact
    const missingMarkdownRaw = JSON.stringify({
      docId: doc.id,
      baseVersion: 1,
      updatedAt: 9_000,
      ownerKey: TEST_OWNER_KEY,
    });
    map.set(key, missingMarkdownRaw);
    const missingInspect = inspectCrashDraft(doc.id, {
      kv: adapter,
      ownerKey: TEST_OWNER_KEY,
      now: 10_000,
    });
    expect(missingInspect.status).toBe("corrupt");
    if (missingInspect.status === "corrupt") {
      expect(missingInspect.reason).toBe("invalid_field");
      expect(missingInspect.raw).toBe(missingMarkdownRaw);
    }
    expect(map.get(key)).toBe(missingMarkdownRaw);

    const badUpdatedAtRaw = JSON.stringify({
      docId: doc.id,
      baseVersion: 1,
      markdown: "Valid text with bad timestamp",
      updatedAt: 0,
      ownerKey: TEST_OWNER_KEY,
    });
    map.set(key, badUpdatedAtRaw);
    const badTsInspect = inspectCrashDraft(doc.id, {
      kv: adapter,
      ownerKey: TEST_OWNER_KEY,
      now: 10_000,
    });
    expect(badTsInspect.status).toBe("corrupt");
    if (badTsInspect.status === "corrupt") {
      expect(badTsInspect.reason).toBe("invalid_field");
    }
    expect(map.get(key)).toBe(badUpdatedAtRaw);

    const mismatchedDocRaw = JSON.stringify({
      docId: "doc_other",
      baseVersion: 1,
      markdown: "Wrong doc",
      updatedAt: 9_000,
      ownerKey: TEST_OWNER_KEY,
    });
    map.set(key, mismatchedDocRaw);
    const mismatchInspect = inspectCrashDraft(doc.id, {
      kv: adapter,
      ownerKey: TEST_OWNER_KEY,
      now: 10_000,
    });
    expect(mismatchInspect.status).toBe("corrupt");
    if (mismatchInspect.status === "corrupt") {
      expect(mismatchInspect.reason).toBe("doc_id_mismatch");
    }
    expect(map.get(key)).toBe(mismatchedDocRaw);

    // 4. Draft identical to canonical doc.contentMarkdown is auto-cleared
    saveCrashDraft(
      {
        docId: doc.id,
        baseVersion: doc.version,
        markdown: doc.contentMarkdown,
        updatedAt: 9_500,
        ownerKey: TEST_OWNER_KEY,
      },
      adapter,
    );
    expect(
      findRecoverableCrashDraft(doc, { kv: adapter, ownerKey: TEST_OWNER_KEY, now: 10_000 }),
    ).toBeNull();
    expect(map.has(key)).toBe(false);

    // 5. Fresh draft with different markdown is returned as recoverable
    saveCrashDraft(
      {
        docId: doc.id,
        baseVersion: doc.version,
        markdown: "# Crash Recovery Spec\n\nUnsaved mobile edits!",
        updatedAt: 9_800,
        ownerKey: TEST_OWNER_KEY,
      },
      adapter,
    );
    const recoverable = findRecoverableCrashDraft(doc, {
      kv: adapter,
      ownerKey: TEST_OWNER_KEY,
      now: 10_000,
    });
    expect(recoverable?.markdown).toBe("# Crash Recovery Spec\n\nUnsaved mobile edits!");
    expect(recoverable?.baseVersion).toBe(doc.version);
  });

  test("persists and clears cleanly through the default SQLite/memory KV module", () => {
    const docId = "doc_default_kv_roundtrip";
    clearCrashDraft(docId, TEST_OWNER_KEY);
    saveCrashDraft({
      docId,
      baseVersion: 2,
      markdown: "Default KV draft",
      updatedAt: Date.now(),
      ownerKey: TEST_OWNER_KEY,
    });
    expect(readCrashDraft(docId, { ownerKey: TEST_OWNER_KEY })?.markdown).toBe("Default KV draft");
    clearCrashDraft(docId, TEST_OWNER_KEY);
    expect(readCrashDraft(docId, { ownerKey: TEST_OWNER_KEY })).toBeNull();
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
      {
        docId: doc.id,
        baseVersion: doc.version,
        markdown: activeMarkdown,
        updatedAt: Date.now(),
        ownerKey: TEST_OWNER_KEY,
      },
      adapter,
    );

    const registry = createActiveEditorRebaseRegistry();
    const unregister = registry.register(
      doc.id,
      createMobileEditorRebaseHandler({
        documentId: doc.id,
        getOwnerKey: () => TEST_OWNER_KEY,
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
      orphanedCommentIds: [],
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
    expect(map.has(buildCrashDraftKey(doc.id, TEST_OWNER_KEY))).toBe(false);

    unregister();
  });

  test("rejects rebase cleanly without clobbering diverged active keystrokes or wrong document IDs", async () => {
    const { adapter, map } = createMemoryKv();
    const doc = makeDoc();
    const divergedMarkdown = "# Crash Recovery Spec\n\nLive user keystrokes in progress";
    const sentMessages: MobileHostToCanvasMessage[] = [];
    let cacheUpdates = 0;

    saveCrashDraft(
      {
        docId: doc.id,
        baseVersion: doc.version,
        markdown: divergedMarkdown,
        updatedAt: Date.now(),
        ownerKey: TEST_OWNER_KEY,
      },
      adapter,
    );

    const handler = createMobileEditorRebaseHandler({
      documentId: doc.id,
      getOwnerKey: () => TEST_OWNER_KEY,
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
      orphanedCommentIds: [],
    });
    expect(divergedResult).toEqual({
      applied: false,
      currentSha256: sha256Hex(divergedMarkdown),
    });
    expect(sentMessages).toHaveLength(0);
    expect(cacheUpdates).toBe(0);
    expect(map.has(buildCrashDraftKey(doc.id, TEST_OWNER_KEY))).toBe(true);

    // Wrong documentId returns applied: false cleanly
    const wrongDocResult = await handler({
      documentId: asDocumentId("doc_unrelated"),
      expectedBaseSha256: sha256Hex(divergedMarkdown),
      mergedContentMarkdown: "Remote merge",
      mergedVersion: 4,
      orphanedCommentIds: [],
    });
    expect(wrongDocResult).toEqual({ applied: false });
  });

  test("forwards exact event.mergedVersion when updateDocumentCache returns undefined and getDocument() holds a higher stale version", async () => {
    const { adapter } = createMemoryKv();
    const staleDoc = makeDoc({ version: 5 });
    const sentMessages: MobileHostToCanvasMessage[] = [];

    const handler = createMobileEditorRebaseHandler({
      documentId: staleDoc.id,
      getOwnerKey: () => TEST_OWNER_KEY,
      getActiveMarkdown: () => staleDoc.contentMarkdown,
      getDocument: () => staleDoc,
      sendCanvasMessage: (msg) => sentMessages.push(msg),
      updateDocumentCache: () => undefined,
      kv: adapter,
    });

    const outcome = await handler({
      documentId: staleDoc.id,
      expectedBaseSha256: sha256Hex(staleDoc.contentMarkdown),
      mergedContentMarkdown: "Rebased body",
      mergedVersion: 3,
      orphanedCommentIds: [],
    });
    expect(outcome.applied).toBe(true);
    expect(sentMessages).toHaveLength(1);
    expect(sentMessages[0]?.kind).toBe("document_update");
    if (sentMessages[0]?.kind === "document_update") {
      expect(sentMessages[0].version).toBe(3);
      expect(sentMessages[0].markdown).toBe("Rebased body");
    }

    // When currentDoc is absent, version lower-bound 1 still applies for 0 while preserving 3.
    const noDocMessages: MobileHostToCanvasMessage[] = [];
    const noDocHandler = createMobileEditorRebaseHandler({
      documentId: staleDoc.id,
      getOwnerKey: () => TEST_OWNER_KEY,
      getActiveMarkdown: () => staleDoc.contentMarkdown,
      getDocument: () => undefined,
      sendCanvasMessage: (msg) => noDocMessages.push(msg),
      updateDocumentCache: () => undefined,
      kv: adapter,
    });
    await noDocHandler({
      documentId: staleDoc.id,
      expectedBaseSha256: sha256Hex(staleDoc.contentMarkdown),
      mergedContentMarkdown: "No doc body",
      mergedVersion: 0,
      orphanedCommentIds: [],
    });
    expect(noDocMessages[0]?.kind).toBe("document_update");
    if (noDocMessages[0]?.kind === "document_update") {
      expect(noDocMessages[0].version).toBe(1);
    }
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

  test("DraftSafetyController flushes immediately on AppState background/inactive suspend and never masks write failures", async () => {
    const kvBacking = new Map<string, string>();
    const storage = createMobileCrashDraftStorageAdapter({
      read: (key) => kvBacking.get(key) ?? null,
      write: (key, value) => {
        kvBacking.set(key, value);
      },
      remove: (key) => {
        kvBacking.delete(key);
      },
      listKeys: () => [...kvBacking.keys()],
    });
    const controller = createMobileDraftSafetyController({
      storage,
      debounceMs: 10_000,
    });

    controller.markDirty({
      entityType: "document",
      entityId: "doc_suspend_bg",
      ownerKey: "https://inkade.app::token:tok_1",
      payload: {
        docId: "doc_suspend_bg",
        baseVersion: 2,
        markdown: "# Draft before OS backgrounding",
        updatedAt: 1_700_000_001_000,
      },
    });
    expect(kvBacking.size).toBe(0);

    const suspendSummary = await controller.handlePlatformSuspend("app_background");
    expect(suspendSummary).toMatchObject({
      reason: "app_background",
      attempted: 1,
      persisted: 1,
      failed: 0,
    });
    expect(kvBacking.has(buildMobileCrashDraftKvKey("doc_suspend_bg", "https://inkade.app::token:tok_1"))).toBe(true);
    expect(controller.getEntityState("document", "doc_suspend_bg", "https://inkade.app::token:tok_1").dirty).toBe(false);
    controller.dispose();

    const flushErrors: string[] = [];
    const failingController = new DraftSafetyController<MobileSafetyDraftPayload>({
      debounceMs: 10_000,
      storage: {
        saveDraft: async () => {
          await Promise.resolve();
          throw new Error("SQLite KV disk full");
        },
        loadDraft: () => null,
        deleteDraft: () => undefined,
        listDrafts: () => [],
      },
      onFlushError: (event) => {
        flushErrors.push(event.message);
      },
    });

    failingController.markDirty({
      entityType: "document",
      entityId: "doc_fail_suspend",
      payload: {
        docId: "doc_fail_suspend",
        baseVersion: 1,
        markdown: "# Unsaved fail draft",
        updatedAt: 1_700_000_002_000,
      },
    });
    const failedSummary = await failingController.handlePlatformSuspend("app_inactive");
    expect(failedSummary.failed).toBe(1);
    expect(failedSummary.persisted).toBe(0);
    expect(flushErrors).toEqual(["SQLite KV disk full"]);
    const failedState = failingController.getEntityState("document", "doc_fail_suspend");
    expect(failedState.status).toBe("failed");
    expect(failedState.dirty).toBe(true);
    expect(failedState.lastError).toBe("SQLite KV disk full");
    failingController.dispose();
  });

  test("persists dirty crash drafts on AppState background suspend and recovers owner-scoped drafts after simulated kill restart", async () => {
    await ensureRnModuleMocks();
    resetRnMocks();
    const { AppState } = await import("react-native");
    const { map } = createMemoryKv();
    const kvDriver = {
      read: (key: string) => map.get(key) ?? null,
      write: (key: string, value: string) => {
        map.set(key, value);
      },
      remove: (key: string) => {
        map.delete(key);
      },
      listKeys: () => [...map.keys()],
    };

    const aliceOwnerKey = "https://alice.inkade.test::user:usr_alice";
    const bobOwnerKey = "https://bob.inkade.test::user:usr_bob";

    const liveController = createMobileDraftSafetyController({
      storage: createMobileCrashDraftStorageAdapter(kvDriver),
      debounceMs: 60_000,
    });
    const appStateSub = AppState.addEventListener("change", (nextState) => {
      if (nextState === "background") {
        void liveController.handlePlatformSuspend("app_background");
      }
    });

    try {
      liveController.markDirty({
        entityType: "document",
        entityId: "doc_alice_kill",
        ownerKey: aliceOwnerKey,
        payload: {
          docId: "doc_alice_kill",
          baseVersion: 4,
          markdown: "# Alice background draft before kill",
          updatedAt: 1_700_000_010_000,
          title: "Alice Crash Note",
        },
      });
      liveController.markDirty({
        entityType: "document",
        entityId: "doc_bob_kill",
        ownerKey: bobOwnerKey,
        payload: {
          docId: "doc_bob_kill",
          baseVersion: 2,
          markdown: "# Bob background draft",
          updatedAt: 1_700_000_011_000,
          title: "Bob Crash Note",
        },
      });

      emitMockAppStateChange("background");
      await new Promise((resolve) => setTimeout(resolve, 15));
      liveController.dispose();
    } finally {
      appStateSub.remove();
      resetRnMocks();
    }

    // Simulated OS kill + cold restart with fresh DraftSafetyController over persisted KV store
    const restartedController = createMobileDraftSafetyController({
      storage: createMobileCrashDraftStorageAdapter(kvDriver),
      debounceMs: 60_000,
    });
    try {
      const recoveredAlice = await restartedController.recoverAllDrafts(aliceOwnerKey);
      expect(recoveredAlice).toHaveLength(1);
      expect(recoveredAlice[0]?.entityId).toBe("doc_alice_kill");
      expect(recoveredAlice[0]?.payload.markdown).toBe("# Alice background draft before kill");
      expect(recoveredAlice[0]?.ownerKey).toBe(aliceOwnerKey);

      const recoveredBob = await restartedController.recoverAllDrafts(bobOwnerKey);
      expect(recoveredBob).toHaveLength(1);
      expect(recoveredBob[0]?.entityId).toBe("doc_bob_kill");

      await restartedController.resolveRecoveredDraft("document", "doc_alice_kill", aliceOwnerKey);
      expect(await restartedController.recoverAllDrafts(aliceOwnerKey)).toHaveLength(0);
      expect(await restartedController.recoverAllDrafts(bobOwnerKey)).toHaveLength(1);
    } finally {
      restartedController.dispose();
    }
  });

  test("consecutive sync write errors never misreport persisted, notify flushError listeners, and recover cleanly on storage restore", async () => {
    await ensureRnModuleMocks();
    resetRnMocks();
    const { map } = createMemoryKv();
    let failWrites = true;
    const flakyKvDriver = {
      read: (key: string) => map.get(key) ?? null,
      write: (key: string, value: string) => {
        if (failWrites) {
          throw new Error("KV write failed: disk full");
        }
        map.set(key, value);
      },
      remove: (key: string) => {
        map.delete(key);
      },
      listKeys: () => [...map.keys()],
    };

    const listenerEvents: string[] = [];
    const unsubscribeGlobal = registerMobileDraftFlushErrorListener((event) => {
      listenerEvents.push(`${event.entityId}:${event.message}`);
    });
    const controller = createMobileDraftSafetyController({
      storage: createMobileCrashDraftStorageAdapter(flakyKvDriver),
      debounceMs: 60_000,
    });

    try {
      controller.markDirty({
        entityType: "document",
        entityId: "doc_sync_flaky",
        ownerKey: "https://inkade.app::token:tok_1",
        payload: {
          docId: "doc_sync_flaky",
          baseVersion: 1,
          markdown: "# Never falsify saved",
          updatedAt: 1_700_000_020_000,
          ownerKey: "https://inkade.app::token:tok_1",
        },
      });

      const firstSummary = await controller.handlePlatformSuspend("app_background");
      const secondSummary = await controller.handlePlatformSuspend("app_background");
      expect(firstSummary.failed).toBe(1);
      expect(firstSummary.persisted).toBe(0);
      expect(secondSummary.failed).toBe(1);
      expect(secondSummary.persisted).toBe(0);
      expect(listenerEvents).toHaveLength(2);
      expect(listenerEvents[0]).toContain("KV write failed: disk full");

      const midState = controller.getEntityState(
        "document",
        "doc_sync_flaky",
        "https://inkade.app::token:tok_1",
      );
      expect(midState.status).toBe("failed");
      expect(midState.dirty).toBe(true);
      expect(midState.lastAcknowledgedDraft).toBeNull();
      expect(map.size).toBe(0);

      // Once KV storage recovers, next suspend persists draft and clears dirty state
      failWrites = false;
      const recoveredSummary = await controller.handlePlatformSuspend("app_background");
      expect(recoveredSummary.failed).toBe(0);
      expect(recoveredSummary.persisted).toBe(1);

      const finalState = controller.getEntityState(
        "document",
        "doc_sync_flaky",
        "https://inkade.app::token:tok_1",
      );
      expect(finalState.status).toBe("persisted");
      expect(finalState.dirty).toBe(false);
      expect(finalState.lastAcknowledgedDraft?.payload.markdown).toBe("# Never falsify saved");
    } finally {
      unsubscribeGlobal();
      controller.dispose();
    }
  });

  test("F3: saveIsolatedOwnerDrafts and collectMobileRevocationDraftCandidates retain corrupt drafts without overwriting or dropping bytes", async () => {
    const { map } = createMemoryKv();
    const kvDriver = {
      read: (key: string) => map.get(key) ?? null,
      write: (key: string, value: string) => {
        map.set(key, value);
      },
      remove: (key: string) => {
        map.delete(key);
      },
      listKeys: () => [...map.keys()],
    };
    const ownerKey = "https://inkade.test::user:u_corrupt";
    const isolatedKey = `${MOBILE_KV_PREFIXES.isolatedPersonalDraft}${encodeURIComponent(ownerKey)}`;

    // 1. Empty save must never overwrite corrupt top-level JSON.
    map.set(isolatedKey, "{broken-mobile-isolated");
    saveIsolatedOwnerDrafts({ ownerKey, generation: 1, drafts: [] }, kvDriver);
    expect(map.get(isolatedKey)).toBe("{broken-mobile-isolated");

    // 2. Saving a valid draft over corrupt top-level JSON preserves backup key and recovery entry.
    saveIsolatedOwnerDrafts(
      {
        ownerKey,
        generation: 1,
        drafts: [
          {
            id: "m_new",
            ownerKey,
            title: "New mobile",
            contentMarkdown: "Fresh mobile draft",
            updatedAt: "2026-12-20T00:00:00.000Z",
            isolatedAt: "2026-12-20T00:00:00.000Z",
          },
        ],
      },
      kvDriver,
    );
    const backupKey = [...map.keys()].find((k) => k.startsWith(`${isolatedKey}:corrupt-raw:`));
    expect(backupKey).toBeDefined();
    expect(map.get(backupKey!)).toBe("{broken-mobile-isolated");
    const savedDrafts = readIsolatedOwnerDrafts(ownerKey, kvDriver);
    expect(savedDrafts.some((d) => d.id === "m_new")).toBe(true);
    expect(savedDrafts.some((d) => d.contentMarkdown === "{broken-mobile-isolated")).toBe(true);

    // 3. Partial-corrupt array keeps corrupt entries verbatim on write.
    const partialOwner = "https://inkade.test::user:u_partial";
    const partialKey = `${MOBILE_KV_PREFIXES.isolatedPersonalDraft}${encodeURIComponent(partialOwner)}`;
    map.set(
      partialKey,
      JSON.stringify([
        {
          id: "m_ok",
          ownerKey: partialOwner,
          title: "OK",
          contentMarkdown: "Kept",
          updatedAt: "2026-12-20T00:00:00.000Z",
          isolatedAt: "2026-12-20T00:00:00.000Z",
        },
        "corrupt_mobile_entry",
      ]),
    );
    saveIsolatedOwnerDrafts(
      {
        ownerKey: partialOwner,
        generation: 2,
        drafts: [
          {
            id: "m_new_2",
            ownerKey: partialOwner,
            title: "New 2",
            contentMarkdown: "Body 2",
            updatedAt: "2026-12-20T00:00:00.000Z",
            isolatedAt: "2026-12-20T00:00:00.000Z",
          },
        ],
      },
      kvDriver,
    );
    const mergedRaw = JSON.parse(map.get(partialKey)!) as unknown[];
    expect(mergedRaw).toContain("corrupt_mobile_entry");

    // 4. collectMobileRevocationDraftCandidates preserves raw corrupt crash draft before KV purge.
    const crashKey = `${MOBILE_KV_PREFIXES.crashDraft}doc_corrupt_rev`;
    const corruptRaw = "{corrupt-crash-draft-bytes";
    map.set(crashKey, corruptRaw);
    const candidates = await collectMobileRevocationDraftCandidates(
      {
        endpoint: "https://inkade.test",
        accountId: "user:u_corrupt",
        sessionId: "token:t1",
        ownerKey,
      },
      kvDriver,
    );
    const preserved = candidates.find((c) => c.id === "doc_corrupt_rev");
    expect(preserved).toBeDefined();
    expect(preserved?.contentMarkdown).toBe(corruptRaw);
    expect(preserved?.origin).toBe("local_standalone");
    expect(map.get(crashKey)).toBe(corruptRaw);
  });

  test("P1-1: isolates two accounts editing the same docId across storage adapter save/load/delete/list and crash-draft helpers", async () => {
    const { map } = createMemoryKv();
    const kvDriver = {
      read: (key: string) => map.get(key) ?? null,
      write: (key: string, value: string) => {
        map.set(key, value);
      },
      remove: (key: string) => {
        map.delete(key);
      },
      listKeys: () => [...map.keys()],
    };
    const kvAdapter: CrashDraftKvAdapter = {
      read: kvDriver.read,
      write: kvDriver.write,
      remove: kvDriver.remove,
    };
    const docId = "doc_shared_id";
    const ownerA = "https://inkade.test::user:alice";
    const ownerB = "https://inkade.test::user:bob";

    // Storage adapter isolation (two owners, same docId)
    const adapter = createMobileCrashDraftStorageAdapter(kvDriver);
    await adapter.saveDraft({
      key: `${ownerA}:document:${docId}`,
      entityType: "document",
      entityId: docId,
      ownerKey: ownerA,
      revision: 1,
      savedAt: "2026-12-21T00:00:00.000Z",
      payload: {
        docId,
        baseVersion: 2,
        markdown: "# Alice private draft",
        updatedAt: 1_700_000_001_000,
        ownerKey: ownerA,
      },
    });
    await adapter.saveDraft({
      key: `${ownerB}:document:${docId}`,
      entityType: "document",
      entityId: docId,
      ownerKey: ownerB,
      revision: 1,
      savedAt: "2026-12-21T00:00:01.000Z",
      payload: {
        docId,
        baseVersion: 3,
        markdown: "# Bob private draft",
        updatedAt: 1_700_000_002_000,
        ownerKey: ownerB,
      },
    });

    expect((await adapter.loadDraft("document", docId, ownerA))?.payload.markdown).toBe(
      "# Alice private draft",
    );
    expect((await adapter.loadDraft("document", docId, ownerB))?.payload.markdown).toBe(
      "# Bob private draft",
    );
    expect((await adapter.listDrafts(ownerA)).map((d) => d.payload.markdown)).toEqual([
      "# Alice private draft",
    ]);
    expect((await adapter.listDrafts(ownerB)).map((d) => d.payload.markdown)).toEqual([
      "# Bob private draft",
    ]);

    // Deleting ownerA's draft MUST NOT delete ownerB's draft, and ownerless delete must be a no-op
    await adapter.deleteDraft("document", docId, undefined);
    expect(await adapter.loadDraft("document", docId, ownerA)).not.toBeNull();
    expect(await adapter.loadDraft("document", docId, ownerB)).not.toBeNull();
    await adapter.deleteDraft("document", docId, ownerA);
    expect(await adapter.loadDraft("document", docId, ownerA)).toBeNull();
    expect((await adapter.loadDraft("document", docId, ownerB))?.payload.markdown).toBe(
      "# Bob private draft",
    );

    // Legacy ownerless/corrupt key must survive verbatim
    const legacyKey = `${MOBILE_KV_PREFIXES.crashDraft}${docId}`;
    map.set(legacyKey, "{legacy-corrupt-preserve");
    saveCrashDraft(
      { docId, baseVersion: 1, markdown: "Alice helper draft", updatedAt: 1_700_000_010_000, ownerKey: ownerA },
      kvAdapter,
    );
    saveCrashDraft(
      { docId, baseVersion: 1, markdown: "Bob helper draft", updatedAt: 1_700_000_011_000, ownerKey: ownerB },
      kvAdapter,
    );
    expect(readCrashDraft(docId, { kv: kvAdapter, ownerKey: ownerA, now: 1_700_000_012_000 })?.markdown).toBe(
      "Alice helper draft",
    );
    expect(readCrashDraft(docId, { kv: kvAdapter, ownerKey: ownerB, now: 1_700_000_012_000 })?.markdown).toBe(
      "Bob helper draft",
    );
    clearCrashDraft(docId, ownerA, kvAdapter);
    expect(readCrashDraft(docId, { kv: kvAdapter, ownerKey: ownerA, now: 1_700_000_012_000 })).toBeNull();
    expect(readCrashDraft(docId, { kv: kvAdapter, ownerKey: ownerB, now: 1_700_000_012_000 })?.markdown).toBe(
      "Bob helper draft",
    );
    expect(map.get(legacyKey)).toBe("{legacy-corrupt-preserve");
  });

  test("P1-2: shouldClearCrashDraftAfterSaveSettlement refuses to clear on offline enqueue, concurrent edit, doc switch, or missing ownerKey", () => {
    const doc = makeDoc();
    const base = {
      ownerKey: TEST_OWNER_KEY,
      savedDocumentId: doc.id,
      activeDocumentId: doc.id,
      savedMarkdown: "# Saved body",
      latestDraftMarkdown: "# Saved body",
    };

    // Offline local outbox enqueue (saved_locally) must NOT clear crash draft.
    expect(
      shouldClearCrashDraftAfterSaveSettlement({
        ...base,
        result: { mutationId: "mut_offline_1", document: doc },
        settlementStatus: "saved_locally",
      }),
    ).toBe(false);
    // Outbox in_flight / conflict / rejected must NOT clear crash draft.
    for (const status of ["in_flight", "conflict", "rejected", "blocked", "unknown"] as const) {
      expect(
        shouldClearCrashDraftAfterSaveSettlement({
          ...base,
          result: { mutationId: "mut_1", document: doc },
          settlementStatus: status,
        }),
      ).toBe(false);
    }
    // Missing ownerKey must NOT clear crash draft.
    expect(
      shouldClearCrashDraftAfterSaveSettlement({
        ...base,
        ownerKey: undefined,
        result: { mutationId: null, document: doc },
      }),
    ).toBe(false);
    // Concurrent newer edit must NOT clear crash draft.
    expect(
      shouldClearCrashDraftAfterSaveSettlement({
        ...base,
        latestDraftMarkdown: "# Newer local edit",
        result: { mutationId: null, document: doc },
      }),
    ).toBe(false);
    // Document switch must NOT clear crash draft.
    expect(
      shouldClearCrashDraftAfterSaveSettlement({
        ...base,
        activeDocumentId: "doc_other",
        result: { mutationId: null, document: doc },
      }),
    ).toBe(false);
    // Confirmed server REST ACK or applied outbox mutation clears with explicit ownerKey.
    expect(
      shouldClearCrashDraftAfterSaveSettlement({
        ...base,
        result: { mutationId: null, document: doc },
      }),
    ).toBe(true);
    expect(
      shouldClearCrashDraftAfterSaveSettlement({
        ...base,
        result: { mutationId: "mut_applied_1", document: doc },
        settlementStatus: "applied",
      }),
    ).toBe(true);
    // Empty REST result must NOT clear crash draft.
    expect(
      shouldClearCrashDraftAfterSaveSettlement({
        ...base,
        result: { mutationId: null, document: null },
      }),
    ).toBe(false);
  });

  test("reconcileSettledCrashDraftsForOwner clears only exact confirmed owner-matched drafts and preserves newer edits, pending ops, other owners, legacy, and corrupt entries", async () => {
    const { adapter, map } = createMemoryKv();
    const listKeys = () => [...map.keys()];
    const ownerA = "https://inkade.test::user:alice";
    const ownerB = "https://inkade.test::user:bob";
    const replicaStore = new MemoryReplicaStore("ns_reconcile_drafts");
    const outboxStore = new MemoryOutboxStore("ns_reconcile_drafts");

    const docSettled = makeDoc({ id: asDocumentId("doc_settled_ok"), contentMarkdown: "# Settled V1" });
    const docNewerEdit = makeDoc({ id: asDocumentId("doc_newer_edit"), contentMarkdown: "# Confirmed V1" });
    const docPendingOp = makeDoc({ id: asDocumentId("doc_pending_op"), contentMarkdown: "# Same Text" });
    const docOptimistic = makeDoc({ id: asDocumentId("doc_optimistic"), contentMarkdown: "# Unconfirmed" });

    await replicaStore.applyEntriesMonotonic([
      {
        key: `document:${docSettled.id}`,
        entityType: "document",
        entityId: docSettled.id,
        spaceId: docSettled.spaceId,
        scopeRootType: "document",
        scopeRootId: docSettled.id,
        syncSeq: 10,
        version: 2,
        updatedAt: docSettled.updatedAt,
        data: docSettled,
      },
      {
        key: `document:${docNewerEdit.id}`,
        entityType: "document",
        entityId: docNewerEdit.id,
        spaceId: docNewerEdit.spaceId,
        scopeRootType: "document",
        scopeRootId: docNewerEdit.id,
        syncSeq: 11,
        version: 2,
        updatedAt: docNewerEdit.updatedAt,
        data: docNewerEdit,
      },
      {
        key: `document:${docPendingOp.id}`,
        entityType: "document",
        entityId: docPendingOp.id,
        spaceId: docPendingOp.spaceId,
        scopeRootType: "document",
        scopeRootId: docPendingOp.id,
        syncSeq: 12,
        version: 2,
        updatedAt: docPendingOp.updatedAt,
        data: docPendingOp,
      },
      {
        key: `document:${docOptimistic.id}`,
        entityType: "document",
        entityId: docOptimistic.id,
        spaceId: docOptimistic.spaceId,
        scopeRootType: "document",
        scopeRootId: docOptimistic.id,
        syncSeq: 0,
        version: 2,
        updatedAt: docOptimistic.updatedAt,
        data: docOptimistic,
      },
    ]);

    await outboxStore.runAtomicOutboxTx(async (tx) => {
      await tx.putMutation({
        mutationId: "mut_pending_doc",
        clientId: "cli_1",
        clientSeq: 1,
        partitionKey: `doc:${docPendingOp.id}`,
        dependsOn: [],
        groupId: null,
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        op: {
          op: "prose.patch",
          documentId: docPendingOp.id,
          baseVersion: 2,
          baseContentSha256: sha256Hex(docPendingOp.contentMarkdown),
          contentMarkdown: "# Same Text",
          contentSha256: sha256Hex(docPendingOp.contentMarkdown),
          referencedAttachmentIds: [],
        },
        status: "pending",
        retryCount: 0,
        nextRetryAt: 0,
        lastErrorCode: null,
        lastErrorMessage: null,
        conflictDetail: null,
        createdAt: docPendingOp.updatedAt,
        updatedAt: docPendingOp.updatedAt,
      });
    });

    const now = Date.now();
    // Owner A drafts
    saveCrashDraft({ docId: docSettled.id, baseVersion: 1, markdown: "# Settled V1", updatedAt: now, ownerKey: ownerA }, adapter);
    saveCrashDraft({ docId: docNewerEdit.id, baseVersion: 1, markdown: "# Unsaved V2 Edit", updatedAt: now, ownerKey: ownerA }, adapter);
    saveCrashDraft({ docId: docPendingOp.id, baseVersion: 1, markdown: "# Same Text", updatedAt: now, ownerKey: ownerA }, adapter);
    saveCrashDraft({ docId: docOptimistic.id, baseVersion: 1, markdown: "# Unconfirmed", updatedAt: now, ownerKey: ownerA }, adapter);
    // Owner B draft for the settled docId MUST survive untouched
    saveCrashDraft({ docId: docSettled.id, baseVersion: 1, markdown: "# Settled V1", updatedAt: now, ownerKey: ownerB }, adapter);
    // Legacy ownerless draft and corrupt owner A draft MUST survive untouched
    const legacyKey = `${MOBILE_KV_PREFIXES.crashDraft}${docSettled.id}`;
    map.set(legacyKey, JSON.stringify({ docId: docSettled.id, baseVersion: 1, markdown: "# Settled V1", updatedAt: now }));
    const corruptKey = buildMobileCrashDraftKvKey("doc_corrupt_reconcile", ownerA);
    map.set(corruptKey, "{corrupt-keep-me");

    const cleared = await reconcileSettledCrashDraftsForOwner({
      ownerKey: ownerA,
      replicaStore,
      outboxStore,
      kv: adapter,
      listKeys,
    });

    expect(cleared).toBe(1);
    expect(readCrashDraft(docSettled.id, { kv: adapter, ownerKey: ownerA })).toBeNull();
    expect(readCrashDraft(docNewerEdit.id, { kv: adapter, ownerKey: ownerA })?.markdown).toBe("# Unsaved V2 Edit");
    expect(readCrashDraft(docPendingOp.id, { kv: adapter, ownerKey: ownerA })?.markdown).toBe("# Same Text");
    expect(readCrashDraft(docOptimistic.id, { kv: adapter, ownerKey: ownerA })?.markdown).toBe("# Unconfirmed");
    expect(readCrashDraft(docSettled.id, { kv: adapter, ownerKey: ownerB })?.markdown).toBe("# Settled V1");
    expect(map.has(legacyKey)).toBe(true);
    expect(map.get(corruptKey)).toBe("{corrupt-keep-me");
  });

  test("reconcileSettledCrashDraftsForOwner guards debounced in-memory edits, mid-await KV updates, and session cancellation", async () => {
    const owner = "https://inkade.app::user:usr_toctou";
    const { map, adapter } = createMemoryKv();
    const listKeys = () => [...map.keys()];
    const docId = asDocumentId("doc_toctou_1");
    const now = Date.now();
    const confirmedDoc = {
      id: docId,
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: asSpaceId("spc_1"),
      kind: "article" as const,
      title: "TOCTOU Doc",
      slug: "toctou-doc",
      dailyDate: null,
      visibility: "user" as const,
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
      contentMarkdown: "# Settled V1",
      contentText: "Settled V1",
      excerpt: "Settled V1",
      version: 2,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human" as const,
      trashedAt: null,
      trashGeneration: null,
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:01:00.000Z",
    };

    const kvDriver = {
      read: (key: string) => map.get(key) ?? null,
      write: (key: string, value: string) => {
        map.set(key, value);
      },
      remove: (key: string) => {
        map.delete(key);
      },
      listKeys,
    };

    const seededReplica = new MemoryReplicaStore("ns_toctou");
    await seededReplica.applyEntriesMonotonic([
      {
        key: `document:${docId}`,
        entityType: "document",
        entityId: docId,
        spaceId: confirmedDoc.spaceId,
        scopeRootType: "document",
        scopeRootId: docId,
        syncSeq: 15,
        version: 2,
        updatedAt: confirmedDoc.updatedAt,
        data: confirmedDoc,
      },
    ]);
    let getEntityCalls = 0;
    const makeReplicaStore = (onGet?: () => void) => ({
      getEntity: <T = unknown>(entityType: "document", entityId: string) => {
        getEntityCalls += 1;
        onGet?.();
        return seededReplica.getEntity<T>(entityType, entityId);
      },
    });

    // Case 1: Newer edit staged in DraftSafetyController debounce timer must NOT be wiped
    saveCrashDraft({ docId, baseVersion: 1, markdown: "# Settled V1", updatedAt: now, ownerKey: owner }, adapter);
    const controller = createMobileDraftSafetyController({
      storage: createMobileCrashDraftStorageAdapter(kvDriver),
      debounceMs: 60_000,
    });
    try {
      controller.markDirty({
        entityType: "document",
        entityId: docId,
        ownerKey: owner,
        payload: {
          docId,
          baseVersion: 2,
          markdown: "# Newer Debounced V2",
          updatedAt: now + 50,
          ownerKey: owner,
        },
      });
      const clearedDebounced = await reconcileSettledCrashDraftsForOwner({
        ownerKey: owner,
        replicaStore: makeReplicaStore(),
        kv: adapter,
        listKeys,
        markControllerClean: true,
        controller,
      });
      expect(getEntityCalls).toBe(1);
      expect(clearedDebounced).toBe(0);
      expect(readCrashDraft(docId, { kv: adapter, ownerKey: owner })?.markdown).toBe("# Settled V1");
      const stateAfter = controller.getEntityState("document", docId, owner);
      expect(stateAfter.dirty).toBe(true);
      expect(stateAfter.pendingDraft?.markdown).toBe("# Newer Debounced V2");
    } finally {
      controller.dispose();
    }

    // Case 2: Concurrent KV write during async replicaStore.getEntity must NOT be deleted
    const clearedMidAwait = await reconcileSettledCrashDraftsForOwner({
      ownerKey: owner,
      replicaStore: makeReplicaStore(() => {
        saveCrashDraft(
          { docId, baseVersion: 2, markdown: "# Mid-Await V2", updatedAt: now + 100, ownerKey: owner },
          adapter,
        );
      }),
      kv: adapter,
      listKeys,
    });
    expect(getEntityCalls).toBe(2);
    expect(clearedMidAwait).toBe(0);
    expect(readCrashDraft(docId, { kv: adapter, ownerKey: owner })?.markdown).toBe("# Mid-Await V2");

    // Case 3: Session cancellation during async getEntity aborts without clearing KV
    saveCrashDraft({ docId, baseVersion: 1, markdown: "# Settled V1", updatedAt: now, ownerKey: owner }, adapter);
    let cancelled = false;
    const clearedCancelled = await reconcileSettledCrashDraftsForOwner({
      ownerKey: owner,
      replicaStore: makeReplicaStore(() => {
        cancelled = true;
      }),
      kv: adapter,
      listKeys,
      isCancelled: () => cancelled,
    });
    expect(getEntityCalls).toBe(3);
    expect(clearedCancelled).toBe(0);
    expect(readCrashDraft(docId, { kv: adapter, ownerKey: owner })?.markdown).toBe("# Settled V1");
  });
});
