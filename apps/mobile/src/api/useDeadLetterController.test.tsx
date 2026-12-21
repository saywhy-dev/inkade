import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asUserId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  SYNC_MAX_PROTOCOL_VERSION,
  type SyncPullResponse,
} from "@inkade/core";
import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n";
import type { WhoAmIScopeResponse } from "@inkade/sdk";
import { act } from "react";
import { useAppStore } from "../store/app-store.ts";
import {
  createRoot,
  flushMicrotasks,
  installMobileJsdomSession,
} from "../test-utils/rn-dom-queries.ts";
import { ensureRnModuleMocks, resetMockSqliteDbs } from "../test-utils/rn-module-mocks.ts";

let useDeadLetterController: typeof import("./useDeadLetterController.ts").useDeadLetterController;
let getActiveMobileSyncStores: typeof import("./client.ts").getActiveMobileSyncStores;
let disposeMobileSyncSession: typeof import("./mobile-sync-runtime.ts").disposeMobileSyncSession;

function makeWhoami(): WhoAmIScopeResponse {
  return {
    workspaceId: asWorkspaceId("ws_dl_ctrl"),
    serverInstanceId: "srv_dl_ctrl",
    principalKind: "user",
    tokenId: null,
    tokenName: "DL Ctrl Tester",
    userId: asUserId("usr_dl_ctrl"),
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
  };
}

function buildPullResponse(): SyncPullResponse {
  return {
    protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
    workspaceSchemaVersion: 1,
    entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
    serverInstanceId: "srv_dl_ctrl",
    syncEpoch: "ep_dl_ctrl",
    serverCurrentSeq: 1,
    bootstrapStartSeq: null,
    scopeHash: "sc_dl_ctrl",
    entries: [],
    hasMore: false,
    nextCursor: null,
    appliedSeq: 1,
    rebootstrapRequired: false,
    rebootstrapReason: null,
  };
}

