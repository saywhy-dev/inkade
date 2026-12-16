import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asOutlineNodeId,
  asWorkspaceId,
  type DocumentRecord,
  type OutlineNode,
  type Space,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestComment,
  makeTestDoc,
  makeTestNode,
  makeTestSpace,
  WEB_TEST_ISO,
} from "../../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
  type RenderedAppHandle,
} from "../../../test-utils/render-with-app.tsx";
import { DocumentDetailView } from "../DocumentDetailView.tsx";
import { useWorkspaceShellStore } from "../../shell/workspace-shell-store.ts";

const WORKSPACE_ID = "ws_default";
const USER_ID = "usr_daily_deep_link";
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

function createDeepLinkFetch(options: {
  readonly date: string;
  readonly dailyDoc: DocumentRecord;
  readonly dailyNodes: readonly OutlineNode[];
}) {
  return (input: RequestInfo | URL): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const path = new URL(url, ORIGIN).pathname;
    if (path === "/api/v1/whoami") return Promise.resolve(jsonResponse(makeWhoami()));
    if (path.startsWith("/api/v1/documents/daily/")) {
      return Promise.resolve(
        jsonResponse({
          document: options.dailyDoc,
          nodes: options.dailyNodes,
          created: false,
        }),
      );
    }
    if (path === `/api/v1/documents/${options.dailyDoc.id}/nodes`) {
      return Promise.resolve(jsonResponse({ nodes: options.dailyNodes }));
    }
    if (path === `/api/v1/documents/${options.dailyDoc.id}`) {
      return Promise.resolve(jsonResponse({ document: options.dailyDoc }));
    }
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
        jsonResponse({ documents: [options.dailyDoc], total: 1, hasMore: false }),
      );
    }
    if (path === "/api/v1/comments") {
      return Promise.resolve(jsonResponse({ comments: [], total: 0, hasMore: false }));
    }
    if (path === "/api/v1/spaces") return Promise.resolve(jsonResponse({ spaces: [] }));
    if (path.endsWith("/workspace-summary") || path === "/api/v1/workspace/summary") {
      return Promise.resolve(
        jsonResponse({ docCount: 1, taskCount: 0, inboxCount: 0, dailyActivity: [], tags: [] }),
      );
    }
    if (path === "/api/v1/tasks") {
      return Promise.resolve(jsonResponse({ tasks: [], total: 0, hasMore: false }));
    }
    if (path === "/api/v1/projects") return Promise.resolve(jsonResponse({ projects: [] }));
    if (path === "/api/v1/workflow-states") {
      return Promise.resolve(jsonResponse({ states: [] }));
    }
    if (path === "/api/v1/thread-bindings") {
      return Promise.resolve(jsonResponse({ bindings: [] }));
    }
    if (path === "/api/v1/templates") return Promise.resolve(jsonResponse({ templates: [] }));
    return Promise.resolve(jsonResponse({}));
  };
}

interface DailyDeepLinkFixture {
  readonly date: string;
  readonly dailyDoc: DocumentRecord;
  readonly nodes: readonly OutlineNode[];
  readonly nodeNodeFocus: OutlineNode;
  readonly nodeCommentFocus: OutlineNode;
  readonly nodeHeadingFocus: OutlineNode;
  readonly commentId: ReturnType<typeof asEntityCommentId>;
  readonly space: Space;
}

function makeDailyDeepLinkFixture(): DailyDeepLinkFixture {
  const date = "2026-12-12";
  const dailyDoc = makeTestDoc({
    id: asDocumentId("doc_daily_deep_link"),
    kind: "outline",
    dailyDate: date,
    title: date,
    version: 1,
    contentMarkdown: "# 2026-12-12\n\nAlpha focus target\n\nBeta comment target\n\nGamma heading marker",
  });
  const space = makeTestSpace({ id: dailyDoc.spaceId });
  const nodeNodeFocus = makeTestNode({
    id: asOutlineNodeId("nod_daily_focus_node"),
    documentId: dailyDoc.id,
    contentMarkdown: "Alpha focus target",
    contentText: "Alpha focus target",
    orderKey: "a0",
  });
  const nodeCommentFocus = makeTestNode({
    id: asOutlineNodeId("nod_daily_focus_comment"),
    documentId: dailyDoc.id,
    contentMarkdown: "Beta comment target",
    contentText: "Beta comment target",
    orderKey: "a1",
  });
  const nodeHeadingFocus = makeTestNode({
    id: asOutlineNodeId("nod_daily_focus_heading"),
    documentId: dailyDoc.id,
    contentMarkdown: "Gamma heading marker",
    contentText: "Gamma heading marker",
    orderKey: "a2",
  });
  return {
    date,
    dailyDoc,
    nodes: [nodeNodeFocus, nodeCommentFocus, nodeHeadingFocus],
    nodeNodeFocus,
    nodeCommentFocus,
    nodeHeadingFocus,
    commentId: asEntityCommentId("cmt_daily_deep_link"),
    space,
  };
}

