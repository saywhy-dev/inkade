import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { asDocumentId, asSpaceId, asWorkspaceId, SYNC_WIRE_PROTOCOL_VERSION } from "@inkade/core";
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

describe("Web ObjectReplicaController canonical alias, conflict telemetry & scoped invalidations", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    sessionConnectivityStore.resetForTests();
    resetWebSessionLifecycleForTests();
    harness?.cleanup();
    harness = null;
  });

  it("tracks conflict telemetry and canonical aliases while invalidating scoped QueryClient keys", async () => {
    harness = installWebDomHarness({ url: "http://localhost:3456/library", locale: "en-US" });
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/sync/pull")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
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
            ? `conf=${snapshotState.replicaSnapshot.conflictCount};redirs=${Object.keys(snapshotState.replicaSnapshot.canonicalRedirects).length}`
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

      // 1. Outbox aliases ingest canonical redirects without optimistic business state.
      invalidatedKeys.length = 0;
      await act(async () => {
        await runtime.outboxStore.putAlias("document", tempDocId, canonicalDocId);
        await objectReplica.refreshFromStores();
      });
      expect(objectReplica.resolveEntityId("document", tempDocId)).toBe(canonicalDocId);
      expect(snapRef.current?.replicaSnapshot.canonicalRedirects[`document:${tempDocId}`]).toBe(
        canonicalDocId,
      );

      // 2. Conflict telemetry normalizes through the canonical alias and invalidates its scope.
      invalidatedKeys.length = 0;
      act(() => {
        objectReplica.recordConflict({
          entityType: "document",
          entityId: tempDocId,
          mutationId: "mut_conflict_1",
          reason: "Overlapping edit detected",
          detectedAt: "2026-12-10T01:00:00.000Z",
        });
      });
      expect(snapRef.current?.replicaSnapshot.conflictCount).toBe(1);
      expect(objectReplica.listConflicts("document")[0]?.entityId).toBe(canonicalDocId);
      expect(invalidatedKeys).toContain(JSON.stringify(inkadeQueryKeys.document(canonicalDocId)));

      // 3. Conflict resolution follows canonical aliases and clears telemetry.
      act(() => {
        expect(objectReplica.resolveConflict("document", tempDocId)).toBe(true);
      });
      expect(snapRef.current?.replicaSnapshot.conflictCount).toBe(0);
      expect(objectReplica.listConflicts("document")).toHaveLength(0);

      // 4. Conflicts produced by outbox state carry the canonical ID and message fallback.
      invalidatedKeys.length = 0;
      await act(async () => {
        await runtime.outboxStore.enqueue({
          mutationId: "mut_conflict_outbox",
          clientId: "cli_web_replica",
          clientSeq: 1,
          partitionKey: "doc",
          dependsOn: [],
          status: "conflict",
          retryCount: 1,
          nextRetryAt: 0,
          createdAt: "2026-12-10T01:10:00.000Z",
          updatedAt: "2026-12-10T01:11:00.000Z",
          lastErrorMessage: "Outbox conflict",
          op: {
            op: "object.patch",
            entityType: "document",
            entityId: canonicalDocId,
            patch: { title: "Conflict" },
          },
          groupId: null,
          derivedFromMutationId: null,
          sentContentSnapshot: null,
          lastErrorCode: null,
          conflictDetail: null,
        });
        await objectReplica.refreshFromStores();
      });
      expect(snapRef.current?.replicaSnapshot.conflictCount).toBe(1);
      expect(objectReplica.listConflicts("document")[0]?.reason).toBe("Outbox conflict");
      expect(objectReplica.listConflicts("document")[0]?.entityId).toBe(canonicalDocId);

      // 5. Replica deltas from the observed store still invalidate scoped keys.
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
              protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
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
