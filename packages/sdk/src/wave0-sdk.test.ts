import { afterEach, describe, expect, test } from "bun:test";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { act, createElement, useEffect } from "react";
import {
  asAttachmentId, asDocumentId, asHighlightId, asOutlineNodeId, asSpaceId, asWorkspaceId,
  type AttachmentRecord, type InkadeEvent, type InboxFeedResponse, type OutlineNode,
  type SpaceSummaryResponse, type WorkspaceTagEntry, type WorkspaceTagMeta,
} from "@inkade/core";
import {
  MemoryOutboxStore, MemoryReplicaStore, SingleTabLeaderElector, SyncEngine,
  type ReplicaSyncMeta,
} from "@inkade/sync-engine";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createInkadeClient } from "./client.ts";
import { ENTITY_INVALIDATION_DISPATCH } from "./entity-invalidation-dispatch.ts";
import { inkadeInvalidations } from "./query-invalidations.ts";
import { inkadeQueryKeys } from "./query-keys.ts";
import { InkadeSdkProvider, SyncEngineProvider, useInkadeTags } from "./react/index.ts";
import { readReplicaWorkspaceTags } from "./react/replica/replica-readers.ts";
import { readReplicaTasks } from "./react/replica/replica-tasks.ts";
import { applyInkadeEventToQueryCache } from "./react/realtime.ts";
import {
  FIXED_TEST_ISO,
  jsonResponse,
  makeTestDocument,
  makeTestEventBase,
} from "./test-helpers.ts";

interface CapturedRequest {
  readonly url: string;
  readonly method: string;
  readonly bodyText: string;
}

