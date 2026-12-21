import { Database } from "bun:sqlite";
import { afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  SYNC_MAX_PROTOCOL_VERSION,
  type SyncPullResponse,
} from "@inkade/core";
import type { WhoAmIScopeResponse } from "@inkade/sdk";
import { SyncEngineOperationError, type DeadLetterRecord } from "@inkade/sync-engine";
import { ensureSqliteSyncSchema, SqliteOutboxStore } from "@inkade/sync-engine/sqlite-adapter";
import {
  createExpoSqliteExecutor,
  createMobileSharedSyncStores,
  type ExpoSqliteBindValue,
  type ExpoSqliteDatabaseLike,
  type MobileSharedSyncStores,
} from "../storage/sync-sqlite-store.ts";
import { useAppStore } from "../store/app-store.ts";
import { ensureRnModuleMocks, resetMockSqliteDbs } from "../test-utils/rn-module-mocks.ts";

let discardMobileDeadLetterMutation: typeof import("./client.ts").discardMobileDeadLetterMutation;
let getActiveMobileSyncStores: typeof import("./client.ts").getActiveMobileSyncStores;
let previewMobileDeadLetterDiscard: typeof import("./client.ts").previewMobileDeadLetterDiscard;
let refreshPendingMutationCount: typeof import("./client.ts").refreshPendingMutationCount;
let retryMobileDeadLetterMutation: typeof import("./client.ts").retryMobileDeadLetterMutation;
let disposeMobileSyncSession: typeof import("./mobile-sync-runtime.ts").disposeMobileSyncSession;

function makeWhoami(overrides: Partial<WhoAmIScopeResponse> = {}): WhoAmIScopeResponse {
  return {
    workspaceId: asWorkspaceId("ws_dl_test"),
    serverInstanceId: "srv_dl_test",
    principalKind: "user",
    tokenId: null,
    tokenName: "Dead Letter Tester",
    userId: asUserId("usr_dl_test"),
    scope: {
      permission: "write",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: false,
    },
    visibleSpaces: [],
    effectiveSummary: {
      permission: "write",
      allowedSpaceIds: "*",
      includeDescendants: true,
      tagAllowlist: null,
      allowedEntityTypes: null,
      allowedTrustTiers: null,
      denyHardDelete: false,
    },
    ...overrides,
  };
}

function makeDeadLetter(mutationId: string): DeadLetterRecord {
  return {
    mutationId,
    clientId: "cli_dl_test",
    clientSeq: 1,
    partitionKey: "doc:doc_dl_1",
    dependsOn: [],
    op: {
      op: "object.patch",
      entityType: "document",
      entityId: asDocumentId("doc_dl_1"),
      patch: { title: "Dead Letter Title" },
    },
    errorCode: "FORBIDDEN",
    errorMessage: "Denied",
    failedAt: "2026-12-10T00:00:00.000Z",
    retryable: false,
    groupId: null,
    derivedFromMutationId: null,
  };
}

async function createInMemoryStores(namespace: string): Promise<{
  readonly stores: MobileSharedSyncStores;
  readonly db: Database;
}> {
  const db = new Database(":memory:");
  const expoDb: ExpoSqliteDatabaseLike = {
    execAsync(source) {
      db.exec(source);
      return Promise.resolve();
    },
    runAsync(source, params) {
      const res = db.query(source).run(...params);
      return Promise.resolve({
        changes: res.changes,
        lastInsertRowId: Number(res.lastInsertRowid),
      });
    },
    getFirstAsync<T>(source: string, params: ExpoSqliteBindValue[]): Promise<T | null> {
      return Promise.resolve((db.query(source).get(...params) as T | undefined) ?? null);
    },
    getAllAsync<T>(source: string, params: ExpoSqliteBindValue[]): Promise<T[]> {
      return Promise.resolve(db.query(source).all(...params) as T[]);
    },
  };
  const executor = createExpoSqliteExecutor(expoDb);
  await ensureSqliteSyncSchema(executor);
  return { stores: createMobileSharedSyncStores(executor, namespace), db };
}

