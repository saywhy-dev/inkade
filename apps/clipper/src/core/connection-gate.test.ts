import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { asSpaceId } from "@inkade/core";
import { initInkadeI18n } from "@inkade/i18n";
import { sha256Hex } from "@inkade/core/clipper-lite";
import { dispatchBackgroundMessage } from "../background/router.ts";
import { CLIPPER_MESSAGES } from "../shared/runtime-protocol.ts";
import { loadOfflineQueueItems } from "../shared/storage/offline-queue.ts";
import { clearAllPopupDrafts, loadPopupDraft, savePopupDraft } from "../shared/storage/popup-draft.ts";
import { computeClipperConnectionScopeKey, CLIPPER_UNCONFIGURED_SCOPE_KEY } from "../shared/storage/scope.ts";
import {
  ClipperConnectionGateRequiredError,
  loadClipperSettings,
  saveClipperSettings,
} from "../shared/storage/settings.ts";
import type { ClipperOfflineQueueItem } from "../shared/storage/types.ts";
import { createDeferredResponse, jsonResponse, makeSampleArticle } from "../test-helpers/fixtures.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../test-helpers/mock-webext.ts";
import {
  applyClipperConnectionChange,
  deleteClipperQuarantineSlot,
  exportClipperQuarantineSlot,
  listClipperQuarantineSlots,
  reconcileClipperScopeState,
  recoverClipperQuarantineSlot,
} from "./connection-gate.ts";
import { enqueueOfflineAction } from "./offline-queue.ts";
import {
  ClipperQuarantineCapacityError,
  MAX_QUARANTINE_SLOTS,
  loadQuarantineRegistry,
  mergeQuarantineSlot,
} from "./scope-quarantine.ts";

const SERVER_A = "http://127.0.0.1:4101";
const SERVER_B = "http://127.0.0.1:4102";
const ALICE_TOKEN = "ink_alice_clipper_token";
const ALICE_ROTATED_TOKEN = "ink_alice_clipper_token_rotated";
const BOB_TOKEN = "ink_bob_clipper_token";
const ALICE_READ_ONLY_TOKEN = "ink_alice_clipper_token_readonly";
const ALICE_OTHER_WORKSPACE_TOKEN = "ink_alice_clipper_token_other_workspace";
const REVIEW_777 = "Review777";

interface IdentitySpec {
  readonly userId: string;
  readonly workspaceId: string;
  readonly tokenId: string;
  readonly permission: "read" | "append" | "write" | "admin";
}

const IDENTITIES: Record<string, IdentitySpec> = {
  [ALICE_TOKEN]: {
    userId: "usr_alice",
    workspaceId: "wsp_primary",
    tokenId: "tok_alice",
    permission: "write",
  },
  [ALICE_ROTATED_TOKEN]: {
    userId: "usr_alice",
    workspaceId: "wsp_primary",
    tokenId: "tok_alice_rotated",
    permission: "write",
  },
  [ALICE_READ_ONLY_TOKEN]: {
    userId: "usr_alice",
    workspaceId: "wsp_primary",
    tokenId: "tok_alice_readonly",
    permission: "read",
  },
  [ALICE_OTHER_WORKSPACE_TOKEN]: {
    userId: "usr_alice",
    workspaceId: "wsp_secondary",
    tokenId: "tok_alice_secondary",
    permission: "write",
  },
  [BOB_TOKEN]: {
    userId: "usr_bob",
    workspaceId: "wsp_other",
    tokenId: "tok_bob",
    permission: "write",
  },
};

const SAMPLE_ARTICLE = makeSampleArticle({
  url: "https://intranet.example/review-777",
  title: REVIEW_777,
  markdown: `# ${REVIEW_777}\n\nConfidential review body.`,
});

