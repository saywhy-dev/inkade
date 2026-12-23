import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asLinkId,
  asOutlineNodeId,
  asTaskId,
  CORE_ENTITY_TYPES,
  type EntityLinkRecord,
} from "@inkade/core";
import { InkadeApiError, inkadeQueryKeys, type InkadeClient } from "@inkade/sdk";
import {
  buildReplicaEntityRecord,
  SyncEngineProvider,
  type SyncRealtimeFreshnessController,
  type SyncReplicaQueryContext,
} from "@inkade/client-runtime";
import { MemoryOutboxStore, MemoryReplicaStore, SyncEngine } from "@inkade/sync-engine";
import { act, createElement } from "react";
import { BacklinksPanel } from "../features/docs/BacklinksPanel.tsx";
import { useLibraryHighlightInsert } from "../features/library/hooks/useLibraryHighlightInsert.ts";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestComment,
  makeTestDoc,
  makeTestNode,
  makeTestTask,
  WEB_TEST_ISO,
} from "../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../test-utils/render-with-app.tsx";
import {
  readDocumentReplicaFirst,
  readOutlineNodesReplicaFirst,
  readTaskReplicaFirst,
} from "./replica-read-helpers.ts";

function createFreshnessController(connected: boolean): SyncRealtimeFreshnessController {
  return {
    getSnapshot: () => ({ realtimeConnected: connected, pendingCatchupPull: false }),
    subscribe: () => () => undefined,
    setRealtimeConnected: () => undefined,
    setPendingCatchupPull: () => undefined,
    markCatchupPending: () => undefined,
    requestCatchupPull: () => undefined,
    onEngineState: () => undefined,
    onHydrationSettled: () => undefined,
    reset: () => undefined,
  };
}

function createFakeEngine(args: {
  readonly online: boolean;
  readonly bootstrapComplete: boolean;
}): SyncEngine {
  return {
    getState: () => ({
      online: args.online,
      bootstrapComplete: args.bootstrapComplete,
      phase: args.online ? "idle" : "offline",
      protocolMismatchBlocked: false,
      protocolMismatch: null,
    }),
    subscribe: () => () => undefined,
  } as unknown as SyncEngine;
}

