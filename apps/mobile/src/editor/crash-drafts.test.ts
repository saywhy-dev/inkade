import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  sha256Hex,
  type DocumentRecord,
  type MobileHostToCanvasMessage,
} from "@inkade/core";
import { DraftSafetyController } from "@inkade/sdk";
import { createActiveEditorRebaseRegistry } from "@inkade/sdk/react";
import type { ActiveEditorRebaseEvent } from "@inkade/sync-engine";
import {
  collectMobileRevocationDraftCandidates,
  createMobileCrashDraftStorageAdapter,
  createMobileDraftSafetyController,
  readIsolatedOwnerDrafts,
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
  type CorruptCrashDraftDiagnostic,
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

  test("retains corrupt and field-drifted drafts for recovery while still evicting expired or content-identical drafts", () => {
    const { adapter, map } = createMemoryKv();
    const doc = makeDoc();
    const key = buildCrashDraftKey(doc.id);

    // 1. Expired valid draft (> maxAgeMs) is evicted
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

    // 2. Corrupt JSON payload is retained intact (never auto-removed) and exposes diagnostics
    const corruptRaw = "{bad";
    const diagnostics: CorruptCrashDraftDiagnostic[] = [];
    map.set(key, corruptRaw);
    expect(
      readCrashDraft(doc.id, {
        kv: adapter,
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
    });
    map.set(key, missingMarkdownRaw);
    const missingInspect = inspectCrashDraft(doc.id, { kv: adapter, now: 10_000 });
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
    });
    map.set(key, badUpdatedAtRaw);
    const badTsInspect = inspectCrashDraft(doc.id, { kv: adapter, now: 10_000 });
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
    });
    map.set(key, mismatchedDocRaw);
    const mismatchInspect = inspectCrashDraft(doc.id, { kv: adapter, now: 10_000 });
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
      orphanedCommentIds: [],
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
      orphanedCommentIds: [],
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
    expect(kvBacking.has(`${MOBILE_KV_PREFIXES.crashDraft}doc_suspend_bg`)).toBe(true);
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
});