describe("Wave 0A SDK client, query keys, invalidations, and replica tasks", () => {
  test("client attachments.bindDocument, tags.*, spaces.getSummary, inbox.feed, and tasks.list(docId) call exact routes", async () => {
    const requests: CapturedRequest[] = [];
    const docId = asDocumentId("doc_sdk_1");
    const attId = asAttachmentId("att_sdk_1");
    const spcId = asSpaceId("spc_sdk_1");

    const mockFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      const bodyText = typeof init?.body === "string" ? init.body : "";
      requests.push({ url, method, bodyText });

      if (url.endsWith(`/api/v1/attachments/${attId}`) && method === "PATCH") {
        const att: AttachmentRecord = {
          id: attId,
          workspaceId: asWorkspaceId("ws_default"),
          documentId: docId,
          filename: "file.png",
          mimeType: "image/png",
          byteSize: 10,
          sha256: "abc",
          storageKey: "att_sdk_1",
          extractedText: "",
          createdAt: FIXED_TEST_ISO,
        };
        return Promise.resolve(jsonResponse({ attachment: att }));
      }
      if (url.endsWith("/api/v1/tags") && method === "GET") {
        const tags: WorkspaceTagEntry[] = [
          {
            workspaceId: asWorkspaceId("ws_default"),
            tagKey: "spec",
            displayName: "Spec",
            color: "#10b981",
            icon: "tag",
            description: "Specs",
            createdAt: FIXED_TEST_ISO,
            updatedAt: FIXED_TEST_ISO,
            count: 3,
          },
        ];
        return Promise.resolve(jsonResponse({ tags }));
      }
      if (url.includes("/api/v1/tags/") && method === "PATCH") {
        return Promise.resolve(
          jsonResponse({
            tag: {
              workspaceId: asWorkspaceId("ws_default"),
              tagKey: "spec-v2",
              displayName: "Spec V2",
              color: "#10b981",
              icon: null,
              description: "",
              createdAt: FIXED_TEST_ISO,
              updatedAt: FIXED_TEST_ISO,
              count: 3,
            },
            renamedFrom: "spec",
            affectedDocumentCount: 3,
          }),
        );
      }
      if (url.includes("/api/v1/tags/") && method === "DELETE") {
        return Promise.resolve(
          jsonResponse({ deleted: true, tag: "spec-v2", affectedDocumentCount: 3 }),
        );
      }
      if (url.endsWith(`/api/v1/spaces/${spcId}/summary`) && method === "GET") {
        const summary: SpaceSummaryResponse = {
          spaceId: spcId,
          documentCount: 4,
          openTaskCount: 2,
          completedTaskCount: 1,
          activeThreadCount: 1,
          waitingThreadCount: 0,
          openHighlightCount: 3,
          pinnedDocuments: [],
        };
        return Promise.resolve(jsonResponse(summary));
      }
      if (url.includes("/api/v1/inbox/feed") && method === "GET") {
        const feed: InboxFeedResponse = {
          items: [],
          nextCursor: null,
          counts: { total: 0, unread: 0, triage: 0, agent_update: 0, thread_waiting: 0, highlight_reply: 0 },
        };
        return Promise.resolve(jsonResponse(feed));
      }
      return Promise.resolve(jsonResponse({ tasks: [], total: 0, hasMore: false }));
    }) as typeof fetch;

    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:4311", fetch: mockFetch });

    const bound = await client.attachments.bindDocument(attId, docId);
    expect(bound.documentId).toBe(docId);

    const tagList = await client.tags.list();
    expect(tagList[0]?.tagKey).toBe("spec");

    const updatedTag = await client.tags.update("team/spec", { renameTo: "spec-v2", displayName: "Spec V2" });
    expect(updatedTag.renamedFrom).toBe("spec");

    const deletedTag = await client.tags.delete("team/spec");
    expect(deletedTag.deleted).toBe(true);

    const summary = await client.spaces.getSummary(spcId);
    expect(summary.openHighlightCount).toBe(3);

    const feed = await client.inbox.feed({ limit: 20, includeRead: true, kind: "thread_waiting" });
    expect(feed.counts.total).toBe(0);

    await client.tasks.list({ docId });

    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      `PATCH http://127.0.0.1:4311/api/v1/attachments/${attId}`,
      "GET http://127.0.0.1:4311/api/v1/tags",
      "PATCH http://127.0.0.1:4311/api/v1/tags/team%2Fspec",
      "DELETE http://127.0.0.1:4311/api/v1/tags/team%2Fspec",
      `GET http://127.0.0.1:4311/api/v1/spaces/${spcId}/summary`,
      "GET http://127.0.0.1:4311/api/v1/inbox/feed?limit=20&includeRead=true&kind=thread_waiting",
      `GET http://127.0.0.1:4311/api/v1/tasks?docId=${docId}`,
    ]);
    expect(JSON.parse(requests[0]!.bodyText)).toEqual({ documentId: docId });
  });

  test("workspace_tag SSE invalidation matches tagsChanged mutation contract and attachmentBound targets document", () => {
    const evtKeys: unknown[][] = [];
    const mutKeys: unknown[][] = [];
    const clientEvt = {
      invalidateQueries: (f: { queryKey: readonly unknown[] }) => {
        evtKeys.push([...f.queryKey]);
        return Promise.resolve();
      },
    } as Pick<QueryClient, "invalidateQueries">;
    const clientMut = {
      invalidateQueries: (f: { queryKey: readonly unknown[] }) => {
        mutKeys.push([...f.queryKey]);
        return Promise.resolve();
      },
    } as Pick<QueryClient, "invalidateQueries">;

    const event: InkadeEvent<"entity.changed"> = {
      ...makeTestEventBase(),
      type: "entity.changed",
      payload: { entity: "workspace_tag", action: "updated", entityId: "spec" },
    };
    expect(ENTITY_INVALIDATION_DISPATCH.workspace_tag).toBeDefined();
    applyInkadeEventToQueryCache(clientEvt, event);
    inkadeInvalidations.tagsChanged(clientMut);
    expect(evtKeys).toEqual(mutKeys);
    expect(evtKeys.map((k) => JSON.stringify(k))).toContain(JSON.stringify(inkadeQueryKeys.tags()));

    const boundKeys: unknown[][] = [];
    const docId = asDocumentId("doc_bound");
    inkadeInvalidations.attachmentBound(
      {
        invalidateQueries: (f) => {
          boundKeys.push([...f.queryKey]);
          return Promise.resolve();
        },
      },
      docId,
    );
    expect(boundKeys).toEqual([
      [...inkadeQueryKeys.attachmentsPrefix()],
      [...inkadeQueryKeys.document(docId)],
    ]);
  });

  test("readReplicaTasks filters by docId matching either node.documentId or node.sourceDocId", async () => {
    const store = new MemoryReplicaStore("w0_replica_docid");
    await store.putMeta({
      key: "primary",
      syncEpoch: "ep_1",
      lastSeq: 3,
      scopeHash: "sc_1",
      bootstrapComplete: true,
      bootstrapPhase: "full",
      bootstrapStartSeq: 0,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: 1_700_000_000_000,
      lastPushAt: null,
      serverInstanceId: "srv_test_1",
    });

    const sourceArticle = makeTestDocument({
      id: asDocumentId("doc_src_article"),
      spaceId: asSpaceId("spc_research"),
      kind: "article",
      title: "Source Article",
    });
    const hostOutline = makeTestDocument({
      id: asDocumentId("doc_host_outline"),
      spaceId: asSpaceId("spc_inbox"),
      kind: "outline",
      title: "Inbox Outline",
    });
    const provenanceNode: OutlineNode = {
      id: asOutlineNodeId("node_prov_1"),
      documentId: hostOutline.id,
      parentNodeId: null,
      orderKey: "a0",
      contentMarkdown: "Follow up on source article",
      contentText: "Follow up on source article",
      noteMarkdown: "",
      noteText: "",
      checked: false,
      collapsed: false,
      authorType: "human",
      authorId: null,
      sourceBindingId: null,
      sourceDocId: sourceArticle.id,
      sourceHighlightId: asHighlightId("hl_src_1"),
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
      deletedAt: null,
    };

    await store.applyEntriesMonotonic([
      {
        key: `document:${sourceArticle.id}`,
        entityType: "document",
        entityId: sourceArticle.id,
        spaceId: sourceArticle.spaceId,
        documentId: sourceArticle.id,
        syncSeq: 1,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
        data: sourceArticle,
      },
      {
        key: `document:${hostOutline.id}`,
        entityType: "document",
        entityId: hostOutline.id,
        spaceId: hostOutline.spaceId,
        documentId: hostOutline.id,
        syncSeq: 2,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
        data: hostOutline,
      },
      {
        key: `outline_node:${provenanceNode.id}`,
        entityType: "outline_node",
        entityId: provenanceNode.id,
        spaceId: hostOutline.spaceId,
        documentId: hostOutline.id,
        syncSeq: 3,
        version: null,
        updatedAt: FIXED_TEST_ISO,
        data: provenanceNode,
      },
    ]);

    const bySourceDoc = await readReplicaTasks(store, { docId: sourceArticle.id });
    expect(bySourceDoc?.map((t) => t.node.id)).toEqual([provenanceNode.id]);

    const byHostDoc = await readReplicaTasks(store, { docId: hostOutline.id });
    expect(byHostDoc?.map((t) => t.node.id)).toEqual([provenanceNode.id]);
  });

  const domCleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (domCleanups.length > 0) await domCleanups.pop()?.();
  });

  test("readReplicaWorkspaceTags and offline useInkadeTags return merged metadata and active document counts", async () => {
    const wsId = asWorkspaceId("ws_default");
    const store = new MemoryReplicaStore("w0_replica_tags");
    await store.putMeta({
      key: "primary", syncEpoch: "ep_tags", lastSeq: 6, scopeHash: "sc_tags", bootstrapComplete: true,
      bootstrapPhase: "full", bootstrapStartSeq: 0, bootstrapCursor: null, lastChecksumAt: null,
      lastPullAt: 1_700_000_000_000, lastPushAt: null, serverInstanceId: "srv_test_1",
    } satisfies ReplicaSyncMeta);
    const tagMetas: WorkspaceTagMeta[] = [
      { workspaceId: wsId, tagKey: "spec", displayName: "Specification", color: "#10b981", icon: "tag", description: "Design specs", createdAt: FIXED_TEST_ISO, updatedAt: FIXED_TEST_ISO },
      { workspaceId: wsId, tagKey: "unused", displayName: "Unused", color: "#64748b", icon: null, description: "", createdAt: FIXED_TEST_ISO, updatedAt: FIXED_TEST_ISO },
    ];
    const docs = [
      makeTestDocument({ id: asDocumentId("doc_t1"), tags: ["spec", "alpha"] }),
      makeTestDocument({ id: asDocumentId("doc_t2"), tags: ["spec"] }),
      makeTestDocument({ id: asDocumentId("doc_t3"), tags: ["spec"], trashedAt: FIXED_TEST_ISO }),
      makeTestDocument({ id: asDocumentId("doc_t4"), tags: ["alpha"], visibility: "system_hidden" }),
    ];
    let seq = 1;
    await store.applyEntriesMonotonic([
      ...tagMetas.map((m) => ({ key: `workspace_tag:${m.tagKey}`, entityType: "workspace_tag" as const, entityId: m.tagKey, spaceId: null, documentId: null, syncSeq: seq++, version: null, updatedAt: FIXED_TEST_ISO, data: m })),
      ...docs.map((d) => ({ key: `document:${d.id}`, entityType: "document" as const, entityId: d.id, spaceId: d.spaceId, documentId: d.id, syncSeq: seq++, version: 1, updatedAt: FIXED_TEST_ISO, data: d })),
    ]);

    const direct = await readReplicaWorkspaceTags(store);
    expect(direct.map((t) => ({ tagKey: t.tagKey, count: t.count, color: t.color, displayName: t.displayName }))).toEqual([
      { tagKey: "spec", count: 2, color: "#10b981", displayName: "Specification" },
      { tagKey: "alpha", count: 1, color: null, displayName: "alpha" },
      { tagKey: "unused", count: 0, color: "#64748b", displayName: "Unused" },
    ]);

    const uiRequire = createRequire(resolve(import.meta.dirname, "../../ui/package.json"));
    const { JSDOM } = uiRequire(["jsdom"].join("")) as { readonly JSDOM: new (h: string, o: { readonly url: string }) => { readonly window: Record<string, unknown> & { readonly document: { readonly body: { appendChild(n: unknown): void }; createElement(t: string): unknown }; close(): void } } };
    const { createRoot } = uiRequire(["react-dom", "client"].join("/")) as { readonly createRoot: (c: unknown) => { render(el: React.ReactNode): void; unmount(): void } };
    const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://127.0.0.1/" });
    const keys = ["window", "document", "navigator", "Element", "HTMLElement", "Node", "MutationObserver", "Event", "CustomEvent", "IS_REACT_ACT_ENVIRONMENT"] as const;
    const overrides: Record<string, unknown> = { window: dom.window, IS_REACT_ACT_ENVIRONMENT: true };
    const saved = new Map<string, PropertyDescriptor | undefined>();
    for (const key of keys) {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { value: overrides[key] ?? dom.window[key], configurable: true, writable: true });
    }
    const container = dom.window.document.createElement("div");
    dom.window.document.body.appendChild(container);
    const root = createRoot(container);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const flushAct = () => act(async () => { await new Promise((r) => setTimeout(r, 15)); });
    domCleanups.push(async () => {
      act(() => root.unmount());
      await flushAct();
      qc.clear();
      dom.window.close();
      for (const key of keys) {
        const prev = saved.get(key);
        if (prev) Object.defineProperty(globalThis, key, prev);
        else Reflect.deleteProperty(globalThis, key);
      }
    });

    const rejectOffline = () => Promise.reject(new TypeError("offline"));
    const engine = new SyncEngine({
      namespace: "w0_replica_tags", clientId: "cli_tags", replicaStore: store, outboxStore: new MemoryOutboxStore("w0_replica_tags"),
      leaderElector: new SingleTabLeaderElector(), transport: { whoami: rejectOffline, pull: rejectOffline, push: rejectOffline, checksums: rejectOffline, uploadBlobChunk: rejectOffline, getOversizeEntity: rejectOffline, uploadAttachment: rejectOffline },
    });
    engine.setOnline(false);
    const offlineClient = createInkadeClient({ baseUrl: "http://127.0.0.1:4311", fetch: () => Promise.reject(new TypeError("Failed to fetch")) });
    const observed: { tags: readonly WorkspaceTagEntry[] | undefined } = { tags: undefined };
    function TagsHarness() {
      const q = useInkadeTags();
      useEffect(() => { if (q.data) observed.tags = q.data; }, [q.data]);
      return null;
    }

    act(() => {
      root.render(createElement(QueryClientProvider, { client: qc },
        createElement(InkadeSdkProvider, { client: offlineClient, queryClient: qc, children: createElement(SyncEngineProvider, { engine, replicaStore: store, queryClient: qc, children: createElement(TagsHarness) }) }),
      ));
    });
    for (let i = 0; i < 40 && !observed.tags; i += 1) await flushAct();
    expect(observed.tags?.find((t) => t.tagKey === "spec")?.color).toBe("#10b981");
    expect(observed.tags?.find((t) => t.tagKey === "spec")?.count).toBe(2);
    expect(observed.tags?.find((t) => t.tagKey === "alpha")?.count).toBe(1);
  });
});
