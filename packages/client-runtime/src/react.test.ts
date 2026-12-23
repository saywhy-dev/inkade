import { describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asAuditLogId,
  asDocumentArtifactId,
  asDocumentAssetId,
  asDocumentId,
  asEntityCommentId,
  asRevisionId,
  asSpaceId,
  asWakeEventId,
  asWorkflowStateId,
  asWorkspaceId,
  createEntityChangedPayload,
  type InkadeEvent,
} from "@inkade/core";
import { QueryClient } from "@tanstack/react-query";
import React from "react";
import { createInkadeClient } from "@inkade/sdk";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  apiErrorResponse,
  FIXED_TEST_ISO,
  makeTestDocument,
  makeTestEventBase,
  waitForCondition,
} from "./test-helpers/index.ts";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import {
  applyBaseOptions,
  inkadeQueries,
  nullableIdQuery,
  pickDefinedFields,
} from "./queries/index.ts";
import {
  applyInkadeEventToQueryCache,
  pruneExpiredAgentToolFailures,
  pruneStaleAgentTools,
  reduceActiveAgentTools,
  reduceRecentAgentToolFailures,
  startInkadeRealtimeSyncSubscription,
  type ActiveAgentToolCall,
  type RealtimeConnectionState,
  type RecentAgentToolFailure,
} from "./realtime.ts";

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
      ...makeTestEventBase(),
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
      ...makeTestEventBase({ documentId: doc42, documentKind: "outline" }),
      type: "entity.changed",
      payload: createEntityChangedPayload({ entity: "document", action: "updated", entityId: doc42 }),
    });
    expect(invalidated).toContainEqual([...inkadeQueryKeys.all, "documents"]);
    expect(invalidated).toContainEqual(inkadeQueryKeys.document(doc42));
    expect(invalidated).toContainEqual([...inkadeQueryKeys.all, "daily"]);

    invalidated.length = 0;
    applyInkadeEventToQueryCache(fakeQueryClient, {
      ...makeTestEventBase({ documentId: doc42 }),
      type: "entity.changed",
      payload: createEntityChangedPayload({ entity: "thread_binding", action: "claimed", entityId: "bnd_1" }),
    });
    expect(invalidated).toContainEqual([...inkadeQueryKeys.all, "thread-bindings"]);

    // Verify entity_comment, template, saved_view, and audit.rolled_back invalidations
    invalidated.length = 0;
    const docHl1 = asDocumentId("doc_hl_1");
    applyInkadeEventToQueryCache(fakeQueryClient, {
      ...makeTestEventBase({ documentId: docHl1 }),
      type: "entity.changed",
      payload: createEntityChangedPayload({
        entity: "entity_comment",
        action: "created",
        entityId: "cmt_1",
        target: { entityType: "document", entityId: docHl1 },
      }),
    });
    expect(invalidated).toContainEqual(
      inkadeQueryKeys.entityCommentThreadsPrefix("document", docHl1),
    );

    invalidated.length = 0;
    applyInkadeEventToQueryCache(fakeQueryClient, {
      ...makeTestEventBase(),
      type: "entity.changed",
      payload: createEntityChangedPayload({
        entity: "entity_comment",
        action: "deleted",
        entityId: "cmt_1",
        relatedDocumentId: docHl1,
      }),
    });
    expect(invalidated).toContainEqual([...inkadeQueryKeys.all, "entity-comments"]);

    invalidated.length = 0;
    const cmt1 = asEntityCommentId("cmt_1");
    applyInkadeEventToQueryCache(fakeQueryClient, {
      ...makeTestEventBase({ documentId: docHl1 }),
      type: "entity.changed",
      payload: createEntityChangedPayload({
        entity: "entity_comment",
        action: "commented",
        entityId: cmt1,
        commentId: cmt1,
        target: { entityType: "document", entityId: docHl1 },
      }),
    });
    expect(invalidated).toContainEqual([...inkadeQueryKeys.all, "entity-comments"]);
    expect(invalidated).toContainEqual(
      inkadeQueryKeys.entityCommentThreadsPrefix("document", docHl1),
    );
    expect(invalidated).toContainEqual(inkadeQueryKeys.entityComment(cmt1));

    invalidated.length = 0;
    applyInkadeEventToQueryCache(fakeQueryClient, {
      ...makeTestEventBase({ documentId: docHl1 }),
      type: "entity.changed",
      payload: createEntityChangedPayload({
        entity: "entity_comment",
        action: "resolved",
        entityId: cmt1,
        commentId: cmt1,
        target: { entityType: "document", entityId: docHl1 },
        meta: { resolved: true },
      }),
    });
    expect(invalidated).toContainEqual([...inkadeQueryKeys.all, "entity-comments"]);
    expect(invalidated).toContainEqual(
      inkadeQueryKeys.entityCommentThreadsPrefix("document", docHl1),
    );
    expect(invalidated).toContainEqual(inkadeQueryKeys.entityComment(cmt1));

    invalidated.length = 0;
    applyInkadeEventToQueryCache(fakeQueryClient, {
      ...makeTestEventBase(),
      type: "entity.changed",
      payload: createEntityChangedPayload({ entity: "template", action: "updated", entityId: "tpl_1" }),
    });
    expect(invalidated).toContainEqual([...inkadeQueryKeys.all, "templates"]);

    invalidated.length = 0;
    applyInkadeEventToQueryCache(fakeQueryClient, {
      ...makeTestEventBase(),
      type: "entity.changed",
      payload: createEntityChangedPayload({ entity: "saved_view", action: "created", entityId: "viw_1" }),
    });
    expect(invalidated).toContainEqual(inkadeQueryKeys.savedViews());

    invalidated.length = 0;
    const docOut1 = asDocumentId("doc_out_1");
    applyInkadeEventToQueryCache(fakeQueryClient, {
      ...makeTestEventBase({ documentId: docOut1, documentKind: "outline" }),
      type: "audit.rolled_back",
      payload: {
        target: { entityType: "document", entityId: docOut1 },
        restoredRevisionId: asRevisionId("rev_1"),
        rollbackAuditLog: {
          id: asAuditLogId("aud_1"),
          workspaceId: asWorkspaceId("ws_default"),
          principalKind: "user",
          tokenId: null,
          tokenName: null,
          transport: "rest",
          action: "rollback",
          entityType: "document",
          entityId: docOut1,
          resource: `document:${docOut1}`,
          spaceId: asSpaceId("spc_1"),
          documentId: docOut1,
          decision: "allowed",
          reason: null,
          summary: "Rollback",
          createdAt: FIXED_TEST_ISO,
        },
        affectedAuditIds: [asAuditLogId("aud_0")],
        document: makeTestDocument({ id: docOut1, kind: "outline" }),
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

    invalidated.length = 0;
    applyInkadeEventToQueryCache(fakeQueryClient, {
      ...makeTestEventBase(),
      type: "entity.changed",
      payload: createEntityChangedPayload({
        entity: "briefing_run",
        action: "failed",
        entityId: "brr_1",
      }),
    });
    expect(invalidated).toContainEqual(inkadeQueryKeys.briefingJobs());
    expect(invalidated).toContainEqual([...inkadeQueryKeys.all, "briefing-runs"]);
    expect(invalidated).toContainEqual([...inkadeQueryKeys.all, "audit-logs"]);

    invalidated.length = 0;
    applyInkadeEventToQueryCache(fakeQueryClient, {
      ...makeTestEventBase({ documentId: doc42 }),
      type: "entity.changed",
      payload: createEntityChangedPayload({
        entity: "briefing_run",
        action: "succeeded",
        entityId: "brr_1",
        relatedDocumentId: doc42,
      }),
    });
    expect(invalidated).toContainEqual(inkadeQueryKeys.briefingJobs());
    expect(invalidated).toContainEqual([...inkadeQueryKeys.all, "briefing-runs"]);
    expect(invalidated).toContainEqual([...inkadeQueryKeys.all, "documents"]);
    expect(invalidated).toContainEqual(inkadeQueryKeys.document(doc42));
  });

  test("inkadeQueryKeys keeps distinct pagination keys for documents and tasks", () => {
    const docPage1 = inkadeQueryKeys.documents({ spaceId: asSpaceId("spc_1"), limit: 20 });
    const docPage2 = inkadeQueryKeys.documents({ spaceId: asSpaceId("spc_1"), limit: 20, cursor: "cur_20" });
    expect(docPage1).not.toEqual(docPage2);

    const openStateId = asWorkflowStateId("wst_open");
    const taskPage1 = inkadeQueryKeys.tasks({ statusId: openStateId, limit: 50 });
    const taskPage2 = inkadeQueryKeys.tasks({ statusId: openStateId, limit: 50, cursor: "cur_50" });
    expect(taskPage1).not.toEqual(taskPage2);
  });

  test("reduceActiveAgentTools and pruneStaleAgentTools track and age out concurrent tool calls", () => {
    const started = reduceActiveAgentTools(
      [],
      {
        ...makeTestEventBase({ documentId: asDocumentId("doc_9") }),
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
        ...makeTestEventBase(),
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

    // Recent tool failures track only status "error" | "denied", deduplicate, cap at 5, and expire by TTL.
    const okIgnored = reduceRecentAgentToolFailures(
      [],
      {
        ...makeTestEventBase(),
        type: "agent.tool.finished",
        payload: {
          invocationId: "inv_ok",
          transport: "mcp",
          toolName: "search_documents",
          tokenId: asApiTokenId("tok_1"),
          tokenName: "Cursor Agent",
          mutating: false,
          status: "ok",
        },
      },
      1_000,
    );
    expect(okIgnored).toHaveLength(0);

    const errored = reduceRecentAgentToolFailures(
      [],
      {
        ...makeTestEventBase({ documentId: asDocumentId("doc_9") }),
        type: "agent.tool.finished",
        payload: {
          invocationId: "inv_err",
          transport: "mcp",
          toolName: "update_document",
          tokenId: asApiTokenId("tok_1"),
          tokenName: "Cursor Agent",
          mutating: true,
          status: "error",
        },
      },
      1_000,
    );
    expect(errored).toHaveLength(1);
    expect(errored[0]).toMatchObject({
      invocationId: "inv_err",
      toolName: "update_document",
      tokenName: "Cursor Agent",
      status: "error",
      finishedAtMs: 1_000,
    });

    let failures: readonly RecentAgentToolFailure[] = errored;
    for (let i = 0; i < 6; i += 1) {
      failures = reduceRecentAgentToolFailures(
        failures,
        {
          ...makeTestEventBase(),
          type: "agent.tool.finished",
          payload: {
            invocationId: `inv_denied_${i}`,
            transport: "mcp",
            toolName: `tool_${i}`,
            tokenId: asApiTokenId("tok_1"),
            tokenName: null,
            mutating: true,
            status: "denied",
          },
        },
        2_000 + i * 100,
      );
    }
    expect(failures).toHaveLength(5);
    expect(failures[0]?.invocationId).toBe("inv_denied_5");
    expect(failures[0]?.status).toBe("denied");
    expect(pruneExpiredAgentToolFailures(failures, 12_000, 14_000)).toHaveLength(5);
    expect(pruneExpiredAgentToolFailures(failures, 12_000, 15_000)).toHaveLength(0);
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
    expect([...inkadeQueries.tasks(client, { statusCategory: "unstarted" }).queryKey]).toEqual([
      ...inkadeQueryKeys.tasks({ statusCategory: "unstarted" }),
    ]);
    expect([...inkadeQueries.aiSettings(client).queryKey]).toEqual([
      ...inkadeQueryKeys.aiSettings(),
    ]);

    // Nullable publicSite query uses structured null sentinel rather than "" or "__none__"
    const missingSite = inkadeQueries.publicSite(client, undefined);
    expect([...missingSite.queryKey]).toEqual([...inkadeQueryKeys.publicSitePrefix(), null]);
    expect([...inkadeQueries.publicSite(client, "   ").queryKey]).toEqual([
      ...inkadeQueryKeys.publicSitePrefix(),
      null,
    ]);
    expect([...inkadeQueries.publicSite(client, "docs").queryKey]).toEqual([
      ...inkadeQueryKeys.publicSite("docs"),
    ]);
  });

  test("applyInkadeEventToQueryCache covers all entity.changed branches and non-entity SSE events", () => {
    const invalidated: Array<readonly unknown[]> = [];
    const fakeQueryClient = {
      invalidateQueries: (opts: { queryKey: readonly unknown[] }) => {
        invalidated.push(opts.queryKey);
        return Promise.resolve();
      },
    } as Pick<QueryClient, "invalidateQueries">;

    const docId = asDocumentId("doc_branch_1");
    const assetId = asDocumentAssetId("ast_branch_1");
    const artifactId = asDocumentArtifactId("art_branch_1");

    const cases: ReadonlyArray<{
      readonly label: string;
      readonly event: InkadeEvent;
      readonly expectedKeys: ReadonlyArray<readonly unknown[]>;
    }> = [
      {
        label: "space",
        event: {
          ...makeTestEventBase(),
          type: "entity.changed",
          payload: createEntityChangedPayload({ entity: "space", action: "updated", entityId: "spc_1" }),
        },
        expectedKeys: [[...inkadeQueryKeys.all, "spaces"], inkadeQueryKeys.workspaceSummary()],
      },
      {
        label: "entity_property_schema",
        event: {
          ...makeTestEventBase(),
          type: "entity.changed",
          payload: createEntityChangedPayload({ entity: "entity_property_schema", action: "updated", entityId: "eps_1" }),
        },
        expectedKeys: [
          inkadeQueryKeys.propertySchemasPrefix(),
          inkadeQueryKeys.schemaDiscoveryPrefix(),
          [...inkadeQueryKeys.all, "view-query"],
        ],
      },
      {
        label: "outline_node",
        event: {
          ...makeTestEventBase({ documentId: docId }),
          type: "entity.changed",
          payload: createEntityChangedPayload({
            entity: "outline_node",
            action: "updated",
            entityId: "nod_1",
            relatedDocumentId: docId,
          }),
        },
        expectedKeys: [
          inkadeQueryKeys.outlineNodes(docId),
          [...inkadeQueryKeys.all, "daily"],
        ],
      },
      {
        label: "task",
        event: {
          ...makeTestEventBase(),
          type: "entity.changed",
          payload: createEntityChangedPayload({ entity: "task", action: "updated", entityId: "tsk_1" }),
        },
        expectedKeys: [inkadeQueryKeys.tasksPrefix(), inkadeQueryKeys.entitiesQueryPrefix()],
      },
      {
        label: "preferences",
        event: {
          ...makeTestEventBase(),
          type: "entity.changed",
          payload: createEntityChangedPayload({ entity: "preferences", action: "updated", entityId: "pref_1" }),
        },
        expectedKeys: [inkadeQueryKeys.preferences()],
      },
      {
        label: "context_pack",
        event: {
          ...makeTestEventBase(),
          type: "entity.changed",
          payload: createEntityChangedPayload({ entity: "context_pack", action: "updated", entityId: "cpk_1" }),
        },
        expectedKeys: [inkadeQueryKeys.contextPacks(), [...inkadeQueryKeys.all, "context-pack"]],
      },
      {
        label: "document_asset",
        event: {
          ...makeTestEventBase({ documentId: docId }),
          type: "entity.changed",
          payload: createEntityChangedPayload({
            entity: "document_asset",
            action: "updated",
            entityId: assetId,
            relatedDocumentId: docId,
          }),
        },
        expectedKeys: [
          inkadeQueryKeys.pdfAssets(),
          inkadeQueryKeys.pdfAsset(assetId),
          inkadeQueryKeys.pdfAssetByDocument(docId),
        ],
      },
      {
        label: "document_artifact",
        event: {
          ...makeTestEventBase({ documentId: docId }),
          type: "entity.changed",
          payload: createEntityChangedPayload({
            entity: "document_artifact",
            action: "created",
            entityId: artifactId,
            relatedDocumentId: docId,
          }),
        },
        expectedKeys: [
          inkadeQueryKeys.artifact(artifactId),
          inkadeQueryKeys.artifacts(docId),
        ],
      },
      {
        label: "rss_feed",
        event: {
          ...makeTestEventBase(),
          type: "entity.changed",
          payload: createEntityChangedPayload({ entity: "rss_feed", action: "synced", entityId: "rss_1" }),
        },
        expectedKeys: [inkadeQueryKeys.rssFeeds()],
      },
      {
        label: "ingest_webhook",
        event: {
          ...makeTestEventBase(),
          type: "entity.changed",
          payload: createEntityChangedPayload({ entity: "ingest_webhook", action: "created", entityId: "whk_1" }),
        },
        expectedKeys: [inkadeQueryKeys.ingestWebhooks()],
      },
      {
        label: "briefing_job",
        event: {
          ...makeTestEventBase(),
          type: "entity.changed",
          payload: createEntityChangedPayload({ entity: "briefing_job", action: "updated", entityId: "brj_1" }),
        },
        expectedKeys: [inkadeQueryKeys.briefingJobs(), [...inkadeQueryKeys.all, "briefing-runs"]],
      },
      {
        label: "import.committed",
        event: {
          ...makeTestEventBase(),
          type: "import.committed",
          payload: {
            batchId: "bat_1" as never,
            createdCount: 2,
            updatedCount: 1,
          },
        },
        expectedKeys: [
          [...inkadeQueryKeys.all, "spaces"],
          [...inkadeQueryKeys.all, "documents"],
          [...inkadeQueryKeys.all, "audit-logs"],
        ],
      },
      {
        label: "wake.enqueued",
        event: {
          ...makeTestEventBase(),
          type: "wake.enqueued",
          payload: {
            wake: {
              id: asWakeEventId("wke_1"),
              workspaceId: asWorkspaceId("ws_default"),
              bindingId: null,
              target: { entityType: "document", entityId: docId },
              targetTitle: "Doc",
              commentId: null,
              rootWakeId: null,
              hop: 0,
              senderPrincipalId: null,
              targetTrashedAt: null,
              targetAdeKind: "codex",
              targetExternalThreadId: "thr_1",
              targetWorkspacePath: null,
              targetTokenId: null,
              senderKind: "owner",
              senderName: "Euan",
              reason: "steering",
              summary: "Ping",
              formattedPromptText: "Ping",
              sourcePayload: {
                kind: "inkade.wake.v2",
                wakeId: asWakeEventId("wke_1"),
                reason: "steering",
                senderKind: "owner",
                senderName: "Euan",
                senderPrincipalId: null,
                target: { entityType: "document", entityId: docId },
                targetTitle: "Doc",
                nodeId: null,
                commentId: null,
                bindingId: null,
                rootWakeId: null,
                hop: 0,
                summary: "Ping",
                createdAt: FIXED_TEST_ISO,
              },
              deliveryStatus: "pending",
              attemptCount: 0,
              lastError: null,
              createdAt: FIXED_TEST_ISO,
              deliveredAt: null,
              ackedAt: null,
            },
          },
        },
        expectedKeys: [inkadeQueryKeys.wakeEvents(), [...inkadeQueryKeys.all, "thread-bindings"]],
      },
      {
        label: "bridge.session.updated",
        event: {
          ...makeTestEventBase(),
          type: "bridge.session.updated",
          payload: {
            action: "heartbeat",
            session: {
              id: "brs_1" as never,
              workspaceId: asWorkspaceId("ws_default"),
              harnessName: "codex",
              adeKind: "codex",
              externalThreadId: "thr_1",
              workspacePath: "/repo",
              pid: 1234,
              capabilities: { hookDialect: null, wakesIdle: true },
              status: "online",
              lastSeenAt: FIXED_TEST_ISO,
              createdAt: FIXED_TEST_ISO,
            },
          },
        },
        expectedKeys: [inkadeQueryKeys.bridgeSessions()],
      },
    ];

    for (const entry of cases) {
      invalidated.length = 0;
      applyInkadeEventToQueryCache(fakeQueryClient, entry.event);
      for (const expectedKey of entry.expectedKeys) {
        expect(invalidated).toContainEqual(expectedKey);
      }
    }

    // embed.shell_event must not invalidate query caches
    invalidated.length = 0;
    applyInkadeEventToQueryCache(fakeQueryClient, {
      ...makeTestEventBase(),
      type: "embed.shell_event",
      payload: {
        direction: "inkade_to_host",
        embedSessionId: "esid_1",
        message: {
          protocol: "inkade.embed.v1",
          type: "inkade.route_changed",
          payload: { path: "/daily" },
        },
      },
    });
    expect(invalidated).toHaveLength(0);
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
      inkadeQueryKeys.workflowStatePrefix(),
      "stateId is required",
      (id) => inkadeQueries.workflowState(client, id as never),
    );
    expect(pending.queryKey).toEqual([...inkadeQueryKeys.workflowStatePrefix(), null]);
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
        return Promise.resolve(apiErrorResponse(403, "FORBIDDEN", "Forbidden"));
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

    await waitForCondition(() => state === "fatal", { label: "realtime 403 fatal state" });
    sub.unsubscribe();

    expect(fetchCalls).toBe(1);
    expect(observedStates[0]).toBe("connecting");
    expect(state).toBe("fatal");
    expect(reconnectAttempt).toBe(0);
    expect(activeTools).toHaveLength(0);
    expect(lastEventSeq).toBeNull();
  });

  test("startInkadeRealtimeSyncSubscription converges Sync V3 entity events via triggerPoke when SyncEngine is active, keeping derived & fallback semantics", async () => {
    const queryClient = new QueryClient();
    const invalidated: string[] = [];
    const origInvalidate = queryClient.invalidateQueries.bind(queryClient);
    queryClient.invalidateQueries = ((filters: { readonly queryKey: readonly unknown[] }, opts?: unknown) => {
      invalidated.push(JSON.stringify(filters.queryKey));
      return origInvalidate(
        filters as Parameters<QueryClient["invalidateQueries"]>[0],
        opts as Parameters<QueryClient["invalidateQueries"]>[1],
      );
    }) as QueryClient["invalidateQueries"];

    const v3AndDerivedEvents = [
      { ...makeTestEventBase({ seq: 1 }), type: "entity.changed" as const, payload: createEntityChangedPayload({ entity: "document" as const, action: "updated" as const, entityId: "doc_rt_1" }) },
      { ...makeTestEventBase({ seq: 2 }), type: "entity.changed" as const, payload: createEntityChangedPayload({ entity: "task" as const, action: "updated" as const, entityId: "tsk_rt_1" }) },
      { ...makeTestEventBase({ seq: 3 }), type: "entity.changed" as const, payload: createEntityChangedPayload({ entity: "custom:notes", action: "updated" as const, entityId: "obj_rt_1" }) },
      { ...makeTestEventBase({ seq: 4 }), type: "entity.changed" as const, payload: createEntityChangedPayload({ entity: "rss_feed" as const, action: "updated" as const, entityId: "rss_rt_1" }) },
    ];
    const streamPayload = v3AndDerivedEvents
      .map((ev) => `event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`)
      .join("");

    let engineActive = true;
    let domainPokes = 0;
    let syncGapPokes = 0;
    let receivedCount = 0;

    const makeSseStreamFetch =
      (payload: string) =>
      (
        _input: unknown,
        init?: { readonly signal?: AbortSignal | null | undefined },
      ) => {
        const stream = new ReadableStream<Uint8Array>({
          start(ctrl) {
            ctrl.enqueue(new TextEncoder().encode(payload));
            init?.signal?.addEventListener("abort", () => {
              try {
                ctrl.close();
              } catch {
                // intentional-fallback: stream already closed during teardown
              }
            });
          },
        });
        return Promise.resolve(
          new Response(stream, {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          }),
        );
      };

    const subWithEngine = startInkadeRealtimeSyncSubscription({
      queryClient,
      baseUrl: "http://127.0.0.1:3456",
      hasSyncEngine: () => engineActive,
      fetch: makeSseStreamFetch(streamPayload),
      setState: () => {},
      setReconnectAttempt: () => {},
      setLastEventSeq: () => {},
      setActiveTools: () => {},
      onEvent: () => {
        receivedCount += 1;
      },
      onDomainMutation: () => {
        domainPokes += 1;
      },
      onSyncGap: () => {
        syncGapPokes += 1;
      },
    });

    await waitForCondition(() => receivedCount === v3AndDerivedEvents.length, {
      label: "converged SSE events received",
    });
    subWithEngine.unsubscribe();

    // All 4 entity.changed events signaled triggerPoke; Sync V3 entity events skipped 24-key invalidation,
    // while derived rss_feed still ran coarse queryClient invalidation cleanly.
    expect(domainPokes).toBe(4);
    expect(invalidated.some((k) => k.includes('"documents"'))).toBe(false);
    expect(invalidated.some((k) => k.includes('"tasks"'))).toBe(false);
    expect(invalidated.some((k) => k.includes('"entities-query"'))).toBe(false);
    expect(invalidated.some((k) => k.includes('"rss-feeds"'))).toBe(true);

    // sync.gap still triggers both onSyncGap poke and coarse safety invalidation.
    invalidated.length = 0;
    const gapEvent = {
      type: "sync.gap" as const,
      workspaceId: asWorkspaceId("ws_default"),
      fromSeq: 4,
      currentSeq: 9,
    };
    const subGap = startInkadeRealtimeSyncSubscription({
      queryClient,
      baseUrl: "http://127.0.0.1:3456",
      hasSyncEngine: () => engineActive,
      fetch: makeSseStreamFetch(`event: sync.gap\ndata: ${JSON.stringify(gapEvent)}\n\n`),
      setState: () => {},
      setReconnectAttempt: () => {},
      setLastEventSeq: () => {},
      setActiveTools: () => {},
      onSyncGap: () => {
        syncGapPokes += 1;
      },
    });
    await waitForCondition(() => syncGapPokes >= 1, { label: "sync.gap received" });
    subGap.unsubscribe();
    expect(syncGapPokes).toBe(1);
    expect(invalidated.some((k) => k.includes('"workspace-summary"'))).toBe(true);

    // Without SyncEngine: Sync V3 document entity.changed preserves legacy online invalidations.
    invalidated.length = 0;
    engineActive = false;
    let fallbackReceived = 0;
    const singleDocStream = `event: entity.changed\ndata: ${JSON.stringify(v3AndDerivedEvents[0])}\n\n`;
    const subNoEngine = startInkadeRealtimeSyncSubscription({
      queryClient,
      baseUrl: "http://127.0.0.1:3456",
      hasSyncEngine: () => engineActive,
      fetch: makeSseStreamFetch(singleDocStream),
      setState: () => {},
      setReconnectAttempt: () => {},
      setLastEventSeq: () => {},
      setActiveTools: () => {},
      onEvent: () => {
        fallbackReceived += 1;
      },
    });

    await waitForCondition(() => fallbackReceived >= 1, { label: "no-engine SSE event" });
    subNoEngine.unsubscribe();
    expect(fallbackReceived).toBe(1);
    expect(invalidated.some((k) => k.includes('"documents"'))).toBe(true);
  });
});
