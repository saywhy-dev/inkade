import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  asAuditBatchId,
  asDocumentId,
  asEntityCommentId,
  asOutlineNodeId,
  asRevisionId,
  asSpaceId,
  asWorkspaceId,
  type DocumentId,
  type DocumentRevision,
  type OutlineNode,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestNode,
  makeTestSpace,
  WEB_TEST_ISO,
} from "../../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
} from "../../../test-utils/render-with-app.tsx";
import { DailyOutlineView } from "../../daily/DailyOutlineView.tsx";
import { DocumentDetailView } from "../DocumentDetailView.tsx";
import { InboxDocumentDetail } from "../../inbox/InboxDocumentDetail.tsx";
import { DocumentListView } from "../../library/DocumentListView.tsx";
import { usePreferencesStore } from "../../shell/preferences-store.ts";
import { useWorkspaceShellStore } from "../../shell/workspace-shell-store.ts";
import { useDocumentReviewRequestHost } from "./useDocumentReviewRequestHost.ts";

const WORKSPACE_ID = "ws_default";
const USER_ID = "usr_history_host";
const ORIGIN = "http://localhost:3456";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeWhoami() {
  return {
    workspaceId: asWorkspaceId(WORKSPACE_ID),
    principalKind: "user" as const,
    tokenId: null,
    tokenName: "",
    userId: USER_ID,
    scope: {
      permission: "admin",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: false,
    },
    visibleSpaces: [],
    effectiveSummary: {
      permission: "admin",
      allowedSpaceIds: "*",
      includeDescendants: true,
      tagAllowlist: null,
      allowedEntityTypes: null,
      denyHardDelete: false,
    },
  };
}

function makeRevision(docId: ReturnType<typeof asDocumentId>, version: number, markdown: string): DocumentRevision {
  return {
    id: asRevisionId(`rev_${docId}_${version}`),
    documentId: docId,
    version,
    contentMarkdown: markdown,
    changeSummary: `Revision v${version}`,
    actorType: "human",
    actorId: null,
    createdAt: WEB_TEST_ISO,
    batchId: version === 2 ? asAuditBatchId("bat_host_001") : null,
  };
}

function makeDiffBody(fromVersion: number, toVersion: number) {
  return {
    fromVersion,
    toVersion,
    diff: {
      additions: 1,
      deletions: 0,
      hunks: [
        {
          oldStart: 1,
          oldLines: 1,
          newStart: 1,
          newLines: 2,
          lines: [" Initial line.", "+Host review line."],
        },
      ],
      unifiedPatch: "@@ -1,1 +1,2 @@\n Initial line.\n+Host review line.",
    },
  };
}

interface HistoryFetchHost {
  readonly date: string;
  readonly dailyDoc: ReturnType<typeof makeTestDoc>;
  readonly dailyNodes: readonly OutlineNode[];
  readonly revisions: readonly DocumentRevision[];
}

