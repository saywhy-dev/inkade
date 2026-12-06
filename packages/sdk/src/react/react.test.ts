import { describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asAuditLogId,
  asDocumentId,
  asEventId,
  asHighlightId,
  asRevisionId,
  asSpaceId,
  asWorkspaceId,
  type DocumentRecord,
  type InkadeEvent,
  type InkadeEventEnvelopeBase,
} from "@inkade/core";
import { QueryClient } from "@tanstack/react-query";
import React from "react";
import { createInkadeClient } from "../client.ts";
import { inkadeQueryKeys } from "../query-keys.ts";
import { InkadeSdkProvider } from "./provider.tsx";
import {
  applyBaseOptions,
  inkadeQueries,
  nullableIdQuery,
  pickDefinedFields,
} from "./queries/index.ts";
import {
  applyInkadeEventToQueryCache,
  pruneStaleAgentTools,
  reduceActiveAgentTools,
  startInkadeRealtimeSyncSubscription,
  type ActiveAgentToolCall,
  type RealtimeConnectionState,
} from "./realtime.ts";

function makeEventBase(
  overrides: Partial<InkadeEventEnvelopeBase> = {},
): InkadeEventEnvelopeBase {
  return {
    seq: 1,
    eventId: asEventId("evt_1"),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_1"),
    actorType: "agent",
    timestamp: new Date().toISOString(),
    ...overrides,
  };
}

