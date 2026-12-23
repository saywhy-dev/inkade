import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  isPlainRecord,
  LOCAL_SYNC_STORAGE_VERSION,
} from "@inkade/core";
import { SharedFenceWriteBlockedError, StaleSessionGenerationError } from "@inkade/client-runtime/controllers";
import {
  createSdkSyncTransport,
  MemoryOutboxStore,
  MemoryReplicaStore,
  SyncEngine,
  type LeaderElector,
  type SyncSearchIndex,
} from "@inkade/sync-engine";
import {
  BrowserTabRpcClient,
  getNamespaceIdbVfsDbName,
  SyncNamespaceRegistry,
  type BroadcastChannelLike,
  type KeyValueStorageLike,
} from "@inkade/sync-engine/browser";
import { createTestInkadeClient } from "../test-utils/factories.ts";
import { installWebDomHarness, type WebDomHarness } from "../test-utils/dom-harness.ts";
import {
  getStoredBearerToken,
  resetInkadeClient,
  setStoredBearerToken,
  signOutSession,
  switchStoredBearerToken,
  TOKEN_STORAGE_KEY,
} from "./api.ts";
import { sessionConnectivityStore } from "./session-connectivity-store.ts";
import { createWebSyncRuntime } from "./sync-runtime.ts";
import { createRuntimePurgeHandle, HEALTHY_DEGRADED_STATE } from "./sync-runtime/runtime-methods.ts";
import { createWebTabRpcForwarder } from "./sync-runtime/tab-rpc.ts";
import {
  beginSessionExitGuard,
  authorizeSessionExitDiscard,
  performForcedSessionWipe,
  SessionExitBlockedError,
} from "./sync-runtime/session-exit-guard.ts";
import {
  GENERATION_FENCE_STORAGE_KEY,
  persistGenerationFenceStrict,
  readPersistedGenerationFenceSync,
  readWebOwnerIsolatedDrafts,
  resolveCurrentWebSessionIdentity,
  subscribeWebGenerationFence,
} from "./sync-runtime/web-session-fence.ts";
import {
  assertWebRuntimeWriteAllowed,
  completeWebVoluntaryExit,
  ensureWebSessionController,
  exportIsolatedPersonalDraftsZipForOwner,
  exportSupplementalEscapeDrafts,
  getActiveWebSyncRuntimeForNamespace,
  handleWebAuthLifecycleEvent,
  listIsolatedPersonalDraftsForOwner,
  purgeWebSessionsFenced,
  purgeWebSessionsForIdentitySwitch,
  reconcileWebPersistedFenceOnBoot,
  resetWebSessionLifecycleForTests,
  syncWebSessionIdentity,
  trackActiveWebSyncRuntime,
} from "./sync-runtime/web-session-lifecycle.ts";
import {
  invokeRegisteredWebSyncSessionPurge,
  registerWebSyncSessionPurger,
} from "./sync-session-purge.ts";
import { writeStoredNewDocDraft } from "../features/shell/new-doc-draft.ts";
import { enqueueOfflineCreateDocumentDraft } from "../features/shell/new-doc-offline-queue.ts";
import { writeStoredEmergencyArticleDraft } from "../features/shell/unload-draft-persistence.ts";

interface FakeIdbControl {
  readonly deletedDbs: string[];
  readonly restore: () => void;
}

function installFakeIndexedDb(options?: {
  readonly blockedDbNames?: readonly string[];
  readonly errorDbNames?: readonly string[];
}): FakeIdbControl {
  const prevDesc = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  const deletedDbs: string[] = [];
  const blocked = new Set(options?.blockedDbNames ?? []);
  const errored = new Set(options?.errorDbNames ?? []);

  const fakeIdb = {
    deleteDatabase(name: string) {
      const req: {
        onsuccess: ((ev: Event) => void) | null;
        onerror: ((ev: Event) => void) | null;
        onblocked: ((ev: Event) => void) | null;
        error: Error | null;
      } = {
        onsuccess: null,
        onerror: null,
        onblocked: null,
        error: null,
      };
      queueMicrotask(() => {
        if (blocked.has(name)) {
          req.error = new Error(`Blocked deleting ${name}`);
          req.onblocked?.(new Event("blocked"));
          return;
        }
        if (errored.has(name)) {
          req.error = new Error(`Failed deleting ${name}`);
          req.onerror?.(new Event("error"));
          return;
        }
        deletedDbs.push(name);
        req.onsuccess?.(new Event("success"));
      });
      return req;
    },
  };

  Reflect.set(globalThis, "indexedDB", fakeIdb);
  return {
    deletedDbs,
    restore: () => {
      if (prevDesc) Object.defineProperty(globalThis, "indexedDB", prevDesc);
      else Reflect.deleteProperty(globalThis, "indexedDB");
    },
  };
}