describe("replica-read-helpers", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("serves document, outline nodes, and task from fresh or offline replica without REST calls", async () => {
    const replicaStore = new MemoryReplicaStore("ns_replica_helpers_1");
    const doc = makeTestDoc({ id: asDocumentId("doc_rf_1"), title: "Replica Doc", contentMarkdown: "local body" });
    const node = makeTestNode({ id: asOutlineNodeId("nod_rf_1"), documentId: doc.id, contentText: "Replica bullet" });
    const task = makeTestTask({ id: asTaskId("tsk_rf_1"), title: "Replica Task" });

    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord(CORE_ENTITY_TYPES.byKey.Document, doc.id, doc, {
        spaceId: doc.spaceId,
        version: doc.version,
        updatedAt: WEB_TEST_ISO,
        optimistic: false,
      }),
      buildReplicaEntityRecord(CORE_ENTITY_TYPES.byKey.OutlineNode, node.id, node, {
        scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
        scopeRootId: doc.id,
        updatedAt: WEB_TEST_ISO,
        optimistic: false,
      }),
      buildReplicaEntityRecord(CORE_ENTITY_TYPES.byKey.Task, task.id, task, {
        spaceId: task.spaceId,
        version: task.version,
        updatedAt: WEB_TEST_ISO,
        optimistic: false,
      }),
    ]);

    let docCalls = 0;
    let nodeCalls = 0;
    let taskCalls = 0;
    const client = createTestInkadeClient();
    client.documents.get = () => {
      docCalls += 1;
      return Promise.reject(new Error("Should not call documents.get"));
    };
    client.outlineNodes.list = () => {
      nodeCalls += 1;
      return Promise.reject(new Error("Should not call outlineNodes.list"));
    };
    client.tasks.get = () => {
      taskCalls += 1;
      return Promise.reject(new Error("Should not call tasks.get"));
    };

    const freshCtx: SyncReplicaQueryContext = {
      engine: createFakeEngine({ online: true, bootstrapComplete: true }),
      replicaStore,
      outboxStore: new MemoryOutboxStore("ns_replica_helpers_1"),
      realtimeFreshness: createFreshnessController(true),
    };
    expect((await readDocumentReplicaFirst({ client, documentId: doc.id, syncCtx: freshCtx })).title).toBe("Replica Doc");
    expect((await readOutlineNodesReplicaFirst({ client, documentId: doc.id, syncCtx: freshCtx }))[0]?.id).toBe(node.id);
    expect((await readTaskReplicaFirst({ client, taskId: task.id, syncCtx: freshCtx })).title).toBe("Replica Task");

    const offlineCtx: SyncReplicaQueryContext = {
      engine: createFakeEngine({ online: false, bootstrapComplete: false }),
      replicaStore,
      outboxStore: new MemoryOutboxStore("ns_replica_helpers_1"),
    };
    expect((await readDocumentReplicaFirst({ client, documentId: doc.id, syncCtx: offlineCtx })).title).toBe("Replica Doc");
    expect((await readOutlineNodesReplicaFirst({ client, documentId: doc.id, syncCtx: offlineCtx }))[0]?.id).toBe(node.id);
    expect((await readTaskReplicaFirst({ client, taskId: task.id, syncCtx: offlineCtx })).title).toBe("Replica Task");

    expect(docCalls).toBe(0);
    expect(nodeCalls).toBe(0);
    expect(taskCalls).toBe(0);
  });

  it("falls back to REST when outline parent doc is absent online, seeds doc cache, and preserves 404 errors", async () => {
    const replicaStore = new MemoryReplicaStore("ns_replica_helpers_2");
    const docId = asDocumentId("doc_remote_only");
    const remoteNode = makeTestNode({ id: asOutlineNodeId("nod_remote_1"), documentId: docId });
    const remoteDoc = makeTestDoc({ id: docId, title: "Remote Doc" });
    const queryClient = createTestQueryClient();
    const client = createTestInkadeClient();

    let nodeCalls = 0;
    client.outlineNodes.list = () => {
      nodeCalls += 1;
      return Promise.resolve([remoteNode]);
    };
    client.documents.get = (id) =>
      id === docId
        ? Promise.resolve(remoteDoc)
        : Promise.reject(new InkadeApiError(404, "NOT_FOUND", "Document missing"));

    const freshCtx: SyncReplicaQueryContext = {
      engine: createFakeEngine({ online: true, bootstrapComplete: true }),
      replicaStore,
      outboxStore: new MemoryOutboxStore("ns_replica_helpers_2"),
      realtimeFreshness: createFreshnessController(true),
    };

    const nodes = await readOutlineNodesReplicaFirst({ client, documentId: docId, syncCtx: freshCtx });
    expect(nodes).toEqual([remoteNode]);
    expect(nodeCalls).toBe(1);

    const fetched = await readDocumentReplicaFirst({ client, documentId: docId, syncCtx: freshCtx, queryClient });
    expect(fetched.title).toBe("Remote Doc");
    expect(queryClient.getQueryData(inkadeQueryKeys.document(docId))).toEqual(remoteDoc);

    let missingDocErr: unknown = null;
    try {
      await readDocumentReplicaFirst({ client, documentId: asDocumentId("doc_missing"), syncCtx: freshCtx });
    } catch (err) {
      missingDocErr = err;
    }
    expect(missingDocErr).toMatchObject({ status: 404 });
  });

  it("BacklinksPanel reads from replica while direct REST RMW useLibraryHighlightInsert uses authoritative server doc", async () => {
    harness = installWebDomHarness({ url: "http://localhost/docs/doc_target", locale: "en-US" });
    const replicaStore = new MemoryReplicaStore("ns_replica_callers");
    const outboxStore = new MemoryOutboxStore("ns_replica_callers");
    const outlineDoc = makeTestDoc({
      id: asDocumentId("doc_outline_replica"),
      kind: "outline",
      title: "Replica Outline",
      contentMarkdown: "",
    });
    const staleReplicaArticleDoc = makeTestDoc({
      id: asDocumentId("doc_article_replica"),
      kind: "article",
      title: "Target Article",
      contentMarkdown: "# Target Article\n\nStale replica paragraph.",
      version: 1,
    });
    const serverArticleDoc = makeTestDoc({
      id: staleReplicaArticleDoc.id,
      kind: "article",
      title: "Target Article",
      contentMarkdown: "# Target Article\n\nAuthoritative server paragraph.",
      version: 3,
    });
    const nodeId = asOutlineNodeId("nod_rep_backlink");
    const outlineNode = makeTestNode({
      id: nodeId,
      documentId: outlineDoc.id,
      contentMarkdown: "Bullet referencing [[Target]]",
      contentText: "Bullet referencing Target",
    });

    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord(CORE_ENTITY_TYPES.byKey.Document, outlineDoc.id, outlineDoc, {
        spaceId: outlineDoc.spaceId,
        version: outlineDoc.version,
        updatedAt: WEB_TEST_ISO,
        optimistic: false,
      }),
      buildReplicaEntityRecord(CORE_ENTITY_TYPES.byKey.Document, staleReplicaArticleDoc.id, staleReplicaArticleDoc, {
        spaceId: staleReplicaArticleDoc.spaceId,
        version: staleReplicaArticleDoc.version,
        updatedAt: WEB_TEST_ISO,
        optimistic: false,
      }),
      buildReplicaEntityRecord(CORE_ENTITY_TYPES.byKey.OutlineNode, outlineNode.id, outlineNode, {
        scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
        scopeRootId: outlineDoc.id,
        updatedAt: WEB_TEST_ISO,
        optimistic: false,
      }),
    ]);

    let outlineListCalls = 0;
    let docGetCalls = 0;
    const patchedVersions: number[] = [];
    const client: InkadeClient = createTestInkadeClient();
    client.outlineNodes.list = () => {
      outlineListCalls += 1;
      return Promise.resolve([]);
    };
    client.documents.get = () => {
      docGetCalls += 1;
      return Promise.resolve(serverArticleDoc);
    };
    client.documents.list = () => Promise.resolve([serverArticleDoc]);
    client.documents.patchSection = (_id, input) => {
      if (input.expectedVersion !== undefined) patchedVersions.push(input.expectedVersion);
      return Promise.resolve({ ...serverArticleDoc, version: 4 });
    };

    const offlineEngine = createFakeEngine({ online: false, bootstrapComplete: true });
    const links: EntityLinkRecord[] = [
      {
        id: asLinkId("lnk_rep_1"),
        workspaceId: outlineDoc.workspaceId,
        srcType: "outline_node",
        srcId: nodeId,
        srcSpaceId: outlineDoc.spaceId,
        dstType: "document",
        dstId: serverArticleDoc.id,
        dstSpaceId: serverArticleDoc.spaceId,
        dstUnresolvedKey: null,
        relationKind: "wikilink",
        anchor: { anchorText: "Target", contextSnippet: "Bullet", nodeId },
        reanchorStatus: "anchored",
        version: 1,
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
      },
    ];

    let triggerInsert: (() => Promise<void>) | null = null;
    function HighlightInsertProbe() {
      const hook = useLibraryHighlightInsert({
        selectedItems: [
          {
            ...makeTestComment({ bodyMarkdown: "Key takeaway" }),
            targetTitle: "Source Clip",
          },
        ],
        canWrite: true,
      });
      triggerInsert = async () => {
        hook.setTargetDocId(serverArticleDoc.id);
        await act(async () => {
          await hook.handleInsert();
        });
      };
      return createElement("button", {
        "data-testid": "insert-highlight",
        onClick: () => {
          hook.setTargetDocId(serverArticleDoc.id);
        },
      }, "ready");
    }

    const rendered = await renderWithApp(
      createElement(SyncEngineProvider, {
        engine: offlineEngine,
        outboxStore,
        replicaStore,
        children: [
          createElement(BacklinksPanel, {
            key: "backlinks",
            links,
            onNavigate: () => undefined,
            sourceDocuments: [outlineDoc],
          }),
          createElement(HighlightInsertProbe, { key: "highlight" }),
        ],
      }),
      { client, container: harness.container, queryClient: createTestQueryClient() },
    );

    try {
      await waitForCondition(
        () => harness!.container.textContent?.includes("Bullet referencing Target") ?? false,
        { label: "BacklinksPanel renders replica outline node" },
      );
      expect(outlineListCalls).toBe(0);

      await act(async () => {
        harness!.container.querySelector<HTMLButtonElement>('[data-testid="insert-highlight"]')!.click();
        await Promise.resolve();
      });
      expect(triggerInsert).not.toBeNull();
      await triggerInsert!();
      expect(docGetCalls).toBe(1);
      expect(patchedVersions).toEqual([3]);
    } finally {
      await rendered.unmount();
    }
  });
});
