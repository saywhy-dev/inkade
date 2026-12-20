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
    scopeHash: "sc_dl_ctrl",
    entries: [],
    hasMore: false,
    nextCursor: null,
    appliedSeq: 1,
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
});
