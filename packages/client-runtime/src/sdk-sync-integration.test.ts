import { afterEach, describe, expect, test } from "bun:test";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { act, createElement, useEffect } from "react";
import {
  asAttachmentId,
  asDocumentAssetId,
  asDocumentId,
  asEntityTagId,
  asEventId,
  asLinkId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  asWorkspaceId,
  type AttachmentRecord,
  type EntityLinkRecord,
  type InkadeEvent,
  type TaskRecord,
  type WorkflowStateRecord,
  type WorkspaceTagEntry,
  type WorkspaceTagMeta,
} from "@inkade/core";
import {
  createInkadeClient,
  ENTITY_INVALIDATION_DISPATCH,
  inkadeInvalidations,
  inkadeQueryKeys,
  type FetchLike,
} from "@inkade/sdk";
import {
  createSdkSyncTransport,
  MemoryOutboxStore,
  MemoryReplicaStore,
  SingleTabLeaderElector,
  SyncEngine,
  type ReplicaSyncMeta,
} from "@inkade/sync-engine";
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import {
  applyInkadeEventToQueryCache,
  buildReplicaEntityRecord,
  readReplicaEntityLinks,
  readReplicaTasks,
  readReplicaWorkspaceTags,
  SyncEngineProvider,
  useInkadeTags,
} from "./index.ts";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { invalidateOnlineDerivedCaches } from "./replica/replica-hydrate-invalidations.ts";
import { resolveDirtyDelta } from "./replica/synced-entity-registry.ts";
import {
  FIXED_TEST_ISO,
  jsonResponse,
  makeTestDocument,
  makeTestEventBase,
} from "./test-helpers/index.ts";

