import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  CORE_ENTITY_TYPES,
  type OutlineNode,
} from "@inkade/core";
import {
  buildReplicaEntityRecord,
  isRealtimeReplicaFresh,
  SyncEngineProvider,
  useOptionalSyncEngine,
  type SyncEngineContextValue,
} from "@inkade/client-runtime";
import { MemoryOutboxStore, MemoryReplicaStore, type SyncEngine } from "@inkade/sync-engine";
import { act, createElement, useCallback, useState } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestNode,
  makeTestSpace,
  WEB_TEST_ISO,
} from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { inkadeNotifier, type UndoToastActionOptions } from "./notifier.ts";
import { resolveNewDocWorkspaceScope } from "./new-doc-draft.ts";
import {
  readStoredEmergencyOutlineOps,
  recordEmergencyOutlineOps,
  useOutlineEmergencyRecovery,
} from "./unload-draft-persistence.ts";
import { useDocumentSplitAndPromote } from "./useDocumentSplitAndPromote.tsx";
import { resetWebDraftSafetyControllersForTesting } from "./web-draft-safety-store.ts";

function createFreshOnlineEngine(): SyncEngine {
  const state = {
    online: true,
    bootstrapComplete: true,
    phase: "idle" as const,
    lastSeq: 1,
    lastSyncAt: WEB_TEST_ISO,
    protocolMismatchBlocked: false,
    protocolMismatch: null,
  };
  return {
    getState: () => state,
    subscribe: () => () => undefined,
  } as unknown as SyncEngine;
}