function createHistoryFetch(options: {
  readonly date: string;
  readonly dailyDoc: ReturnType<typeof makeTestDoc>;
  readonly dailyNodes: readonly OutlineNode[];
  readonly revisions: readonly DocumentRevision[];
  readonly extraHosts?: readonly HistoryFetchHost[];
}) {
  const hosts: readonly HistoryFetchHost[] = [
    {
      date: options.date,
      dailyDoc: options.dailyDoc,
      dailyNodes: options.dailyNodes,
      revisions: options.revisions,
    },
    ...(options.extraHosts ?? []),
  ];
  return (input: RequestInfo | URL): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const parsed = new URL(url, ORIGIN);
    const path = parsed.pathname;
    if (path === "/api/v1/whoami") return Promise.resolve(jsonResponse(makeWhoami()));
    if (path.includes("/revisions/diff")) {
      const from = Number(parsed.searchParams.get("fromVersion") ?? parsed.searchParams.get("from") ?? 1);
      const to = Number(parsed.searchParams.get("toVersion") ?? parsed.searchParams.get("to") ?? 2);
      return Promise.resolve(jsonResponse(makeDiffBody(from, to)));
    }
    if (path.endsWith("/revisions")) {
      const matched = hosts.find((host) => path.includes(host.dailyDoc.id));
      return Promise.resolve(jsonResponse({ revisions: matched?.revisions ?? options.revisions }));
    }
    if (path.startsWith("/api/v1/documents/daily/")) {
      const requestedDate = decodeURIComponent(path.slice("/api/v1/documents/daily/".length));
      const matched = hosts.find((host) => host.date === requestedDate) ?? hosts[0];
      return Promise.resolve(
        jsonResponse({
          document: matched!.dailyDoc,
          nodes: matched!.dailyNodes,
          created: false,
        }),
      );
    }
    const nodeHost = hosts.find((host) => path === `/api/v1/documents/${host.dailyDoc.id}/nodes`);
    if (nodeHost) return Promise.resolve(jsonResponse({ nodes: nodeHost.dailyNodes }));
    const docHost = hosts.find((host) => path === `/api/v1/documents/${host.dailyDoc.id}`);
    if (docHost) return Promise.resolve(jsonResponse({ document: docHost.dailyDoc }));
    if (path === "/api/v1/outline-nodes/batch") {
      return Promise.resolve(
        jsonResponse({
          documentId: options.dailyDoc.id,
          tempIdMap: {},
          created: [],
          updated: [],
          moved: [],
          deletedIds: [],
          nodes: options.dailyNodes,
        }),
      );
    }
    if (path === "/api/v1/documents") {
      return Promise.resolve(
        jsonResponse({
          documents: hosts.map((host) => host.dailyDoc),
          total: hosts.length,
          hasMore: false,
        }),
      );
    }
    if (path === "/api/v1/comments") {
      return Promise.resolve(jsonResponse({ comments: [], total: 0, hasMore: false }));
    }
    if (path === "/api/v1/spaces") return Promise.resolve(jsonResponse({ spaces: [] }));
    if (path.endsWith("/workspace-summary") || path === "/api/v1/workspace/summary") {
      return Promise.resolve(jsonResponse({ docCount: 1, taskCount: 0, inboxCount: 0, dailyActivity: [], tags: [] }));
    }
    if (path === "/api/v1/tasks") return Promise.resolve(jsonResponse({ tasks: [], total: 0, hasMore: false }));
    if (path === "/api/v1/projects") return Promise.resolve(jsonResponse({ projects: [] }));
    if (path === "/api/v1/workflow-states") return Promise.resolve(jsonResponse({ states: [] }));
    if (path === "/api/v1/thread-bindings") return Promise.resolve(jsonResponse({ bindings: [] }));
    if (path === "/api/v1/templates") return Promise.resolve(jsonResponse({ templates: [] }));
    return Promise.resolve(jsonResponse({}));
  };
}

function seedDailyDocumentHost(
  queryClient: ReturnType<typeof createTestQueryClient>,
  options: {
    readonly doc: ReturnType<typeof makeTestDoc>;
    readonly date: string;
    readonly nodes: readonly OutlineNode[];
    readonly revisions: readonly DocumentRevision[];
  },
) {
  const space = makeTestSpace({ id: options.doc.spaceId });
  queryClient.setQueryData(inkadeQueryKeys.whoami(), makeWhoami());
  queryClient.setQueryData(inkadeQueryKeys.document(options.doc.id), options.doc);
  queryClient.setQueryData(inkadeQueryKeys.spaces(false), [space]);
  queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), [options.doc]);
  queryClient.setQueryData(inkadeQueryKeys.documents({ kind: "outline", limit: 90 }), [options.doc]);
  queryClient.setQueryData(inkadeQueryKeys.dailyOutline(options.date), {
    document: options.doc,
    nodes: options.nodes,
    created: false,
  });
  queryClient.setQueryData(inkadeQueryKeys.outlineNodes(options.doc.id), options.nodes);
  queryClient.setQueryData(inkadeQueryKeys.revisions(options.doc.id), options.revisions);
  queryClient.setQueryData(
    inkadeQueryKeys.threadBindings({ targetType: "document", targetId: options.doc.id }),
    [],
  );
  queryClient.setQueryData(
    inkadeQueryKeys.entityComments({
      targetType: "document",
      targetId: options.doc.id,
      limit: 200,
    }),
    [],
  );
  queryClient.setQueryData(
    inkadeQueryKeys.attachments({ entityType: "document", entityId: options.doc.id }),
    [],
  );
  return space;
}