describe("@inkade/client-runtime integration with @inkade/sdk and @inkade/sync-engine", () => {
  test("createSdkSyncTransport uploads via JSON contentBase64 when preferJsonAttachmentUpload is enabled", async () => {
    const requests: Array<{
      readonly contentType: string | null;
      readonly body: unknown;
    }> = [];
    const stubAttachment: AttachmentRecord = {
      id: asAttachmentId("att_hermes_1"),
      workspaceId: asWorkspaceId("ws_1"),
      filename: "diagram.png",
      mimeType: "image/png",
      byteSize: 4,
      sha256: "sha256_deadbeef",
      storageKey: "attachments/att_hermes_1.png",
      createdAt: "2026-12-08T00:00:00.000Z",
      extractedText: null,
      extractionStatus: "none",
      uploadedByActorKey: null,
      draftLeaseExpiresAt: null,
      deletedAt: null,
    };
    const fetchFn: FetchLike = (_input, init) => {
      requests.push({
        contentType: new Headers(init?.headers).get("content-type"),
        body: init?.body,
      });
      return Promise.resolve(
        jsonResponse(
          { attachment: stubAttachment, downloadUrl: "/api/v1/attachments/att_hermes_1/download" },
          201,
        ),
      );
    };
    const jsonClient = createInkadeClient({
      baseUrl: "https://notes.example.com",
      token: "tok_hermes",
      preferJsonAttachmentUpload: true,
      fetch: fetchFn,
    });
    const syncTransport = createSdkSyncTransport(jsonClient);
    const syncRes = await syncTransport.uploadAttachment({
      id: asAttachmentId("att_hermes_1"),
      sha256: "sha256_deadbeef",
      documentId: asDocumentId("doc_1"),
      filename: "diagram.png",
      mimeType: "image/png",
      bytes: new Uint8Array([1, 2, 3]),
    });
    expect(syncRes.attachment.id).toBe(asAttachmentId("att_hermes_1"));
    expect(requests[0]?.contentType).toBe("application/json");
    expect(JSON.parse(requests[0]?.body as string)).toEqual({
      id: "att_hermes_1",
      sha256: "sha256_deadbeef",
      documentId: "doc_1",
      filename: "diagram.png",
      mimeType: "image/png",
      contentBase64: "AQID",
    });
  });

  test("delta resolution & invalidation triggers tagsChanged on entity_tag changes", async () => {
    const replica = new MemoryReplicaStore("sdk_inv_tags");
    const qc = new QueryClient();
    const emptyDirty = await resolveDirtyDelta({
      delta: {},
      replicaStore: replica,
      hasOutlineOrDailyQueries: false,
    });
    expect(emptyDirty.dirtyTypes.has("entity_tag")).toBe(false);

    await replica.applyEntriesMonotonic([
      {
        ...buildReplicaEntityRecord(
          "entity_tag",
          "etg_1",
          {
            id: asEntityTagId("etg_1"),
            workspaceId: asWorkspaceId("ws_1"),
            spaceId: "spc_1",
            entityType: "document",
            entityId: "doc_1",
            tagKey: "mobile",
            createdAt: "2026-12-10T00:00:00.000Z",
            deletedAt: null,
          },
          { updatedAt: "2026-12-10T00:00:00.000Z" },
        ),
        syncSeq: 2,
      },
    ]);
    const tagDirty = await resolveDirtyDelta({
      delta: { upserts: [{ entityType: "entity_tag", entityId: "etg_1" }] },
      replicaStore: replica,
      hasOutlineOrDailyQueries: false,
    });
    expect(tagDirty.dirtyTypes.has("entity_tag")).toBe(true);

    const tagsObs = new QueryObserver(qc, { queryKey: inkadeQueryKeys.tags(), queryFn: () => [] });
    const unsubTags = tagsObs.subscribe(() => undefined);
    const entityTagsObs = new QueryObserver(qc, {
      queryKey: inkadeQueryKeys.entityTags("document", "doc_1"),
      queryFn: () => [],
    });
    const unsubEntityTags = entityTagsObs.subscribe(() => undefined);

    const invalidated: string[] = [];
    const origInvalidate = qc.invalidateQueries.bind(qc);
    qc.invalidateQueries = ((filters: { queryKey: readonly unknown[] }, opts?: unknown) => {
      invalidated.push(JSON.stringify(filters.queryKey));
      return origInvalidate(
        filters as Parameters<QueryClient["invalidateQueries"]>[0],
        opts as Parameters<QueryClient["invalidateQueries"]>[1],
      );
    }) as QueryClient["invalidateQueries"];

    invalidateOnlineDerivedCaches(qc, {
      hasBootstrap: true,
      hasPendingOutbox: false,
      replicaSteady: true,
      appliedDocumentIds: new Set(),
      dirty: tagDirty,
    });
    expect(invalidated).toContain(JSON.stringify(inkadeQueryKeys.tags()));
    expect(invalidated).toContain(JSON.stringify(inkadeQueryKeys.entityTagsPrefix()));
    unsubTags();
    unsubEntityTags();
    qc.clear();
  });

  test("applyInkadeEventToQueryCache dispatches entity.changed for custom objects and document_asset", () => {
    const docId = asDocumentId("doc_dispatch");
    const assetId = asDocumentAssetId("ast_1");
    const invalidated: unknown[] = [];
    const queryClient = {
      invalidateQueries: (opts: { queryKey: readonly unknown[] }) => {
        invalidated.push(opts.queryKey);
        return Promise.resolve();
      },
    } as Pick<QueryClient, "invalidateQueries">;

    applyInkadeEventToQueryCache(queryClient, {
      seq: 2,
      eventId: asEventId("evt_dispatch_custom"),
      workspaceId: asWorkspaceId("ws_1"),
      spaceId: asSpaceId("spc_1"),
      documentId: undefined,
      actorType: "human",
      timestamp: "2026-12-06T00:00:00.000Z",
      type: "entity.changed",
      payload: {
        entity: "custom:book",
        action: "created",
        entityId: "obj_1",
        entitySubtype: null,
        target: null,
        relatedDocumentId: null,
        commentId: null,
        taskId: null,
        projectId: null,
        targetTokenId: null,
        targetUserId: null,
        meta: null,
      },
    });
    expect(invalidated).toContainEqual(inkadeQueryKeys.entitiesQueryPrefix());

    applyInkadeEventToQueryCache(queryClient, {
      seq: 1,
      eventId: asEventId("evt_dispatch"),
      workspaceId: asWorkspaceId("ws_1"),
      spaceId: asSpaceId("spc_1"),
      documentId: docId,
      actorType: "agent",
      timestamp: "2026-12-06T00:00:00.000Z",
      type: "entity.changed",
      payload: {
        entity: "document_asset",
        action: "updated",
        entityId: assetId,
        entitySubtype: null,
        target: null,
        relatedDocumentId: null,
        commentId: null,
        taskId: null,
        projectId: null,
        targetTokenId: null,
        targetUserId: null,
        meta: null,
      },
    });
    expect(invalidated).toContainEqual(inkadeQueryKeys.pdfAsset(assetId));
    expect(invalidated).toContainEqual(inkadeQueryKeys.pdfAssetByDocument(docId));
  });

  test("workspace_tag SSE invalidation matches tagsChanged mutation contract", () => {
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
      payload: {
        entity: "workspace_tag",
        action: "updated",
        entityId: "spec",
        entitySubtype: null,
        target: null,
        relatedDocumentId: null,
        commentId: null,
        taskId: null,
        projectId: null,
        targetTokenId: null,
        targetUserId: null,
        meta: null,
      },
    };
    expect(ENTITY_INVALIDATION_DISPATCH.workspace_tag).toBeDefined();
    applyInkadeEventToQueryCache(clientEvt, event);
    inkadeInvalidations.tagsChanged(clientMut);
    expect(evtKeys).toEqual(mutKeys);
    expect(evtKeys.map((k) => JSON.stringify(k))).toContain(JSON.stringify(inkadeQueryKeys.tags()));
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
      id: openStateId,
      workspaceId: asWorkspaceId("ws_default"),
      scopeType: "workspace",
      scopeId: null,
      name: "Todo",
      category: "unstarted",
      color: "slate",
      position: 0,
      isDefault: true,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const doneState: WorkflowStateRecord = {
      id: doneStateId,
      workspaceId: asWorkspaceId("ws_default"),
      scopeType: "workspace",
      scopeId: null,
      name: "Done",
      category: "completed",
      color: "emerald",
      position: 1,
      isDefault: false,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const taskOpen: TaskRecord = {
      id: asTaskId("tsk_prov_1"),
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: asSpaceId("spc_inbox"),
      projectId,
      milestoneId: null,
      parentTaskId: null,
      treeDepth: 0,
      sequenceNumber: 1,
      taskKey: "KRN-1",
      orderKey: "a0",
      title: "Follow up on source article",
      descriptionMarkdown: "",
      descriptionText: "",
      statusId: openStateId,
      cancelRevertStatusId: null,
      priority: "p1",
      assigneeId: null,
      delegatedBindingId: null,
      reporterId: null,
      estimate: null,
      scheduledDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
      dueDate: null,
      dueTimeMin: null,
      timezone: "UTC",
      recurrenceRule: null,
      recurrenceMode: "schedule",
      spawnedNextTaskId: null,
      sourceKind: "native",
      trustTier: "owner_authored",
      properties: null,
      tags: ["urgent"],
      version: 1,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const derivedLink: EntityLinkRecord = {
      id: asLinkId("lnk_1"),
      workspaceId: asWorkspaceId("ws_default"),
      srcType: "task",
      srcId: taskOpen.id,
      srcSpaceId: taskOpen.spaceId,
      dstType: "document",
      dstId: sourceArticle.id,
      dstSpaceId: sourceArticle.spaceId,
      dstUnresolvedKey: null,
      relationKind: "derived_from",
      anchor: null,
      reanchorStatus: "anchored",
      version: 1,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };

    await store.applyEntriesMonotonic([
      {
        key: `workflow_state:${openState.id}`,
        entityType: "workflow_state",
        entityId: openState.id,
        spaceId: null,
        scopeRootType: "workspace",
        scopeRootId: openState.workspaceId,
        syncSeq: 1,
        version: null,
        updatedAt: FIXED_TEST_ISO,
        data: openState,
      },
      {
        key: `workflow_state:${doneState.id}`,
        entityType: "workflow_state",
        entityId: doneState.id,
        spaceId: null,
        scopeRootType: "workspace",
        scopeRootId: doneState.workspaceId,
        syncSeq: 2,
        version: null,
        updatedAt: FIXED_TEST_ISO,
        data: doneState,
      },
      {
        key: `task:${taskOpen.id}`,
        entityType: "task",
        entityId: taskOpen.id,
        spaceId: taskOpen.spaceId,
        scopeRootType: "task",
        scopeRootId: taskOpen.id,
        syncSeq: 3,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
        data: taskOpen,
      },
      {
        key: `entity_link:${derivedLink.id}`,
        entityType: "entity_link",
        entityId: derivedLink.id,
        spaceId: taskOpen.spaceId,
        scopeRootType: "task",
        scopeRootId: taskOpen.id,
        syncSeq: 4,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
        data: derivedLink,
      },
    ]);

    const byProject = await readReplicaTasks(store, { projectId, priority: "p1", tag: "urgent" });
    expect(byProject?.map((t) => t.id)).toEqual([taskOpen.id]);

    const links = await readReplicaEntityLinks(store, {
      srcType: "task",
      srcId: taskOpen.id,
      relationKind: "derived_from",
    });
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
      key: "primary",
      syncEpoch: "ep_tags",
      lastSeq: 6,
      scopeHash: "sc_tags",
      bootstrapComplete: true,
      bootstrapPhase: "full",
      bootstrapStartSeq: 0,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: 1_700_000_000_000,
      lastPushAt: null,
      serverInstanceId: "srv_test_1",
    } satisfies ReplicaSyncMeta);
    const tagMetas: WorkspaceTagMeta[] = [
      {
        workspaceId: wsId,
        tagKey: "spec",
        displayName: "Specification",
        color: "#10b981",
        icon: "tag",
        description: "Design specs",
        createdAt: FIXED_TEST_ISO,
        updatedAt: FIXED_TEST_ISO,
      },
      {
        workspaceId: wsId,
        tagKey: "unused",
        displayName: "Unused",
        color: "#64748b",
        icon: null,
        description: "",
        createdAt: FIXED_TEST_ISO,
        updatedAt: FIXED_TEST_ISO,
      },
    ];
    const docs = [
      makeTestDocument({ id: asDocumentId("doc_t1"), tags: ["spec", "alpha"] }),
      makeTestDocument({ id: asDocumentId("doc_t2"), tags: ["spec"] }),
      makeTestDocument({ id: asDocumentId("doc_t3"), tags: ["spec"], trashedAt: FIXED_TEST_ISO }),
      makeTestDocument({ id: asDocumentId("doc_t4"), tags: ["alpha"], visibility: "system_hidden" }),
    ];
    let seq = 1;
    await store.applyEntriesMonotonic([
      ...tagMetas.map((m) => ({
        key: `workspace_tag:${m.tagKey}`,
        entityType: "workspace_tag" as const,
        entityId: m.tagKey,
        spaceId: null,
        scopeRootType: "workspace" as const,
        scopeRootId: wsId,
        syncSeq: seq++,
        version: null,
        updatedAt: FIXED_TEST_ISO,
        data: m,
      })),
      ...docs.map((d) => ({
        key: `document:${d.id}`,
        entityType: "document" as const,
        entityId: d.id,
        spaceId: d.spaceId,
        scopeRootType: "document" as const,
        scopeRootId: d.id,
        syncSeq: seq++,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
        data: d,
      })),
    ]);

    const direct = await readReplicaWorkspaceTags(store);
    expect(
      direct.map((t) => ({
        tagKey: t.tagKey,
        count: t.count,
        color: t.color,
        displayName: t.displayName,
      })),
    ).toEqual([
      { tagKey: "spec", count: 2, color: "#10b981", displayName: "Specification" },
      { tagKey: "alpha", count: 1, color: null, displayName: "alpha" },
      { tagKey: "unused", count: 0, color: "#64748b", displayName: "Unused" },
    ]);

    const uiRequire = createRequire(resolve(import.meta.dirname, "../../ui/package.json"));
    const { JSDOM } = uiRequire(["jsdom"].join("")) as {
      readonly JSDOM: new (
        h: string,
        o: { readonly url: string },
      ) => {
        readonly window: Record<string, unknown> & {
          readonly document: {
            readonly body: { appendChild(n: unknown): void };
            createElement(t: string): unknown;
          };
          close(): void;
        };
      };
    };
    const { createRoot } = uiRequire(["react-dom", "client"].join("/")) as {
      readonly createRoot: (c: unknown) => { render(el: React.ReactNode): void; unmount(): void };
    };
    const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://127.0.0.1/" });
    const keys = [
      "window",
      "document",
      "navigator",
      "Element",
      "HTMLElement",
      "Node",
      "MutationObserver",
      "Event",
      "CustomEvent",
      "IS_REACT_ACT_ENVIRONMENT",
    ] as const;
    const overrides: Record<string, unknown> = { window: dom.window, IS_REACT_ACT_ENVIRONMENT: true };
    const saved = new Map<string, PropertyDescriptor | undefined>();
    for (const key of keys) {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, {
        value: overrides[key] ?? dom.window[key],
        configurable: true,
        writable: true,
      });
    }
    const container = dom.window.document.createElement("div");
    dom.window.document.body.appendChild(container);
    const root = createRoot(container);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const flushAct = () =>
      act(async () => {
        await new Promise((r) => setTimeout(r, 15));
      });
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
      namespace: "w0_replica_tags",
      clientId: "cli_tags",
      replicaStore: store,
      outboxStore: new MemoryOutboxStore("w0_replica_tags"),
      leaderElector: new SingleTabLeaderElector(),
      transport: {
        whoami: rejectOffline,
        pull: rejectOffline,
        push: rejectOffline,
        checksums: rejectOffline,
        uploadBlobChunk: rejectOffline,
        getOversizeEntity: rejectOffline,
        uploadAttachment: rejectOffline,
      },
    });
    engine.setOnline(false);
    const offlineClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:4311",
      fetch: () => Promise.reject(new TypeError("Failed to fetch")),
    });
    const observed: { tags: readonly WorkspaceTagEntry[] | undefined } = { tags: undefined };
    function TagsHarness() {
      const q = useInkadeTags();
      useEffect(() => {
        if (q.data) observed.tags = q.data;
      }, [q.data]);
      return null;
    }

    act(() => {
      root.render(
        createElement(
          QueryClientProvider,
          { client: qc },
          createElement(InkadeSdkProvider, {
            client: offlineClient,
            queryClient: qc,
            children: createElement(SyncEngineProvider, {
              engine,
              replicaStore: store,
              queryClient: qc,
              children: createElement(TagsHarness),
            }),
          }),
        ),
      );
    });
    for (let i = 0; i < 40 && !observed.tags; i += 1) await flushAct();
    expect(observed.tags?.find((t) => t.tagKey === "spec")?.color).toBe("#10b981");
    expect(observed.tags?.find((t) => t.tagKey === "spec")?.count).toBe(2);
    expect(observed.tags?.find((t) => t.tagKey === "alpha")?.count).toBe(1);
  });
});