function makeWhoami(spec: IdentitySpec): Record<string, unknown> {
  return {
    workspaceId: spec.workspaceId,
    principalKind: "token",
    tokenId: spec.tokenId,
    tokenName: `token-${spec.tokenId}`,
    userId: spec.userId,
    scope: {
      permission: spec.permission,
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: true,
    },
    visibleSpaces: [
      {
        id: asSpaceId("spc_inbox"),
        name: "Inbox",
        slug: "inbox",
        parentId: null,
        archivedAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    effectiveSummary: {
      permission: spec.permission,
      allowedSpaceIds: "*",
      includeDescendants: true,
      tagAllowlist: null,
      allowedEntityTypes: null,
      denyHardDelete: true,
    },
  };
}

function tokenFromInit(init: RequestInit | undefined): string {
  const headers = new Headers(init?.headers);
  return (headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
}

async function queueReview777(): Promise<void> {
  await enqueueOfflineAction({
    kind: "clip-page",
    label: REVIEW_777,
    payload: {
      extracted: SAMPLE_ARTICLE,
      spaceId: asSpaceId("spc_inbox"),
      title: REVIEW_777,
      tags: [],
      mirrorImages: false,
      saveHtmlSnapshot: false,
    },
  });
}

async function saveReviewDraft(): Promise<void> {
  await savePopupDraft({
    url: SAMPLE_ARTICLE.url,
    title: REVIEW_777,
    tagsCsv: "review",
    spaceId: asSpaceId("spc_inbox"),
    highlightNote: "",
    aiSummary: "",
    personalNote: "pending review note",
    bodyOverride: "",
  });
}

async function connect(serverUrl: string, token: string) {
  return applyClipperConnectionChange({ serverUrl, token, disposition: "inspect" });
}

function makeQueueItem(id: string): ClipperOfflineQueueItem {
  return {
    id,
    label: id,
    createdAt: "2026-01-01T00:00:00.000Z",
    attempts: 0,
    status: "pending",
    lastError: null,
    kind: "ingest-url",
    payload: { url: SAMPLE_ARTICLE.url, tags: [] },
  };
}

async function archiveAliceWork(): Promise<string> {
  await queueReview777();
  await saveReviewDraft();
  const scopeKey = computeClipperConnectionScopeKey(SERVER_A, ALICE_TOKEN);
  // Inspect first so the gate records Alice's server-verified identity in the cache; the slot
  // metadata must come from that verified identity, never from the raw token.
  const inspected = await connect(SERVER_A, ALICE_ROTATED_TOKEN);
  if (!inspected.ok || inspected.status !== "conflict") throw new Error("expected a conflict");
  const archived = await applyClipperConnectionChange({
    serverUrl: SERVER_A,
    token: ALICE_ROTATED_TOKEN,
    disposition: "archive",
  });
  if (!archived.ok || archived.status !== "applied") throw new Error("expected archive");
  return scopeKey;
}

async function switchTo(token: string): Promise<void> {
  const changed = await applyClipperConnectionChange({
    serverUrl: SERVER_A,
    token,
    disposition: "archive",
  });
  if (!changed.ok || (changed.status !== "applied" && changed.status !== "unchanged")) {
    throw new Error("expected connection switch");
  }
}

describe("@inkade/clipper connection change single-writer gate (P0-02)", () => {
  let webExt: InstalledWebExtMock;
  let prevFetch: typeof globalThis.fetch | undefined;
  let requestedUrls: string[];

  beforeEach(async () => {
    initInkadeI18n("zh-CN");
    webExt = installWebExtMock();
    requestedUrls = [];
    prevFetch = globalThis.fetch;
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      if (!url.endsWith("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({ error: { code: "UNEXPECTED", message: `unexpected ${url}` } }, 500),
        );
      }
      const spec = IDENTITIES[tokenFromInit(init)];
      if (!spec) {
        return Promise.resolve(
          jsonResponse({ error: { code: "UNAUTHORIZED", message: "unknown token" } }, 401),
        );
      }
      return Promise.resolve(jsonResponse(makeWhoami(spec)));
    }) as typeof globalThis.fetch;
    await connect(SERVER_A, ALICE_TOKEN);
  });

  afterEach(() => {
    webExt.restore();
    if (prevFetch) globalThis.fetch = prevFetch;
    else Reflect.deleteProperty(globalThis, "fetch");
    initInkadeI18n("zh-CN");
  });

  test("an unconfirmed token change is blocked and Review777 stays queued", async () => {
    await queueReview777();
    await saveReviewDraft();

    const result = await connect(SERVER_A, ALICE_ROTATED_TOKEN);

    expect(result.ok).toBe(true);
    if (!result.ok || result.status !== "conflict") throw new Error("expected a conflict");
    expect(result.conflict.counts.total).toBe(2);
    expect(result.conflict.counts.pending).toBe(1);
    expect(result.conflict.counts.drafts).toBe(1);

    // Nothing was written or cleared: the old connection is still active with its artifacts.
    expect((await loadClipperSettings()).token).toBe(ALICE_TOKEN);
    expect(await loadOfflineQueueItems()).toHaveLength(1);
    expect(await loadPopupDraft(SAMPLE_ARTICLE.url)).not.toBeNull();
  });

  test("verified same principal + same workspace can explicitly migrate Review777", async () => {
    await queueReview777();
    await saveReviewDraft();

    const conflict = await connect(SERVER_A, ALICE_ROTATED_TOKEN);
    if (!conflict.ok || conflict.status !== "conflict") throw new Error("expected a conflict");
    expect(conflict.conflict.identity.migrationAllowed).toBe(true);
    expect(conflict.conflict.actions).toContain("migrate");

    const migrated = await applyClipperConnectionChange({
      serverUrl: SERVER_A,
      token: ALICE_ROTATED_TOKEN,
      disposition: "migrate",
    });
    expect(migrated.ok).toBe(true);
    if (!migrated.ok || migrated.status !== "applied") throw new Error("expected migration");
    expect(migrated.disposition).toBe("migrate");

    const nextScope = computeClipperConnectionScopeKey(SERVER_A, ALICE_ROTATED_TOKEN);
    const items = await loadOfflineQueueItems();
    expect(items).toHaveLength(1);
    expect(items[0]!.targetScope).toBe(nextScope);
    expect(items[0]!.label).toBe(REVIEW_777);
    expect((await loadClipperSettings()).token).toBe(ALICE_ROTATED_TOKEN);
  });

  test("a different principal or workspace or read-only token can never migrate", async () => {
    await queueReview777();

    const bob = await connect(SERVER_A, BOB_TOKEN);
    if (!bob.ok || bob.status !== "conflict") throw new Error("expected a conflict");
    expect(bob.conflict.identity.samePrincipal).toBe(false);
    expect(bob.conflict.identity.migrationAllowed).toBe(false);
    expect(bob.conflict.identity.migrationBlockedReason).toBe("principal-mismatch");
    expect(bob.conflict.actions).not.toContain("migrate");

    const forced = await applyClipperConnectionChange({
      serverUrl: SERVER_A,
      token: BOB_TOKEN,
      disposition: "migrate",
    });
    if (!forced.ok || forced.status !== "conflict") throw new Error("migration must be refused");
    expect((await loadClipperSettings()).token).toBe(ALICE_TOKEN);
    expect(await loadOfflineQueueItems()).toHaveLength(1);

    const readOnly = await connect(SERVER_A, ALICE_READ_ONLY_TOKEN);
    if (!readOnly.ok || readOnly.status !== "conflict") throw new Error("expected a conflict");
    expect(readOnly.conflict.identity.samePrincipal).toBe(true);
    expect(readOnly.conflict.identity.newHasWritePermission).toBe(false);
    expect(readOnly.conflict.identity.migrationBlockedReason).toBe("read-only");
  });

  test("a different workspace on another server blocks migration and only offers isolation", async () => {
    await queueReview777();

    const result = await connect(SERVER_B, BOB_TOKEN);
    if (!result.ok || result.status !== "conflict") throw new Error("expected a conflict");
    expect(result.conflict.identity.sameWorkspace).toBe(false);
    expect(result.conflict.identity.migrationAllowed).toBe(false);
    expect(result.conflict.actions).toEqual(["archive", "export", "discard", "cancel"]);
  });

  test("offline identity verification blocks migration but never blocks isolation", async () => {
    await queueReview777();
    globalThis.fetch = (() => Promise.reject(new TypeError("Failed to fetch"))) as unknown as typeof fetch;

    const result = await connect(SERVER_A, ALICE_ROTATED_TOKEN);
    if (!result.ok || result.status !== "conflict") throw new Error("expected a conflict");
    expect(result.conflict.identity.oldSource).toBe("none");
    expect(result.conflict.identity.newSource).toBe("none");
    expect(result.conflict.identity.migrationAllowed).toBe(false);
    expect(result.conflict.identity.migrationBlockedReason).toBe("old-identity-unknown");
    expect(result.conflict.actions).toEqual(["archive", "export", "discard", "cancel"]);
  });

  test("archive seals Review777 by scope, the new connection cannot see or replay it", async () => {
    await queueReview777();
    await saveReviewDraft();
    const oldScope = computeClipperConnectionScopeKey(SERVER_A, ALICE_TOKEN);

    const archived = await applyClipperConnectionChange({
      serverUrl: SERVER_A,
      token: ALICE_ROTATED_TOKEN,
      disposition: "archive",
    });
    expect(archived.ok).toBe(true);
    if (!archived.ok || archived.status !== "applied") throw new Error("expected archive");
    expect(archived.disposition).toBe("archive");
    expect(archived.affected?.total).toBe(2);

    expect(await loadOfflineQueueItems()).toEqual([]);
    expect(await loadPopupDraft(SAMPLE_ARTICLE.url)).toBeNull();
    const registry = await loadQuarantineRegistry();
    expect(registry.slots[oldScope]?.queue.map((item) => item.label)).toEqual([REVIEW_777]);
    expect(registry.slots[oldScope]?.drafts.map((entry) => entry.draft.title)).toEqual([REVIEW_777]);

    // A flush with the new connection must not deliver the sealed clip.
    requestedUrls = [];
    const deferred = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        { type: CLIPPER_MESSAGES.flushOfflineQueue },
        {},
        deferred.sendResponse,
      ),
    ).toBe(true);
    const flushResult = (await deferred.promise) as { readonly ok: boolean; readonly synced?: number };
    expect(flushResult.ok).toBe(true);
    expect(flushResult.synced ?? 0).toBe(0);
    expect(requestedUrls.filter((url) => !url.endsWith("/api/v1/whoami"))).toEqual([]);

    // Re-pairing the original connection restores the sealed artifacts.
    const restored = await connect(SERVER_A, ALICE_TOKEN);
    if (!restored.ok || restored.status !== "applied") throw new Error("expected restore");
    expect(restored.restored).toEqual({ queue: 1, drafts: 1 });
    const items = await loadOfflineQueueItems();
    expect(items.map((item) => item.label)).toEqual([REVIEW_777]);
    expect((await loadPopupDraft(SAMPLE_ARTICLE.url))?.title).toBe(REVIEW_777);
    expect((await loadQuarantineRegistry()).slots[oldScope]).toBeUndefined();
  });

  test("export produces a verifiable backup before an explicit discard", async () => {
    await queueReview777();
    await saveReviewDraft();

    const exported = await applyClipperConnectionChange({
      serverUrl: SERVER_A,
      token: ALICE_ROTATED_TOKEN,
      disposition: "export",
    });
    if (!exported.ok || exported.status !== "export") throw new Error("expected an export");
    expect(exported.backup.queue.map((item) => item.label)).toEqual([REVIEW_777]);
    expect(exported.backup.drafts).toHaveLength(1);
    expect(exported.backup.checksum).toMatch(/^[0-9a-f]{64}$/);
    // Export alone must not switch or clear anything.
    expect((await loadClipperSettings()).token).toBe(ALICE_TOKEN);
    expect(await loadOfflineQueueItems()).toHaveLength(1);

    const discarded = await applyClipperConnectionChange({
      serverUrl: SERVER_A,
      token: ALICE_ROTATED_TOKEN,
      disposition: "discard",
    });
    if (!discarded.ok || discarded.status !== "applied") throw new Error("expected discard");
    expect(discarded.disposition).toBe("discard");
    expect(await loadOfflineQueueItems()).toEqual([]);
    expect(await loadPopupDraft(SAMPLE_ARTICLE.url)).toBeNull();
    expect((await loadClipperSettings()).token).toBe(ALICE_ROTATED_TOKEN);
  });

  test("an interrupted settings write never loses the queue and heals on the next boot", async () => {
    await queueReview777();
    const originalSet = webExt.sync.set;
    let failSettingsWrite = true;
    webExt.sync.set = async (items: Record<string, unknown>) => {
      if (failSettingsWrite && "inkade:clipper:settings" in items) {
        throw new Error("disk full");
      }
      return originalSet(items);
    };

    const failed = await applyClipperConnectionChange({
      serverUrl: SERVER_A,
      token: ALICE_ROTATED_TOKEN,
      disposition: "archive",
    });
    expect(failed.ok).toBe(false);

    failSettingsWrite = false;
    expect((await loadClipperSettings()).token).toBe(ALICE_TOKEN);

    // Extension reload / worker restart: the boot reconcile puts the sealed clip back.
    const healed = await reconcileClipperScopeState();
    expect(healed.restored).toEqual({ queue: 1, drafts: 0 });
    const items = await loadOfflineQueueItems();
    expect(items.map((item) => item.label)).toEqual([REVIEW_777]);
    expect(items[0]!.targetScope).toBe(computeClipperConnectionScopeKey(SERVER_A, ALICE_TOKEN));
  });

  test("an extension reload keeps sealed artifacts sealed and restores them only for the original scope", async () => {
    await queueReview777();
    await saveReviewDraft();
    const oldScope = computeClipperConnectionScopeKey(SERVER_A, ALICE_TOKEN);

    await applyClipperConnectionChange({
      serverUrl: SERVER_A,
      token: BOB_TOKEN,
      disposition: "archive",
    });
    expect(await loadOfflineQueueItems()).toEqual([]);

    // Simulated reload: no in-memory state survives, only storage. Reconcile must not unseal.
    await reconcileClipperScopeState();
    expect(await loadOfflineQueueItems()).toEqual([]);
    const registry = await loadQuarantineRegistry();
    expect(registry.slots[oldScope]?.queue.map((item) => item.label)).toEqual([REVIEW_777]);

    // Switching to an unrelated third connection must not surface Bob's or Alice's sealed clips.
    const third = await applyClipperConnectionChange({
      serverUrl: SERVER_B,
      token: "ink_carol_clipper_token",
      disposition: "inspect",
    });
    expect(third.ok).toBe(true);
    if (!third.ok) throw new Error("expected a result");
    // No live artifacts remain, so an unrelated connection can be paired — but it still cannot
    // surface either sealed scope's queue.
    expect(third.status).toBe("applied");
    expect(await loadOfflineQueueItems()).toEqual([]);

    // Only the original scope can read the sealed queue back.
    await applyClipperConnectionChange({
      serverUrl: SERVER_A,
      token: ALICE_TOKEN,
      disposition: "archive",
    });
    expect((await loadOfflineQueueItems()).map((item) => item.label)).toEqual([REVIEW_777]);
  });

  test("switching from an unconfigured connection seals unscoped work instead of deleting it", async () => {
    const disconnected = await applyClipperConnectionChange({
      serverUrl: "",
      token: "",
      disposition: "archive",
    });
    expect(disconnected.ok).toBe(true);

    await enqueueOfflineAction({
      kind: "ingest-url",
      label: REVIEW_777,
      payload: { url: SAMPLE_ARTICLE.url, tags: [] },
    });
    expect((await loadOfflineQueueItems())[0]!.targetScope).toBeUndefined();

    const inspected = await connect(SERVER_A, ALICE_TOKEN);
    if (!inspected.ok || inspected.status !== "conflict") throw new Error("expected a conflict");
    expect(inspected.conflict.counts.total).toBe(1);
    expect((await loadClipperSettings()).token).toBe("");

    await applyClipperConnectionChange({
      serverUrl: SERVER_A,
      token: ALICE_TOKEN,
      disposition: "archive",
    });
    expect(await loadOfflineQueueItems()).toEqual([]);
    const registry = await loadQuarantineRegistry();
    expect(
      registry.slots[CLIPPER_UNCONFIGURED_SCOPE_KEY]?.queue.map((item) => item.label),
    ).toEqual([REVIEW_777]);

    // Clearing the connection again restores the unscoped clip exactly as it was captured.
    await applyClipperConnectionChange({ serverUrl: "", token: "", disposition: "archive" });
    const restored = await loadOfflineQueueItems();
    expect(restored.map((item) => item.label)).toEqual([REVIEW_777]);
    expect(restored[0]!.targetScope).toBeUndefined();
  });

  test("the UI storage API refuses to change the connection outside the gate", async () => {
    await queueReview777();

    let thrown: unknown = null;
    try {
      await saveClipperSettings({ token: ALICE_ROTATED_TOKEN });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ClipperConnectionGateRequiredError);
    expect((await loadClipperSettings()).token).toBe(ALICE_TOKEN);
    expect(await loadOfflineQueueItems()).toHaveLength(1);
  });

  test("the background message handler is the only writer the options page can reach", async () => {
    await queueReview777();

    const deferred = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        {
          type: CLIPPER_MESSAGES.connectionChange,
          serverUrl: SERVER_A,
          token: ALICE_ROTATED_TOKEN,
        },
        {},
        deferred.sendResponse,
      ),
    ).toBe(true);
    const result = (await deferred.promise) as {
      readonly ok: boolean;
      readonly status?: string;
      readonly snapshot?: { readonly scopeKey: string | null; readonly items: readonly unknown[] };
    };
    expect(result.ok).toBe(true);
    expect(result.status).toBe("conflict");
    // Even a blocked change answers with the current authoritative queue view for the UI.
    expect(result.snapshot?.scopeKey).toBe(computeClipperConnectionScopeKey(SERVER_A, ALICE_TOKEN));
    expect(result.snapshot?.items).toHaveLength(1);
    expect((await loadClipperSettings()).token).toBe(ALICE_TOKEN);
    expect(await loadOfflineQueueItems()).toHaveLength(1);
  });

  test("the queue snapshot exposes only the active scope for later projections", async () => {
    await queueReview777();
    const oldScope = computeClipperConnectionScopeKey(SERVER_A, ALICE_TOKEN);
    await applyClipperConnectionChange({
      serverUrl: SERVER_A,
      token: ALICE_ROTATED_TOKEN,
      disposition: "archive",
    });

    const deferred = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        { type: CLIPPER_MESSAGES.offlineQueueSnapshot },
        {},
        deferred.sendResponse,
      ),
    ).toBe(true);
    const snapshot = (await deferred.promise) as {
      readonly ok: boolean;
      readonly revision: number;
      readonly scopeKey: string | null;
      readonly items: readonly unknown[];
      readonly counts: { readonly total: number };
    };
    expect(snapshot.ok).toBe(true);
    expect(snapshot.scopeKey).toBe(computeClipperConnectionScopeKey(SERVER_A, ALICE_ROTATED_TOKEN));
    expect(snapshot.items).toEqual([]);
    expect(snapshot.counts.total).toBe(0);
    // P2-23: the projection source is revisioned so surfaces can order/drop stale snapshots.
    expect(snapshot.revision).toBeGreaterThan(0);

    // The sealed slot stays addressable by its original scope for restore/export.
    const registry = await loadQuarantineRegistry();
    expect(registry.slots[oldScope]?.queue).toHaveLength(1);

    await clearAllPopupDrafts();
  });

  test("P2-23: enqueue, connection change and snapshot responses carry increasing revisions", async () => {
    const readSnapshotRevision = async (): Promise<number> => {
      const deferred = createDeferredResponse();
      expect(
        dispatchBackgroundMessage(
          { type: CLIPPER_MESSAGES.offlineQueueSnapshot },
          {},
          deferred.sendResponse,
        ),
      ).toBe(true);
      const snapshot = (await deferred.promise) as { readonly revision: number };
      return snapshot.revision;
    };

    await queueReview777();
    const afterFirstEnqueue = await readSnapshotRevision();
    expect(afterFirstEnqueue).toBeGreaterThan(0);

    await queueReview777();
    const afterSecondEnqueue = await readSnapshotRevision();
    expect(afterSecondEnqueue).toBeGreaterThan(afterFirstEnqueue);

    const changeRes = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        {
          type: CLIPPER_MESSAGES.connectionChange,
          serverUrl: SERVER_A,
          token: ALICE_ROTATED_TOKEN,
          disposition: "archive",
        },
        {},
        changeRes.sendResponse,
      ),
    ).toBe(true);
    const changeAck = (await changeRes.promise) as {
      readonly ok: boolean;
      readonly status?: string;
      readonly snapshot?: {
        readonly revision: number;
        readonly scopeKey: string | null;
        readonly items: readonly unknown[];
      };
    };
    expect(changeAck.ok).toBe(true);
    expect(changeAck.status).toBe("applied");
    expect(changeAck.snapshot?.scopeKey).toBe(
      computeClipperConnectionScopeKey(SERVER_A, ALICE_ROTATED_TOKEN),
    );
    expect(changeAck.snapshot?.items).toEqual([]);
    // Sealing the previous scope is a queue write, so the projection advances even though the new
    // scope is empty.
    expect(changeAck.snapshot?.revision).toBeGreaterThan(afterSecondEnqueue);

    await clearAllPopupDrafts();
  });

  test("P0-02: quarantine slots are capped and fail closed without evicting any slot", async () => {
    const makeItem = (id: string): ClipperOfflineQueueItem => ({
      id,
      label: id,
      createdAt: "2026-01-01T00:00:00.000Z",
      attempts: 0,
      status: "pending",
      lastError: null,
      kind: "ingest-url",
      payload: { url: SAMPLE_ARTICLE.url, tags: [] },
    });

    // Fill every slot with a distinct scope (none of them is the currently connected scope).
    for (let i = 0; i < MAX_QUARANTINE_SLOTS; i += 1) {
      await mergeQuarantineSlot({
        scopeKey: `filler-scope-${i}`,
        serverUrl: SERVER_A,
        archivedAt: "2026-01-01T00:00:00.000Z",
        reason: "connection-change",
        queue: [makeItem(`filler-${i}`)],
        drafts: [],
        adeDrafts: [],
        tagCache: null,
      });
    }
    const filled = await loadQuarantineRegistry();
    expect(Object.keys(filled.slots)).toHaveLength(MAX_QUARANTINE_SLOTS);

    // A brand new scope must be refused with a typed error, never silently evict an old slot.
    let thrown: unknown = null;
    try {
      await mergeQuarantineSlot({
        scopeKey: "brand-new-scope",
        serverUrl: SERVER_A,
        archivedAt: "2026-01-02T00:00:00.000Z",
        reason: "connection-change",
        queue: [makeItem("brand-new")],
        drafts: [],
        adeDrafts: [],
        tagCache: null,
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ClipperQuarantineCapacityError);
    if (thrown instanceof ClipperQuarantineCapacityError) {
      expect(thrown.code).toBe("QUARANTINE_SLOTS_FULL");
      expect(thrown.maxSlots).toBe(MAX_QUARANTINE_SLOTS);
      expect(thrown.currentSlots).toBe(MAX_QUARANTINE_SLOTS);
    }

    const afterRefusal = await loadQuarantineRegistry();
    expect(Object.keys(afterRefusal.slots)).toHaveLength(MAX_QUARANTINE_SLOTS);
    for (let i = 0; i < MAX_QUARANTINE_SLOTS; i += 1) {
      expect(afterRefusal.slots[`filler-scope-${i}`]?.queue.map((item) => item.id)).toEqual([
        `filler-${i}`,
      ]);
    }
    expect(afterRefusal.slots["brand-new-scope"]).toBeUndefined();

    // An already sealed scope can still be re-merged idempotently even while at capacity.
    const remerged = await mergeQuarantineSlot({
      scopeKey: "filler-scope-0",
      serverUrl: SERVER_A,
      archivedAt: "2026-01-03T00:00:00.000Z",
      reason: "connection-change",
      queue: [makeItem("filler-0-extra")],
      drafts: [],
      adeDrafts: [],
      tagCache: null,
    });
    expect(remerged.queue.map((item) => item.id).sort()).toEqual(["filler-0", "filler-0-extra"]);
    expect(Object.keys((await loadQuarantineRegistry()).slots)).toHaveLength(MAX_QUARANTINE_SLOTS);

    // The archive path is fail-closed too: live queue, drafts and the old connection survive.
    await queueReview777();
    await saveReviewDraft();
    const failed = await applyClipperConnectionChange({
      serverUrl: SERVER_A,
      token: ALICE_ROTATED_TOKEN,
      disposition: "archive",
    });
    expect(failed.ok).toBe(false);
    expect((await loadClipperSettings()).token).toBe(ALICE_TOKEN);
    expect((await loadOfflineQueueItems()).map((item) => item.label)).toEqual([REVIEW_777]);
    expect((await loadPopupDraft(SAMPLE_ARTICLE.url))?.title).toBe(REVIEW_777);
    const afterArchive = await loadQuarantineRegistry();
    expect(Object.keys(afterArchive.slots)).toHaveLength(MAX_QUARANTINE_SLOTS);
    const aliceScope = computeClipperConnectionScopeKey(SERVER_A, ALICE_TOKEN);
    expect(afterArchive.slots[aliceScope]).toBeUndefined();
  });

  test("P0-02: old and new identity probes are issued concurrently (Promise.all)", async () => {
    await queueReview777();

    let inFlight = 0;
    let peakInFlight = 0;
    let entered = 0;
    let signalSecond: () => void = () => {};
    let releaseProbes: () => void = () => {};
    const bothEntered = new Promise<void>((resolve) => {
      signalSecond = resolve;
    });
    const probesReleased = new Promise<void>((resolve) => {
      releaseProbes = resolve;
    });
    // Watchdog: a serial implementation must fail the peak assertion, not hang the suite.
    const watchdog = setTimeout(() => {
      releaseProbes();
      signalSecond();
    }, 1_500);

    globalThis.fetch = (async (input, init) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (!url.endsWith("/api/v1/whoami")) {
        return jsonResponse({ error: { code: "UNEXPECTED", message: url } }, 500);
      }
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      entered += 1;
      if (entered >= 2) signalSecond();
      await probesReleased;
      inFlight -= 1;
      const spec = IDENTITIES[tokenFromInit(init)];
      return spec
        ? jsonResponse(makeWhoami(spec))
        : jsonResponse({ error: { code: "UNAUTHORIZED", message: "unknown token" } }, 401);
    }) as typeof globalThis.fetch;

    const change = connect(SERVER_A, ALICE_ROTATED_TOKEN);
    const observedBoth = await Promise.race([
      bothEntered.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 400)),
    ]);
    const peakBeforeRelease = peakInFlight;
    releaseProbes();

    const result = await change;
    clearTimeout(watchdog);
    expect(result.ok).toBe(true);
    expect(observedBoth).toBe(true);
    expect(peakBeforeRelease).toBe(2);
  });

  test("Item #16: quarantine list exposes redacted metadata and newest-first order", async () => {
    const oldScope = await archiveAliceWork();

    const listed = await listClipperQuarantineSlots();
    expect(listed.maxSlots).toBe(MAX_QUARANTINE_SLOTS);
    expect(listed.slots).toHaveLength(1);
    const slot = listed.slots[0]!;
    expect(slot).toMatchObject({
      scopeKey: oldScope,
      serverUrl: SERVER_A,
      reason: "connection-change",
      hasVerifiedOwnerIdentity: true,
      ownerWorkspaceId: "wsp_primary",
      matchesActiveScope: false,
    });
    expect(slot.counts).toEqual({
      pending: 1,
      retryWait: 0,
      deadLetter: 0,
      evicted: 0,
      drafts: 1,
      tagCache: 0,
      total: 2,
    });
    const serialized = JSON.stringify(listed);
    expect(serialized).not.toContain(ALICE_TOKEN);
    expect(serialized).not.toContain(ALICE_ROTATED_TOKEN);

    await mergeQuarantineSlot({
      scopeKey: "newer-scope",
      serverUrl: SERVER_B,
      archivedAt: "2999-01-01T00:00:00.000Z",
      reason: "boot-reconcile",
      queue: [makeQueueItem("newer")],
      drafts: [],
      adeDrafts: [],
      tagCache: null,
    });
    const ordered = await listClipperQuarantineSlots();
    expect(ordered.slots.map((entry) => entry.scopeKey)).toEqual(["newer-scope", oldScope]);
  });

  test("Item #16: export produces an exact-checksum v1 backup without raw tokens", async () => {
    const oldScope = await archiveAliceWork();

    const exported = await exportClipperQuarantineSlot(oldScope);
    expect(exported.ok).toBe(true);
    if (!exported.ok) throw new Error("expected a backup");
    const { backup } = exported;
    expect(backup.schema).toBe("inkade.clipper.scope-backup.v1");
    expect(backup.scopeKey).toBe(oldScope);
    expect(backup.serverUrl).toBe(SERVER_A);
    expect(backup.queue.map((item) => item.label)).toEqual([REVIEW_777]);
    expect(backup.drafts).toHaveLength(1);
    expect(backup.tagCache).toBeNull();
    expect(backup.checksum).toBe(
      sha256Hex(
        JSON.stringify({
          queue: backup.queue,
          drafts: backup.drafts,
          adeDrafts: backup.adeDrafts,
          tagCache: backup.tagCache,
        }),
      ),
    );
    expect(JSON.stringify(backup)).not.toContain(ALICE_TOKEN);
    expect(JSON.stringify(backup)).not.toContain(ALICE_ROTATED_TOKEN);
    expect(await exportClipperQuarantineSlot("missing-scope")).toEqual({
      ok: false,
      reason: "slot-not-found",
    });
  });

  test("Item #16: deleting one full slot releases quota for a new scope", async () => {
    await archiveAliceWork();
    const aliceOwner = {
      userId: "usr_alice",
      workspaceId: "wsp_primary",
      principalKind: "token" as const,
    };
    for (let i = 0; i < MAX_QUARANTINE_SLOTS - 1; i += 1) {
      await mergeQuarantineSlot({
        scopeKey: `filler-${i}`,
        serverUrl: SERVER_A,
        archivedAt: `2026-01-0${i % 9 + 1}T00:00:00.000Z`,
        reason: "connection-change",
        queue: [makeQueueItem(`filler-${i}`)],
        drafts: [],
        adeDrafts: [],
        tagCache: null,
        ownerIdentity: aliceOwner,
      });
    }
    expect((await listClipperQuarantineSlots()).slots).toHaveLength(MAX_QUARANTINE_SLOTS);

    const deleted = await deleteClipperQuarantineSlot("filler-0");
    expect(deleted.ok).toBe(true);
    if (!deleted.ok) throw new Error("expected delete");
    expect(deleted.deleted).toBe(true);
    expect(deleted.slots).toHaveLength(MAX_QUARANTINE_SLOTS - 1);
    expect(deleted.maxSlots).toBe(MAX_QUARANTINE_SLOTS);

    await mergeQuarantineSlot({
      scopeKey: "brand-new-after-delete",
      serverUrl: SERVER_A,
      archivedAt: "2999-01-01T00:00:00.000Z",
      reason: "connection-change",
      queue: [makeQueueItem("brand-new")],
      drafts: [],
      adeDrafts: [],
      tagCache: null,
      ownerIdentity: aliceOwner,
    });
    expect((await listClipperQuarantineSlots()).slots).toHaveLength(MAX_QUARANTINE_SLOTS);

    const missing = await deleteClipperQuarantineSlot("brand-new-after-delete-missing");
    expect(missing).toEqual({ ok: false, reason: "slot-not-found" });
  });

  test("EXT-11: cross-account, cross-workspace, offline, and unowned export/delete are refused", async () => {
    const oldScope = await archiveAliceWork();

    await switchTo(BOB_TOKEN);
    expect(await exportClipperQuarantineSlot(oldScope)).toEqual({
      ok: false,
      reason: "principal-mismatch",
    });
    expect(await deleteClipperQuarantineSlot(oldScope)).toEqual({
      ok: false,
      reason: "principal-mismatch",
    });

    await switchTo(ALICE_OTHER_WORKSPACE_TOKEN);
    expect(await exportClipperQuarantineSlot(oldScope)).toEqual({
      ok: false,
      reason: "workspace-mismatch",
    });
    expect(await deleteClipperQuarantineSlot(oldScope)).toEqual({
      ok: false,
      reason: "workspace-mismatch",
    });

    await switchTo(ALICE_ROTATED_TOKEN);
    const savedFetch = globalThis.fetch;
    globalThis.fetch = (() => Promise.reject(new TypeError("Failed to fetch"))) as unknown as typeof fetch;
    expect(await exportClipperQuarantineSlot(oldScope)).toEqual({
      ok: false,
      reason: "active-identity-unverified",
    });
    expect(await deleteClipperQuarantineSlot(oldScope)).toEqual({
      ok: false,
      reason: "active-identity-unverified",
    });
    globalThis.fetch = savedFetch;

    await mergeQuarantineSlot({
      scopeKey: "server-unowned",
      serverUrl: SERVER_A,
      archivedAt: "2026-01-01T00:00:00.000Z",
      reason: "connection-change",
      queue: [makeQueueItem("unowned-item")],
      drafts: [],
      adeDrafts: [],
      tagCache: null,
    });
    expect(await exportClipperQuarantineSlot("server-unowned")).toEqual({
      ok: false,
      reason: "slot-identity-unknown",
    });
    expect(await deleteClipperQuarantineSlot("server-unowned")).toEqual({
      ok: false,
      reason: "slot-identity-unknown",
    });
    expect((await loadQuarantineRegistry()).slots[oldScope]).toBeDefined();

    // Pre-pairing local slot with empty serverUrl and no owner may still be exported/deleted.
    await mergeQuarantineSlot({
      scopeKey: CLIPPER_UNCONFIGURED_SCOPE_KEY,
      serverUrl: "",
      archivedAt: "2026-01-01T00:00:00.000Z",
      reason: "connection-change",
      queue: [makeQueueItem("local-unpaired")],
      drafts: [],
      adeDrafts: [],
      tagCache: null,
    });
    expect((await exportClipperQuarantineSlot(CLIPPER_UNCONFIGURED_SCOPE_KEY)).ok).toBe(true);
    expect((await deleteClipperQuarantineSlot(CLIPPER_UNCONFIGURED_SCOPE_KEY)).ok).toBe(true);
  });

  test("EXT-12/EXT-13: discard and migrate rollback on settings failure and cover tagCache/drafts", async () => {
    const { saveCachedWorkspaceTags, loadCachedWorkspaceTags } = await import(
      "../shared/storage/tag-cache.ts"
    );
    const { migrateScopeArtifacts } = await import("./scope-quarantine.ts");
    const { CLIPPER_TAG_CACHE_KEY } = await import("../shared/storage/area.ts");

    const oldScope = computeClipperConnectionScopeKey(SERVER_A, ALICE_TOKEN);
    const rotatedScope = computeClipperConnectionScopeKey(SERVER_A, ALICE_ROTATED_TOKEN);
    await queueReview777();
    await saveReviewDraft();
    await saveCachedWorkspaceTags([{ tag: "arch", count: 2 }]);

    // 1. Fault-injected settings write failure on discard restores queue, drafts, and tagCache.
    const origSyncSet = webExt.sync.set;
    let failSettings = true;
    webExt.sync.set = async (items: Record<string, unknown>) => {
      if (failSettings && "inkade:clipper:settings" in items) {
        throw new Error("disk full on discard");
      }
      return origSyncSet(items);
    };
    const failedDiscard = await applyClipperConnectionChange({
      serverUrl: SERVER_A,
      token: ALICE_ROTATED_TOKEN,
      disposition: "discard",
    });
    expect(failedDiscard.ok).toBe(false);
    expect((await loadClipperSettings()).token).toBe(ALICE_TOKEN);
    expect((await loadOfflineQueueItems()).map((item) => item.label)).toEqual([REVIEW_777]);
    expect((await loadPopupDraft(SAMPLE_ARTICLE.url))?.title).toBe(REVIEW_777);
    expect((await loadCachedWorkspaceTags())?.tags).toEqual([{ tag: "arch", count: 2 }]);

    // 2. Fault-injected settings write failure on migrate rolls back queue scope & tagCache scope.
    const failedMigrate = await applyClipperConnectionChange({
      serverUrl: SERVER_A,
      token: ALICE_ROTATED_TOKEN,
      disposition: "migrate",
    });
    expect(failedMigrate.ok).toBe(false);
    expect((await loadClipperSettings()).token).toBe(ALICE_TOKEN);
    expect((await loadOfflineQueueItems())[0]?.targetScope).toBe(oldScope);
    expect((await loadCachedWorkspaceTags())?.scopeKey).toBe(oldScope);

    // 3. Succeeding migrate re-stamps queue and tagCache onto rotatedScope.
    failSettings = false;
    const migrated = await applyClipperConnectionChange({
      serverUrl: SERVER_A,
      token: ALICE_ROTATED_TOKEN,
      disposition: "migrate",
    });
    expect(migrated.ok).toBe(true);
    expect((await loadOfflineQueueItems())[0]?.targetScope).toBe(rotatedScope);
    expect((await loadCachedWorkspaceTags())?.scopeKey).toBe(rotatedScope);

    // 4. Tag-cache-only scope counts as content and does not take fast empty path; backup includes tagCache checksum.
    await applyClipperConnectionChange({ serverUrl: SERVER_A, token: ALICE_TOKEN, disposition: "discard" });
    await saveCachedWorkspaceTags([{ tag: "solo-tag", count: 1 }]);
    const inspectTagOnly = await connect(SERVER_A, ALICE_ROTATED_TOKEN);
    expect(inspectTagOnly.ok && inspectTagOnly.status === "conflict").toBe(true);
    if (inspectTagOnly.ok && inspectTagOnly.status === "conflict") {
      expect(inspectTagOnly.conflict.counts.tagCache).toBe(1);
      expect(inspectTagOnly.conflict.counts.total).toBe(1);
    }
    const exportedTagOnly = await applyClipperConnectionChange({
      serverUrl: SERVER_A,
      token: ALICE_ROTATED_TOKEN,
      disposition: "export",
    });
    expect(exportedTagOnly.ok && exportedTagOnly.status === "export").toBe(true);
    if (exportedTagOnly.ok && exportedTagOnly.status === "export") {
      expect(exportedTagOnly.backup.tagCache?.tags).toEqual([{ tag: "solo-tag", count: 1 }]);
      expect(exportedTagOnly.backup.checksum).toBe(
        sha256Hex(
          JSON.stringify({
            queue: exportedTagOnly.backup.queue,
            drafts: exportedTagOnly.backup.drafts,
            adeDrafts: exportedTagOnly.backup.adeDrafts,
            tagCache: exportedTagOnly.backup.tagCache,
          }),
        ),
      );
    }

    // 5. normalizeSlot drops malformed tagCache entries & migrate validates tagCache before mutating queue.
    webExt.local.store["inkade:clipper:scope-quarantine"] = {
      version: 1,
      slots: {
        "corrupt-tag-slot": {
          scopeKey: "corrupt-tag-slot",
          serverUrl: SERVER_A,
          archivedAt: "2026-01-01T00:00:00.000Z",
          reason: "connection-change",
          queue: [],
          drafts: [],
          adeDrafts: [],
          tagCache: { tags: "not-an-array", fetchedAt: "bad" },
        },
      },
    };
    const normalized = await loadQuarantineRegistry();
    expect(normalized.slots["corrupt-tag-slot"]?.tagCache).toBeNull();

    await queueReview777();
    let migrateError: unknown = null;
    try {
      await migrateScopeArtifacts(
        {
          scopeKey: ALICE_TOKEN,
          queue: await loadOfflineQueueItems(),
          drafts: [],
          adeDrafts: [],
          tagCache: {
            tags: "invalid" as unknown as readonly { tag: string; count: number }[],
            fetchedAt: 1,
          },
          counts: {
            pending: 1,
            retryWait: 0,
            deadLetter: 0,
            evicted: 0,
            drafts: 0,
            tagCache: 1,
            total: 2,
          },
        },
        rotatedScope,
      );
    } catch (err) {
      migrateError = err;
    }
    expect(migrateError).toBeInstanceOf(Error);
    expect((migrateError as Error).message).toMatch(/invalid workspace tag cache/i);
    expect((await loadOfflineQueueItems())[0]?.targetScope).toBe(oldScope);

    // 6. loadCachedWorkspaceTags fails closed when activeScope === null.
    webExt.local.store[CLIPPER_TAG_CACHE_KEY] = {
      tags: [{ tag: "orphan", count: 1 }],
      fetchedAt: Date.now(),
    };
    await applyClipperConnectionChange({ serverUrl: "", token: "", disposition: "discard" });
    expect(await loadCachedWorkspaceTags()).toBeNull();
  });

  test("Item #16: verified same principal/workspace with write access recovers and re-stamps", async () => {
    const oldScope = await archiveAliceWork();
    const activeScope = computeClipperConnectionScopeKey(SERVER_A, ALICE_ROTATED_TOKEN);

    const recovered = await recoverClipperQuarantineSlot(oldScope);
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) throw new Error("expected recovery");
    expect(recovered.restored).toEqual({ queue: 1, drafts: 1 });
    expect(recovered.slots).toEqual([]);
    expect(recovered.maxSlots).toBe(MAX_QUARANTINE_SLOTS);

    const items = await loadOfflineQueueItems();
    expect(items.map((item) => item.label)).toEqual([REVIEW_777]);
    expect(items[0]!.targetScope).toBe(activeScope);
    expect((await loadPopupDraft(SAMPLE_ARTICLE.url))?.title).toBe(REVIEW_777);
    expect((await loadQuarantineRegistry()).slots[oldScope]).toBeUndefined();
  });

  test("Item #16: a different principal cannot recover and leaves all artifacts untouched", async () => {
    const oldScope = await archiveAliceWork();
    await switchTo(BOB_TOKEN);

    const refused = await recoverClipperQuarantineSlot(oldScope);
    expect(refused.ok).toBe(false);
    if (refused.ok) throw new Error("recovery must be refused");
    expect(refused.reason).toBe("principal-mismatch");

    const registry = await loadQuarantineRegistry();
    expect(registry.slots[oldScope]?.queue.map((item) => item.label)).toEqual([REVIEW_777]);
    expect((await loadQuarantineRegistry()).slots[oldScope]?.drafts).toHaveLength(1);
    expect(await loadOfflineQueueItems()).toEqual([]);
    expect((await loadClipperSettings()).token).toBe(BOB_TOKEN);
  });

  test("Item #16: a different workspace cannot recover", async () => {
    const oldScope = await archiveAliceWork();
    await switchTo(ALICE_OTHER_WORKSPACE_TOKEN);

    const refused = await recoverClipperQuarantineSlot(oldScope);
    expect(refused.ok).toBe(false);
    if (refused.ok) throw new Error("recovery must be refused");
    expect(refused.reason).toBe("workspace-mismatch");
    expect(
      (await loadQuarantineRegistry()).slots[oldScope]?.queue.map((item) => item.label),
    ).toEqual([REVIEW_777]);
    expect(await loadOfflineQueueItems()).toEqual([]);
  });

  test("Item #16: same userId and workspaceId on a different server cannot recover", async () => {
    const oldScope = await archiveAliceWork();
    const changed = await applyClipperConnectionChange({
      serverUrl: SERVER_B,
      token: ALICE_ROTATED_TOKEN,
      disposition: "archive",
    });
    expect(changed.ok).toBe(true);

    const refused = await recoverClipperQuarantineSlot(oldScope);
    expect(refused.ok).toBe(false);
    if (refused.ok) throw new Error("recovery must be refused");
    expect(refused.reason).toBe("workspace-mismatch");
    expect(
      (await loadQuarantineRegistry()).slots[oldScope]?.queue.map((item) => item.label),
    ).toEqual([REVIEW_777]);
    expect(await loadOfflineQueueItems()).toEqual([]);
  });

  test("Item #16: a read-only active token cannot recover", async () => {
    const oldScope = await archiveAliceWork();
    await switchTo(ALICE_READ_ONLY_TOKEN);

    const refused = await recoverClipperQuarantineSlot(oldScope);
    expect(refused.ok).toBe(false);
    if (refused.ok) throw new Error("recovery must be refused");
    expect(refused.reason).toBe("read-only");
    expect(
      (await loadQuarantineRegistry()).slots[oldScope]?.queue.map((item) => item.label),
    ).toEqual([REVIEW_777]);
  });

  test("Item #16: offline whoami cannot recover and leaves the slot sealed", async () => {
    const oldScope = await archiveAliceWork();
    await switchTo(ALICE_ROTATED_TOKEN);
    globalThis.fetch = (() => Promise.reject(new TypeError("Failed to fetch"))) as unknown as typeof fetch;

    const refused = await recoverClipperQuarantineSlot(oldScope);
    expect(refused.ok).toBe(false);
    if (refused.ok) throw new Error("recovery must be refused");
    expect(refused.reason).toBe("active-identity-unverified");
    expect(
      (await loadQuarantineRegistry()).slots[oldScope]?.queue.map((item) => item.label),
    ).toEqual([REVIEW_777]);
    expect(await loadOfflineQueueItems()).toEqual([]);
  });

  test("Item #16: a slot without a verified owner identity fails closed", async () => {
    const unknownScope = computeClipperConnectionScopeKey(SERVER_A, "ink_never_verified_token");
    await mergeQuarantineSlot({
      scopeKey: unknownScope,
      serverUrl: SERVER_A,
      archivedAt: "2026-01-01T00:00:00.000Z",
      reason: "connection-change",
      queue: [makeQueueItem("unowned")],
      drafts: [],
      adeDrafts: [],
      tagCache: null,
    });

    const listed = await listClipperQuarantineSlots();
    expect(listed.slots[0]).toMatchObject({
      scopeKey: unknownScope,
      hasVerifiedOwnerIdentity: false,
      ownerWorkspaceId: null,
    });

    const refused = await recoverClipperQuarantineSlot(unknownScope);
    expect(refused.ok).toBe(false);
    if (refused.ok) throw new Error("recovery must be refused");
    expect(refused.reason).toBe("slot-identity-unknown");
    expect(
      (await loadQuarantineRegistry()).slots[unknownScope]?.queue.map((item) => item.id),
    ).toEqual(["unowned"]);
  });

  test("Item #16: missing slots and unconfigured connections are refused", async () => {
    const missing = await recoverClipperQuarantineSlot("missing-scope");
    expect(missing.ok).toBe(false);
    if (missing.ok) throw new Error("recovery must be refused");
    expect(missing.reason).toBe("slot-not-found");

    const oldScope = await archiveAliceWork();
    const disconnected = await applyClipperConnectionChange({
      serverUrl: "",
      token: "",
      disposition: "archive",
    });
    expect(disconnected.ok).toBe(true);
    const refused = await recoverClipperQuarantineSlot(oldScope);
    expect(refused.ok).toBe(false);
    if (refused.ok) throw new Error("recovery must be refused");
    expect(refused.reason).toBe("not-configured");
  });

  test("Item #16: background quarantine routes are single-writer only", async () => {
    const oldScope = await archiveAliceWork();
    const send = async (message: unknown): Promise<Record<string, unknown>> => {
      const deferred = createDeferredResponse();
      expect(dispatchBackgroundMessage(message, {}, deferred.sendResponse)).toBe(true);
      return (await deferred.promise) as Record<string, unknown>;
    };

    const listed = await send({ type: CLIPPER_MESSAGES.quarantineList });
    expect(listed.ok).toBe(true);
    expect(listed.maxSlots).toBe(MAX_QUARANTINE_SLOTS);
    expect(listed.slots).toHaveLength(1);

    const exported = await send({
      type: CLIPPER_MESSAGES.quarantineExport,
      scopeKey: oldScope,
    });
    expect(exported.ok).toBe(true);
    expect((exported.backup as { readonly schema: string }).schema).toBe(
      "inkade.clipper.scope-backup.v1",
    );

    const deleted = await send({
      type: CLIPPER_MESSAGES.quarantineDelete,
      scopeKey: "missing-scope",
    });
    expect(deleted.ok).toBe(false);
    expect(deleted.reason).toBe("slot-not-found");

    const recovered = await send({
      type: CLIPPER_MESSAGES.quarantineRecover,
      scopeKey: oldScope,
    });
    expect(recovered.ok).toBe(true);
    expect(recovered.slots).toEqual([]);
    const snapshot = recovered.snapshot as { readonly items: readonly { readonly label: string }[] };
    expect(snapshot.items.map((item) => item.label)).toEqual([REVIEW_777]);
    expect(
      webExt.sentMessages.some(
        (msg) =>
          typeof msg === "object" &&
          msg !== null &&
          (msg as { readonly type?: string }).type === CLIPPER_MESSAGES.clipperStateChanged &&
          (msg as { readonly reason?: string }).reason === "quarantine-recovered",
      ),
    ).toBe(true);
  });
});