function ReviewRequestHostProbe({ documentId }: { readonly documentId: DocumentId | null }) {
  useDocumentReviewRequestHost(documentId);
  return null;
}

describe("History review host consumers", () => {
  let harness: WebDomHarness | null = null;

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US" });
    useWorkspaceShellStore.setState({
      activeRightRail: null,
      documentReviewRequest: null,
    });
  });

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("opens history review from a Daily host request and clears the consumed request", async () => {
    const date = "2026-12-11";
    const dailyDoc = makeTestDoc({
      id: asDocumentId("doc_daily_host"),
      kind: "outline",
      dailyDate: date,
      title: date,
      version: 2,
      contentMarkdown: "# 2026-12-11\n\n## Host review line",
    });
    const node = makeTestNode({
      id: asOutlineNodeId("nod_daily_host_1"),
      documentId: dailyDoc.id,
      contentMarkdown: "Host review line",
      contentText: "Host review line",
    });
    const revisions = [
      makeRevision(dailyDoc.id, 1, "# 2026-12-11\n\nInitial line."),
      makeRevision(dailyDoc.id, 2, "# 2026-12-11\n\nInitial line.\n\nHost review line."),
    ];
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.whoami(), makeWhoami());
    const fetchImpl = createHistoryFetch({ date, dailyDoc, dailyNodes: [node], revisions });
    const client = createTestInkadeClient(fetchImpl);
    const rootRoute = createRootRoute({ component: () => <Outlet /> });
    const dailyRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => <DailyOutlineView date={date} embedded hideHeader />,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([dailyRoute]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    act(() => {
      useWorkspaceShellStore.getState().requestDocumentReview(dailyDoc.id, 2);
    });
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      client,
      container: harness!.container,
      queryClient,
    });
    try {
      await waitForCondition(
        () => harness?.container.querySelector('[data-slot="document-history-review"]') !== null,
        { label: "Daily history review opened" },
      );
      await waitForCondition(
        () => useWorkspaceShellStore.getState().documentReviewRequest === null,
        { label: "daily review request consumed" },
      );
      expect(harness!.container.querySelector('[data-testid="daily-body-container"]')).toBeNull();
      expect(harness!.container.textContent).toContain("From version v1");
      expect(harness!.container.textContent).toContain("To version v2");
    } finally {
      await handle.unmount();
    }
  });

  it("opens history review for a Daily document rendered through DocumentDetailView (Library split host)", async () => {
    const date = "2026-12-11";
    const dailyDoc = makeTestDoc({
      id: asDocumentId("doc_daily_split_host"),
      kind: "outline",
      dailyDate: date,
      title: date,
      version: 2,
      contentMarkdown: "# 2026-12-11\n\n## Host review line",
    });
    const space = makeTestSpace({ id: dailyDoc.spaceId });
    const node = makeTestNode({
      id: asOutlineNodeId("nod_daily_split_host_1"),
      documentId: dailyDoc.id,
      contentMarkdown: "Host review line",
      contentText: "Host review line",
    });
    const revisions = [
      makeRevision(dailyDoc.id, 1, "# 2026-12-11\n\nInitial line."),
      makeRevision(dailyDoc.id, 2, "# 2026-12-11\n\nInitial line.\n\nHost review line."),
    ];
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.whoami(), makeWhoami());
    queryClient.setQueryData(inkadeQueryKeys.document(dailyDoc.id), dailyDoc);
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [space]);
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), [dailyDoc]);
    queryClient.setQueryData(inkadeQueryKeys.revisions(dailyDoc.id), revisions);
    queryClient.setQueryData(inkadeQueryKeys.revisionDiff(dailyDoc.id, 1, 2), makeDiffBody(1, 2));
    queryClient.setQueryData(inkadeQueryKeys.dailyOutline(date), {
      document: dailyDoc,
      nodes: [node],
      created: false,
    });
    queryClient.setQueryData(
      inkadeQueryKeys.threadBindings({ targetType: "document", targetId: dailyDoc.id }),
      [],
    );
    const commentId = asEntityCommentId("cmt_daily_split_host");
    queryClient.setQueryData(
      inkadeQueryKeys.entityComments({ targetType: "document", targetId: dailyDoc.id, limit: 200 }),
      [
        {
          id: commentId,
          workspaceId: asWorkspaceId(WORKSPACE_ID),
          spaceId: dailyDoc.spaceId,
          targetType: "document",
          targetId: dailyDoc.id,
          parentId: null,
          anchorKind: "text_quote",
          color: "amber",
          anchor: { nodeId: node.id, quote: "Host review line" },
          bodyMarkdown: "Look at this node",
          status: "open",
          trustTier: "owner_authored",
          authorType: "human",
          authorId: null,
          authorName: "Owner",
          bindingId: null,
          wakeEventId: null,
          sentToAgentAt: null,
          resolvedAt: null,
          resolvedByType: null,
          version: 1,
          createdAt: WEB_TEST_ISO,
          updatedAt: WEB_TEST_ISO,
          deletedAt: null,
        },
      ],
    );
    queryClient.setQueryData(
      inkadeQueryKeys.attachments({ entityType: "document", entityId: dailyDoc.id }),
      [],
    );
    const client = createTestInkadeClient(
      createHistoryFetch({ date, dailyDoc, dailyNodes: [node], revisions }),
    );
    act(() => {
      useWorkspaceShellStore.getState().requestDocumentReview(dailyDoc.id, 2);
    });
    const handle = await renderWithApp(
      <DocumentDetailView
        documentId={dailyDoc.id}
        embeddedInList
        focusCommentId={commentId}
        spaces={[space]}
        workspaceDocs={[dailyDoc]}
      />,
      { client, container: harness!.container, queryClient },
    );
    try {
      await waitForCondition(
        () => harness?.container.querySelector('[data-slot="document-history-review"]') !== null,
        { label: "DocumentDetailView daily history review opened" },
      );
      await waitForCondition(
        () => useWorkspaceShellStore.getState().documentReviewRequest === null,
        { label: "split daily review request consumed" },
      );
      expect(harness!.container.textContent).toContain("From version v1");
      expect(harness!.container.textContent).toContain("To version v2");
    } finally {
      await handle.unmount();
    }
  });

  it("opens history review inside an Inbox document detail host", async () => {
    const clip = makeTestDoc({
      id: asDocumentId("doc_inbox_host"),
      spaceId: asSpaceId("spc_inbox"),
      kind: "clip",
      title: "Inbox Clip",
      slug: "inbox-clip",
      version: 2,
      contentMarkdown: "# Inbox Clip\n\nInitial line.\n\nHost review line.",
    });
    const revisions = [
      makeRevision(clip.id, 1, "# Inbox Clip\n\nInitial line."),
      makeRevision(clip.id, 2, "# Inbox Clip\n\nInitial line.\n\nHost review line."),
    ];
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.revisions(clip.id), revisions);
    queryClient.setQueryData(
      [...inkadeQueryKeys.revisions(clip.id, { limit: 50 }), "page"],
      { revisions, total: revisions.length, hasMore: false, nextCursor: null },
    );
    queryClient.setQueryData(inkadeQueryKeys.revisionDiff(clip.id, 1, 2), makeDiffBody(1, 2));
    const item = {
      kind: "clip" as const,
      id: `clip:${clip.id}`,
      bucket: "clips" as const,
      priority: 4 as const,
      doc: clip,
      title: clip.title,
      subtitle: clip.excerpt,
      unread: false,
      snoozedUntil: null,
      sortAt: clip.updatedAt,
    };
    act(() => {
      useWorkspaceShellStore.getState().requestDocumentReview(clip.id, 2);
    });
    const handle = await renderWithApp(
      <InboxDocumentDetail
        allDocs={[clip]}
        applyReviewPending={false}
        archiveOutPending={false}
        convertPending={false}
        detailPending={false}
        effectiveTheme="light"
        fullDoc={clip}
        hasReviewDiff
        inboxSpaceId={asSpaceId("spc_inbox")}
        item={item}
        latestReviewRevision={revisions[1] ?? null}
        markReadPending={false}
        metaControls={null}
        moveMenuOpen={false}
        onApplyReview={() => {}}
        onArchiveOut={() => {}}
        onBackToQueue={() => {}}
        onConvertToArticle={() => {}}
        onDispatchTarget={() => {}}
        onMarkRead={() => {}}
        onMoveMenuOpenChange={() => {}}
        onMoveToSpace={() => {}}
        onOpenDocument={() => {}}
        onOpenWikilink={() => {}}
        onTrash={() => {}}
        previousReviewRevision={revisions[0] ?? null}
        reviewRevisionsPending={false}
        shortcutsAllowed
        spaces={[makeTestSpace({ id: asSpaceId("spc_inbox") })]}
        targetSpaces={[makeTestSpace({ id: asSpaceId("spc_inbox") })]}
        trashPending={false}
      />,
      { container: harness!.container, queryClient },
    );
    try {
      await waitForCondition(
        () => harness?.container.querySelector('[data-testid="inbox-history-review-container"]') !== null,
        { label: "Inbox history review opened" },
      );
      await waitForCondition(
        () => useWorkspaceShellStore.getState().documentReviewRequest === null,
        { label: "inbox review request consumed" },
      );
      expect(harness!.container.querySelector('[data-slot="document-history-review"]')).not.toBeNull();
      expect(harness!.container.textContent).toContain("From version v1");
      expect(harness!.container.textContent).toContain("To version v2");
    } finally {
      await handle.unmount();
    }
  });
  it("opens history review in the non-split Library host and clears the request", async () => {
    const doc = makeTestDoc({
      id: asDocumentId("doc_library_history_host"),
      spaceId: asSpaceId("spc_library_history"),
      kind: "article",
      title: "Library History Host",
      version: 2,
      contentMarkdown: "# Library History Host\n\nInitial line.\n\nHost review line.",
    });
    const space = makeTestSpace({ id: doc.spaceId, name: "Library History Space" });
    const revisions = [
      makeRevision(doc.id, 1, "# Library History Host\n\nInitial line."),
      makeRevision(doc.id, 2, "# Library History Host\n\nInitial line.\n\nHost review line."),
    ];
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.whoami(), makeWhoami());
    queryClient.setQueryData(inkadeQueryKeys.document(doc.id), doc);
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [space]);
    queryClient.setQueryData(inkadeQueryKeys.propertySchemas({ entityType: "document" }), []);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);
    queryClient.setQueryData(inkadeQueryKeys.savedViews(), []);
    queryClient.setQueryData(inkadeQueryKeys.revisions(doc.id), revisions);
    queryClient.setQueryData(inkadeQueryKeys.revisionDiff(doc.id, 1, 2), makeDiffBody(1, 2));
    queryClient.setQueryData(
      inkadeQueryKeys.entityComments({
        targetType: "document",
        targetId: doc.id,
        limit: 200,
      }),
      [],
    );
    queryClient.setQueryData(
      inkadeQueryKeys.attachments({ entityType: "document", entityId: doc.id }),
      [],
    );
    queryClient.setQueryData([...inkadeQueryKeys.documents(), "infinite"], {
      pages: [[doc]],
      pageParams: [0],
    });

    usePreferencesStore.getState().updatePreferences({
      library: { displayOptions: { showSplitPreview: false } },
    });
    const client = createTestInkadeClient(
      createHistoryFetch({
        date: "2026-12-11",
        dailyDoc: doc,
        dailyNodes: [],
        revisions,
      }),
    );
    const handle = await renderWithApp(
      <DocumentListView
        onSelectDocument={() => undefined}
        urlState={{ view: "table" }}
      />,
      {
        client,
        container: harness!.container,
        queryClient,
      },
    );
    try {
      const row = await waitForCondition(
        () =>
          harness?.container.querySelector<HTMLElement>(
            '[data-doc-id="doc_library_history_host"]',
          ) ?? null,
        { label: "non-split Library table row rendered" },
      );
      await act(async () => {
        row.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
        await Promise.resolve();
      });
      act(() => {
        useWorkspaceShellStore.getState().requestDocumentReview(doc.id, 2);
      });
      await waitForCondition(
        () => harness?.container.querySelector('[data-slot="document-history-review"]') !== null,
        { label: "non-split Library history review opened" },
      );
      await waitForCondition(
        () => useWorkspaceShellStore.getState().documentReviewRequest === null,
        { label: "non-split Library review request consumed" },
      );
      expect(harness!.container.textContent).toContain("From version v1");
      expect(harness!.container.textContent).toContain("To version v2");
    } finally {
      await handle.unmount();
    }
  });

  it("clears an unconsumed history review request when the matched host switches documents", async () => {
    const docA = asDocumentId("doc_review_switch_a");
    const docB = asDocumentId("doc_review_switch_b");
    act(() => {
      useWorkspaceShellStore.getState().requestDocumentReview(docA, 2);
    });
    const handle = await renderWithApp(<ReviewRequestHostProbe documentId={docA} />, {
      container: harness!.container,
    });
    try {
      expect(useWorkspaceShellStore.getState().documentReviewRequest?.documentId).toBe(docA);
      await handle.rerender(<ReviewRequestHostProbe documentId={docB} />);
      await waitForCondition(
        () => useWorkspaceShellStore.getState().documentReviewRequest === null,
        { label: "stale review request cleared on document switch" },
      );
    } finally {
      await handle.unmount();
    }
  });

  it("clears an unconsumed history review request when the matched host unmounts", async () => {
    const doc = asDocumentId("doc_review_unmount");
    act(() => {
      useWorkspaceShellStore.getState().requestDocumentReview(doc, 2);
    });
    const handle = await renderWithApp(<ReviewRequestHostProbe documentId={doc} />, {
      container: harness!.container,
    });
    expect(useWorkspaceShellStore.getState().documentReviewRequest?.documentId).toBe(doc);
    await handle.unmount();
    expect(useWorkspaceShellStore.getState().documentReviewRequest).toBeNull();
  });

  it("keeps a pending review request version intact when a second concurrent host watches another document", async () => {
    const dateA = "2026-12-11";
    const dateB = "2026-12-12";
    const docA = makeTestDoc({
      id: asDocumentId("doc_concurrent_main"),
      kind: "outline",
      dailyDate: dateA,
      title: dateA,
      version: 3,
      contentMarkdown: "# 2026-12-11\n\nMain v3",
    });
    const docB = makeTestDoc({
      id: asDocumentId("doc_concurrent_side_peek"),
      kind: "outline",
      dailyDate: dateB,
      title: dateB,
      version: 3,
      contentMarkdown: "# 2026-12-12\n\nSide peek v3",
    });
    const nodesA = [
      makeTestNode({
        id: asOutlineNodeId("nod_concurrent_main_1"),
        documentId: docA.id,
        contentMarkdown: "Main node",
        contentText: "Main node",
      }),
    ];
    const nodesB = [
      makeTestNode({
        id: asOutlineNodeId("nod_concurrent_side_peek_1"),
        documentId: docB.id,
        contentMarkdown: "Side peek node",
        contentText: "Side peek node",
      }),
    ];
    const revisionsA = [
      makeRevision(docA.id, 1, "# 2026-12-11\n\nMain v1"),
      makeRevision(docA.id, 2, "# 2026-12-11\n\nMain v2"),
      makeRevision(docA.id, 3, "# 2026-12-11\n\nMain v3"),
    ];
    const revisionsB = [
      makeRevision(docB.id, 1, "# 2026-12-12\n\nSide peek v1"),
      makeRevision(docB.id, 2, "# 2026-12-12\n\nSide peek v2"),
      makeRevision(docB.id, 3, "# 2026-12-12\n\nSide peek v3"),
    ];
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    const spaceA = seedDailyDocumentHost(queryClient, {
      doc: docA,
      date: dateA,
      nodes: nodesA,
      revisions: revisionsA,
    });
    seedDailyDocumentHost(queryClient, {
      doc: docB,
      date: dateB,
      nodes: nodesB,
      revisions: revisionsB,
    });
    const client = createTestInkadeClient(
      createHistoryFetch({
        date: dateA,
        dailyDoc: docA,
        dailyNodes: nodesA,
        revisions: revisionsA,
        extraHosts: [
          { date: dateB, dailyDoc: docB, dailyNodes: nodesB, revisions: revisionsB },
        ],
      }),
    );
    const handle = await renderWithApp(
      <div>
        <div data-testid="main-host">
          <DocumentDetailView
            documentId={docA.id}
            embeddedInList
            spaces={[spaceA]}
            workspaceDocs={[docA, docB]}
          />
        </div>
        <div data-testid="side-peek-host">
          <DocumentDetailView
            documentId={docB.id}
            embeddedInList
            spaces={[spaceA]}
            workspaceDocs={[docA, docB]}
          />
        </div>
      </div>,
      { client, container: harness!.container, queryClient },
    );
    try {
      act(() => {
        useWorkspaceShellStore.getState().requestDocumentReview(docA.id, 2);
      });
      const mainHost = await waitForCondition(
        () => {
          const host = harness?.container.querySelector('[data-testid="main-host"]');
          return host?.querySelector('[data-slot="document-history-review"]') ? host : null;
        },
        { label: "main host opened requested history review version" },
      );
      await waitForCondition(
        () => useWorkspaceShellStore.getState().documentReviewRequest === null,
        { label: "concurrent main host review request consumed" },
      );
      expect(mainHost.textContent).toContain("From version v1");
      expect(mainHost.textContent).toContain("To version v2");
      const sideHostAfterMain = harness!.container.querySelector('[data-testid="side-peek-host"]');
      expect(sideHostAfterMain?.querySelector('[data-slot="document-history-review"]')).toBeNull();
      expect(
        sideHostAfterMain?.querySelector('[data-testid="daily-body-container"]'),
      ).not.toBeNull();

      act(() => {
        useWorkspaceShellStore.getState().requestDocumentReview(docB.id, 2);
      });
      const sideHost = await waitForCondition(
        () => {
          const host = harness?.container.querySelector('[data-testid="side-peek-host"]');
          return host?.querySelector('[data-slot="document-history-review"]') ? host : null;
        },
        { label: "side peek host opened requested history review version" },
      );
      await waitForCondition(
        () => useWorkspaceShellStore.getState().documentReviewRequest === null,
        { label: "concurrent side peek review request consumed" },
      );
      expect(sideHost.textContent).toContain("From version v1");
      expect(sideHost.textContent).toContain("To version v2");
    } finally {
      await handle.unmount();
    }
  });

  it("consumes a second review request while the review surface stays mounted", async () => {
    const date = "2026-12-11";
    const doc = makeTestDoc({
      id: asDocumentId("doc_sequential_review"),
      kind: "outline",
      dailyDate: date,
      title: date,
      version: 3,
      contentMarkdown: "# 2026-12-11\n\nSequential v3",
    });
    const nodes = [
      makeTestNode({
        id: asOutlineNodeId("nod_sequential_review_1"),
        documentId: doc.id,
        contentMarkdown: "Sequential node",
        contentText: "Sequential node",
      }),
    ];
    const revisions = [
      makeRevision(doc.id, 1, "# 2026-12-11\n\nSequential v1"),
      makeRevision(doc.id, 2, "# 2026-12-11\n\nSequential v2"),
      makeRevision(doc.id, 3, "# 2026-12-11\n\nSequential v3"),
    ];
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    const space = seedDailyDocumentHost(queryClient, {
      doc,
      date,
      nodes,
      revisions,
    });
    const client = createTestInkadeClient(
      createHistoryFetch({ date, dailyDoc: doc, dailyNodes: nodes, revisions }),
    );
    const handle = await renderWithApp(
      <DocumentDetailView
        documentId={doc.id}
        embeddedInList
        spaces={[space]}
        workspaceDocs={[doc]}
      />,
      { client, container: harness!.container, queryClient },
    );
    try {
      act(() => {
        useWorkspaceShellStore.getState().requestDocumentReview(doc.id, 2);
      });
      await waitForCondition(
        () => {
          const container = harness?.container;
          return Boolean(
            container?.querySelector('[data-slot="document-history-review"]') &&
              container.textContent?.includes("From version v1") &&
              container.textContent?.includes("To version v2") &&
              useWorkspaceShellStore.getState().documentReviewRequest === null,
          );
        },
        { label: "first sequential review request consumed" },
      );

      act(() => {
        useWorkspaceShellStore.getState().requestDocumentReview(doc.id, 1);
      });
      await waitForCondition(
        () => {
          const snapshot = harness?.container.querySelector<HTMLElement>(
            '[data-slot="revision-snapshot"]',
          );
          return (
            snapshot?.dataset.snapshotVersion === "1" &&
            useWorkspaceShellStore.getState().documentReviewRequest === null
          );
        },
        { label: "second sequential review request switches to v1 snapshot" },
      );
    } finally {
      await handle.unmount();
    }
  });

  it("opens diff automatically via initialReviewDiff, consumes it once, and suppresses header body edit actions in both embedded and standalone modes", async () => {
    harness!.window.HTMLElement.prototype.scrollTo = () => {};
    const doc = makeTestDoc({
      id: asDocumentId("doc_review_diff_header"),
      title: "Review Diff Host Doc",
      version: 2,
      contentMarkdown: "# Review Diff Host Doc\n\nUpdated text",
    });
    const revisions = [
      makeRevision(doc.id, 1, "# Review Diff Host Doc\n\nOriginal text"),
      makeRevision(doc.id, 2, "# Review Diff Host Doc\n\nUpdated text"),
    ];
    const space = makeTestSpace({ id: doc.spaceId, name: "Research" });

    for (const embeddedInList of [true, false] as const) {
      const queryClient = createTestQueryClient();
      queryClient.setDefaultOptions({
        queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
      });
      seedDailyDocumentHost(queryClient, { doc, date: "2026-12-11", nodes: [], revisions });
      queryClient.setQueryData(inkadeQueryKeys.document(doc.id), doc);
      queryClient.setQueryData(inkadeQueryKeys.spaces(false), [space]);
      queryClient.setQueryData(inkadeQueryKeys.revisions(doc.id), revisions);

      const client = createTestInkadeClient(
        createHistoryFetch({ date: "2026-12-11", dailyDoc: doc, dailyNodes: [], revisions }),
      );
      let consumedCount = 0;
      const handle = await renderWithApp(
        <DocumentDetailView
          documentId={doc.id}
          embeddedInList={embeddedInList}
          initialReviewDiff
          onConsumeReviewDiff={() => {
            consumedCount += 1;
          }}
          spaces={[space]}
          workspaceDocs={[doc]}
        />,
        { client, container: harness!.container, queryClient },
      );

      try {
        await waitForCondition(
          () => harness?.container.querySelector('[data-slot="document-history-review"]') !== null,
          { label: `history review opened (embedded=${embeddedInList})` },
        );
        expect(consumedCount).toBe(1);

        const header = harness!.container.querySelector('[data-testid="document-header"]');
        expect(header).not.toBeNull();
        expect(header?.querySelector('[data-testid="document-header-actions"]')).toBeNull();
        expect(harness!.container.querySelector('[data-testid="toggle-find-btn"]')).toBeNull();
        expect(harness!.container.querySelector('[data-testid="toggle-edit-mode-btn"]')).toBeNull();

        const closeBtn = [...harness!.container.querySelectorAll<HTMLButtonElement>("button")].find(
          (b) => b.textContent?.includes("Close diff"),
        );
        expect(closeBtn).toBeDefined();
        act(() => {
          closeBtn?.click();
        });
        await waitForCondition(
          () => harness?.container.querySelector('[data-slot="document-history-review"]') === null,
          { label: `history review closed cleanly (embedded=${embeddedInList})` },
        );
      } finally {
        await handle.unmount();
      }
    }
  });

});