function seedDailyDeepLinkQueries(
  queryClient: ReturnType<typeof createTestQueryClient>,
  fixture: DailyDeepLinkFixture,
) {
  queryClient.setQueryData(inkadeQueryKeys.whoami(), makeWhoami());
  queryClient.setQueryData(inkadeQueryKeys.document(fixture.dailyDoc.id), fixture.dailyDoc);
  queryClient.setQueryData(inkadeQueryKeys.spaces(false), [fixture.space]);
  queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), [fixture.dailyDoc]);
  queryClient.setQueryData(inkadeQueryKeys.documents({ kind: "outline", limit: 90 }), [
    fixture.dailyDoc,
  ]);
  queryClient.setQueryData(inkadeQueryKeys.dailyOutline(fixture.date), {
    document: fixture.dailyDoc,
    nodes: fixture.nodes,
    created: false,
  });
  queryClient.setQueryData(inkadeQueryKeys.outlineNodes(fixture.dailyDoc.id), fixture.nodes);
  queryClient.setQueryData(
    inkadeQueryKeys.threadBindings({
      targetType: "document",
      targetId: fixture.dailyDoc.id,
    }),
    [],
  );
  queryClient.setQueryData(
    inkadeQueryKeys.attachments({
      entityType: "document",
      entityId: fixture.dailyDoc.id,
    }),
    [],
  );
  queryClient.setQueryData(
    inkadeQueryKeys.entityComments({
      targetType: "document",
      targetId: fixture.dailyDoc.id,
      limit: 200,
    }),
    [
      makeTestComment({
        id: fixture.commentId,
        workspaceId: fixture.dailyDoc.workspaceId,
        spaceId: fixture.dailyDoc.spaceId,
        targetId: fixture.dailyDoc.id,
        anchor: { nodeId: fixture.nodeCommentFocus.id, quote: "Beta comment target" },
        bodyMarkdown: "Focus this node",
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
      }),
    ],
  );
}

async function expectOutlineNodeHighlighted(
  harness: WebDomHarness,
  nodeId: string,
): Promise<void> {
  await waitForCondition(
    () => {
      const el = harness.container.querySelector<HTMLElement>(
        `[data-outline-item][data-node-id="${nodeId}"]`,
      );
      return el && el.className.includes("bg-brand-subtle") ? el : null;
    },
    { label: `outline node ${nodeId} highlighted`, timeoutMs: 5_000 },
  );
  const highlighted = harness.container.querySelector<HTMLElement>(
    `[data-outline-item][data-node-id="${nodeId}"]`,
  );
  expect(highlighted?.className).toContain("bg-brand-subtle/35");
}

describe("FH-3 Daily deep-link forwarding through DocumentDetailView", () => {
  let harness: WebDomHarness | null = null;
  let handle: RenderedAppHandle | null = null;

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US" });
    useWorkspaceShellStore.setState({
      activeRightRail: null,
      documentReviewRequest: null,
    });
  });

  afterEach(async () => {
    await handle?.unmount();
    handle = null;
    harness?.cleanup();
    harness = null;
  });

  async function mountDailyDetail(overrides: {
    readonly focusNodeId?: OutlineNode["id"];
    readonly focusCommentId?: ReturnType<typeof asEntityCommentId>;
    readonly focusHeading?: string;
  }): Promise<DailyDeepLinkFixture> {
    const fixture = makeDailyDeepLinkFixture();
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    seedDailyDeepLinkQueries(queryClient, fixture);
    const client = createTestInkadeClient(
      createDeepLinkFetch({
        date: fixture.date,
        dailyDoc: fixture.dailyDoc,
        dailyNodes: fixture.nodes,
      }),
    );
    handle = await renderWithApp(
      <DocumentDetailView
        documentId={fixture.dailyDoc.id}
        embeddedInList
        focusCommentId={overrides.focusCommentId}
        focusHeading={overrides.focusHeading}
        focusNodeId={overrides.focusNodeId}
        spaces={[fixture.space]}
        workspaceDocs={[fixture.dailyDoc]}
      />,
      { client, container: harness!.container, queryClient },
    );
    return fixture;
  }

  it("forwards focusNodeId and highlights the target outline node", async () => {
    const fixture = await mountDailyDetail({ focusNodeId: asOutlineNodeId("nod_daily_focus_node") });
    expect(harness!.container.querySelector('[data-slot="document-history-review"]')).toBeNull();
    await expectOutlineNodeHighlighted(harness!, fixture.nodeNodeFocus.id);
  });

  it("forwards focusCommentId and highlights the node anchored to the comment", async () => {
    const mounted = await mountDailyDetail({
      focusCommentId: asEntityCommentId("cmt_daily_deep_link"),
    });
    expect(harness!.container.querySelector('[data-slot="document-history-review"]')).toBeNull();
    await expectOutlineNodeHighlighted(harness!, mounted.nodeCommentFocus.id);
  });

  it("forwards focusHeading and highlights the matching node", async () => {
    const fixture = await mountDailyDetail({ focusHeading: "Gamma heading marker" });
    expect(harness!.container.querySelector('[data-slot="document-history-review"]')).toBeNull();
    await expectOutlineNodeHighlighted(harness!, fixture.nodeHeadingFocus.id);
  });
});
