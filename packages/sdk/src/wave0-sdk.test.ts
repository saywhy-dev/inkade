import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asEntityAttachmentId,
  asProjectId,
  asSpaceId,
  asWorkspaceId,
  type EntityAttachmentRecord,
  type InboxFeedResponse,
  type SpaceSummaryResponse,
  type WorkspaceTagEntry,
} from "@inkade/core";
import { InfiniteQueryObserver, QueryClient } from "@tanstack/react-query";
import { createInkadeClient } from "./client.ts";
import { ENTITY_INVALIDATION_DISPATCH } from "./entity-invalidation-dispatch.ts";
import {
  inkadeInvalidations,
  invalidateQueryKeyPreservingActiveFetchMore,
} from "./query-invalidations.ts";
import { inkadeQueryKeys } from "./query-keys.ts";
import { FIXED_TEST_ISO, jsonResponse } from "./test-helpers/index.ts";

interface CapturedRequest {
  readonly url: string;
  readonly method: string;
  readonly bodyText: string;
}

describe("Wave 0A SDK client, query keys, and invalidations", () => {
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

  test("workspace_tag invalidation handler and attachmentBound target entity keys", () => {
    expect(ENTITY_INVALIDATION_DISPATCH.workspace_tag).toBeDefined();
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