describe("useDeadLetterController preview, confirm, and stale refresh", () => {
  const origFetch = globalThis.fetch;

  beforeAll(async () => {
    await ensureRnModuleMocks();
    initInkadeI18n("en-US");
    const ctrlMod = await import("./useDeadLetterController.ts");
    useDeadLetterController = ctrlMod.useDeadLetterController;
    getActiveMobileSyncStores = (await import("./client.ts")).getActiveMobileSyncStores;
    disposeMobileSyncSession = (await import("./mobile-sync-runtime.ts")).disposeMobileSyncSession;
  });

  afterEach(async () => {
    globalThis.fetch = origFetch;
    await disposeMobileSyncSession();
    resetMockSqliteDbs();
    useAppStore.getState().clearConnection();
    useAppStore.setState({ pendingMutationCount: 0, deadLetterMutationCount: 0, isOnline: true });
  });

  test("opens preview for dependents, handles stale refresh without cascading, and confirms drop", async () => {
    globalThis.fetch = Object.assign(
      () =>
        Promise.resolve(
          new Response(JSON.stringify(buildPullResponse()), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
      { preconnect: origFetch.preconnect },
    );
    const cleanupDom = installMobileJsdomSession();
    useAppStore.getState().setIsOnline(false);
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://dl-ctrl.inkade.test",
      authMode: "token",
      token: "tok_dl_ctrl",
      whoami: makeWhoami(),
    });

    const stores = await getActiveMobileSyncStores();
    await stores.outboxStore.putDeadLetter({
      mutationId: "dl_ctrl_root",
      clientId: "cli_dl",
      clientSeq: 1,
      partitionKey: "doc:doc_ctrl_1",
      groupId: "grp_ctrl_atom",
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: asDocumentId("doc_ctrl_1"),
        patch: { title: "Ctrl Root" },
      },
      errorCode: "VALIDATION_ERROR",
      errorMessage: "Failed",
      failedAt: "2026-12-20T00:00:00.000Z",
      retryable: false,
      derivedFromMutationId: null,
    });
    await stores.outboxStore.enqueue({
      mutationId: "m_ctrl_sib",
      clientId: "cli_dl",
      clientSeq: 2,
      partitionKey: "doc:doc_ctrl_2",
      groupId: "grp_ctrl_atom",
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: asDocumentId("doc_ctrl_2"),
        patch: { title: "Ctrl Sib" },
      },
      status: "blocked_by_dependency",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });

    let latest: ReturnType<typeof useDeadLetterController> | null = null;
    function Harness() {
      latest = useDeadLetterController(1, 1);
      return null;
    }

    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <InkadeI18nProvider>
            <Harness />
          </InkadeI18nProvider>,
        );
        await flushMicrotasks();
      });
      await act(async () => {
        await latest!.requestDiscard("dl_ctrl_root");
        await flushMicrotasks();
      });
      expect(latest!.discardPreview?.preview).toMatchObject({
        isAtomicGroup: true,
        hasDependents: true,
        totalCount: 2,
        sameGroupCount: 1,
        transitiveDependentCount: 0,
      });

      // Add a late dependent before confirmation so stale guard fires
      await stores.outboxStore.enqueue({
        mutationId: "m_ctrl_late",
        clientId: "cli_dl",
        clientSeq: 3,
        partitionKey: "doc:doc_ctrl_3",
        dependsOn: ["m_ctrl_sib"],
        op: {
          op: "object.patch",
          entityType: "document",
          entityId: asDocumentId("doc_ctrl_3"),
          patch: { title: "Late" },
        },
        status: "blocked_by_dependency",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: "2026-12-20T00:00:00.000Z",
        updatedAt: "2026-12-20T00:00:00.000Z",
        groupId: null,
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        conflictDetail: null,
      });

      await act(async () => {
        await latest!.confirmDiscard();
        await flushMicrotasks();
      });
      expect(latest!.discardPreview?.stale).toBe(true);
      expect(latest!.discardPreview?.preview.totalCount).toBe(3);
      expect(await stores.outboxStore.listDeadLetters()).toHaveLength(1);

      // Second explicit confirm with refreshed preview drops all 3
      await act(async () => {
        await latest!.confirmDiscard();
        await flushMicrotasks();
      });
      expect(latest!.discardPreview).toBeNull();
      expect(await stores.outboxStore.listDeadLetters()).toEqual([]);
      expect(await stores.outboxStore.listMutations()).toEqual([]);
    } finally {
      await act(async () => {
        root.unmount();
        await flushMicrotasks();
      });
      cleanupDom.restore();
    }
  });

  test("exports redacted dead-letter JSON and recovers blocked mutations via retry/preview/discard", async () => {
    globalThis.fetch = Object.assign(
      () =>
        Promise.resolve(
          new Response(JSON.stringify(buildPullResponse()), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
      { preconnect: origFetch.preconnect },
    );
    const cleanupDom = installMobileJsdomSession();
    useAppStore.getState().setIsOnline(false);
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://dl-ctrl-r1.inkade.test",
      authMode: "token",
      token: "tok_dl_ctrl_r1",
      whoami: makeWhoami(),
    });

    const stores = await getActiveMobileSyncStores();
    await stores.outboxStore.putDeadLetter({
      mutationId: "dl_ctrl_exp",
      clientId: "cli_dl",
      clientSeq: 1,
      partitionKey: "doc:doc_exp_1",
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: asDocumentId("doc_exp_1"),
        patch: { title: "Secret Bearer top-secret-xyz" },
      },
      errorCode: "PAYLOAD_TOO_LARGE",
      errorMessage: "Too big Bearer abc123",
      failedAt: "2026-12-20T00:00:00.000Z",
      retryable: false,
      groupId: null,
      derivedFromMutationId: null,
    });
    await stores.outboxStore.enqueue({
      mutationId: "blk_ctrl_ok",
      clientId: "cli_dl",
      clientSeq: 2,
      partitionKey: "doc:doc_blk_1",
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: asDocumentId("doc_blk_1"),
        patch: { title: "Retryable blocked" },
      },
      status: "blocked_by_dependency",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await stores.outboxStore.enqueue({
      mutationId: "blk_ctrl_dep",
      clientId: "cli_dl",
      clientSeq: 3,
      partitionKey: "doc:doc_blk_2",
      dependsOn: ["dl_ctrl_exp"],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: asDocumentId("doc_blk_2"),
        patch: { title: "Dep blocked" },
      },
      status: "blocked_by_dependency",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await stores.outboxStore.enqueue({
      mutationId: "blk_ctrl_child",
      clientId: "cli_dl",
      clientSeq: 4,
      partitionKey: "doc:doc_blk_3",
      dependsOn: ["blk_ctrl_dep"],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: asDocumentId("doc_blk_3"),
        patch: { title: "Child blocked" },
      },
      status: "blocked_by_dependency",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });

    let latest: ReturnType<typeof useDeadLetterController> | null = null;
    function Harness() {
      latest = useDeadLetterController(3, 1);
      return null;
    }

    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <InkadeI18nProvider>
            <Harness />
          </InkadeI18nProvider>,
        );
        await flushMicrotasks();
      });
      expect(latest!.blockedItems.map((b) => b.mutation.mutationId)).toEqual([
        "blk_ctrl_ok",
        "blk_ctrl_dep",
        "blk_ctrl_child",
      ]);

      await act(async () => {
        await latest!.exportPayload("dl_ctrl_exp");
        await flushMicrotasks();
      });
      expect(latest!.exportedPayload?.mutationId).toBe("dl_ctrl_exp");
      expect(latest!.exportedPayload?.json).toContain("[REDACTED]");
      expect(latest!.exportedPayload?.json).not.toContain("top-secret-xyz");

      await act(async () => {
        await latest!.retryBlocked("blk_ctrl_ok");
        await flushMicrotasks();
      });
      expect(latest!.blockedItems.map((b) => b.mutation.mutationId)).toEqual([
        "blk_ctrl_dep",
        "blk_ctrl_child",
      ]);

      await act(async () => {
        await latest!.requestDiscardBlocked("blk_ctrl_dep");
        await flushMicrotasks();
      });
      expect(latest!.discardPreview?.kind).toBe("blocked_mutation");
      expect(latest!.discardPreview?.preview.totalCount).toBe(2);
      await act(async () => {
        await latest!.confirmDiscard();
        await flushMicrotasks();
      });
      expect(latest!.discardPreview).toBeNull();
      expect(latest!.blockedItems).toEqual([]);
    } finally {
      await act(async () => {
        root.unmount();
        await flushMicrotasks();
      });
      cleanupDom.restore();
    }
  });

  test("opens confirmation sheet for standalone blocked discard and refreshes when blocked count changes at constant pending count", async () => {
    globalThis.fetch = Object.assign(
      () =>
        Promise.resolve(
          new Response(JSON.stringify(buildPullResponse()), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
      { preconnect: origFetch.preconnect },
    );
    const cleanupDom = installMobileJsdomSession();
    useAppStore.getState().setIsOnline(false);
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://dl-ctrl-parity.inkade.test",
      authMode: "token",
      token: "tok_dl_ctrl_parity",
      whoami: makeWhoami(),
    });

    const stores = await getActiveMobileSyncStores();
    await stores.outboxStore.enqueue({
      mutationId: "blk_solo_1",
      clientId: "cli_dl",
      clientSeq: 1,
      partitionKey: "doc:doc_solo_1",
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: asDocumentId("doc_solo_1"),
        patch: { title: "Solo Blocked" },
      },
      status: "blocked_by_dependency",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });

    let latest: ReturnType<typeof useDeadLetterController> | null = null;
    function Harness(props: { readonly blockedCount: number; readonly refreshKey: string }) {
      latest = useDeadLetterController(1, 0, props.blockedCount, props.refreshKey);
      return null;
    }

    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <InkadeI18nProvider>
            <Harness blockedCount={1} refreshKey="idle:0:1:" />
          </InkadeI18nProvider>,
        );
        await flushMicrotasks();
      });
      expect(latest!.blockedItems.map((b) => b.mutation.mutationId)).toEqual(["blk_solo_1"]);

      // Standalone blocked mutation discard MUST open confirmation preview instead of discarding immediately.
      await act(async () => {
        await latest!.requestDiscardBlocked("blk_solo_1");
        await flushMicrotasks();
      });
      expect(latest!.discardPreview?.kind).toBe("blocked_mutation");
      expect(latest!.discardPreview?.preview.hasDependents).toBe(false);
      expect(await stores.outboxStore.listMutations()).toHaveLength(1);

      await act(async () => {
        latest!.closeDiscardPreview();
        await flushMicrotasks();
      });

      // Simulate a new blocked mutation arriving while net pendingMutationCount stays unchanged (1 -> 1).
      await stores.outboxStore.enqueue({
        mutationId: "blk_solo_2",
        clientId: "cli_dl",
        clientSeq: 2,
        partitionKey: "doc:doc_solo_2",
        dependsOn: [],
        op: {
          op: "object.patch",
          entityType: "document",
          entityId: asDocumentId("doc_solo_2"),
          patch: { title: "Second Solo Blocked" },
        },
        status: "blocked_by_dependency",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: "2026-12-20T00:00:01.000Z",
        updatedAt: "2026-12-20T00:00:01.000Z",
        groupId: null,
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        conflictDetail: null,
      });
      await act(async () => {
        root.render(
          <InkadeI18nProvider>
            <Harness blockedCount={2} refreshKey="idle:0:1:2026-12-20T00:00:01Z" />
          </InkadeI18nProvider>,
        );
        await flushMicrotasks();
      });
      expect(latest!.blockedItems.map((b) => b.mutation.mutationId)).toEqual([
        "blk_solo_1",
        "blk_solo_2",
      ]);
    } finally {
      await act(async () => {
        root.unmount();
        await flushMicrotasks();
      });
      cleanupDom.restore();
    }
  });
});