describe("Web V3.4a SessionLifecycleController fencing & cold-start boundaries", () => {
  let harness: WebDomHarness | null = null;
  let idbControl: FakeIdbControl | null = null;

  afterEach(() => {
    registerWebSyncSessionPurger(null);
    sessionConnectivityStore.resetForTests();
    resetWebSessionLifecycleForTests();
    idbControl?.restore();
    idbControl = null;
    harness?.cleanup();
    harness = null;
    resetInkadeClient();
  });

  it("cold-start confirmed revocation physically deletes local SQLite VFS/blob stores via SyncNamespaceRegistry even before WebSyncProvider mounts", async () => {
    harness = installWebDomHarness({ url: "http://localhost:3456/", locale: "en-US" });
    idbControl = installFakeIndexedDb();
    registerWebSyncSessionPurger(null);
    setStoredBearerToken("ink_alice_cold_revoked");

    const ns = "ns_cold_revoked_01";
    const registry = new SyncNamespaceRegistry({ storage: harness.window.localStorage });
    registry.setActiveNamespace({
      namespace: ns,
      serverInstanceId: "srv_1",
      serverOrigin: "http://localhost:3456",
      workspaceId: asWorkspaceId("ws_default"),
      principalId: "tok:alice",
      updatedAt: "2026-12-10T00:00:00.000Z",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    });

    const scope = "http://localhost:3456";
    // Seed strictly local personal draft + server-derived edit draft + other user's queued draft
    writeStoredNewDocDraft(scope, {
      draftKey: "personal_cold_1",
      kind: "article",
      spaceId: asSpaceId("spc_inbox"),
      title: "Alice Private Thought",
      contentMarkdown: "Unsent local personal note",
      tags: [],
      properties: null,
      updatedAt: "2026-12-10T00:01:00.000Z",
    });
    harness.window.localStorage.setItem(
      `inkade:doc-emergency-draft:v1:${scope}:doc_server_secret`,
      JSON.stringify({
        documentId: "doc_server_secret",
        baseVersion: 3,
        cleanMarkdown: "server clean",
        contentMarkdown: "restricted server doc edit",
        updatedAt: "2026-12-10T00:01:00.000Z",
      }),
    );

    const aliceIdentity = resolveCurrentWebSessionIdentity({ baseUrl: scope });
    expect(idbControl.deletedDbs).toEqual([]);

    await invokeRegisteredWebSyncSessionPurge();

    expect(idbControl.deletedDbs).toContain(getNamespaceIdbVfsDbName(ns));
    expect(idbControl.deletedDbs).toContain(`inkade-blobs-${ns}`);
    expect(registry.listKnownNamespaces()).toEqual([]);
    expect(registry.getLastActiveNamespace()).toBeNull();
    expect(harness.window.localStorage.getItem(`inkade:doc-emergency-draft:v1:${scope}:doc_server_secret`)).toBeNull();
    expect(getStoredBearerToken()).toBeUndefined();

    // Only Alice's strictly local standalone personal draft is isolated for recovery (never restricted server doc edits)
    const isolated = await listIsolatedPersonalDraftsForOwner(aliceIdentity.ownerKey);
    expect(isolated).toHaveLength(1);
    expect(isolated[0]?.title).toBe("Alice Private Thought");
    const zipReceipt = await exportIsolatedPersonalDraftsZipForOwner(aliceIdentity.ownerKey, {
      deliver: false,
    });
    expect(zipReceipt.draftCount).toBe(1);
  });

  it("refuses shared writes when shared storage/coordination is unavailable while allowing ephemeral isolated embed mode, and blocks stale-generation late writes from sleeping tabs", async () => {
    harness = installWebDomHarness({ url: "https://sync-fence.test/", locale: "en-US" });
    const client = createTestInkadeClient();

    const brokenStorage: KeyValueStorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new DOMException("Storage disabled", "SecurityError");
      },
      removeItem: () => undefined,
    };

    const uncoordinatedRuntime = createWebSyncRuntime({
      client,
      embed: false,
      workspaceId: asWorkspaceId("ws_fence"),
      principalId: "usr_alice",
      serverInstanceId: "srv_fence",
      serverOrigin: "https://sync-fence.test",
      webLocks: null,
      storage: brokenStorage,
      storeFactory: (ns) => ({
        replicaStore: new MemoryReplicaStore(ns),
        outboxStore: new MemoryOutboxStore(ns),
      }),
    });

    let uncoordError: unknown = null;
    try {
      await uncoordinatedRuntime.replicaStore.applyEntriesMonotonic([
        {
          key: "document:doc_1",
          entityType: "document",
          entityId: asDocumentId("doc_1"),
          spaceId: asSpaceId("spc_1"),
          scopeRootType: "document",
          scopeRootId: asDocumentId("doc_1"),
          syncSeq: 1,
          version: 1,
          updatedAt: "2026-12-10T00:00:00.000Z",
          data: { id: "doc_1", title: "Blocked write" },
        },
      ]);
    } catch (error) {
      uncoordError = error;
    }
    expect(uncoordError).toBeInstanceOf(SharedFenceWriteBlockedError);

    // Ephemeral isolated mode (embed: true) allows isolated in-memory writes despite broken shared storage
    const embedRuntime = createWebSyncRuntime({
      client,
      embed: true,
      workspaceId: asWorkspaceId("ws_fence"),
      principalId: "embed_guest",
    });
    await embedRuntime.replicaStore.applyEntriesMonotonic([
      {
        key: "document:doc_embed_1",
        entityType: "document",
        entityId: asDocumentId("doc_embed_1"),
        spaceId: asSpaceId("spc_1"),
        scopeRootType: "document",
        scopeRootId: asDocumentId("doc_embed_1"),
        syncSeq: 1,
        version: 1,
        updatedAt: "2026-12-10T00:00:00.000Z",
        data: { id: "doc_embed_1", title: "Allowed embed write" },
      },
    ]);
    expect(await embedRuntime.replicaStore.getEntity("document", asDocumentId("doc_embed_1"))).not.toBeNull();
    await embedRuntime.dispose();
    await uncoordinatedRuntime.dispose();

    // Sleeping tab wakes up after another tab bumped sessionGeneration in persisted fence
    const sleepingTab = createWebSyncRuntime({
      client,
      embed: false,
      workspaceId: asWorkspaceId("ws_fence"),
      principalId: "usr_alice",
      serverInstanceId: "srv_fence",
      serverOrigin: "https://sync-fence.test",
      webLocks: null,
      storeFactory: (ns) => ({
        replicaStore: new MemoryReplicaStore(ns),
        outboxStore: new MemoryOutboxStore(ns),
      }),
    });
    const staleGen = sleepingTab.writerGeneration;
    persistGenerationFenceStrict({
      generation: staleGen + 1,
      endpoint: "https://sync-fence.test",
      accountId: "usr_alice",
      sessionId: "tok:alice",
      ownerKey: "tok:alice",
      reason: "token_revoked",
      retryPending: false,
      quarantinedNamespaces: [],
      fencedAt: "2026-12-10T00:05:00.000Z",
    });
    // Also notify storage event like peer tab update
    harness.window.dispatchEvent(
      new harness.window.StorageEvent("storage", {
        key: GENERATION_FENCE_STORAGE_KEY,
        newValue: harness.window.localStorage.getItem(GENERATION_FENCE_STORAGE_KEY),
      }),
    );

    let staleError: unknown = null;
    try {
      await sleepingTab.outboxStore.nextClientSeq();
    } catch (error) {
      staleError = error;
    }
    expect(staleError).toBeInstanceOf(StaleSessionGenerationError);
    await sleepingTab.dispose();
  });

  it("never triggers physical deletion on plain 401 or single-resource 403 and preserves local queues & drafts", async () => {
    harness = installWebDomHarness({ url: "http://localhost:3456/", locale: "en-US" });
    idbControl = installFakeIndexedDb();
    setStoredBearerToken("ink_alice_keep_work");

    const ns = "ns_keep_local_01";
    const registry = new SyncNamespaceRegistry({ storage: harness.window.localStorage });
    registry.setActiveNamespace({
      namespace: ns,
      serverInstanceId: "srv_keep",
      serverOrigin: "http://localhost:3456",
      workspaceId: asWorkspaceId("ws_default"),
      principalId: "usr_alice",
      updatedAt: "2026-12-10T00:00:00.000Z",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    });
    const scope = "http://localhost:3456";
    writeStoredNewDocDraft(scope, {
      draftKey: "keep_draft_1",
      kind: "article",
      spaceId: asSpaceId("spc_research"),
      title: "Preserved on 401/403",
      contentMarkdown: "Important unsent notes",
      tags: [],
      properties: null,
      updatedAt: "2026-12-10T00:00:00.000Z",
    });
    await enqueueOfflineCreateDocumentDraft(scope, "keep_draft_1", {
      spaceId: asSpaceId("spc_research"),
      kind: "article",
      title: "Preserved on 401/403",
      contentMarkdown: "Important unsent notes",
      tags: [],
    });

    const identity = resolveCurrentWebSessionIdentity({ baseUrl: scope });

    const expiredOutcome = await handleWebAuthLifecycleEvent({
      kind: "session_expired",
      status: 401,
      code: "SESSION_EXPIRED",
      identity,
    });
    expect(expiredOutcome.action).toBe("paused_session_expired");
    expect(expiredOutcome.localCleared).toBe(false);
    expect(expiredOutcome.preservedLocalWork).toBe(true);

    const forbiddenOutcome = await handleWebAuthLifecycleEvent({
      kind: "resource_forbidden",
      status: 403,
      code: "FORBIDDEN",
      resourceType: "document",
      resourceId: "doc_restricted",
      spaceId: "spc_restricted",
      identity,
    });
    expect(forbiddenOutcome.action).toBe("resource_denied");
    expect(forbiddenOutcome.localCleared).toBe(false);
    expect(forbiddenOutcome.preservedLocalWork).toBe(true);

    expect(idbControl.deletedDbs).toEqual([]);
    expect(registry.listKnownNamespaces()).toHaveLength(1);
    expect(harness.window.localStorage.getItem(`inkade:new-doc-draft:v1:${scope}:keep_draft_1`)).not.toBeNull();
    expect(harness.window.localStorage.getItem(`inkade:offline-create-queue:v1:${scope}`)).not.toBeNull();
  });

  it("reports setSyncPurgeError, preserves retryPending quarantine, protects replacement credentials, and clears after retry", async () => {
    harness = installWebDomHarness({ url: "http://localhost:3456/", locale: "en-US" });
    const ns = "ns_blocked_db_01";
    const blockedOutboxDb = `inkade-blobs-${ns}`;
    idbControl = installFakeIndexedDb({ blockedDbNames: [blockedOutboxDb] });

    const registry = new SyncNamespaceRegistry({ storage: harness.window.localStorage });
    registry.setActiveNamespace({
      namespace: ns,
      serverInstanceId: "srv_blocked",
      serverOrigin: "http://localhost:3456",
      workspaceId: asWorkspaceId("ws_default"),
      principalId: "tok:alice",
      updatedAt: "2026-12-10T00:00:00.000Z",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    });

    setStoredBearerToken("ink_alice_revoked_token");
    const aliceIdentity = resolveCurrentWebSessionIdentity({ baseUrl: "http://localhost:3456" });

    // Concurrently write Bob's replacement credential before cleanup finishes its credential pass
    setStoredBearerToken("ink_bob_replacement_token");

    const outcome = await performForcedSessionWipe("token_revoked", {
      identity: aliceIdentity,
    });
    expect(outcome.localCleared).toBe(false);
    expect(outcome.retryRequired).toBe(true);
    expect(outcome.failedNamespaces).toContain(ns);

    const purgeErr = sessionConnectivityStore.getState().syncPurgeError;
    expect(purgeErr).not.toBeNull();
    expect(purgeErr).toContain(ns);

    const persistedFence = readPersistedGenerationFenceSync();
    expect(persistedFence?.retryPending).toBe(true);
    expect(persistedFence?.quarantinedNamespaces).toContain(ns);

    // Registry entry MUST stay intact while deletion is incomplete, and Bob's token is untouched
    expect(registry.listKnownNamespaces().map((item) => item.namespace)).toContain(ns);
    expect(harness.window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBe("ink_bob_replacement_token");

    // Once the DB lock clears and retry runs, quarantine and syncPurgeError resolve cleanly
    idbControl.restore();
    idbControl = installFakeIndexedDb();
    await reconcileWebPersistedFenceOnBoot();

    expect(sessionConnectivityStore.getState().syncPurgeError).toBeNull();
    expect(readPersistedGenerationFenceSync()?.retryPending).toBe(false);
    expect(readPersistedGenerationFenceSync()?.quarantinedNamespaces).toEqual([]);
    expect(registry.listKnownNamespaces()).toEqual([]);

    // Also verify signOutSession protects concurrently written replacement tokens in finally
    setStoredBearerToken("ink_charlie_token");
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        () => {
          // Simulate concurrent token replacement while sign-out HTTP call is in-flight
          harness?.window.localStorage.setItem(TOKEN_STORAGE_KEY, "ink_dave_concurrent");
          return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
        },
        { preconnect: () => undefined },
      ),
    );
    try {
      await signOutSession(undefined, { kind: "forced_revocation", reason: "token_revoked" });
      expect(harness.window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBe("ink_dave_concurrent");
    } finally {
      fetchSpy.mockRestore();
    }

    // And awaited switchStoredBearerToken persists replacement only after cleanup awaits cleanly
    await switchStoredBearerToken("ink_eve_token");
    expect(harness.window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBe("ink_eve_token");
  });

  it("propagates generation fences over dual real BroadcastChannel + shared localStorage and rejects stale peer writes", async () => {
    harness = installWebDomHarness({ url: "http://localhost:3456/", locale: "en-US" });
    idbControl = installFakeIndexedDb();
    setStoredBearerToken("ink_alice_multitab");

    const ns = "ns_multitab_channel_01";
    const registry = new SyncNamespaceRegistry({ storage: harness.window.localStorage });
    registry.setActiveNamespace({
      namespace: ns,
      serverInstanceId: "srv_tab",
      serverOrigin: "http://localhost:3456",
      workspaceId: asWorkspaceId("ws_default"),
      principalId: "tok:alice",
      updatedAt: "2026-12-10T00:00:00.000Z",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    });

    const receivedBroadcasts: Array<{ type?: string; generation?: number }> = [];
    const peerChannel = new globalThis.BroadcastChannel(GENERATION_FENCE_STORAGE_KEY);
    peerChannel.onmessage = (event: MessageEvent<unknown>) => {
      if (!isPlainRecord(event.data)) return;
      const msgType = typeof event.data.type === "string" ? event.data.type : undefined;
      const msgGen = typeof event.data.generation === "number" ? event.data.generation : undefined;
      if (msgType === "fence_advance" && msgGen !== undefined) {
        receivedBroadcasts.push({ type: msgType, generation: msgGen });
        peerChannel.postMessage({ type: "fence_ack", generation: msgGen });
      }
    };

    const storageObservedGenerations: number[] = [];
    const unsubscribeStorageFence = subscribeWebGenerationFence((gen) => {
      storageObservedGenerations.push(gen);
    });

    try {
      const identity = resolveCurrentWebSessionIdentity({ baseUrl: "http://localhost:3456" });
      syncWebSessionIdentity(identity);
      const outcome = await performForcedSessionWipe("token_revoked", { identity });
      expect(outcome.localCleared).toBe(true);
      expect(receivedBroadcasts.some((msg) => msg.type === "fence_advance" && (msg.generation ?? 0) >= 2)).toBe(true);

      const persisted = readPersistedGenerationFenceSync();
      expect((persisted?.generation ?? 0) >= 2).toBe(true);

      // Verify shared localStorage StorageEvent delivery also notifies subscribers
      const bumpedFenceJson = JSON.stringify({
        generation: (persisted?.generation ?? 2) + 1,
        revoked: true,
        retryPending: false,
        quarantinedNamespaces: [],
        updatedAt: new Date().toISOString(),
      });
      harness.window.dispatchEvent(
        new harness.window.StorageEvent("storage", {
          key: GENERATION_FENCE_STORAGE_KEY,
          newValue: bumpedFenceJson,
        }),
      );
      expect(storageObservedGenerations.length).toBeGreaterThanOrEqual(1);

      expect(() =>
        assertWebRuntimeWriteAllowed({
          writerGeneration: 1,
          namespace: ns,
          embed: false,
        }),
      ).toThrow(StaleSessionGenerationError);
    } finally {
      unsubscribeStorageFence();
      peerChannel.close();
    }
  });

  it("completes cold-start blocked-DB retry via reconcileWebPersistedFenceOnBoot after full lifecycle reset before WebSyncProvider mounts", async () => {
    harness = installWebDomHarness({ url: "http://localhost:3456/", locale: "en-US" });
    const ns = "ns_cold_retry_reboot_01";
    const blockedOutbox = `inkade-blobs-${ns}`;
    idbControl = installFakeIndexedDb({ blockedDbNames: [blockedOutbox] });
    setStoredBearerToken("ink_alice_cold_retry");

    const registry = new SyncNamespaceRegistry({ storage: harness.window.localStorage });
    registry.setActiveNamespace({
      namespace: ns,
      serverInstanceId: "srv_cold_retry",
      serverOrigin: "http://localhost:3456",
      workspaceId: asWorkspaceId("ws_default"),
      principalId: "tok:alice",
      updatedAt: "2026-12-10T00:00:00.000Z",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    });

    const aliceIdentity = resolveCurrentWebSessionIdentity({ baseUrl: "http://localhost:3456" });
    const firstWipe = await performForcedSessionWipe("token_revoked", { identity: aliceIdentity });
    expect(firstWipe.localCleared).toBe(false);
    expect(firstWipe.retryRequired).toBe(true);

    // Simulate closing tab / cold reboot with zero in-memory controller state and no WebSyncProvider mounted
    resetWebSessionLifecycleForTests();
    sessionConnectivityStore.resetForTests();
    idbControl.restore();
    idbControl = installFakeIndexedDb();

    // Before cold-boot reconciliation completes, stale/quarantined writes remain blocked
    expect(() =>
      assertWebRuntimeWriteAllowed({
        writerGeneration: 1,
        namespace: ns,
        embed: false,
      }),
    ).toThrow(StaleSessionGenerationError);

    // Cold boot executes reconcileWebPersistedFenceOnBoot() standalone before WebSyncProvider mounts
    await reconcileWebPersistedFenceOnBoot();

    expect(idbControl.deletedDbs).toContain(getNamespaceIdbVfsDbName(ns));
    expect(idbControl.deletedDbs).toContain(blockedOutbox);
    expect(registry.listKnownNamespaces()).toEqual([]);
    expect(readPersistedGenerationFenceSync()?.retryPending).toBe(false);
    expect(readPersistedGenerationFenceSync()?.quarantinedNamespaces).toEqual([]);
    expect(sessionConnectivityStore.getState().syncPurgeError).toBeNull();
  });

  it("ignores stale-generation callbacks and concurrent switch races without corrupting replacement account credentials or storage", async () => {
    harness = installWebDomHarness({ url: "http://localhost:3456/", locale: "en-US" });
    idbControl = installFakeIndexedDb();

    setStoredBearerToken("ink_alice_race");
    const aliceIdentity = resolveCurrentWebSessionIdentity({ baseUrl: "http://localhost:3456" });
    syncWebSessionIdentity(aliceIdentity);
    const staleGenAlice = readPersistedGenerationFenceSync()?.generation ?? 1;

    // Concurrent identity switches where an older switch resolves after a newer switch has already taken precedence
    let releaseSlowSwitch!: () => void;
    const slowGate = new Promise<void>((resolve) => {
      releaseSlowSwitch = resolve;
    });
    registerWebSyncSessionPurger(async () => {
      await slowGate;
    });

    const olderSwitchPromise = switchStoredBearerToken("ink_intermediate_stale");
    const newerSwitchPromise = switchStoredBearerToken("ink_bob_winner");
    releaseSlowSwitch();
    await Promise.all([olderSwitchPromise, newerSwitchPromise]);

    expect(harness.window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBe("ink_bob_winner");

    // Bind Bob's active namespace & identity on the new session
    const bobNs = "ns_bob_active_winner";
    const registry = new SyncNamespaceRegistry({ storage: harness.window.localStorage });
    registry.setActiveNamespace({
      namespace: bobNs,
      serverInstanceId: "srv_bob",
      serverOrigin: "http://localhost:3456",
      workspaceId: asWorkspaceId("ws_bob"),
      principalId: "tok:bob",
      updatedAt: "2026-12-10T00:00:00.000Z",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    });
    const bobIdentity = {
      ...resolveCurrentWebSessionIdentity({ baseUrl: "http://localhost:3456" }),
      workspaceId: asWorkspaceId("ws_bob"),
    };
    const bobController = syncWebSessionIdentity(bobIdentity);
    const currentGenBob = bobController.getGeneration();

    // Delayed token_revoked callback belonging to Alice arrives after Bob is already active
    const staleOutcome = await handleWebAuthLifecycleEvent({
      kind: "token_revoked",
      status: 401,
      code: "TOKEN_REVOKED",
      reason: "token_revoked",
      message: "delayed_alice_callback",
      generation: staleGenAlice - 1,
      identity: aliceIdentity,
    });
    expect(staleOutcome.action).toBe("ignored");
    expect(staleOutcome.ignoredReason).toBeDefined();

    // Even a callback bearing current generation number for Alice's old identity is ignored via identity_mismatch
    const mismatchedOutcome = await handleWebAuthLifecycleEvent({
      kind: "token_revoked",
      status: 401,
      code: "TOKEN_REVOKED",
      reason: "token_revoked",
      message: "late_alice_identity_callback",
      generation: currentGenBob,
      identity: aliceIdentity,
    });
    expect(mismatchedOutcome.action).toBe("ignored");
    expect(mismatchedOutcome.ignoredReason).toBe("identity_mismatch");

    // Bob's token, namespace, purge-error state, and write ability remain completely clean
    expect(harness.window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBe("ink_bob_winner");
    expect(registry.listKnownNamespaces().map((item) => item.namespace)).toEqual([bobNs]);
    expect(sessionConnectivityStore.getState().syncPurgeError).toBeNull();
      expect(() =>
        assertWebRuntimeWriteAllowed({
          writerGeneration: currentGenBob,
          namespace: bobNs,
          embed: false,
        }),
      ).not.toThrow();
    });

    it("collects DraftSafetyController emergency localStorage drafts in web supplemental escape drafts", () => {
      harness = installWebDomHarness({ url: "http://localhost:3456/", locale: "en-US" });
      const scope = "http://localhost:3456";
      const docId = asDocumentId("doc_emergency_supplemental");
      setStoredBearerToken("ink_emergency_supplemental_token");
      writeStoredEmergencyArticleDraft(scope, {
        documentId: docId,
        baseVersion: 3,
        cleanMarkdown: "clean server body",
        contentMarkdown: "unsaved local emergency prose",
        updatedAt: "2026-12-10T00:02:00.000Z",
      });

      const drafts = exportSupplementalEscapeDrafts();
      expect(
        drafts.some(
          (draft) =>
            draft.contentMarkdown === "unsaved local emergency prose" &&
            draft.updatedAt === "2026-12-10T00:02:00.000Z",
        ),
      ).toBe(true);
      expect(harness.window.localStorage.getItem(`inkade:doc-emergency-draft:v1:${scope}:${docId}`)).not.toBeNull();
    });

    it("[P0-1] preserves localStorage drafts, offline create queues, and bearer token when signOutSession blocks on fingerprint drift or inspection errors", async () => {
      harness = installWebDomHarness({ url: "http://localhost:3456/", locale: "en-US" });
      idbControl = installFakeIndexedDb();
      const scope = "http://localhost:3456";
      const docId = asDocumentId("doc_keep_p01");
      setStoredBearerToken("ink_p01_keep_token");
      writeStoredEmergencyArticleDraft(scope, {
        documentId: docId,
        baseVersion: 1,
        cleanMarkdown: "clean",
        contentMarkdown: "initial local edit",
        updatedAt: "2026-12-10T00:00:00.000Z",
      });
      await enqueueOfflineCreateDocumentDraft(scope, "p01_create_1", {
        spaceId: asSpaceId("spc_1"),
        kind: "article",
        title: "Keep Me Queued",
        contentMarkdown: "must survive",
        tags: [],
      });

      // Part A: fingerprint / count drifts during user_confirmed_discard confirmation window
      const initialReport = await beginSessionExitGuard();
      expect(initialReport.blocked).toBe(true);

      writeStoredNewDocDraft(scope, {
        draftKey: "p01_new_during_confirm",
        kind: "article",
        spaceId: asSpaceId("spc_1"),
        title: "Added During Confirm",
        contentMarkdown: "blocks exit",
        tags: [],
        properties: null,
        updatedAt: "2026-12-10T00:01:00.000Z",
      });

      const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
        Object.assign(
          () => Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 })),
          { preconnect: () => undefined },
        ),
      );
      try {
        let caughtFingerprintErr: unknown = null;
        try {
          await signOutSession(undefined, authorizeSessionExitDiscard(initialReport));
        } catch (err) {
          caughtFingerprintErr = err;
        }
        expect(caughtFingerprintErr).toBeInstanceOf(SessionExitBlockedError);
        expect(getStoredBearerToken()).toBe("ink_p01_keep_token");
        expect(harness.window.localStorage.getItem(`inkade:doc-emergency-draft:v1:${scope}:${docId}`)).not.toBeNull();
        expect(harness.window.localStorage.getItem(`inkade:offline-create-queue:v1:${scope}`)).not.toBeNull();

        // Part B: inspection error during confirmation window also aborts without touching storage
        const inspectErrRuntime = createWebSyncRuntime({
          client: createTestInkadeClient(),
          embed: false,
          workspaceId: asWorkspaceId("ws_default"),
          principalId: "tok:p01",
          serverInstanceId: "srv_p01",
          initialOnline: false,
          webLocks: null,
          storeFactory: (ns) => ({
            replicaStore: new MemoryReplicaStore(ns),
            outboxStore: new MemoryOutboxStore(ns),
          }),
        });
        const reportAfterNewDraft = await beginSessionExitGuard();
        const drainSpy = spyOn(inspectErrRuntime.engine, "flushLocalDraftsNow").mockImplementation(() =>
          Promise.reject(new Error("Simulated inspection failure")),
        );
        let caughtInspectErr: unknown = null;
        try {
          await signOutSession(undefined, authorizeSessionExitDiscard(reportAfterNewDraft));
        } catch (err) {
          caughtInspectErr = err;
        } finally {
          drainSpy.mockRestore();
          await inspectErrRuntime.dispose().catch(() => undefined);
        }
        expect(caughtInspectErr).toBeInstanceOf(SessionExitBlockedError);
        expect(getStoredBearerToken()).toBe("ink_p01_keep_token");
        expect(harness.window.localStorage.getItem(`inkade:doc-emergency-draft:v1:${scope}:${docId}`)).not.toBeNull();
        expect(harness.window.localStorage.getItem(`inkade:offline-create-queue:v1:${scope}`)).not.toBeNull();
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it("[P1-1] isolates Account B localStorage drafts, offline create queues, bearer token, and SQLite namespaces against delayed Account A wipes", async () => {
      harness = installWebDomHarness({ url: "http://localhost:3456/", locale: "en-US" });
      idbControl = installFakeIndexedDb();
      const scope = "http://localhost:3456";
      const registry = new SyncNamespaceRegistry({ storage: harness.window.localStorage });

      // Start on Account A (mounted memory-backed runtime so voluntary switch inspection runs without IDB.open)
      setStoredBearerToken("ink_account_a_secret");
      const aliceRuntime = createWebSyncRuntime({
        client: createTestInkadeClient(),
        embed: false,
        workspaceId: asWorkspaceId("ws_alpha"),
        principalId: "tok:alice",
        serverInstanceId: "srv_p11",
        initialOnline: false,
        webLocks: null,
        storeFactory: (ns) => ({
          replicaStore: new MemoryReplicaStore(ns),
          outboxStore: new MemoryOutboxStore(ns),
        }),
      });
      const aliceIdentity = {
        ...resolveCurrentWebSessionIdentity({ baseUrl: scope }),
        workspaceId: asWorkspaceId("ws_alpha"),
      };
      syncWebSessionIdentity(aliceIdentity);

      // Switch to Account B and populate B's token, drafts, offline create queue, and IDB namespace
      await switchStoredBearerToken("ink_account_b_winner");
      await aliceRuntime.dispose().catch(() => undefined);
      const bobNs = "ns_bob_p11";
      registry.setActiveNamespace({
        namespace: bobNs,
        serverInstanceId: "srv_p11",
        serverOrigin: scope,
        workspaceId: asWorkspaceId("ws_beta"),
        principalId: "user:usr_bob_p11",
        updatedAt: "2026-12-10T00:02:00.000Z",
        protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      });
      const bobIdentity = {
        endpoint: scope,
        accountId: "usr_bob_p11",
        sessionId: "user:usr_bob_p11",
        workspaceId: asWorkspaceId("ws_beta"),
        ownerKey: "user:usr_bob_p11",
      };
      syncWebSessionIdentity(bobIdentity);

      const bobEmergencyKey = `inkade:doc-emergency-draft:v1:${scope}:doc_bob_safe`;
      harness.window.localStorage.setItem(bobEmergencyKey, JSON.stringify({ contentMarkdown: "Bob local edit" }));
      await enqueueOfflineCreateDocumentDraft(scope, "bob_queue_item", {
        spaceId: asSpaceId("spc_1"),
        kind: "article",
        title: "Bob Create Queue",
        contentMarkdown: "must stay",
        tags: [],
      });

      // Delayed TOKEN_REVOKED wipe arrives carrying Account A's identity (even without explicit generation)
      const outcome = await performForcedSessionWipe("token_revoked", { identity: aliceIdentity });
      expect(outcome.action).toBe("ignored");
      expect(outcome.ignoredReason).toBe("identity_mismatch");

      expect(getStoredBearerToken()).toBe("ink_account_b_winner");
      expect(harness.window.localStorage.getItem(bobEmergencyKey)).not.toBeNull();
      expect(harness.window.localStorage.getItem(`inkade:offline-create-queue:v1:${scope}`)).not.toBeNull();
      expect(registry.listKnownNamespaces().map((m) => m.namespace)).toEqual([bobNs]);
      expect(idbControl.deletedDbs).not.toContain(getNamespaceIdbVfsDbName(bobNs));
      expect(sessionConnectivityStore.getState().syncPurgeError).toBeNull();
    });

    it("[V3.4a-W4B] voluntary sign-out and switchAccount persist generation fences, broadcast peer tabs, and recover cleanup_failed on boot", async () => {
      harness = installWebDomHarness({ url: "http://localhost:3456/", locale: "en-US" });
      const scope = "http://localhost:3456";
      const registry = new SyncNamespaceRegistry({ storage: harness.window.localStorage });
      setStoredBearerToken("ink_w4b_alice");
      const aliceIdentity = resolveCurrentWebSessionIdentity({ baseUrl: scope });
      const exitRuntime = createWebSyncRuntime({
        client: createTestInkadeClient(),
        embed: false,
        workspaceId: asWorkspaceId("ws_default"),
        principalId: aliceIdentity.accountId,
        serverInstanceId: "srv_w4b",
        serverOrigin: scope,
        initialOnline: false,
        webLocks: null,
        storeFactory: (ns) => ({
          replicaStore: new MemoryReplicaStore(ns),
          outboxStore: new MemoryOutboxStore(ns),
        }),
      });
      const nsFail = exitRuntime.namespace;
      idbControl = installFakeIndexedDb({ blockedDbNames: [`inkade-blobs-${nsFail}`] });

      const observedBroadcasts: number[] = [];
      const peerChannel = new globalThis.BroadcastChannel(GENERATION_FENCE_STORAGE_KEY);
      peerChannel.onmessage = (event: MessageEvent<unknown>) => {
        if (!isPlainRecord(event.data)) return;
        if (event.data.type === "fence_advance" && typeof event.data.generation === "number") {
          observedBroadcasts.push(event.data.generation);
          peerChannel.postMessage({ type: "fence_ack", generation: event.data.generation });
        }
      };

      try {
        syncWebSessionIdentity(aliceIdentity);

        // 1. Voluntary exit encountering blocked DB persists retryPending + quarantinedNamespaces + broadcasts
        const exitReport = await beginSessionExitGuard();
        const exitRes = await completeWebVoluntaryExit({ kind: "guard_cleared", report: exitReport });
        await exitRuntime.dispose().catch(() => undefined);
        expect(exitRes.localCleared).toBe(false);
        expect(exitRes.retryRequired).toBe(true);
        const exitFence = readPersistedGenerationFenceSync();
        expect(exitFence?.retryPending).toBe(true);
        expect(exitFence?.quarantinedNamespaces).toEqual([nsFail]);
        expect(observedBroadcasts.some((g) => g === exitFence?.generation)).toBe(true);

        // Cold boot recovery retries and clears the quarantined namespace
        resetWebSessionLifecycleForTests();
        sessionConnectivityStore.resetForTests();
        idbControl.restore();
        idbControl = installFakeIndexedDb();
        await reconcileWebPersistedFenceOnBoot();
        expect(readPersistedGenerationFenceSync()?.retryPending).toBe(false);
        expect(readPersistedGenerationFenceSync()?.quarantinedNamespaces).toEqual([]);
        expect(registry.listKnownNamespaces()).toEqual([]);

        // 2. purgeWebSessionsForIdentitySwitch routes through controller.switchAccount, persists fence, and keeps non-quarantined writes alive on purge_failed
        setStoredBearerToken("ink_w4b_switch_a");
        const switchIdentity = resolveCurrentWebSessionIdentity({ baseUrl: scope });
        const aliceSwitchRuntime = createWebSyncRuntime({
          client: createTestInkadeClient(),
          embed: false,
          workspaceId: asWorkspaceId("ws_default"),
          principalId: switchIdentity.accountId,
          serverInstanceId: "srv_w4b_sw",
          serverOrigin: scope,
          initialOnline: false,
          webLocks: null,
          storeFactory: (ns) => ({
            replicaStore: new MemoryReplicaStore(ns),
            outboxStore: new MemoryOutboxStore(ns),
          }),
        });
        const nsSwitchFail = aliceSwitchRuntime.namespace;
        syncWebSessionIdentity(switchIdentity);
        idbControl.restore();
        idbControl = installFakeIndexedDb({ blockedDbNames: [`inkade-blobs-${nsSwitchFail}`] });

        await purgeWebSessionsForIdentitySwitch();
        await aliceSwitchRuntime.dispose().catch(() => undefined);

        const swFence = readPersistedGenerationFenceSync();
        expect(swFence?.reason).toBe("identity_switch");
        expect(swFence?.retryPending).toBe(true);
        expect(swFence?.quarantinedNamespaces).toContain(nsSwitchFail);
        expect(observedBroadcasts.some((g) => g === swFence?.generation)).toBe(true);
        expect(sessionConnectivityStore.getState().syncPurgeError).toContain(nsSwitchFail);
        // Quarantined namespace stays blocked while new account's own namespace can still write at new generation
        expect(() =>
          assertWebRuntimeWriteAllowed({
            writerGeneration: swFence?.generation ?? 2,
            namespace: nsSwitchFail,
            embed: false,
          }),
        ).toThrow(SharedFenceWriteBlockedError);
        expect(() =>
          assertWebRuntimeWriteAllowed({
            writerGeneration: swFence?.generation ?? 2,
            namespace: "ns_w4b_bob_clean",
            embed: false,
          }),
        ).not.toThrow();

        // Reboot clears quarantined switch namespace
        idbControl.restore();
        idbControl = installFakeIndexedDb();
        await reconcileWebPersistedFenceOnBoot();
        expect(readPersistedGenerationFenceSync()?.retryPending).toBe(false);
        expect(readPersistedGenerationFenceSync()?.quarantinedNamespaces).toEqual([]);
      } finally {
        peerChannel.close();
      }
    });

    it("[P1-1] keeps Account B active across cold-boot retry failures and cross-tab BroadcastChannel identity_switch fences", async () => {
      harness = installWebDomHarness({ url: "http://localhost:3456/", locale: "en-US" });
      const scope = "http://localhost:3456";
      const registry = new SyncNamespaceRegistry({ storage: harness.window.localStorage });

      // Part A: Account A -> identity_switch fails deleting nsAliceFail; cold-boot retry ALSO fails while DB remains locked
      setStoredBearerToken("ink_p11_boot_alice");
      const aliceIdentity = resolveCurrentWebSessionIdentity({ baseUrl: scope });
      const aliceRuntime = createWebSyncRuntime({
        client: createTestInkadeClient(),
        embed: false,
        workspaceId: asWorkspaceId("ws_p11_alice"),
        principalId: aliceIdentity.accountId,
        serverInstanceId: "srv_p11_boot",
        serverOrigin: scope,
        initialOnline: false,
        webLocks: null,
        storeFactory: (ns) => ({
          replicaStore: new MemoryReplicaStore(ns),
          outboxStore: new MemoryOutboxStore(ns),
        }),
      });
      const nsAliceFail = aliceRuntime.namespace;
      syncWebSessionIdentity(aliceIdentity);
      idbControl = installFakeIndexedDb({ blockedDbNames: [`inkade-blobs-${nsAliceFail}`] });

      await purgeWebSessionsForIdentitySwitch();
      await aliceRuntime.dispose().catch(() => undefined);

      // Simulate full reboot with IDB STILL locked (no unlock before first reconcileWebPersistedFenceOnBoot)
      resetWebSessionLifecycleForTests();
      sessionConnectivityStore.resetForTests();

      await reconcileWebPersistedFenceOnBoot();

      const bootFenceLocked = readPersistedGenerationFenceSync();
      expect(bootFenceLocked?.reason).toBe("identity_switch");
      expect(bootFenceLocked?.retryPending).toBe(true);
      expect(bootFenceLocked?.quarantinedNamespaces).toContain(nsAliceFail);
      expect(sessionConnectivityStore.getState().syncPurgeError).toContain(nsAliceFail);

      // Account B logs in while Account A's quarantined IDB is STILL locked
      setStoredBearerToken("ink_p11_boot_bob");
      const bobIdentity = {
        ...resolveCurrentWebSessionIdentity({ baseUrl: scope }),
        workspaceId: asWorkspaceId("ws_p11_bob"),
      };
      const bobController = syncWebSessionIdentity(bobIdentity);
      expect(bobController.getSnapshot().phase).toBe("active");

      const bobRuntime = createWebSyncRuntime({
        client: createTestInkadeClient(),
        embed: false,
        workspaceId: asWorkspaceId("ws_p11_bob"),
        principalId: bobIdentity.accountId,
        serverInstanceId: "srv_p11_boot",
        serverOrigin: scope,
        initialOnline: false,
        webLocks: null,
        storeFactory: (ns) => ({
          replicaStore: new MemoryReplicaStore(ns),
          outboxStore: new MemoryOutboxStore(ns),
        }),
      });
      await bobRuntime.replicaStore.applyEntriesMonotonic([
        {
          key: "document:doc_bob_ok",
          entityType: "document",
          entityId: asDocumentId("doc_bob_ok"),
          spaceId: asSpaceId("spc_bob"),
          scopeRootType: "document",
          scopeRootId: asDocumentId("doc_bob_ok"),
          syncSeq: 1,
          version: 1,
          updatedAt: "2026-12-10T00:05:00.000Z",
          data: { id: "doc_bob_ok", title: "Bob writes while Alice DB still locked" },
        },
      ]);
      expect(await bobRuntime.replicaStore.getEntity("document", asDocumentId("doc_bob_ok"))).not.toBeNull();
      expect(() =>
        assertWebRuntimeWriteAllowed({
          writerGeneration: bobController.getGeneration(),
          namespace: bobRuntime.namespace,
          embed: false,
        }),
      ).not.toThrow();
      expect(() =>
        assertWebRuntimeWriteAllowed({
          writerGeneration: bobController.getGeneration(),
          namespace: nsAliceFail,
          embed: false,
        }),
      ).toThrow(SharedFenceWriteBlockedError);

      // Even if boot retry runs again with Bob active while IDB is STILL locked, Bob remains active and writable
      await reconcileWebPersistedFenceOnBoot();
      expect(bobController.getSnapshot().phase).toBe("active");
      expect(() =>
        assertWebRuntimeWriteAllowed({
          writerGeneration: bobController.getGeneration(),
          namespace: bobRuntime.namespace,
          embed: false,
        }),
      ).not.toThrow();

      // Unlock IDB and re-run retry -> converges completely (quarantine & syncPurgeError cleared, Bob stays active)
      idbControl.restore();
      idbControl = installFakeIndexedDb();
      await reconcileWebPersistedFenceOnBoot();
      expect(bobController.getSnapshot().phase).toBe("active");
      expect(bobController.getSnapshot().quarantinedNamespaces).toEqual([]);
      expect(readPersistedGenerationFenceSync()?.retryPending).toBe(false);
      expect(readPersistedGenerationFenceSync()?.quarantinedNamespaces).toEqual([]);
      expect(sessionConnectivityStore.getState().syncPurgeError).toBeNull();
      expect(registry.listKnownNamespaces().map((item) => item.namespace)).toEqual([bobRuntime.namespace]);
      await bobRuntime.dispose().catch(() => undefined);

      // Part B: Cross-tab BroadcastChannel delivers identity_switch fence while another tab holds Account B
      resetWebSessionLifecycleForTests();
      sessionConnectivityStore.resetForTests();
      harness.window.localStorage.removeItem(GENERATION_FENCE_STORAGE_KEY);

      setStoredBearerToken("ink_p11_tab2_bob");
      const tab2BobIdentity = {
        ...resolveCurrentWebSessionIdentity({ baseUrl: scope }),
        workspaceId: asWorkspaceId("ws_p11_tab2_bob"),
      };
      const tab2Controller = syncWebSessionIdentity(tab2BobIdentity);
      const genBeforeBroadcast = tab2Controller.getGeneration();

      const targetGen = genBeforeBroadcast + 1;
      const waitReconciled = (expectedGen: number, expectedRetry: boolean): Promise<void> =>
        new Promise((resolveWait, rejectWait) => {
          const timer = setTimeout(() => {
            unsub();
            rejectWait(new Error(`Timed out waiting for BroadcastChannel fence gen=${expectedGen}`));
          }, 1_500);
          const unsub = tab2Controller.subscribe((snap) => {
            if (snap.generation >= expectedGen && snap.retryRequired === expectedRetry) {
              clearTimeout(timer);
              unsub();
              resolveWait();
            }
          });
        });

      const reconciledPendingPromise = waitReconciled(targetGen, true);
      persistGenerationFenceStrict({
        generation: targetGen,
        endpoint: scope,
        accountId: "usr_alice_tab1",
        sessionId: "tok:alice_tab1",
        ownerKey: "tok:alice_tab1",
        reason: "identity_switch",
        retryPending: true,
        quarantinedNamespaces: ["ns_tab1_alice_quarantined"],
        fencedAt: "2026-12-10T00:06:00.000Z",
        localError: "Blocked deleting ns_tab1_alice_quarantined",
      });

      const peerBroadcastChannel = new globalThis.BroadcastChannel(GENERATION_FENCE_STORAGE_KEY);
      try {
        peerBroadcastChannel.postMessage({ type: "fence_advance", generation: targetGen });
        await reconciledPendingPromise;

        expect(tab2Controller.getGeneration()).toBe(targetGen);
        expect(tab2Controller.getSnapshot().phase).toBe("active");
        expect(tab2Controller.getSnapshot().quarantinedNamespaces).toEqual(["ns_tab1_alice_quarantined"]);

        const tab2BobRuntime = createWebSyncRuntime({
          client: createTestInkadeClient(),
          embed: false,
          workspaceId: asWorkspaceId("ws_p11_tab2_bob"),
          principalId: tab2BobIdentity.accountId,
          serverInstanceId: "srv_p11_tab2",
          serverOrigin: scope,
          initialOnline: false,
          webLocks: null,
          storeFactory: (ns) => ({
            replicaStore: new MemoryReplicaStore(ns),
            outboxStore: new MemoryOutboxStore(ns),
          }),
        });
        await tab2BobRuntime.replicaStore.applyEntriesMonotonic([
          {
            key: "document:doc_tab2_bob",
            entityType: "document",
            entityId: asDocumentId("doc_tab2_bob"),
            spaceId: asSpaceId("spc_tab2"),
            scopeRootType: "document",
            scopeRootId: asDocumentId("doc_tab2_bob"),
            syncSeq: 1,
            version: 1,
            updatedAt: "2026-12-10T00:07:00.000Z",
            data: { id: "doc_tab2_bob", title: "Tab 2 Bob write succeeds after identity_switch broadcast" },
          },
        ]);
        expect(await tab2BobRuntime.replicaStore.getEntity("document", asDocumentId("doc_tab2_bob"))).not.toBeNull();
        expect(() =>
          assertWebRuntimeWriteAllowed({
            writerGeneration: targetGen,
            namespace: "ns_tab1_alice_quarantined",
            embed: false,
          }),
        ).toThrow(SharedFenceWriteBlockedError);

        // Once peer tab clears the quarantined namespace and broadcasts next fence, Tab 2 converges cleanly too
        const resolvedGen = targetGen + 1;
        const reconciledClearedPromise = waitReconciled(resolvedGen, false);
        persistGenerationFenceStrict({
          generation: resolvedGen,
          endpoint: scope,
          accountId: "usr_alice_tab1",
          sessionId: "tok:alice_tab1",
          ownerKey: "tok:alice_tab1",
          reason: "identity_switch",
          retryPending: false,
          quarantinedNamespaces: [],
          fencedAt: "2026-12-10T00:08:00.000Z",
        });
        peerBroadcastChannel.postMessage({ type: "fence_advance", generation: resolvedGen });
        await reconciledClearedPromise;

        expect(tab2Controller.getSnapshot().phase).toBe("active");
        expect(tab2Controller.getSnapshot().quarantinedNamespaces).toEqual([]);
        expect(tab2Controller.getSnapshot().retryRequired).toBe(false);
        expect(sessionConnectivityStore.getState().syncPurgeError).toBeNull();
        await tab2BobRuntime.dispose().catch(() => undefined);
      } finally {
        peerBroadcastChannel.close();
      }
    });

  it("retries follower purgeAndDispose cleanly with real SyncEngine + BrowserTabRpcClient after Attempt 1 fails", async () => {
    harness = installWebDomHarness({ url: "http://localhost:3456/", locale: "en-US" });
    idbControl = installFakeIndexedDb();
    setStoredBearerToken("ink_follower_retry");
    const ns = "ns_follower_purge_retry";
    const scope = "http://localhost:3456";
    const registry = new SyncNamespaceRegistry({ storage: harness.window.localStorage });
    registry.setActiveNamespace({
      namespace: ns,
      serverInstanceId: "srv_retry",
      serverOrigin: scope,
      workspaceId: asWorkspaceId("ws_retry"),
      principalId: "usr_follower",
      updatedAt: "2026-12-10T00:00:00.000Z",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    });
    const identity = resolveCurrentWebSessionIdentity({ baseUrl: scope });
    syncWebSessionIdentity(identity);

    const channels = new Map<string, Set<BroadcastChannelLike>>();
    const busFactory = (name: string): BroadcastChannelLike => {
      let set = channels.get(name);
      if (!set) {
        set = new Set();
        channels.set(name, set);
      }
      const ch: BroadcastChannelLike = {
        onmessage: null,
        postMessage(message: unknown) {
          for (const peer of channels.get(name) ?? []) {
            if (peer !== ch) queueMicrotask(() => peer.onmessage?.({ data: message }));
          }
        },
        close() {
          ch.onmessage = null;
          channels.get(name)?.delete(ch);
        },
      };
      set.add(ch);
      return ch;
    };

    const tabRpcClient = new BrowserTabRpcClient({
      namespace: ns,
      sessionGeneration: 1,
      requestTimeoutMs: 25,
      maxRetries: 0,
      broadcastChannelFactory: busFactory,
      lifecycleTarget: null,
    });
    tabRpcClient.start();

    let releaseCount = 0;
    const followerElector: LeaderElector = {
      get isLeader() {
        return false;
      },
      start: () => Promise.resolve(),
      release: () => {
        releaseCount += 1;
        return Promise.resolve();
      },
      broadcast: () => undefined,
    };

    const outboxStore = new MemoryOutboxStore(ns);
    const replicaStore = new MemoryReplicaStore(ns);
    let storesClosed = false;
    const origListMutations = outboxStore.listMutations.bind(outboxStore);
    const origOutboxClearAll = outboxStore.clearAll.bind(outboxStore);
    const origOutboxClose = outboxStore.close.bind(outboxStore);
    outboxStore.listMutations = (filter) =>
      storesClosed ? Promise.reject(new Error("outbox closed")) : origListMutations(filter);
    outboxStore.clearAll = () =>
      storesClosed ? Promise.reject(new Error("outbox closed")) : origOutboxClearAll();
    outboxStore.close = () => {
      storesClosed = true;
      return origOutboxClose();
    };
    const origGetMeta = replicaStore.getMeta.bind(replicaStore);
    const origReplicaClearAll = replicaStore.clearAll.bind(replicaStore);
    const origReplicaClose = replicaStore.close.bind(replicaStore);
    replicaStore.getMeta = () =>
      storesClosed ? Promise.reject(new Error("replica closed")) : origGetMeta();
    replicaStore.clearAll = () =>
      storesClosed ? Promise.reject(new Error("replica closed")) : origReplicaClearAll();
    replicaStore.close = () => {
      storesClosed = true;
      return origReplicaClose();
    };

    const dummyExec = {
      exec: () => undefined,
      run: () => ({ changes: 0 }),
      get: () => null,
      all: () => [],
    };
    const forwarder = createWebTabRpcForwarder({
      tabRpcClient,
      executor: dummyExec,
      writerGeneration: 1,
      getActiveSessionGeneration: () => 1,
      assertWriteAllowed: () => undefined,
      isSelfLeader: () => false,
    });

    const engine = new SyncEngine({
      namespace: ns,
      replicaStore,
      outboxStore,
      transport: createSdkSyncTransport(createTestInkadeClient()),
      leaderElector: followerElector,
      tabRpcForwarder: forwarder,
      initialOnline: false,
      localDebounceMs: 60_000,
    });
    await engine.start();
    engine.enqueueDraftContent({
      documentId: asDocumentId("doc_follower_draft"),
      baseVersion: 1,
      contentMarkdown: "Unsent follower draft",
    });

    const searchIndex: SyncSearchIndex = {
      upsertDocuments: () => Promise.resolve(),
      removeDocuments: () => Promise.resolve(),
      replaceAll: () => Promise.resolve(),
      clear: () => Promise.resolve(),
      getStats: () => Promise.resolve({ docCount: 0, estimatedBytes: 0 }),
    };
    const state = {
      authAction: null,
      domainMigration: null,
      quotaDegradedLevel: 0 as const,
      persistentStorage: null,
      degradedState: HEALTHY_DEGRADED_STATE,
      started: true,
      disposed: false,
    };

    const handle = createRuntimePurgeHandle({
      namespace: ns,
      embed: false,
      writerGeneration: 1,
      state,
      engine,
      leaderElector: followerElector,
      replicaStore,
      outboxStore,
      searchIndex,
      sqliteHandle: null,
      tabRpcHost: null,
      tabRpcClient,
      unregisterDiagnostics: () => undefined,
      removeListeners: () => undefined,
      unsubscribeEngine: () => undefined,
      clearListeners: () => undefined,
      closeStores: async () => {
        await Promise.all([outboxStore.close(), replicaStore.close()]);
      },
      disposeSearch: () => undefined,
    });
    let failFirstLifecyclePurge = true;
    const trackedHandle = {
      ...handle,
      freezeForSessionExit: () => Promise.resolve(),
      purgeAndDispose: async () => {
        if (failFirstLifecyclePurge) {
          failFirstLifecyclePurge = false;
          await handle.purgeAndDispose();
          throw new Error("should have thrown on attempt 1");
        }
        await handle.purgeAndDispose();
      },
    };
    trackActiveWebSyncRuntime(trackedHandle, 1);

    // Attempt 1: fails transiently flushing buffered follower draft via unresponsive BroadcastChannel;
    // handle must stay tracked in activeWebSyncRuntimes for retry.
    const attempt1 = await purgeWebSessionsFenced("token_revoked", identity, 1);
    expect(attempt1.localCleared).toBe(false);
    expect(attempt1.retryRequired).toBe(true);
    expect(state.disposed).toBe(false);
    expect(getActiveWebSyncRuntimeForNamespace(ns)).toBe(trackedHandle);
    expect(releaseCount).toBeGreaterThanOrEqual(1);

    // Attempt 2: retry succeeds cleanly despite tabRpcClient and stores being closed.
    const releaseBeforeRetry = releaseCount;
    const attempt2 = await purgeWebSessionsFenced("token_revoked", identity);
    expect(attempt2.localError).toBeUndefined();
    expect(attempt2.localCleared).toBe(true);
    expect(attempt2.retryRequired).toBe(false);
    expect(state.disposed).toBe(true);
    expect(releaseCount).toBeGreaterThan(releaseBeforeRetry);
    expect(getActiveWebSyncRuntimeForNamespace(ns)).toBeNull();
  });

  it("F2: boot reconcile, controller reuse, namespace collection, and runtime.start() fail closed on corrupt fence without sync throw", async () => {
    const harness = installWebDomHarness({ url: "https://inkade.test/", locale: "en-US" });
    const cases: readonly { readonly name: string; readonly raw: string; readonly expectedNs?: string }[] = [
      { name: "invalid_json", raw: "{corrupt-web-fence" },
      {
        name: "unknown_reason",
        raw: JSON.stringify({
          generation: 7,
          endpoint: "https://inkade.test",
          accountId: "user:u1",
          sessionId: "sess:1",
          ownerKey: "owner:1",
          reason: "future_reason",
          retryPending: false,
          quarantinedNamespaces: ["ns_corrupt_quarantined"],
          fencedAt: "2026-12-20T00:00:00.000Z",
        }),
        expectedNs: "ns_corrupt_quarantined",
      },
    ];
    try {
      for (const tc of cases) {
        resetWebSessionLifecycleForTests();
        sessionConnectivityStore.resetForTests();
        harness.window.localStorage.setItem(GENERATION_FENCE_STORAGE_KEY, tc.raw);

        // Boot reconcile must mark controller blocked and surface syncPurgeError without wiping raw key.
        await reconcileWebPersistedFenceOnBoot();
        const controller = ensureWebSessionController();
        const snap = controller.getSnapshot();
        expect(snap.phase, `${tc.name} phase`).toBe("cleanup_failed");
        expect(snap.sharedWritesBlocked, `${tc.name} sharedWritesBlocked`).toBe(true);
        expect(controller.canWrite(), `${tc.name} canWrite`).toBe(false);
        expect(sessionConnectivityStore.getState().syncPurgeError, `${tc.name} syncPurgeError`).toBeTruthy();
        expect(harness.window.localStorage.getItem(GENERATION_FENCE_STORAGE_KEY)).toBe(tc.raw);

        // Runtime start() must return a rejected Promise (never throw synchronously).
        const runtime = createWebSyncRuntime({
          client: createTestInkadeClient(),
          serverOrigin: "https://inkade.test",
          workspaceId: asWorkspaceId("ws_f2"),
          principalId: "usr_f2",
          embed: false,
        });
        let threwSynchronously = false;
        let startPromise: Promise<void> | null = null;
        try {
          startPromise = runtime.start();
        } catch {
          threwSynchronously = true;
        }
        expect(threwSynchronously, `${tc.name} runtime.start() threw synchronously`).toBe(false);
        expect(startPromise).not.toBeNull();
        let rejectedError: unknown = null;
        try {
          await startPromise;
        } catch (err) {
          rejectedError = err;
        }
        expect(rejectedError, `${tc.name} rejected error`).toBeInstanceOf(SharedFenceWriteBlockedError);
        await runtime.dispose().catch(() => undefined);

        if (tc.expectedNs) {
          const identity = {
            endpoint: "https://inkade.test",
            accountId: "user:u1",
            sessionId: "sess:1",
            ownerKey: "owner:1",
          };
          const purgeTargets = await ensureWebSessionController().beginVoluntaryExit().catch(() => null);
          expect(purgeTargets).toBeNull();
          expect(snap.phase).toBe("cleanup_failed");
          expect(harness.window.localStorage.getItem(GENERATION_FENCE_STORAGE_KEY)).toBe(tc.raw);
          expect(identity.ownerKey).toBe("owner:1");
        }
      }
    } finally {
      harness.window.localStorage.removeItem(GENERATION_FENCE_STORAGE_KEY);
      sessionConnectivityStore.resetForTests();
      resetWebSessionLifecycleForTests();
      harness.cleanup();
    }
  });

  it("corrupt fence pre-block must NOT skip forced TOKEN_REVOKED draft isolation, namespace wipe, or credential clearing", async () => {
    const harness = installWebDomHarness({ url: "https://inkade.test/", locale: "en-US" });
    const fakeIdb = installFakeIndexedDb();
    const cases: readonly { readonly name: string; readonly raw: string; readonly extraNs?: string }[] = [
      { name: "invalid_json", raw: "{corrupt-revoke-fence" },
      {
        name: "unknown_reason",
        raw: JSON.stringify({
          generation: 5,
          endpoint: "https://inkade.test",
          accountId: "user:u_revoke",
          sessionId: "tok:0123456789abcdef",
          ownerKey: "tok:0123456789abcdef",
          reason: "future_reason",
          retryPending: false,
          quarantinedNamespaces: ["ns_corrupt_extra_q"],
          fencedAt: "2026-12-20T00:00:00.000Z",
        }),
        extraNs: "ns_corrupt_extra_q",
      },
    ];
    try {
      for (const tc of cases) {
        fakeIdb.deletedDbs.length = 0;
        resetWebSessionLifecycleForTests();
        sessionConnectivityStore.resetForTests();
        setStoredBearerToken("tok_revoke_corrupt_secret");
        const identity = resolveCurrentWebSessionIdentity({ baseUrl: "https://inkade.test" });
        const matchedRaw = tc.extraNs
          ? JSON.stringify({
              generation: 5,
              endpoint: identity.endpoint,
              accountId: identity.accountId,
              sessionId: identity.sessionId,
              ownerKey: identity.ownerKey,
              reason: "future_reason",
              retryPending: false,
              quarantinedNamespaces: [tc.extraNs],
              fencedAt: "2026-12-20T00:00:00.000Z",
            })
          : tc.raw;
        writeStoredNewDocDraft("https://inkade.test", {
          draftKey: `draft_corrupt_rev_${tc.name}`,
          kind: "article",
          spaceId: asSpaceId("spc_1"),
          title: "Keep Me On Revoke",
          contentMarkdown: `Private body ${tc.name}`,
          tags: [],
          properties: null,
          updatedAt: "2026-12-20T00:00:00.000Z",
        });

        // Register a namespace belonging to this identity so we verify deletion executes.
        const ns = `ns_rev_corrupt_${tc.name}`;
        const registry = new SyncNamespaceRegistry({ storage: harness.window.localStorage });
        registry.setActiveNamespace({
          namespace: ns,
          serverOrigin: identity.endpoint,
          serverInstanceId: "srv_rev",
          workspaceId: asWorkspaceId("ws_rev"),
          principalId: identity.accountId,
          updatedAt: "2026-12-20T00:00:00.000Z",
          protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
        });

        harness.window.localStorage.setItem(GENERATION_FENCE_STORAGE_KEY, matchedRaw);
        await reconcileWebPersistedFenceOnBoot();
        expect(ensureWebSessionController().getSnapshot().phase, `${tc.name} pre-revoke phase`).toBe(
          "cleanup_failed",
        );

        const outcome = await purgeWebSessionsFenced("token_revoked", identity);
        expect(outcome.handled, `${tc.name} handled`).toBe(true);
        expect(outcome.action, `${tc.name} action`).toBe("token_revoked_cleanup_failed");
        expect(outcome.localCleared, `${tc.name} localCleared`).toBe(false);
        expect(outcome.retryRequired, `${tc.name} retryRequired`).toBe(true);
        expect(outcome.isolatedDraftCount, `${tc.name} isolatedDraftCount`).toBeGreaterThanOrEqual(1);
        expect(
          readWebOwnerIsolatedDrafts(identity.ownerKey).some((d) =>
            d.contentMarkdown.includes(`Private body ${tc.name}`),
          ),
          `${tc.name} isolated draft persisted`,
        ).toBe(true);
        expect(getStoredBearerToken(), `${tc.name} bearer token cleared`).toBeUndefined();
        expect(
          registry.listKnownNamespaces().some((m) => m.namespace === ns),
          `${tc.name} namespace removed from registry`,
        ).toBe(false);
        expect(
          fakeIdb.deletedDbs.some((name) => name.includes(ns)),
          `${tc.name} idb deleted for ns`,
        ).toBe(true);
        const extraNs = tc.extraNs;
        if (extraNs) {
          expect(
            fakeIdb.deletedDbs.some((name) => name.includes(extraNs)),
            `${tc.name} extra quarantined ns from raw fence deleted`,
          ).toBe(true);
        }
        expect(
          harness.window.localStorage.getItem(GENERATION_FENCE_STORAGE_KEY),
          `${tc.name} raw corrupt fence preserved`,
        ).toBe(matchedRaw);
        expect(ensureWebSessionController().getSnapshot().sharedWritesBlocked).toBe(true);
        expect(ensureWebSessionController().canWrite()).toBe(false);
      }
    } finally {
      fakeIdb.restore();
      harness.window.localStorage.removeItem(GENERATION_FENCE_STORAGE_KEY);
      sessionConnectivityStore.resetForTests();
      resetWebSessionLifecycleForTests();
      harness.cleanup();
    }
  });
});
