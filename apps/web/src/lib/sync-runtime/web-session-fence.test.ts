import { describe, expect, test } from "bun:test";
import { SharedFenceWriteBlockedError, StaleSessionGenerationError } from "@inkade/client-runtime/controllers";
import type { KeyValueStorageLike } from "@inkade/sync-engine/browser";
import {
  computeSessionPrincipalHint,
  writeCachedSessionSnapshot,
} from "../session-snapshot.ts";
import {
  encodeDraftStorageScope,
  parseDraftStorageScope,
} from "../../features/shell/unload-draft/article-storage.ts";
import {
  inspectWebRevocationDraftCandidates,
  QC_OFFLINE_QUEUE_PREFIX,
} from "./web-revocation-candidates.ts";
import {
  assertWebFenceAllowsWrite,
  deleteNamespaceStoragePhysicallyWeb,
  GENERATION_FENCE_STORAGE_KEY,
  getLastCorruptGenerationFenceDiagnostic,
  inspectPersistedGenerationFenceSync,
  inspectWebOwnerEscapeBundle,
  inspectWebOwnerIsolatedDrafts,
  isolateWebOwnerPersonalDrafts,
  persistGenerationFenceStrict,
  readPersistedGenerationFenceSync,
} from "./web-session-fence.ts";

function createMemoryStorage(): {
  readonly storage: KeyValueStorageLike & Storage;
  readonly map: Map<string, string>;
} {
  const map = new Map<string, string>();
  const storage: KeyValueStorageLike & Storage = {
    get length() {
      return map.size;
    },
    clear: () => {
      map.clear();
    },
    getItem: (key) => map.get(key) ?? null,
    key: (index) => [...map.keys()][index] ?? null,
    removeItem: (key) => {
      map.delete(key);
    },
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
  return { map, storage };
}

function withMockWindowStorage<T>(storage: Storage, run: () => T): T {
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    localStorage: storage,
    location: { origin: "https://inkade.test" },
  };
  try {
    return run();
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
}

const VALID_FENCE = {
  generation: 2,
  endpoint: "https://inkade.test",
  accountId: "acct_1",
  sessionId: "sess_1",
  ownerKey: "owner_1",
  reason: "token_revoked" as const,
  retryPending: false,
  quarantinedNamespaces: [] as string[],
  fencedAt: "2026-12-20T00:00:00.000Z",
};

describe("web-session-fence persistence boundary", () => {
  test("does not coerce unknown reason to token_revoked and fails closed without overwriting raw key", () => {
    const { storage, map } = createMemoryStorage();
    const unknownReasonRaw = JSON.stringify({
      generation: 2,
      endpoint: "https://inkade.test",
      accountId: "a",
      sessionId: "s",
      ownerKey: "o",
      reason: "future_reason",
      retryPending: false,
      quarantinedNamespaces: [],
    });
    map.set(GENERATION_FENCE_STORAGE_KEY, unknownReasonRaw);

    const inspected = inspectPersistedGenerationFenceSync(storage);
    expect(inspected.status).toBe("corrupt");
    if (inspected.status === "corrupt") {
      expect(inspected.reason).toBe("unknown_reason");
      expect(inspected.raw).toBe(unknownReasonRaw);
    }
    expect(getLastCorruptGenerationFenceDiagnostic()?.reason).toBe("unknown_reason");
    expect(readPersistedGenerationFenceSync(storage)).toBeNull();
    expect(map.get(GENERATION_FENCE_STORAGE_KEY)).toBe(unknownReasonRaw);
    expect(() =>
      assertWebFenceAllowsWrite({
        writerGeneration: 2,
        namespace: "ns_1",
        embed: false,
        storage,
      }),
    ).toThrow(SharedFenceWriteBlockedError);
    expect(() => persistGenerationFenceStrict(VALID_FENCE, storage)).toThrow(
      SharedFenceWriteBlockedError,
    );
    expect(map.get(GENERATION_FENCE_STORAGE_KEY)).toBe(unknownReasonRaw);
  });

  test("fails closed on corrupt JSON and retains raw storage key", () => {
    const { storage, map } = createMemoryStorage();
    map.set(GENERATION_FENCE_STORAGE_KEY, "{bad");

    const inspected = inspectPersistedGenerationFenceSync(storage);
    expect(inspected.status).toBe("corrupt");
    if (inspected.status === "corrupt") {
      expect(inspected.reason).toBe("invalid_json");
      expect(inspected.raw).toBe("{bad");
    }
    expect(getLastCorruptGenerationFenceDiagnostic()?.reason).toBe("invalid_json");
    expect(readPersistedGenerationFenceSync(storage)).toBeNull();
    expect(map.get(GENERATION_FENCE_STORAGE_KEY)).toBe("{bad");
    expect(() =>
      assertWebFenceAllowsWrite({
        writerGeneration: 2,
        namespace: "ns_1",
        embed: false,
        storage,
      }),
    ).toThrow(SharedFenceWriteBlockedError);
    expect(() => persistGenerationFenceStrict(VALID_FENCE, storage)).toThrow(
      SharedFenceWriteBlockedError,
    );
    expect(map.get(GENERATION_FENCE_STORAGE_KEY)).toBe("{bad");
  });

  test("allows clean missing fence and generation 0 writes, and enforces valid fences", () => {
    const { storage, map } = createMemoryStorage();
    expect(inspectPersistedGenerationFenceSync(storage)).toEqual({ status: "missing" });
    expect(getLastCorruptGenerationFenceDiagnostic()).toBeNull();
    expect(readPersistedGenerationFenceSync(storage)).toBeNull();
    expect(() =>
      assertWebFenceAllowsWrite({
        writerGeneration: 0,
        namespace: "ns_1",
        embed: false,
        storage,
      }),
    ).not.toThrow();

    // Legacy valid v3 fence missing fencedAt remains readable
    map.set(
      GENERATION_FENCE_STORAGE_KEY,
      JSON.stringify({
        generation: 3,
        endpoint: "https://inkade.test",
        accountId: "a",
        sessionId: "s",
        ownerKey: "o",
        reason: "identity_switch",
        retryPending: false,
        quarantinedNamespaces: ["ns_q"],
      }),
    );
    const parsed = readPersistedGenerationFenceSync(storage);
    expect(parsed?.generation).toBe(3);
    expect(parsed?.reason).toBe("identity_switch");
    expect(parsed?.quarantinedNamespaces).toEqual(["ns_q"]);
    expect(getLastCorruptGenerationFenceDiagnostic()).toBeNull();
    expect(() =>
      assertWebFenceAllowsWrite({
        writerGeneration: 2,
        namespace: "ns_1",
        embed: false,
        storage,
      }),
    ).toThrow(StaleSessionGenerationError);
  });

  test("exposes diagnostics without deleting corrupt isolated drafts, escape bundles, or revocation candidates", () => {
    const { storage, map } = createMemoryStorage();
    const ownerKey = "owner_diag";
    const isolatedKey = `inkade:isolated-owner-drafts:v1:${encodeURIComponent(ownerKey)}`;
    const escapeKey = `inkade:isolated-owner-escape-bundle:v1:${encodeURIComponent(ownerKey)}`;
    const newDocKey = "inkade:new-doc-draft:v1:default:broken";
    const qcDraftKey = "inkade:quick-capture-draft:v1";
    const emergencyKey = "inkade:doc-emergency-draft:v1:default:doc_emg";
    const conflictKey = "inkade:doc-emergency-conflict:v1:default:doc_conf";
    const qcQueueKey = `${QC_OFFLINE_QUEUE_PREFIX}:v1`;

    map.set(
      isolatedKey,
      JSON.stringify([
        { id: "d1", ownerKey, title: "OK", contentMarkdown: "Body" },
        { id: "d2", ownerKey: "wrong_owner", title: "Bad", contentMarkdown: "Nope" },
        "corrupt_item",
      ]),
    );
    map.set(
      escapeKey,
      JSON.stringify({
        ownerKey,
        generation: 2,
        namespaces: [],
        serverReplicaDrafts: [
          { id: "s1", ownerKey, title: "Saved", contentMarkdown: "Kept" },
          { id: 42 },
        ],
      }),
    );
    map.set(newDocKey, "{bad");
    map.set(qcDraftKey, JSON.stringify(["not_an_object"]));
    map.set(emergencyKey, "{bad_emergency");
    map.set(conflictKey, "{bad_conflict");
    map.set(qcQueueKey, JSON.stringify([{ title: "Queued", text: "Hello" }, "bad_queue_item"]));

    withMockWindowStorage(storage, () => {
      const isolated = inspectWebOwnerIsolatedDrafts(ownerKey);
      expect(isolated.status).toBe("partial_corrupt");
      expect(isolated.drafts.map((d) => d.id)).toEqual(["d1"]);
      expect(isolated.diagnostics).toHaveLength(2);
      expect(map.has(isolatedKey)).toBe(true);

      const escaped = inspectWebOwnerEscapeBundle(ownerKey);
      expect(escaped.status).toBe("partial_corrupt");
      expect(escaped.bundle?.serverReplicaDrafts.map((d) => d.id)).toEqual(["s1"]);
      expect(escaped.diagnostics).toHaveLength(1);
      expect(map.has(escapeKey)).toBe(true);

      const rev = inspectWebRevocationDraftCandidates({
        endpoint: "https://inkade.test",
        accountId: "a",
        sessionId: "s",
        ownerKey,
      });
      expect(rev.candidates.map((c) => c.id)).toContain("server-edit:doc_emg");
      expect(rev.candidates.map((c) => c.id)).toContain("qc-queue:0");
      expect(rev.diagnostics.map((d) => d.kind).sort()).toEqual([
        "conflict_marker",
        "emergency_draft",
        "new_doc",
        "qc_queue",
        "quick_capture",
      ]);
      for (const k of [newDocKey, qcDraftKey, emergencyKey, conflictKey, qcQueueKey]) {
        expect(map.has(k)).toBe(true);
      }
      // F3: corrupt revocation candidates must preserve raw content instead of empty string or drop.
      expect(rev.candidates.find((c) => c.id === "server-edit:doc_emg")?.contentMarkdown).toBe(
        "{bad_emergency",
      );
      expect(rev.candidates.find((c) => c.id === "draft:broken")?.contentMarkdown).toBe("{bad");
      expect(rev.candidates.find((c) => c.id === "quick-capture-draft")?.contentMarkdown).toBe(
        JSON.stringify(["not_an_object"]),
      );
      expect(rev.candidates.find((c) => c.id === "conflict:doc_conf")?.contentMarkdown).toBe(
        "{bad_conflict",
      );
      expect(rev.candidates.find((c) => c.id === "qc-queue:1")?.contentMarkdown).toContain(
        "bad_queue_item",
      );
    });
  });

  test("F3: isolateWebOwnerPersonalDrafts preserves corrupt JSON and corrupt entries without overwriting or dropping bytes", () => {
    const { storage, map } = createMemoryStorage();
    const ownerKey = "owner_keep_corrupt";
    const isolatedKey = `inkade:isolated-owner-drafts:v1:${encodeURIComponent(ownerKey)}`;

    withMockWindowStorage(storage, () => {
      // 1. Empty drafts must not touch corrupt top-level JSON.
      map.set(isolatedKey, "{broken-top-level");
      isolateWebOwnerPersonalDrafts({ ownerKey, generation: 1, drafts: [] });
      expect(map.get(isolatedKey)).toBe("{broken-top-level");

      // 2. Writing a new draft on corrupt top-level JSON backs up raw bytes and retains recovery entry.
      isolateWebOwnerPersonalDrafts({
        ownerKey,
        generation: 1,
        drafts: [
          {
            id: "new_1",
            ownerKey,
            title: "New",
            contentMarkdown: "Fresh body",
            updatedAt: "2026-12-20T00:00:00.000Z",
            isolatedAt: "2026-12-20T00:00:00.000Z",
          },
        ],
      });
      const allKeys = [...map.keys()];
      const backupKey = allKeys.find((k) => k.startsWith(`${isolatedKey}:corrupt-raw:`));
      expect(backupKey).toBeDefined();
      expect(map.get(backupKey!)).toBe("{broken-top-level");
      const afterTopLevel = inspectWebOwnerIsolatedDrafts(ownerKey);
      expect(afterTopLevel.drafts.some((d) => d.id === "new_1")).toBe(true);
      expect(afterTopLevel.drafts.some((d) => d.contentMarkdown === "{broken-top-level")).toBe(true);

      // 3. Partial-corrupt array keeps corrupt entries verbatim alongside valid and new drafts.
      const partialKeyOwner = "owner_partial_corrupt";
      const partialKey = `inkade:isolated-owner-drafts:v1:${encodeURIComponent(partialKeyOwner)}`;
      map.set(
        partialKey,
        JSON.stringify([
          {
            id: "keep_1",
            ownerKey: partialKeyOwner,
            title: "OK",
            contentMarkdown: "OK body",
            updatedAt: "2026-12-20T00:00:00.000Z",
            isolatedAt: "2026-12-20T00:00:00.000Z",
          },
          "corrupt_literal_entry",
        ]),
      );
      isolateWebOwnerPersonalDrafts({
        ownerKey: partialKeyOwner,
        generation: 2,
        drafts: [
          {
            id: "new_2",
            ownerKey: partialKeyOwner,
            title: "New 2",
            contentMarkdown: "Body 2",
            updatedAt: "2026-12-20T00:00:00.000Z",
            isolatedAt: "2026-12-20T00:00:00.000Z",
          },
        ],
      });
      const mergedRaw = JSON.parse(map.get(partialKey)!) as unknown[];
      expect(mergedRaw).toContain("corrupt_literal_entry");
      const partialInspected = inspectWebOwnerIsolatedDrafts(partialKeyOwner);
      expect(partialInspected.status).toBe("partial_corrupt");
      expect(partialInspected.drafts.map((d) => d.id).sort()).toEqual(["keep_1", "new_2"]);
    });
  });

  test("offline-create-queue preserves corrupt top-level JSON and malformed array entries in revocation candidates", () => {
    const { storage, map } = createMemoryStorage();
    const corruptQueueKey = "inkade:offline-create-queue:v1:https://corrupt.inkade.test";
    const partialQueueKey = "inkade:offline-create-queue:v1:https://partial.inkade.test";
    const corruptRaw = "{not-valid-queue-json";
    const malformedItem = { id: "bad_entry", kind: "unknown_kind", draftText: "precious raw text" };

    map.set(corruptQueueKey, corruptRaw);
    map.set(
      partialQueueKey,
      JSON.stringify([
        {
          id: "offline_create_ok_1",
          kind: "create_document",
          input: {
            spaceId: "spc_1",
            kind: "article",
            title: "Valid Queued Doc",
            contentMarkdown: "Valid body",
            tags: [],
          },
          queuedAt: "2026-12-20T00:00:00.000Z",
          ownerScope: "owner_q",
        },
        malformedItem,
      ]),
    );

    withMockWindowStorage(storage, () => {
      const rev = inspectWebRevocationDraftCandidates({
        endpoint: "https://inkade.test",
        accountId: "a",
        sessionId: "s",
        ownerKey: "owner_q",
      });
      expect(rev.candidates.some((c) => c.contentMarkdown === corruptRaw)).toBe(true);
      expect(rev.candidates.some((c) => c.contentMarkdown.includes("precious raw text"))).toBe(true);
      expect(rev.candidates.some((c) => c.id === "queue:ok_1")).toBe(true);
      expect(
        rev.diagnostics.filter((d) => d.kind === "offline_create_queue").length,
      ).toBe(2);
      expect(map.get(corruptQueueKey)).toBe(corruptRaw);
    });
  });

  test("removes namespace-scoped markdown export baseline without touching sibling namespaces or generation fence", async () => {
    const { storage, map } = createMemoryStorage();
    const nsTarget = "ns/target%1";
    const nsOther = "ns_other";
    const targetBaselineKey = `inkade:web:markdown-export-baseline:v1:ns:${encodeURIComponent(nsTarget)}`;
    const otherBaselineKey = `inkade:web:markdown-export-baseline:v1:ns:${encodeURIComponent(nsOther)}`;
    const targetClientIdKey = `inkade:sync:client-id:v1:${nsTarget}`;
    const otherClientIdKey = `inkade:sync:client-id:v1:${nsOther}`;

    map.set(targetBaselineKey, '{"seq":1}');
    map.set(otherBaselineKey, '{"seq":2}');
    map.set(targetClientIdKey, "cli_target");
    map.set(otherClientIdKey, "cli_other");
    map.set(GENERATION_FENCE_STORAGE_KEY, JSON.stringify(VALID_FENCE));

    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      localStorage: storage,
      location: { origin: "https://inkade.test" },
    };
    try {
      await deleteNamespaceStoragePhysicallyWeb({
        namespace: nsTarget,
        disposeMountedRuntime: () => Promise.resolve(),
      });
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }

    expect(map.has(targetBaselineKey)).toBe(false);
    expect(map.has(targetClientIdKey)).toBe(false);
    expect(map.has(otherBaselineKey)).toBe(true);
    expect(map.has(otherClientIdKey)).toBe(true);
    expect(map.has(GENERATION_FENCE_STORAGE_KEY)).toBe(true);
  });

  test("F-P2-18 & F-P1-10: unwraps composite workspace scopes for snapshot lookup and emits distinct dual-workspace candidate IDs", () => {
    const { storage, map } = createMemoryStorage();
    const baseUrl = "https://inkade.test";
    const scopeA = encodeDraftStorageScope(baseUrl, "ws_alpha");
    const scopeB = encodeDraftStorageScope(baseUrl, "ws_beta");
    expect(parseDraftStorageScope(scopeA)).toEqual({ baseUrl, workspaceId: "ws_alpha" });
    expect(parseDraftStorageScope(scopeB)).toEqual({ baseUrl, workspaceId: "ws_beta" });

    // Origin-keyed session snapshot must be found even when emergency/conflict scope embeds @@ws=
    const whoami = {
      workspaceId: "ws_alpha" as never,
      principalKind: "user" as const,
      tokenId: null,
      tokenName: "",
      userId: "usr_a" as never,
      scope: {
        permission: "admin" as const,
        spaceIds: "*" as const,
        includeDescendants: true,
        denyHardDelete: false,
      },
      visibleSpaces: [],
      effectiveSummary: {
        permission: "admin" as const,
        allowedSpaceIds: "*" as const,
        includeDescendants: true,
        tagAllowlist: null,
        allowedEntityTypes: null,
        allowedTrustTiers: null,
        denyHardDelete: false,
      },
    };
    const expectedHint = computeSessionPrincipalHint(whoami);
    map.set(
      `inkade:doc-emergency-draft:v1:${scopeA}:doc_shared`,
      JSON.stringify({
        documentId: "doc_shared",
        baseVersion: 1,
        cleanMarkdown: "clean",
        contentMarkdown: "Draft in workspace alpha",
        updatedAt: "2026-12-20T00:00:00.000Z",
      }),
    );
    map.set(
      `inkade:doc-emergency-draft:v1:${scopeB}:doc_shared`,
      JSON.stringify({
        documentId: "doc_shared",
        baseVersion: 1,
        cleanMarkdown: "clean",
        contentMarkdown: "Draft in workspace beta",
        updatedAt: "2026-12-20T00:00:00.000Z",
      }),
    );
    map.set(
      "inkade:quick-capture-draft:v1:ws_alpha",
      JSON.stringify({
        intent: "note",
        destination: "inbox",
        spaceId: "spc_1",
        text: "QC alpha",
        sourceUrl: "",
        tagsText: "",
        captureAsTodo: false,
        markForAde: false,
      }),
    );
    map.set(
      "inkade:quick-capture-draft:v1:ws_beta",
      JSON.stringify({
        intent: "note",
        destination: "inbox",
        spaceId: "spc_1",
        text: "QC beta",
        sourceUrl: "",
        tagsText: "",
        captureAsTodo: false,
        markForAde: false,
      }),
    );

    withMockWindowStorage(storage, () => {
      writeCachedSessionSnapshot(
        {
          initialized: true,
          hasUsers: true,
          authMode: "better-auth",
          workspace: {
            id: "ws_alpha" as never,
            createdAt: "2026-12-20T00:00:00.000Z",
            updatedAt: "2026-12-20T00:00:00.000Z",
          },
        },
        whoami,
        baseUrl,
      );
      const rev = inspectWebRevocationDraftCandidates({
        endpoint: baseUrl,
        accountId: "a",
        sessionId: "s",
        ownerKey: "fallback_owner",
      });
      const emgA = rev.candidates.find((c) => c.contentMarkdown === "Draft in workspace alpha");
      const emgB = rev.candidates.find((c) => c.contentMarkdown === "Draft in workspace beta");
      expect(emgA).toBeDefined();
      expect(emgB).toBeDefined();
      expect(emgA?.id).not.toBe(emgB?.id);
      expect(emgA?.id).toContain("ws_alpha");
      expect(emgB?.id).toContain("ws_beta");
      expect(emgA?.ownerKey).toBe(`cookie:${expectedHint}`);
      expect(emgB?.ownerKey).toBe(`cookie:${expectedHint}`);

      const qcA = rev.candidates.find((c) => c.contentMarkdown === "QC alpha");
      const qcB = rev.candidates.find((c) => c.contentMarkdown === "QC beta");
      expect(qcA?.id).toBe("quick-capture-draft:ws_alpha");
      expect(qcB?.id).toBe("quick-capture-draft:ws_beta");
    });
  });
});