describe("useDocumentSplitAndPromote undo authority", () => {
  let harness: WebDomHarness | null = null;
  let origWithUndo: typeof inkadeNotifier.withUndo | null = null;

  afterEach(() => {
    if (origWithUndo) {
      inkadeNotifier.withUndo = origWithUndo;
      origWithUndo = null;
    }
    harness?.cleanup();
    harness = null;
  });

  it("reads authoritative server outline nodes on undo even when fresh replicaStore lags behind REST promote", async () => {
    harness = installWebDomHarness({ url: "http://localhost/docs/doc_outline", locale: "en-US" });
    const space = makeTestSpace();
    const outlineDocId = asDocumentId("doc_outline_promote");
    const promotedArticle = makeTestDoc({
      id: asDocumentId("doc_promoted_article"),
      spaceId: space.id,
      title: "Promoted Idea",
    });
    const staleNode = makeTestNode({
      id: asOutlineNodeId("nod_promote_root"),
      documentId: outlineDocId,
      contentMarkdown: "Promoted Idea",
      contentText: "Promoted Idea",
    });
    const updatedServerNode: OutlineNode = {
      ...staleNode,
      contentMarkdown: "Promoted Idea [[Promoted Idea]]",
      contentText: "Promoted Idea Promoted Idea",
    };

    const replicaStore = new MemoryReplicaStore("ns_promote_undo");
    const outboxStore = new MemoryOutboxStore("ns_promote_undo");
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord(CORE_ENTITY_TYPES.byKey.OutlineNode, staleNode.id, staleNode, {
        scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
        scopeRootId: outlineDocId,
        updatedAt: WEB_TEST_ISO,
        optimistic: false,
      }),
    ]);

    let capturedUndo: (() => Promise<void> | void) | null = null;
    const savedWithUndo = inkadeNotifier.withUndo.bind(inkadeNotifier);
    origWithUndo = savedWithUndo;
    inkadeNotifier.withUndo = (opts: UndoToastActionOptions) => {
      capturedUndo = opts.onUndo;
      return "toast_promote_1";
    };

    const callOrder: string[] = [];
    const updatedMarkdowns: Array<string | null> = [];
    const client = createTestInkadeClient();
    client.outlineNodes.promote = () => {
      callOrder.push("promote");
      return Promise.resolve({
        article: promotedArticle,
        updatedNode: updatedServerNode,
      } as Awaited<ReturnType<typeof client.outlineNodes.promote>>);
    };
    client.outlineNodes.list = () => {
      callOrder.push("list");
      return Promise.resolve([updatedServerNode]);
    };
    client.outlineNodes.update = (_id, input) => {
      callOrder.push("update");
      updatedMarkdowns.push(input.contentMarkdown ?? null);
      return Promise.resolve(staleNode);
    };
    client.documents.trash = () => {
      callOrder.push("trash");
      return Promise.resolve(promotedArticle);
    };

    let triggerPromote: (() => Promise<unknown>) | null = null;
    let capturedSyncCtx: SyncEngineContextValue | null = null;
    function PromoteProbe() {
      const syncCtx = useOptionalSyncEngine();
      capturedSyncCtx = syncCtx;
      const { promoteOutlineNode } = useDocumentSplitAndPromote([space]);
      triggerPromote = () =>
        promoteOutlineNode({
          documentId: outlineDocId,
          rootNode: staleNode,
          subtree: [staleNode],
          preferredSpaceId: space.id,
        });
      return createElement("div", { "data-testid": "promote-probe" }, "ready");
    }

    const rendered = await renderWithApp(
      createElement(SyncEngineProvider, {
        engine: createFreshOnlineEngine(),
        outboxStore,
        replicaStore,
        children: createElement(PromoteProbe),
      }),
      { client, container: harness.container, queryClient: createTestQueryClient() },
    );

    try {
      expect(capturedSyncCtx).not.toBeNull();
      act(() => {
        capturedSyncCtx!.realtimeFreshness?.setRealtimeConnected(true);
      });
      expect(isRealtimeReplicaFresh(capturedSyncCtx)).toBe(true);
      expect(triggerPromote).not.toBeNull();
      await act(async () => {
        await triggerPromote!();
      });
      expect(capturedUndo).not.toBeNull();

      await act(async () => {
        await capturedUndo!();
      });

      expect(callOrder).toEqual(["promote", "list", "update", "trash"]);
      expect(updatedMarkdowns).toEqual(["Promoted Idea"]);
    } finally {
      await rendered.unmount();
    }
  });

  it("useOutlineEmergencyRecovery reads authoritative server outline nodes online even when fresh replicaStore lags behind pagehide keepalive POST", async () => {
    harness = installWebDomHarness({ url: "http://localhost/docs/doc_outline_keepalive", locale: "en-US" });
    resetWebDraftSafetyControllersForTesting();
    const docId = asDocumentId("doc_outline_keepalive");
    const existingNode = makeTestNode({
      id: asOutlineNodeId("nod_existing_1"),
      documentId: docId,
      contentMarkdown: "Existing bullet",
      orderKey: "a0",
    });
    const keepaliveCreatedNode = makeTestNode({
      id: asOutlineNodeId("nod_server_created_2"),
      documentId: docId,
      contentMarkdown: "Created via keepalive before reload",
      orderKey: "a1",
    });

    // ReplicaStore is fresh & online, but still only holds pre-keepalive existingNode
    const replicaStore = new MemoryReplicaStore("ns_outline_recovery");
    const docRecord = makeTestDoc({ id: docId, kind: "outline" });
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord(CORE_ENTITY_TYPES.byKey.Document, docId, docRecord, {
        scopeRootType: CORE_ENTITY_TYPES.byKey.Space,
        scopeRootId: docRecord.spaceId,
        updatedAt: WEB_TEST_ISO,
        optimistic: false,
      }),
      buildReplicaEntityRecord(CORE_ENTITY_TYPES.byKey.OutlineNode, existingNode.id, existingNode, {
        scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
        scopeRootId: docId,
        updatedAt: WEB_TEST_ISO,
        optimistic: false,
      }),
    ]);
    const outboxStore = new MemoryOutboxStore("ns_outline_recovery");

    let listCalls = 0;
    let batchCalls = 0;
    const appliedSnapshots: (readonly OutlineNode[])[] = [];
    const client = createTestInkadeClient();
    client.outlineNodes.list = () => {
      listCalls += 1;
      // Authoritative server ALREADY committed the keepalive POST
      return Promise.resolve([existingNode, keepaliveCreatedNode]);
    };
    client.outlineNodes.batch = () => {
      batchCalls += 1;
      return Promise.resolve({
        documentId: docId,
        tempIdMap: {},
        created: [],
        updated: [],
        moved: [],
        deletedIds: [],
        nodes: [existingNode, keepaliveCreatedNode],
      });
    };
    const scope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);

    // Record pending emergency create op captured at pagehide
    recordEmergencyOutlineOps(
      scope,
      docId,
      [
        {
          op: "create",
          tempId: "tmp_keepalive_1",
          parentNodeId: null,
          afterNodeId: existingNode.id,
          contentMarkdown: "Created via keepalive before reload",
        },
      ],
      [existingNode],
    );
    expect(readStoredEmergencyOutlineOps(scope, docId)?.operations).toHaveLength(1);

    const initialNodes: readonly OutlineNode[] = [existingNode];
    let capturedSyncCtx: SyncEngineContextValue | null = null;
    let setReadyState: ((next: boolean) => void) | null = null;
    function RecoveryProbe() {
      const [ready, setReady] = useState(false);
      setReadyState = setReady;
      capturedSyncCtx = useOptionalSyncEngine();
      const applyNodesToCache = useCallback((next: readonly OutlineNode[]) => {
        appliedSnapshots.push(next);
      }, []);
      useOutlineEmergencyRecovery({
        documentId: docId,
        loadedNodes: initialNodes,
        isFetching: !ready,
        applyNodesToCache,
      });
      return createElement("div", { "data-testid": "recovery-probe" }, ready ? "ready" : "loading");
    }

    const queryClient = createTestQueryClient();
    const engine = createFreshOnlineEngine();
    const rendered = await renderWithApp(
      createElement(SyncEngineProvider, {
        engine,
        outboxStore,
        replicaStore,
        children: createElement(RecoveryProbe),
      }),
      { client, container: harness.container, queryClient },
    );

    try {
      expect(capturedSyncCtx).not.toBeNull();
      act(() => {
        capturedSyncCtx!.realtimeFreshness?.setRealtimeConnected(true);
      });
      expect(isRealtimeReplicaFresh(capturedSyncCtx)).toBe(true);
      expect(listCalls).toBe(0);

      act(() => {
        setReadyState?.(true);
      });
      await waitForCondition(
        () => listCalls >= 1 && readStoredEmergencyOutlineOps(scope, docId) === null,
        { label: "online recovery checks authoritative server list and clears committed emergency ops" },
      );
      expect(listCalls).toBe(1);
      expect(batchCalls).toBe(0);
      expect(appliedSnapshots.at(-1)?.map((n) => n.id)).toEqual([
        existingNode.id,
        keepaliveCreatedNode.id,
      ]);
    } finally {
      await rendered.unmount();
      resetWebDraftSafetyControllersForTesting();
    }
  });
});
