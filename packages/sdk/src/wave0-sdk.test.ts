import { afterEach, describe, expect, test } from "bun:test";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { act, createElement, useEffect } from "react";
import {
  asAttachmentId, asDocumentId, asEntityAttachmentId, asLinkId, asProjectId, asSpaceId, asTaskId, asWorkflowStateId, asWorkspaceId,
  type EntityAttachmentRecord, type EntityLinkRecord, type InkadeEvent, type InboxFeedResponse,
  type SpaceSummaryResponse, type TaskRecord, type WorkflowStateRecord, type WorkspaceTagEntry, type WorkspaceTagMeta,
} from "@inkade/core";
import {
  MemoryReplicaStore,
  type ReplicaSyncMeta,
} from "@inkade/sync-engine";
import { InfiniteQueryObserver, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createInkadeClient } from "./client.ts";
import { ENTITY_INVALIDATION_DISPATCH } from "./entity-invalidation-dispatch.ts";
import {
  inkadeInvalidations,
  invalidateQueryKeyPreservingActiveFetchMore,
} from "./query-invalidations.ts";
import { inkadeQueryKeys } from "./query-keys.ts";
import { useInkadeTags } from "./react/index.ts";
import { readReplicaEntityLinks, readReplicaWorkspaceTags } from "./react/replica/replica-readers.ts";
import { readReplicaTasks } from "./react/replica/replica-tasks.ts";
import { applyInkadeEventToQueryCache } from "./react/realtime.ts";
import {
  FIXED_TEST_ISO,
  jsonResponse,
  makeTestDocument,
  makeTestEventBase,
} from "./test-helpers.ts";

import { InkadeSdkProvider, SyncEngineProvider } from "./react/index.ts";
import { MemoryOutboxStore, SingleTabLeaderElector, SyncEngine } from "@inkade/sync-engine";

interface CapturedRequest {
  readonly url: string;
  readonly method: string;
  readonly bodyText: string;
}