function makeDoc(id: ReturnType<typeof asDocumentId>, kind: DocumentRecord["kind"] = "article"): DocumentRecord {
  const now = new Date().toISOString();
  return {
    id,
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_1"),
    kind,
    title: "Test Doc",
    slug: "test-doc",
    dailyDate: null,
    contentMarkdown: "",
    contentText: "",
    excerpt: "",
    tags: [],
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "agent",
    trashedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

describe("@inkade/sdk/react zero-DOM headless layer", () => {
  test("creates InkadeSdkProvider element with injected client without DOM dependencies", () => {
    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:3456", token: "tok_abc" });
    const queryClient = new QueryClient();
    const child = React.createElement("span", null, "probe");
    const element = InkadeSdkProvider({
      client,
      queryClient,
      sseConfig: { enabled: true },
      children: child,
    });

    expect((element.props as { value: { client: typeof client; sseConfig?: unknown } }).value.client).toBe(
      client,
    );
    expect(client.getConnectionConfig().baseUrl).toBe("http://127.0.0.1:3456");
    expect(client.getConnectionConfig().token).toBe("tok_abc");
  });

  test("applyInkadeEventToQueryCache invalidates expected query keys and ignores transient agent.tool.*", () => {
    const invalidated: unknown[] = [];
    const fakeQueryClient = {
      invalidateQueries: (opts: { queryKey: readonly unknown[] }) => {
        invalidated.push(opts.queryKey);
        return Promise.resolve();
      },
    } as Pick<QueryClient, "invalidateQueries">;

    const startedEvent: InkadeEvent<"agent.tool.started"> = {
      ...makeEventBase(),
      type: "agent.tool.started",
      payload: {
        invocationId: "inv_1",
        transport: "mcp",
        toolName: "get_document",
        tokenId: asApiTokenId("tok_1"),
        tokenName: "Cursor Agent",
        mutating: false,
      },
    };
    applyInkadeEventToQueryCache(fakeQueryClient, startedEvent);
    expect(invalidated).toHaveLength(0);

    const doc42 = asDocumentId("doc_42");
    applyInkadeEventToQueryCache(fakeQueryClient, {
      ...makeEventBase({ documentId: doc42, documentKind: "outline" }),
      type: "entity.changed",
      payload: { entity: "document", action: "updated", entityId: doc42 },
    });
    expect(invalidated).toContainEqual([...inkadeQueryKeys.all, "documents"]);
    expect(invalidated).toContainEqual(inkadeQueryKeys.document(doc42));
    expect(invalidated).toContainEqual([...inkadeQueryKeys.all, "daily"]);

    invalidated.length = 0;
    applyInkadeEventToQueryCache(fakeQueryClient, {
      ...makeEventBase({ documentId: doc42 }),
      type: "entity.changed",
      payload: { entity: "thread_binding", action: "claimed", entityId: "bnd_1" },
    });
    expect(invalidated).toContainEqual([...inkadeQueryKeys.all, "thread-bindings"]);

    // Verify highlight, template, share, saved_view, and audit.rolled_back invalidations
    invalidated.length = 0;
    const docHl1 = asDocumentId("doc_hl_1");
    applyInkadeEventToQueryCache(fakeQueryClient, {
      ...makeEventBase({ documentId: docHl1 }),
      type: "entity.changed",
      payload: { entity: "highlight", action: "created", entityId: "hlt_1" },
    });
    expect(invalidated).toContainEqual(inkadeQueryKeys.highlights(docHl1));

    invalidated.length = 0;
    applyInkadeEventToQueryCache(fakeQueryClient, {
      ...makeEventBase(),
      type: "entity.changed",
      payload: {
        entity: "highlight",
        action: "deleted",
        entityId: "hlt_1",
        relatedDocumentId: docHl1,
      },
    });
    expect(invalidated).toContainEqual([...inkadeQueryKeys.all, "highlights"]);

    invalidated.length = 0;
    const hlt1 = asHighlightId("hlt_1");
    applyInkadeEventToQueryCache(fakeQueryClient, {
      ...makeEventBase({ documentId: docHl1 }),
      type: "entity.changed",
      payload: {
        entity: "highlight",
        action: "commented",
        entityId: "cmt_1",
        highlightId: hlt1,
        relatedDocumentId: docHl1,
      },
    });
    expect(invalidated).toContainEqual(inkadeQueryKeys.highlights(docHl1));
    expect(invalidated).toContainEqual([...inkadeQueryKeys.all, "comment-threads", docHl1]);
    expect(invalidated).toContainEqual(inkadeQueryKeys.highlightComments(hlt1));

    invalidated.length = 0;
    applyInkadeEventToQueryCache(fakeQueryClient, {
      ...makeEventBase({ documentId: docHl1 }),
      type: "entity.changed",
      payload: {
        entity: "highlight",
        action: "resolved",
        entityId: hlt1,
        highlightId: hlt1,
        relatedDocumentId: docHl1,
        meta: { resolved: true },
      },
    });
    expect(invalidated).toContainEqual(inkadeQueryKeys.highlights(docHl1));
    expect(invalidated).toContainEqual([...inkadeQueryKeys.all, "comment-threads", docHl1]);
    expect(invalidated).toContainEqual(inkadeQueryKeys.highlightComments(hlt1));

    invalidated.length = 0;
    applyInkadeEventToQueryCache(fakeQueryClient, {
      ...makeEventBase(),
      type: "entity.changed",
      payload: { entity: "template", action: "updated", entityId: "tpl_1" },
    });
    expect(invalidated).toContainEqual([...inkadeQueryKeys.all, "templates"]);

    invalidated.length = 0;
    applyInkadeEventToQueryCache(fakeQueryClient, {
      ...makeEventBase(),
      type: "entity.changed",
      payload: { entity: "share_link", action: "revoked", entityId: "shr_1" },
    });
    expect(invalidated).toContainEqual([...inkadeQueryKeys.all, "share-links"]);

    invalidated.length = 0;
    applyInkadeEventToQueryCache(fakeQueryClient, {
      ...makeEventBase(),
      type: "entity.changed",
      payload: { entity: "saved_view", action: "created", entityId: "viw_1" },
    });
    expect(invalidated).toContainEqual(inkadeQueryKeys.savedViews());

    invalidated.length = 0;
    const docOut1 = asDocumentId("doc_out_1");
    applyInkadeEventToQueryCache(fakeQueryClient, {
      ...makeEventBase({ documentId: docOut1, documentKind: "outline" }),
      type: "audit.rolled_back",
      payload: {
        restoredRevisionId: asRevisionId("rev_1"),
        rollbackAuditLog: {
          id: asAuditLogId("aud_1"),
          workspaceId: asWorkspaceId("ws_default"),
          principalKind: "user",
          tokenId: null,
          tokenName: null,
          transport: "rest",
          action: "rollback",
          resource: `document:${docOut1}`,
          spaceId: asSpaceId("spc_1"),
          documentId: docOut1,
          decision: "allowed",
          reason: null,
          summary: "Rollback",
          createdAt: new Date().toISOString(),
        },
        affectedAuditIds: [asAuditLogId("aud_0")],
        document: makeDoc(docOut1, "outline"),
      },
    });
    expect(invalidated).toContainEqual([...inkadeQueryKeys.all, "audit-logs"]);
    expect(invalidated).toContainEqual([...inkadeQueryKeys.all, "documents"]);
    expect(invalidated).toContainEqual(inkadeQueryKeys.workspaceSummary());
    expect(invalidated).toContainEqual(inkadeQueryKeys.storageBuckets());
    expect(invalidated).toContainEqual(inkadeQueryKeys.document(docOut1));
    expect(invalidated).toContainEqual(inkadeQueryKeys.revisions(docOut1));
    expect(invalidated).toContainEqual(inkadeQueryKeys.backlinks(docOut1));
    expect(invalidated).toContainEqual(inkadeQueryKeys.outlineNodes(docOut1));
    expect(invalidated).toContainEqual([...inkadeQueryKeys.all, "daily"]);
    expect(invalidated).toContainEqual([...inkadeQueryKeys.all, "tasks"]);

    invalidated.length = 0;
    applyInkadeEventToQueryCache(fakeQueryClient, {
      ...makeEventBase(),
      type: "entity.changed",
      payload: {
        entity: "briefing_run",
        action: "failed",
        entityId: "brr_1",
      },
    });
    expect(invalidated).toContainEqual(inkadeQueryKeys.briefingJobs());
    expect(invalidated).toContainEqual([...inkadeQueryKeys.all, "briefing-runs"]);
    expect(invalidated).toContainEqual([...inkadeQueryKeys.all, "audit-logs"]);

    invalidated.length = 0;
    applyInkadeEventToQueryCache(fakeQueryClient, {
      ...makeEventBase({ documentId: doc42 }),
      type: "entity.changed",
      payload: {
        entity: "briefing_run",
        action: "succeeded",
        entityId: "brr_1",
        relatedDocumentId: doc42,
      },
    });
    expect(invalidated).toContainEqual(inkadeQueryKeys.briefingJobs());
    expect(invalidated).toContainEqual([...inkadeQueryKeys.all, "briefing-runs"]);
    expect(invalidated).toContainEqual([...inkadeQueryKeys.all, "documents"]);
    expect(invalidated).toContainEqual(inkadeQueryKeys.document(doc42));
  });

  test("inkadeQueryKeys keeps distinct pagination keys for documents and tasks", () => {
    const docPage1 = inkadeQueryKeys.documents({ spaceId: asSpaceId("spc_1"), limit: 20, offset: 0 });
    const docPage2 = inkadeQueryKeys.documents({ spaceId: asSpaceId("spc_1"), limit: 20, offset: 20 });
    expect(docPage1).not.toEqual(docPage2);

    const taskPage1 = inkadeQueryKeys.tasks({ status: "open", limit: 50, offset: 0 });
    const taskPage2 = inkadeQueryKeys.tasks({ status: "open", limit: 50, offset: 50 });
    expect(taskPage1).not.toEqual(taskPage2);
  });

  test("reduceActiveAgentTools and pruneStaleAgentTools track and age out concurrent tool calls", () => {
    const started = reduceActiveAgentTools(
      [],
      {
        ...makeEventBase({ documentId: asDocumentId("doc_9") }),
        type: "agent.tool.started",
        payload: {
          invocationId: "inv_1",
          transport: "mcp",
          toolName: "patch_document_section",
          tokenId: asApiTokenId("tok_1"),
          tokenName: "Cursor Agent",
          mutating: true,
        },
      },
      1_000,
    );
    expect(started).toHaveLength(1);
    expect(started[0]?.toolName).toBe("patch_document_section");
    expect(started[0]?.tokenName).toBe("Cursor Agent");

    expect(pruneStaleAgentTools(started, 15_000, 10_000)).toHaveLength(1);
    expect(pruneStaleAgentTools(started, 15_000, 20_000)).toHaveLength(0);

    const finished = reduceActiveAgentTools(
      started,
      {
        ...makeEventBase(),
        type: "agent.tool.finished",
        payload: {
          invocationId: "inv_1",
          transport: "mcp",
          toolName: "patch_document_section",
          tokenId: asApiTokenId("tok_1"),
          tokenName: "Cursor Agent",
          mutating: true,
          status: "ok",
        },
      },
      1_200,
    );
    expect(finished).toHaveLength(0);
  });

  test("inkadeQueries builds stable queryOptions factories aligned with inkadeQueryKeys", () => {
    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:3456" });
    const docId = asDocumentId("doc_opts_1");

    expect([...inkadeQueries.bootstrap(client).queryKey]).toEqual([...inkadeQueryKeys.bootstrap()]);
    expect([...inkadeQueries.whoami(client).queryKey]).toEqual([...inkadeQueryKeys.whoami()]);
    expect([...inkadeQueries.spaces(client, true).queryKey]).toEqual([
      ...inkadeQueryKeys.spaces(true),
    ]);
    expect([...inkadeQueries.document(client, docId).queryKey]).toEqual([
      ...inkadeQueryKeys.document(docId),
    ]);
    expect([...inkadeQueries.outlineNodes(client, docId).queryKey]).toEqual([
      ...inkadeQueryKeys.outlineNodes(docId),
    ]);
    expect([...inkadeQueries.tasks(client, { status: "open" }).queryKey]).toEqual([
      ...inkadeQueryKeys.tasks({ status: "open" }),
    ]);
    expect([...inkadeQueries.aiSettings(client).queryKey]).toEqual([
      ...inkadeQueryKeys.aiSettings(),
    ]);
  });

  test("query helpers forward refetchInterval, drop undefined filter keys, and use null sentinels", () => {
    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:3456" });
    const opts = applyBaseOptions(
      { enabled: true, staleTime: 5_000, refetchInterval: 2_500 },
      false,
    );
    expect(opts).toEqual({
      enabled: false,
      staleTime: 5_000,
      refetchInterval: 2_500,
    });

    const filtered = pickDefinedFields(
      { spaceId: asSpaceId("spc_1"), tag: undefined, pinnedOnly: true },
      ["spaceId", "tag", "pinnedOnly"],
    );
    expect(filtered).toEqual({ spaceId: asSpaceId("spc_1"), pinnedOnly: true });
    expect("tag" in filtered).toBe(false);

    const pending = nullableIdQuery(
      undefined,
      inkadeQueryKeys.spaceSchemaPrefix(),
      "spaceId is required",
      (id) => inkadeQueries.spaceSchema(client, id as never),
    );
    expect(pending.queryKey).toEqual([...inkadeQueryKeys.spaceSchemaPrefix(), null]);
    expect(pending.enabled).toBe(false);
  });

  test("startInkadeRealtimeSyncSubscription transitions state to fatal and clears activeTools on 403", async () => {
    const queryClient = new QueryClient();
    let state = "idle" as RealtimeConnectionState;
    let reconnectAttempt = 3;
    let lastEventSeq: number | null = null;
    let activeTools = [
      {
        invocationId: "inv_stale",
        toolName: "get_document",
        tokenName: "Agent",
        startedAtMs: Date.now(),
      },
    ] as readonly ActiveAgentToolCall[];
    const observedStates: RealtimeConnectionState[] = [];
    let fetchCalls = 0;

    const applyUpdate = <T,>(current: T, next: React.SetStateAction<T>): T =>
      typeof next === "function" ? (next as (prev: T) => T)(current) : next;

    const sub = startInkadeRealtimeSyncSubscription({
      queryClient,
      baseUrl: "http://127.0.0.1:3456",
      fetch: () => {
        fetchCalls += 1;
        return Promise.resolve(
          new Response(JSON.stringify({ error: { code: "FORBIDDEN", message: "Forbidden" } }), {
            status: 403,
            headers: { "content-type": "application/json" },
          }),
        );
      },
      setState: (next) => {
        state = applyUpdate(state, next);
        observedStates.push(state);
      },
      setReconnectAttempt: (next) => {
        reconnectAttempt = applyUpdate(reconnectAttempt, next);
      },
      setLastEventSeq: (next) => {
        lastEventSeq = applyUpdate(lastEventSeq, next);
      },
      setActiveTools: (next) => {
        activeTools = applyUpdate(activeTools, next);
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 30));
    sub.unsubscribe();

    expect(fetchCalls).toBe(1);
    expect(observedStates[0]).toBe("connecting");
    expect(state).toBe("fatal");
    expect(reconnectAttempt).toBe(0);
    expect(activeTools).toHaveLength(0);
    expect(lastEventSeq).toBeNull();
  });
});
