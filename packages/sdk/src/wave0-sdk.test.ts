import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asHighlightId,
  asOutlineNodeId,
  asSpaceId,
  asWorkspaceId,
  type AttachmentRecord,
  type InkadeEvent,
  type InboxFeedResponse,
  type OutlineNode,
  type SpaceSummaryResponse,
  type WorkspaceTagEntry,
} from "@inkade/core";
import { MemoryReplicaStore } from "@inkade/sync-engine";
import type { QueryClient } from "@tanstack/react-query";
import { createInkadeClient } from "./client.ts";
import { ENTITY_INVALIDATION_DISPATCH } from "./entity-invalidation-dispatch.ts";
import { inkadeInvalidations } from "./query-invalidations.ts";
import { inkadeQueryKeys } from "./query-keys.ts";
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
});
