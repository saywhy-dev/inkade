import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId, asWorkspaceId, type DocumentRecord } from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { act } from "react";
import {
  readStoredNewDocDraft,
  resolveNewDocWorkspaceScope,
} from "../shell/new-doc-draft.ts";
import {
  deriveDeterministicDraftDocumentId,
  drainPendingNewDocCrashSnapshotsToOutbox,
} from "../shell/new-doc-offline-queue.ts";
import type { SyncMutationOp } from "@inkade/core";
import type { SyncEngine } from "@inkade/sync-engine";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc, makeTestSpace } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { useDocumentDetailState, type DocumentDetailState } from "./useDocumentDetailState.ts";

describe("useDocumentDetailState ensureMaterializedDoc single-flight & offline queueing", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  function seedBaseQueries(queryClient: ReturnType<typeof createTestQueryClient>) {
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalKind: "user",
      workspaceId: asWorkspaceId("ws_default"),
      scope: { permission: "admin", spaceIds: null, denyHardDelete: false },
    });
    queryClient.setQueryData(inkadeQueryKeys.preferences(), {
      theme: "system",
      layout: { showFormatBar: true },
    });
    queryClient.setQueryData(inkadeQueryKeys.templates("article"), []);
    queryClient.setQueryData(
      inkadeQueryKeys.propertySchemas({
        entityType: "document",
        scopeType: "space",
        scopeId: asSpaceId("spc_research"),
      }),
      [],
    );
    queryClient.setQueryData(inkadeQueryKeys.bridgeSessions({ status: "online" }), []);
  }

  it("deduplicates concurrent ensureMaterializedDoc calls through a single-flight lock", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const queryClient = createTestQueryClient();
    seedBaseQueries(queryClient);

    const space = makeTestSpace({ id: asSpaceId("spc_research"), slug: "research" });
    let createCalls = 0;
    let releaseCreate!: () => void;
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });

    const client = createTestInkadeClient();
    client.documents.create = async (input) => {
      createCalls += 1;
      await createGate;
      return makeTestDoc({
        id: asDocumentId("doc_mat_single_1"),
        spaceId: input.spaceId,
        title: input.title ?? "Untitled",
        contentMarkdown: input.contentMarkdown ?? "",
      });
    };

    let stateApi!: DocumentDetailState;
    function DraftProbe() {
      stateApi = useDocumentDetailState({
        isDraftRoute: true,
        draftSeed: { draftKey: "sf_draft_1", spaceId: space.id, kind: "article" },
        spaces: [space],
        workspaceDocs: [],
      });
      return <div />;
    }

    const handle = await renderWithApp(<DraftProbe />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      let results: Array<DocumentRecord | null> = [];
      await act(async () => {
        const p1 = stateApi.draft.ensureMaterializedDoc({
          title: "Single Flight Draft",
          contentMarkdown: "Draft body",
        });
        const p2 = stateApi.draft.ensureMaterializedDoc({
          title: "Single Flight Draft",
          contentMarkdown: "Draft body",
        });
        const p3 = stateApi.draft.ensureMaterializedDoc({
          title: "Single Flight Draft",
          contentMarkdown: "Draft body",
        });
        releaseCreate();
        results = await Promise.all([p1, p2, p3]);
      });

      expect(createCalls).toBe(1);
      expect(results[0]?.id).toBe(asDocumentId("doc_mat_single_1"));
      expect(results[1]?.id).toBe(asDocumentId("doc_mat_single_1"));
      expect(results[2]?.id).toBe(asDocumentId("doc_mat_single_1"));
    } finally {
      await handle.unmount();
    }
  });

  it("persists local snapshot and enqueues offline create mutation when offline or network fails", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.localStorage.setItem("inkade:auth-token", "tok_test_offline_draft");
    const queryClient = createTestQueryClient();
    seedBaseQueries(queryClient);

    const space = makeTestSpace({ id: asSpaceId("spc_research"), slug: "research" });
    const replayedInputs: Array<{ title: string; contentMarkdown?: string | undefined }> = [];
    const client = createTestInkadeClient();
    const offlineMode = true;
    client.documents.create = (input) => {
      if (offlineMode) {
        return Promise.reject(new TypeError("Failed to fetch"));
      }
      const resolvedTitle = input.title ?? "Untitled";
      replayedInputs.push({ title: resolvedTitle, contentMarkdown: input.contentMarkdown });
      return Promise.resolve(
        makeTestDoc({
          id: asDocumentId("doc_offline_synced"),
          spaceId: input.spaceId,
          title: resolvedTitle,
          contentMarkdown: input.contentMarkdown ?? "",
        }),
      );
    };

    let stateApi!: DocumentDetailState;
    function OfflineDraftProbe() {
      stateApi = useDocumentDetailState({
        isDraftRoute: true,
        draftSeed: { draftKey: "offline_draft_2", spaceId: space.id, kind: "article" },
        spaces: [space],
        workspaceDocs: [],
      });
      return <div />;
    }

    const handle = await renderWithApp(<OfflineDraftProbe />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      let materialized: DocumentRecord | null = makeTestDoc();
      await act(async () => {
        materialized = await stateApi.draft.ensureMaterializedDoc({
          title: "Offline Queued Note",
          contentMarkdown: "Preserved offline prose",
        });
      });

      expect(materialized).toBeNull();
      const scope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);
      const snapshot = readStoredNewDocDraft(scope, "offline_draft_2");
      expect(snapshot?.title).toBe("Offline Queued Note");
      expect(snapshot?.contentMarkdown).toBe("Preserved offline prose");

      // Once SyncEngine mounts, draining the crash snapshot hands it directly into Outbox with a deterministic ID
      const enqueuedOps: SyncMutationOp[] = [];
      const engine = {
        enqueueMutationWithProjection: (input: { readonly op: SyncMutationOp }) => {
          enqueuedOps.push(input.op);
          return Promise.resolve({ record: { mutationId: "mut_1" }, appliedEntities: [], deletedEntities: [] });
        },
      } as unknown as SyncEngine;
      const drained = await drainPendingNewDocCrashSnapshotsToOutbox(scope, engine);
      expect(drained).toBe(1);
      expect(enqueuedOps).toEqual([
        {
          op: "object.upsert",
          entityType: "document",
          entityId: deriveDeterministicDraftDocumentId("offline_draft_2"),
          payload: {
            spaceId: space.id,
            kind: "article",
            title: "Offline Queued Note",
            contentMarkdown: "# Offline Queued Note\n\nPreserved offline prose",
            tags: [],
          },
        },
      ]);
      expect(replayedInputs).toEqual([]);
    } finally {
      await handle.unmount();
    }
  });
});
