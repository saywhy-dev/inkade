import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { asDocumentId, asSpaceId, asWorkspaceId } from "@inkade/core";
import { inkadeQueryKeys, queryCollectionKey } from "@inkade/sdk";
import { SyncNamespaceRegistry } from "@inkade/sync-engine/browser";
import { act } from "react";
import { setStoredBearerToken, TOKEN_STORAGE_KEY } from "../../lib/api.ts";
import { sessionConnectivityStore } from "../../lib/session-connectivity-store.ts";
import { resetWebSessionLifecycleForTests } from "../../lib/sync-runtime/web-session-lifecycle.ts";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import {
  useWebSyncActions,
  useWebSyncSnapshot,
  WebSyncProvider,
  type WebSyncActionsValue,
  type WebSyncSnapshotValue,
} from "./WebSyncProvider.tsx";

describe("Web ObjectReplicaController optimistic lifecycle, canonical ID swap, rollback, conflict & scoped invalidations", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    sessionConnectivityStore.resetForTests();
    resetWebSessionLifecycleForTests();
    harness?.cleanup();
    harness = null;
  });

  it("handles optimistic create, pending overlay, canonical ID settlement, rollback, conflict tracking, and QueryClient scoped invalidations", async () => {
    harness = installWebDomHarness({ url: "http://localhost:3456/library", locale: "en-US" });
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/sync/pull")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              protocolVersion: 3,
              namespace: "ns_replica_test",
              hasMore: false,
              nextCursor: null,
              serverSeq: 1,
              entries: [],
              deletes: [],
              checksums: [],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });

    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      workspaceId: asWorkspaceId("ws_default"),
      principalKind: "user",
      tokenId: null,
      tokenName: "",
      userId: "usr_replica_1",
      scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
      visibleSpaces: [],
      effectiveSummary: {
        permission: "write",
        allowedSpaceIds: "*",
        includeDescendants: true,
        tagAllowlist: null,
        allowedEntityTypes: null,
        denyHardDelete: false,
      },
    });

    const invalidatedKeys: string[] = [];
    const invalidateSpy = spyOn(queryClient, "invalidateQueries").mockImplementation((filters) => {
      if (filters?.queryKey) invalidatedKeys.push(JSON.stringify(filters.queryKey));
      return Promise.resolve();
    });

    const ctxRef: { current: WebSyncActionsValue | null } = { current: null };
    const snapRef: { current: WebSyncSnapshotValue | null } = { current: null };
    function Probe() {
      const current = useWebSyncActions();
      const snapshotState = useWebSyncSnapshot();
      ctxRef.current = current;
      snapRef.current = snapshotState;
      return (
        <div data-testid="replica-probe">
          {snapshotState
            ? `opt=${snapshotState.replicaSnapshot.optimisticCount};ov=${snapshotState.replicaSnapshot.pendingOverlayCount};conf=${snapshotState.replicaSnapshot.conflictCount}`
            : "none"}
        </div>
      );
    }

    const handle = await renderWithApp(
      <WebSyncProvider client={client} queryClient={queryClient}>
        <Probe />
      </WebSyncProvider>,
      { container: harness.container, client, queryClient },
    );

    try {
      await waitForCondition(() => ctxRef.current !== null, {
        label: "WebSyncProvider exposes objectReplica context",
      });
      const ctx = ctxRef.current;
      if (!ctx) throw new Error("expected WebSyncActionsValue");
      const { objectReplica, runtime } = ctx;
      const spaceId = asSpaceId("spc_research");
      const tempDocId = asDocumentId("doc_tmp_local_1");
      const canonicalDocId = asDocumentId("doc_canonical_srv_1");

      // 1. Optimistic create writes to replicaStore and emits scoped invalidations
      invalidatedKeys.length = 0;
      await act(async () => {
        await objectReplica.optimisticCreate({
          entityType: "document",
          clientEntityId: tempDocId,
          spaceId,
          scopeRootType: "document",
          scopeRootId: tempDocId,
          data: {
            id: tempDocId,
            spaceId,
            title: "Optimistic Web Draft",
            contentMarkdown: "Draft body",
          },
        });
      });

      expect(snapRef.current?.replicaSnapshot.optimisticCount).toBe(1);
      expect(await runtime.replicaStore.getEntity("document", tempDocId)).not.toBeNull();
      expect(invalidatedKeys).toContain(JSON.stringify(inkadeQueryKeys.document(tempDocId)));
      expect(invalidatedKeys).toContain(JSON.stringify(inkadeQueryKeys.documentsPrefix()));

      // 2. Pending overlay updates merged view before settlement
      act(() => {
        objectReplica.applyPendingOverlay("document", tempDocId, { title: "Overlaid Draft Title" });
      });
      const overlayView = await objectReplica.readEntityWithOverlay<{ title: string }>("document", tempDocId);
      expect(overlayView?.hasPendingOverlay).toBe(true);
      expect(overlayView?.data.title).toBe("Overlaid Draft Title");

      // 3. Canonical ID settlement swaps temp ID to server canonical ID and invalidates both scopes
      invalidatedKeys.length = 0;
      await act(async () => {
        await objectReplica.settleCanonicalId({
          entityType: "document",
          clientEntityId: tempDocId,
          canonicalEntityId: canonicalDocId,
        });
      });
      expect(objectReplica.resolveEntityId("document", tempDocId)).toBe(canonicalDocId);
      expect(snapRef.current?.replicaSnapshot.optimisticCount).toBe(0);
      expect(snapRef.current?.replicaSnapshot.canonicalRedirects[`document:${tempDocId}`]).toBe(canonicalDocId);
      expect(await runtime.replicaStore.getEntity("document", tempDocId)).toBeNull();
      expect(await runtime.replicaStore.getEntity("document", canonicalDocId)).not.toBeNull();
      const settledView = await objectReplica.readEntityWithOverlay<{ title: string }>("document", tempDocId);
      expect(settledView?.resolvedEntityId).toBe(canonicalDocId);
      expect(settledView?.data.title).toBe("Overlaid Draft Title");
      expect(invalidatedKeys).toContain(JSON.stringify(inkadeQueryKeys.document(tempDocId)));
      expect(invalidatedKeys).toContain(JSON.stringify(inkadeQueryKeys.document(canonicalDocId)));

      // 4. Rollback removes optimistic entity & pending overlay cleanly
      const rollbackDocId = asDocumentId("doc_tmp_rollback_2");
      await act(async () => {
        await objectReplica.optimisticCreate({
          entityType: "document",
          clientEntityId: rollbackDocId,
          spaceId,
          data: { id: rollbackDocId, spaceId, title: "Will Roll Back" },
        });
      });
      expect(snapRef.current?.replicaSnapshot.optimisticCount).toBe(1);
      invalidatedKeys.length = 0;
      await act(async () => {
        await objectReplica.rollbackOptimistic("document", rollbackDocId);
      });
      expect(snapRef.current?.replicaSnapshot.optimisticCount).toBe(0);
      expect(await runtime.replicaStore.getEntity("document", rollbackDocId)).toBeNull();
      expect(invalidatedKeys).toContain(JSON.stringify(inkadeQueryKeys.document(rollbackDocId)));

      // 5. Conflict tracking & resolution + replicaStore delta automatic propagation
      act(() => {
        objectReplica.recordConflict({
          entityType: "document",
          entityId: canonicalDocId,
          mutationId: "mut_conflict_1",
          reason: "Overlapping edit detected",
          detectedAt: "2026-12-10T01:00:00.000Z",
        });
      });
      expect(snapRef.current?.replicaSnapshot.conflictCount).toBe(1);
      expect((await objectReplica.readEntityWithOverlay("document", canonicalDocId))?.hasConflict).toBe(true);

      act(() => {
        expect(objectReplica.resolveConflict("document", canonicalDocId)).toBe(true);
      });
      expect(snapRef.current?.replicaSnapshot.conflictCount).toBe(0);

      invalidatedKeys.length = 0;
      await act(async () => {
        await runtime.replicaStore.applyEntriesMonotonic([
          {
            key: `document:${canonicalDocId}`,
            entityType: "document",
            entityId: canonicalDocId,
            spaceId,
            scopeRootType: "document",
            scopeRootId: canonicalDocId,
            syncSeq: 5,
            version: 3,
            updatedAt: "2026-12-10T02:00:00.000Z",
            data: { id: canonicalDocId, spaceId, title: "Server Synced Delta" },
          },
        ]);
      });
      expect(invalidatedKeys).toContain(JSON.stringify(inkadeQueryKeys.document(canonicalDocId)));
    } finally {
      invalidateSpy.mockRestore();
      await handle.unmount();
    }
  });

  it("[P1-3 & P1-6] unmounts WebSyncProvider invalidationSink cleanly, invalidates prefixes on selfHealReset, and enforces offline token_revoked physical purge", async () => {
    harness = installWebDomHarness({ url: "http://localhost:3456/library", locale: "en-US" });
    setStoredBearerToken("ink_offline_revoked_user");
    const scope = "http://localhost:3456";
    const emergencyKey = `inkade:doc-emergency-draft:v1:${scope}:doc_offline_secret`;
    harness.window.localStorage.setItem(
      emergencyKey,
      JSON.stringify({ documentId: "doc_offline_secret", contentMarkdown: "secret", updatedAt: "2026-12-10T00:00:00.000Z" }),
    );

    let triggerRevoke = false;
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/sync/pull")) {
        if (triggerRevoke) {
          return Promise.resolve(
            new Response(JSON.stringify({ error: { code: "TOKEN_REVOKED", message: "Revoked offline" } }), {
              status: 401,
              headers: { "content-type": "application/json" },
            }),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              protocolVersion: 3,
              namespace: "ns_replica_p13_p16",
              hasMore: false,
              nextCursor: null,
              serverSeq: 1,
              entries: [],
              deletes: [],
              checksums: [],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.reject(new TypeError("Offline network unreachable"));
    });

    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      workspaceId: asWorkspaceId("ws_default"),
      principalKind: "user",
      tokenId: null,
      tokenName: "",
      userId: "usr_offline_revoked",
      scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
      visibleSpaces: [],
      effectiveSummary: {
        permission: "write",
        allowedSpaceIds: "*",
        includeDescendants: true,
        tagAllowlist: null,
        allowedEntityTypes: null,
        denyHardDelete: false,
        allowGovernanceMutation: false,
      },
    });

    const invalidatedKeys: string[] = [];
    const invalidateSpy = spyOn(queryClient, "invalidateQueries").mockImplementation(
      (filters?: { readonly queryKey?: readonly unknown[] }) => {
        if (filters?.queryKey) invalidatedKeys.push(JSON.stringify(filters.queryKey));
        return Promise.resolve();
      },
    );

    const ctxRef: { current: WebSyncActionsValue | null } = { current: null };
    function Probe() {
      ctxRef.current = useWebSyncActions();
      return null;
    }

    const handle = await renderWithApp(
      <WebSyncProvider client={client} queryClient={queryClient}>
        <Probe />
      </WebSyncProvider>,
      { container: harness.container, client, queryClient },
    );

    const runtime = ctxRef.current!.runtime;
    try {
      await waitForCondition(() => runtime.engine.getState().phase !== "bootstrapping", {
        label: "runtime started",
      });

      // P1-6: selfHealReset() invalidates document/task/project/custom-object prefixes
      invalidatedKeys.length = 0;
      await act(async () => {
        await runtime.replicaStore.selfHealReset();
      });
      expect(invalidatedKeys).toContain(JSON.stringify(inkadeQueryKeys.documentsPrefix()));
      expect(invalidatedKeys).toContain(JSON.stringify(inkadeQueryKeys.tasksPrefix()));
      expect(invalidatedKeys).toContain(JSON.stringify(inkadeQueryKeys.projectsPrefix()));
      expect(invalidatedKeys).toContain(JSON.stringify(queryCollectionKey("custom-object")));

      // P1-3b: offline SyncEngine token_revoked forces physical wipe even without whoami refetch
      triggerRevoke = true;
      await act(async () => {
        await runtime.engine.syncNow().catch(() => undefined);
      });
      await waitForCondition(
        () =>
          harness!.window.localStorage.getItem(TOKEN_STORAGE_KEY) === null &&
          harness!.window.localStorage.getItem(emergencyKey) === null &&
          new SyncNamespaceRegistry({ storage: harness!.window.localStorage }).listKnownNamespaces().length === 0,
        { label: "offline SyncEngine token_revoked physically wipes storage" },
      );
    } finally {
      invalidateSpy.mockRestore();
      await handle.unmount();
    }

    // P1-3a: after unmount, ObjectReplicaController invalidationSink is detached (0 leaked QueryClient calls)
    invalidatedKeys.length = 0;
    const postUnmountSpy = spyOn(queryClient, "invalidateQueries").mockImplementation(
      (filters?: { readonly queryKey?: readonly unknown[] }) => {
        if (filters?.queryKey) invalidatedKeys.push(JSON.stringify(filters.queryKey));
        return Promise.resolve();
      },
    );
    try {
      runtime.objectReplica.handleReplicaChange({
        upserts: [{ entityType: "task", entityId: "tsk_post_unmount" }],
      });
      expect(invalidatedKeys).toEqual([]);
    } finally {
      postUnmountSpy.mockRestore();
    }
  });
});