function buildPullResponse(seq = 1): SyncPullResponse {
  return {
    protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
    workspaceSchemaVersion: 1,
    entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
    serverInstanceId: "srv_dl_test",
    syncEpoch: "ep_dl_test",
    serverCurrentSeq: seq,
    bootstrapStartSeq: null,
    scopeHash: "sc_dl_test",
    entries: [],
    hasMore: false,
    nextCursor: null,
    appliedSeq: seq,
    rebootstrapRequired: false,
    rebootstrapReason: null,
  };
}

describe("@inkade/mobile client dead-letter engine gating", () => {
  const origFetch = globalThis.fetch;
  const mockPullFetch: typeof globalThis.fetch = Object.assign(
    () =>
      Promise.resolve(
        new Response(JSON.stringify(buildPullResponse(1)), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    { preconnect: origFetch.preconnect },
  );

  beforeAll(async () => {
    await ensureRnModuleMocks();
    const clientMod = await import("./client.ts");
    discardMobileDeadLetterMutation = clientMod.discardMobileDeadLetterMutation;
    getActiveMobileSyncStores = clientMod.getActiveMobileSyncStores;
    previewMobileDeadLetterDiscard = clientMod.previewMobileDeadLetterDiscard;
    refreshPendingMutationCount = clientMod.refreshPendingMutationCount;
    retryMobileDeadLetterMutation = clientMod.retryMobileDeadLetterMutation;
    disposeMobileSyncSession = (await import("./mobile-sync-runtime.ts")).disposeMobileSyncSession;
  });

  afterEach(async () => {
    globalThis.fetch = origFetch;
    await disposeMobileSyncSession();
    resetMockSqliteDbs();
    useAppStore.getState().clearConnection();
    useAppStore.setState({ pendingMutationCount: 0, deadLetterMutationCount: 0, isOnline: true });
  });

  test("fails closed when disconnected instead of constructing a bare SyncEngine", async () => {
    const { stores, db } = await createInMemoryStores("ns_unmanaged_disconnected");
    try {
      await stores.outboxStore.putDeadLetter(makeDeadLetter("dl_disconnected"));
      useAppStore.getState().setConnectionUnconfigured();

      const retryErr = await retryMobileDeadLetterMutation("dl_disconnected", () =>
        Promise.resolve(stores),
      ).catch((err: unknown) => err);
      expect(retryErr).toBeInstanceOf(Error);
      expect((retryErr as { readonly code?: string }).code).toBe("DEAD_LETTER_ENGINE_UNAVAILABLE");

      const discardErr = await discardMobileDeadLetterMutation("dl_disconnected", undefined, () =>
        Promise.resolve(stores),
      ).catch((err: unknown) => err);
      expect(discardErr).toBeInstanceOf(Error);
      expect((discardErr as { readonly code?: string }).code).toBe("DEAD_LETTER_ENGINE_UNAVAILABLE");

      const remaining = await stores.outboxStore.listDeadLetters();
      expect(remaining.map((d) => d.mutationId)).toEqual(["dl_disconnected"]);
    } finally {
      db.close();
    }
  });

  test("fails closed when custom storesProvider does not match the active coordinator session", async () => {
    globalThis.fetch = mockPullFetch;

    useAppStore.getState().setIsOnline(true);
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://dl.inkade.test",
      authMode: "token",
      token: "tok_dl",
      whoami: makeWhoami(),
    });

    const { stores: otherStores, db } = await createInMemoryStores("ns_other_unmanaged");
    try {
      await otherStores.outboxStore.putDeadLetter(makeDeadLetter("dl_mismatch_ns"));

      const retryErr = await retryMobileDeadLetterMutation("dl_mismatch_ns", () =>
        Promise.resolve(otherStores),
      ).catch((err: unknown) => err);
      expect(retryErr).toBeInstanceOf(Error);
      expect((retryErr as { readonly code?: string }).code).toBe("DEAD_LETTER_ENGINE_UNAVAILABLE");

      const remaining = await otherStores.outboxStore.listDeadLetters();
      expect(remaining.map((d) => d.mutationId)).toEqual(["dl_mismatch_ns"]);
    } finally {
      db.close();
    }
  });

  test("routes retry and discard through the shared coordinator-managed engine when connected", async () => {
    globalThis.fetch = mockPullFetch;

    useAppStore.getState().setIsOnline(false);
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://dl.inkade.test",
      authMode: "token",
      token: "tok_dl",
      whoami: makeWhoami(),
    });

    const stores = await getActiveMobileSyncStores();
    await stores.outboxStore.putDeadLetter(makeDeadLetter("dl_retry_ok"));
    await stores.outboxStore.putDeadLetter(makeDeadLetter("dl_discard_ok"));

    expect(await retryMobileDeadLetterMutation("dl_retry_ok")).toBe(true);
    expect(await stores.outboxStore.listDeadLetters()).toHaveLength(1);
    expect(useAppStore.getState().deadLetterMutationCount).toBe(1);
    expect(useAppStore.getState().pendingMutationCount).toBe(1);

    expect(await discardMobileDeadLetterMutation("dl_discard_ok")).toBe(true);
    expect(await stores.outboxStore.listDeadLetters()).toHaveLength(0);
    expect(useAppStore.getState().deadLetterMutationCount).toBe(0);
  });

  test("previewMobileDeadLetterDiscard and discardMobileDeadLetterMutation enforce dependent confirmation and stale guard", async () => {
    globalThis.fetch = mockPullFetch;

    useAppStore.getState().setIsOnline(false);
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://dl-preview.inkade.test",
      authMode: "token",
      token: "tok_dl_prev",
      whoami: makeWhoami({ serverInstanceId: "srv_dl_prev" }),
    });

    const stores = await getActiveMobileSyncStores();
    await stores.outboxStore.putDeadLetter({
      ...makeDeadLetter("dl_mobile_grp_root"),
      groupId: "grp_mobile_1",
    });
    await stores.outboxStore.enqueue({
      mutationId: "m_mobile_grp_sib",
      clientId: "cli_dl_test",
      clientSeq: 2,
      partitionKey: "doc:doc_dl_2",
      groupId: "grp_mobile_1",
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: asDocumentId("doc_dl_2"),
        patch: { title: "Sibling" },
      },
      status: "blocked_by_dependency",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-10T00:00:00.000Z",
      updatedAt: "2026-12-10T00:00:00.000Z",
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });

    const preview = await previewMobileDeadLetterDiscard("dl_mobile_grp_root");
    expect(preview).toMatchObject({
      isAtomicGroup: true,
      hasDependents: true,
      totalCount: 2,
      sameGroupCount: 1,
      transitiveDependentCount: 0,
      allowedDependentActions: ["drop"],
    });

    const unconfirmedErr = await discardMobileDeadLetterMutation("dl_mobile_grp_root").catch(
      (err: unknown) => err,
    );
    expect(unconfirmedErr).toBeInstanceOf(SyncEngineOperationError);
    expect((unconfirmedErr as SyncEngineOperationError).code).toBe("DISCARD_CONFIRMATION_REQUIRED");

    expect(
      await discardMobileDeadLetterMutation("dl_mobile_grp_root", {
        dependentAction: "drop",
        expectedAffectedIds: preview!.affectedMutationIds,
      }),
    ).toBe(true);
    expect(await stores.outboxStore.listDeadLetters()).toEqual([]);
    expect(await stores.outboxStore.listMutations()).toEqual([]);
  });

  test("blocks dead-letter retry and discard when D5 protocol mismatch guard is active on the shared engine", async () => {
    globalThis.fetch = mockPullFetch;

    useAppStore.getState().setIsOnline(false);
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://dl-d5.inkade.test",
      authMode: "token",
      token: "tok_dl_d5",
      whoami: makeWhoami({ serverInstanceId: "srv_dl_d5" }),
    });

    const stores = await getActiveMobileSyncStores();
    await stores.executor.run(
      `INSERT INTO local_outbox_mutations (
        mutation_id, client_id, client_seq, partition_key, group_id,
        depends_on_json, op_json, status, retry_count, next_retry_at,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        "mut_legacy_v2_blocker",
        "cli_legacy",
        1,
        "doc:doc_legacy",
        null,
        "[]",
        JSON.stringify({
          kind: "document.create",
          entityId: "doc_legacy",
          input: {
            spaceId: asSpaceId("spc_inbox"),
            kind: "clip",
            title: "Legacy mutation",
            contentMarkdown: "Blocked by D5",
          },
        }),
        "pending",
        0,
        0,
        "2026-12-08T00:00:00.000Z",
        "2026-12-08T00:00:00.000Z",
      ],
    );
    await stores.outboxStore.putDeadLetter(makeDeadLetter("dl_blocked_d5"));

    const retryErr = await retryMobileDeadLetterMutation("dl_blocked_d5").catch(
      (err: unknown) => err,
    );
    expect(retryErr).toBeInstanceOf(SyncEngineOperationError);
    expect((retryErr as SyncEngineOperationError).code).toBe("PROTOCOL_MISMATCH_BLOCKED");

    const discardErr = await discardMobileDeadLetterMutation("dl_blocked_d5").catch(
      (err: unknown) => err,
    );
    expect(discardErr).toBeInstanceOf(SyncEngineOperationError);
    expect((discardErr as SyncEngineOperationError).code).toBe("PROTOCOL_MISMATCH_BLOCKED");

    const remaining = await stores.outboxStore.listDeadLetters();
    expect(remaining.map((d) => d.mutationId)).toEqual(["dl_blocked_d5"]);
  });

  test("exports redacted dead-letter payload and gates blocked mutation recovery helpers through the shared engine", async () => {
    const clientMod = await import("./client.ts");
    globalThis.fetch = mockPullFetch;

    useAppStore.getState().setIsOnline(false);
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://dl-r1.inkade.test",
      authMode: "token",
      token: "tok_dl_r1",
      whoami: makeWhoami({ serverInstanceId: "srv_dl_r1" }),
    });

    const stores = await getActiveMobileSyncStores();
    await stores.outboxStore.putDeadLetter({
      ...makeDeadLetter("dl_r1_secret"),
      errorMessage: "Authorization: Bearer super-secret-tok",
    });
    await stores.outboxStore.enqueue({
      mutationId: "blk_r1_direct",
      clientId: "cli_dl_test",
      clientSeq: 2,
      partitionKey: "doc:doc_r1_a",
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: asDocumentId("doc_r1_a"),
        patch: { title: "Direct" },
      },
      status: "blocked_by_dependency",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-10T00:00:00.000Z",
      updatedAt: "2026-12-10T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await stores.outboxStore.enqueue({
      mutationId: "blk_r1_dep",
      clientId: "cli_dl_test",
      clientSeq: 3,
      partitionKey: "doc:doc_r1_b",
      dependsOn: ["dl_r1_secret"],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: asDocumentId("doc_r1_b"),
        patch: { title: "Dep" },
      },
      status: "blocked_by_dependency",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-10T00:00:00.000Z",
      updatedAt: "2026-12-10T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });

    const exported = await clientMod.exportMobileDeadLetterPayload("dl_r1_secret");
    expect(exported?.errorMessage).toContain("[REDACTED]");
    expect(exported?.errorMessage).not.toContain("super-secret-tok");

    const blocked = await clientMod.listMobileBlockedMutationDetails();
    expect(blocked.map((b) => b.mutation.mutationId)).toEqual(["blk_r1_direct", "blk_r1_dep"]);
    expect(blocked[0]?.canRetryDirectly).toBe(true);
    expect(blocked[1]?.canRetryDirectly).toBe(false);

    expect(await clientMod.retryMobileBlockedMutation("blk_r1_direct")).toBe(true);
    const preview = await clientMod.previewMobileBlockedDiscard("blk_r1_dep");
    expect(preview?.targetMutationId).toBe("blk_r1_dep");
    expect(
      await clientMod.discardMobileBlockedMutation("blk_r1_dep", {
        dependentAction: "drop",
        expectedAffectedIds: preview!.affectedMutationIds,
      }),
    ).toBe(true);
  });

  test("refreshPendingMutationCount clears default single-flight slot after resolve so subsequent refreshes observe updates", async () => {
    globalThis.fetch = mockPullFetch;

    useAppStore.getState().setIsOnline(false);
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://pending-refresh.inkade.test",
      authMode: "token",
      token: "tok_pending_refresh",
      whoami: makeWhoami({ serverInstanceId: "srv_pending_refresh" }),
    });

    const stores = await getActiveMobileSyncStores();
    await stores.outboxStore.enqueue({
      mutationId: "m_pr_1",
      clientId: "cli_pr",
      clientSeq: 1,
      partitionKey: "doc:doc_pr_1",
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: asDocumentId("doc_pr_1"),
        patch: { title: "First" },
      },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-10T00:00:00.000Z",
      updatedAt: "2026-12-10T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });

    expect(await refreshPendingMutationCount()).toBe(1);
    expect(useAppStore.getState().pendingMutationCount).toBe(1);
    expect(useAppStore.getState().deadLetterMutationCount).toBe(0);

    await stores.outboxStore.enqueue({
      mutationId: "m_pr_2",
      clientId: "cli_pr",
      clientSeq: 2,
      partitionKey: "doc:doc_pr_2",
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: asDocumentId("doc_pr_2"),
        patch: { title: "Second" },
      },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-10T00:01:00.000Z",
      updatedAt: "2026-12-10T00:01:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await stores.outboxStore.putDeadLetter(makeDeadLetter("dl_pr_1"));

    expect(await refreshPendingMutationCount()).toBe(2);
    expect(useAppStore.getState().pendingMutationCount).toBe(2);
    expect(useAppStore.getState().deadLetterMutationCount).toBe(1);
  });

  test("refreshPendingMutationCount clears default single-flight slot after rejection so retry recovers", async () => {
    globalThis.fetch = mockPullFetch;

    useAppStore.getState().setIsOnline(false);
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://pending-retry.inkade.test",
      authMode: "token",
      token: "tok_pending_retry",
      whoami: makeWhoami({ serverInstanceId: "srv_pending_retry" }),
    });

    const stores = await getActiveMobileSyncStores();
    await stores.outboxStore.enqueue({
      mutationId: "m_pr_recover",
      clientId: "cli_pr",
      clientSeq: 1,
      partitionKey: "doc:doc_pr_recover",
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: asDocumentId("doc_pr_recover"),
        patch: { title: "Recover" },
      },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-10T00:00:00.000Z",
      updatedAt: "2026-12-10T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });

    const listSpy = spyOn(SqliteOutboxStore.prototype, "listMutations").mockRejectedValueOnce(
      new Error("transient sqlite busy"),
    );

    try {
      const firstErr = await refreshPendingMutationCount().catch((err: unknown) => err);
      expect(firstErr).toBeInstanceOf(Error);
      expect((firstErr as Error).message).toBe("transient sqlite busy");

      expect(await refreshPendingMutationCount()).toBe(1);
      expect(useAppStore.getState().pendingMutationCount).toBe(1);
    } finally {
      listSpy.mockRestore();
    }
  });
});