describe("Wave 0A SDK client, query keys, invalidations, and replica tasks", () => {
  test("client entityAttachments.bind, tags.*, spaces.getSummary, inbox.feed, and tasks.list call exact routes", async () => {
    const requests: CapturedRequest[] = [];
    const docId = asDocumentId("doc_sdk_1");
    const attId = asAttachmentId("att_sdk_1");
    const spcId = asSpaceId("spc_sdk_1");
    const prjId = asProjectId("prj_sdk_1");

    const mockFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      const bodyText = typeof init?.body === "string" ? init.body : "";
      requests.push({ url, method, bodyText });

      if (url.endsWith(`/api/v1/attachments/${attId}/bind`) && method === "POST") {
        const binding: EntityAttachmentRecord = {
          id: asEntityAttachmentId("eat_1"),
          workspaceId: asWorkspaceId("ws_default"),
          spaceId: spcId,
          entityType: "document",
          entityId: docId,
          attachmentId: attId,
          role: "inline",
          createdAt: FIXED_TEST_ISO,
          deletedAt: null,
        };
        return Promise.resolve(jsonResponse({ binding }));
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
          openCommentCount: 3,
          pinnedDocuments: [],
        };
        return Promise.resolve(jsonResponse(summary));
      }
      if (url.includes("/api/v1/inbox/feed") && method === "GET") {
        const feed: InboxFeedResponse = {
          items: [],
          nextCursor: null,
          counts: { total: 0, unread: 0, triage: 0, agent_update: 0, thread_waiting: 0, comment_reply: 0 },
        };
        return Promise.resolve(jsonResponse(feed));
      }
      return Promise.resolve(jsonResponse({ tasks: [], total: 0, hasMore: false }));
    }) as typeof fetch;

    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:4311", fetch: mockFetch });

    const bound = await client.entityAttachments.bind(attId, {
      entityType: "document",
      entityId: docId,
      role: "inline",
    });
    expect(bound.entityId).toBe(docId);

    const tagList = await client.tags.list();
    expect(tagList[0]?.tagKey).toBe("spec");

    const updatedTag = await client.tags.update("team/spec", { renameTo: "spec-v2", displayName: "Spec V2" });
    expect(updatedTag.renamedFrom).toBe("spec");

    const deletedTag = await client.tags.delete("team/spec");
    expect(deletedTag.deleted).toBe(true);

    const summary = await client.spaces.getSummary(spcId);
    expect(summary.openCommentCount).toBe(3);

    const feed = await client.inbox.feed({ limit: 20, includeRead: true, kind: "thread_waiting" });
    expect(feed.counts.total).toBe(0);

    await client.tasks.list({ projectId: prjId });

    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      `POST http://127.0.0.1:4311/api/v1/attachments/${attId}/bind`,
      "GET http://127.0.0.1:4311/api/v1/tags",
      "PATCH http://127.0.0.1:4311/api/v1/tags/team%2Fspec",
      "DELETE http://127.0.0.1:4311/api/v1/tags/team%2Fspec",
      `GET http://127.0.0.1:4311/api/v1/spaces/${spcId}/summary`,
      "GET http://127.0.0.1:4311/api/v1/inbox/feed?limit=20&includeRead=true&kind=thread_waiting",
      `GET http://127.0.0.1:4311/api/v1/tasks?projectId=${prjId}`,
    ]);
    expect(JSON.parse(requests[0]!.bodyText)).toEqual({
      entityType: "document",
      entityId: docId,
      role: "inline",
    });
  });

  test("workspace_tag SSE invalidation matches tagsChanged mutation contract and attachmentBound targets entity", () => {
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
      payload: { entity: "workspace_tag", action: "updated", entityId: "spec", entitySubtype: null, target: null, relatedDocumentId: null, commentId: null, taskId: null, projectId: null, targetTokenId: null, targetUserId: null, meta: null },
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
      { entityType: "document", entityId: docId },
    );
    expect(boundKeys).toEqual([
      [...inkadeQueryKeys.attachmentsPrefix()],
      [...inkadeQueryKeys.entityAttachmentsPrefix()],
      [...inkadeQueryKeys.document(docId)],
    ]);
  });

  test("readReplicaTasks filters first-class tasks purely via listEntities('task') and joins derived links", async () => {
    const store = new MemoryReplicaStore("w0_replica_tasks");
    await store.putMeta({
      key: "primary",
      syncEpoch: "ep_1",
      lastSeq: 4,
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
    const projectId = asProjectId("prj_kernel");
    const openStateId = asWorkflowStateId("wst_open");
    const doneStateId = asWorkflowStateId("wst_done");
    const openState: WorkflowStateRecord = {
      id: openStateId, workspaceId: asWorkspaceId("ws_default"), scopeType: "workspace", scopeId: null,
      name: "Todo", category: "unstarted", color: "slate", position: 0, isDefault: true,
      createdAt: FIXED_TEST_ISO, updatedAt: FIXED_TEST_ISO,
    };
    const doneState: WorkflowStateRecord = {
      id: doneStateId, workspaceId: asWorkspaceId("ws_default"), scopeType: "workspace", scopeId: null,
      name: "Done", category: "completed", color: "emerald", position: 1, isDefault: false,
      createdAt: FIXED_TEST_ISO, updatedAt: FIXED_TEST_ISO,
    };
    const taskOpen: TaskRecord = {
      id: asTaskId("tsk_prov_1"), workspaceId: asWorkspaceId("ws_default"), spaceId: asSpaceId("spc_inbox"),
      projectId, milestoneId: null, parentTaskId: null, treeDepth: 0, sequenceNumber: 1, taskKey: "KRN-1",
      orderKey: "a0", title: "Follow up on source article", descriptionMarkdown: "", descriptionText: "",
      statusId: openStateId, cancelRevertStatusId: null, priority: "p1", assigneeId: null,
      delegatedBindingId: null, reporterId: null, estimate: null, scheduledDate: null, scheduledSlot: null,
      scheduledStartMin: null, durationMin: null, dueDate: null, dueTimeMin: null, timezone: "UTC",
      recurrenceRule: null, recurrenceMode: "schedule", spawnedNextTaskId: null, sourceKind: "native",
      trustTier: "owner_authored", properties: null, tags: ["urgent"], version: 1,
      completedAt: null, canceledAt: null, trashedAt: null, createdAt: FIXED_TEST_ISO, updatedAt: FIXED_TEST_ISO,
    };
    const derivedLink: EntityLinkRecord = {
      id: asLinkId("lnk_1"), workspaceId: asWorkspaceId("ws_default"),
      srcType: "task", srcId: taskOpen.id, srcSpaceId: taskOpen.spaceId,
      dstType: "document", dstId: sourceArticle.id, dstSpaceId: sourceArticle.spaceId,
      dstUnresolvedKey: null, relationKind: "derived_from", anchor: null, reanchorStatus: "anchored",
      version: 1, createdAt: FIXED_TEST_ISO, updatedAt: FIXED_TEST_ISO,
    };

    await store.applyEntriesMonotonic([
      { key: `workflow_state:${openState.id}`, entityType: "workflow_state", entityId: openState.id, spaceId: null, scopeRootType: "workspace", scopeRootId: openState.workspaceId, syncSeq: 1, version: null, updatedAt: FIXED_TEST_ISO, data: openState },
      { key: `workflow_state:${doneState.id}`, entityType: "workflow_state", entityId: doneState.id, spaceId: null, scopeRootType: "workspace", scopeRootId: doneState.workspaceId, syncSeq: 2, version: null, updatedAt: FIXED_TEST_ISO, data: doneState },
      { key: `task:${taskOpen.id}`, entityType: "task", entityId: taskOpen.id, spaceId: taskOpen.spaceId, scopeRootType: "task", scopeRootId: taskOpen.id, syncSeq: 3, version: 1, updatedAt: FIXED_TEST_ISO, data: taskOpen },
      { key: `entity_link:${derivedLink.id}`, entityType: "entity_link", entityId: derivedLink.id, spaceId: taskOpen.spaceId, scopeRootType: "task", scopeRootId: taskOpen.id, syncSeq: 4, version: 1, updatedAt: FIXED_TEST_ISO, data: derivedLink },
    ]);

    const byProject = await readReplicaTasks(store, { projectId, priority: "p1", tag: "urgent" });
    expect(byProject?.map((t) => t.id)).toEqual([taskOpen.id]);

    const links = await readReplicaEntityLinks(store, { srcType: "task", srcId: taskOpen.id, relationKind: "derived_from" });
    expect(links.map((l) => l.dstId)).toEqual([sourceArticle.id]);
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
      ...tagMetas.map((m) => ({ key: `workspace_tag:${m.tagKey}`, entityType: "workspace_tag" as const, entityId: m.tagKey, spaceId: null, scopeRootType: "workspace" as const, scopeRootId: wsId, syncSeq: seq++, version: null, updatedAt: FIXED_TEST_ISO, data: m })),
      ...docs.map((d) => ({ key: `document:${d.id}`, entityType: "document" as const, entityId: d.id, spaceId: d.spaceId, scopeRootType: "document" as const, scopeRootId: d.id, syncSeq: seq++, version: 1, updatedAt: FIXED_TEST_ISO, data: d })),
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

  test("inkadeInvalidations preserves active fetchNextPage without cancelling mid-flight pagination", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const listKey = [...inkadeQueryKeys.documents({ trashedOnly: true }), "infinite"] as const;
    const calls: Array<{ readonly key: string; readonly cancelRefetch: boolean | undefined }> = [];
    const origInv = qc.invalidateQueries.bind(qc);
    qc.invalidateQueries = (filters, opts) => {
      calls.push({ key: JSON.stringify(filters?.queryKey), cancelRefetch: opts?.cancelRefetch });
      return origInv(filters, opts);
    };

    let releasePage1!: () => void;
    let page1Started!: () => void;
    const page1StartedPromise = new Promise<void>((resolve) => {
      page1Started = resolve;
    });
    const page1Gate = new Promise<void>((resolve) => {
      releasePage1 = resolve;
    });

    const observer = new InfiniteQueryObserver(qc, {
      queryKey: listKey,
      initialPageParam: 0,
      queryFn: async ({ pageParam, signal }) => {
        if (pageParam === 1) {
          page1Started();
          await page1Gate;
          if (signal.aborted) throw new Error("aborted");
        }
        return { page: pageParam };
      },
      getNextPageParam: (lastPage) => (lastPage.page === 0 ? 1 : undefined),
    });
    const unsubscribe = observer.subscribe(() => undefined);
    await observer.refetch();

    const nextPromise = observer.fetchNextPage();
    await page1StartedPromise;

    inkadeInvalidations.documentChanged(qc);
    const docsCall = calls.find((c) => c.key === JSON.stringify(inkadeQueryKeys.documentsPrefix()));
    expect(docsCall?.cancelRefetch).toBe(false);

    releasePage1();
    const res = await nextPromise;
    expect(res.data?.pages).toHaveLength(2);
    unsubscribe();
  });

  test("invalidateQueryKeyPreservingActiveFetchMore keeps pagination and falls back to a plain invalidate when idle", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const listKey = [...inkadeQueryKeys.documents({ trashedOnly: true }), "infinite"] as const;
    const calls: Array<{ readonly cancelRefetch: boolean | undefined }> = [];
    const origInv = qc.invalidateQueries.bind(qc);
    qc.invalidateQueries = (filters, opts) => {
      calls.push({ cancelRefetch: opts?.cancelRefetch });
      return origInv(filters, opts);
    };

    let releasePage1!: () => void;
    const page1Gate = new Promise<void>((resolve) => {
      releasePage1 = resolve;
    });
    let page1Started!: () => void;
    const page1StartedPromise = new Promise<void>((resolve) => {
      page1Started = resolve;
    });
    const observer = new InfiniteQueryObserver(qc, {
      queryKey: listKey,
      initialPageParam: 0,
      queryFn: async ({ pageParam }) => {
        if (pageParam === 1) {
          page1Started();
          await page1Gate;
        }
        return { page: pageParam };
      },
      getNextPageParam: (lastPage) => (lastPage.page === 0 ? 1 : undefined),
    });
    const unsubscribe = observer.subscribe(() => undefined);
    await observer.refetch();

    // Idle: no in-flight fetchMore, so a plain invalidate is issued.
    calls.length = 0;
    invalidateQueryKeyPreservingActiveFetchMore(qc, listKey);
    expect(calls[0]?.cancelRefetch).toBeUndefined();

    const nextPromise = observer.fetchNextPage();
    await page1StartedPromise;
    calls.length = 0;
    invalidateQueryKeyPreservingActiveFetchMore(qc, listKey);
    expect(calls[0]?.cancelRefetch).toBe(false);

    releasePage1();
    const res = await nextPromise;
    expect(res.data?.pages).toHaveLength(2);
    unsubscribe();
  });
});
