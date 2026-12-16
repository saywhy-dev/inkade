import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asWorkspaceId,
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
  useLocation,
} from "@tanstack/react-router";
import type React from "react";
import { act } from "react";
import { getTodayDailyDate } from "../shell/dates.ts";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestNode,
} from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import {
  clearContinueLastOutline,
  CONTINUE_LAST_OUTLINE_STORAGE_PREFIX,
  readContinueLastOutline,
  resolveContinueLastOutlineIdentity,
  writeContinueLastOutline,
} from "../../lib/continue-last-storage.ts";
import { DailyOutlineView } from "./DailyOutlineView.tsx";

const WORKSPACE_ID = "ws_default";
const USER_ID = "usr_continue_last";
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

function makeContinueIdentity() {
  const identity = resolveContinueLastOutlineIdentity({
    origin: ORIGIN,
    userId: USER_ID,
    workspaceId: WORKSPACE_ID,
  });
  if (!identity) throw new Error("missing continue-last identity");
  return identity;
}

function createDailyMockFetch(options: {
  readonly date: string;
  readonly dailyDoc: ReturnType<typeof makeTestDoc>;
  readonly dailyNodes: readonly OutlineNode[];
  readonly targetDoc?: ReturnType<typeof makeTestDoc> | undefined;
  readonly targetNodes?: readonly OutlineNode[] | undefined;
}) {
  return (input: RequestInfo | URL) => {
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
    if (options.targetDoc) {
      if (path === `/api/v1/documents/${options.targetDoc.id}/nodes`) {
        return Promise.resolve(jsonResponse({ nodes: options.targetNodes ?? [] }));
      }
      if (path === `/api/v1/documents/${options.targetDoc.id}`) {
        return Promise.resolve(jsonResponse({ document: options.targetDoc }));
      }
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
      const visibleDocs =
        options.targetDoc && options.targetDoc.trashedAt === null
          ? [options.targetDoc, options.dailyDoc]
          : [options.dailyDoc];
      return Promise.resolve(
        jsonResponse({
          documents: visibleDocs,
          total: visibleDocs.length,
          hasMore: false,
        }),
      );
    }
    if (path === "/api/v1/spaces") return Promise.resolve(jsonResponse({ spaces: [] }));
    if (path === "/api/v1/workspace/summary") {
      return Promise.resolve(
        jsonResponse({ docCount: 1, taskCount: 0, inboxCount: 0, dailyActivity: [], tags: [] }),
      );
    }
    if (path === "/api/v1/tasks") {
      return Promise.resolve(jsonResponse({ tasks: [], total: 0, hasMore: false }));
    }
    if (path === "/api/v1/projects") return Promise.resolve(jsonResponse({ projects: [] }));
    if (path === "/api/v1/workflow-states") return Promise.resolve(jsonResponse({ states: [] }));
    if (path === "/api/v1/thread-bindings") return Promise.resolve(jsonResponse({ bindings: [] }));
    if (path === "/api/v1/templates") return Promise.resolve(jsonResponse({ templates: [] }));
    return Promise.resolve(jsonResponse({}));
  };
}

function DocRouteProbe(): React.ReactElement {
  const location = useLocation();
  const search = new URLSearchParams(location.searchStr);
  const pathParts = location.pathname.split("/").filter(Boolean);
  return (
    <div
      data-doc-id={pathParts[pathParts.length - 1] ?? ""}
      data-node-id={search.get("nodeId") ?? ""}
      data-testid="doc-route-probe"
    >
      {location.pathname}
    </div>
  );
}

describe("Daily continue-last outline banner", () => {
  let harness: WebDomHarness | null = null;
  const prevScrollToDescriptor = Object.getOwnPropertyDescriptor(globalThis, "scrollTo");

  afterEach(() => {
    if (prevScrollToDescriptor) {
      Object.defineProperty(globalThis, "scrollTo", prevScrollToDescriptor);
    } else {
      delete (globalThis as Record<string, unknown>)["scrollTo"];
    }
    harness?.cleanup();
    harness = null;
  });

  async function mountDaily(options: {
    readonly date: string;
    readonly fetchImpl: (input: RequestInfo | URL) => Promise<Response>;
  }) {
    Object.defineProperty(globalThis, "scrollTo", { configurable: true, writable: true, value: () => {} });
    if (harness) Object.defineProperty(harness.window, "scrollTo", { configurable: true, writable: true, value: () => {} });
    const rootRoute = createRootRoute({ component: () => <Outlet /> });
    const dailyRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => <DailyOutlineView date={options.date} embedded hideHeader />,
    });
    const docRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/docs/$docId",
      component: () => <DocRouteProbe />,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([dailyRoute, docRoute]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    const client = createTestInkadeClient(options.fetchImpl);
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.whoami(), makeWhoami());
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness?.container,
      client,
      queryClient,
    });
    return { handle, queryClient, client };
  }

  it("shows a live authorized outline title and navigates to the recorded node on click", async () => {
    harness = installWebDomHarness({ url: `${ORIGIN}/`, locale: "en-US" });
    const date = getTodayDailyDate();
    const dailyDoc = makeTestDoc({
      id: asDocumentId("doc_daily_today"),
      kind: "outline",
      dailyDate: date,
      title: date,
    });
    const targetDoc = makeTestDoc({
      id: asDocumentId("doc_continue_target"),
      kind: "outline",
      title: "Authorized Outline",
      dailyDate: null,
    });
    const targetNode = makeTestNode({
      id: asOutlineNodeId("nod_continue_target"),
      documentId: targetDoc.id,
      contentMarkdown: "Resume here",
      contentText: "Resume here",
    });
    const identity = makeContinueIdentity();
    writeContinueLastOutline(identity, {
      docId: targetDoc.id,
      nodeId: targetNode.id,
      updatedAt: "2026-12-04T08:00:00.000Z",
    });
    const { handle } = await mountDaily({
      date,
      fetchImpl: createDailyMockFetch({
        date,
        dailyDoc,
        dailyNodes: [],
        targetDoc,
        targetNodes: [targetNode],
      }),
    });
    try {
      await waitForCondition(
        () => harness?.container.querySelector('[data-testid="daily-continue-last-banner"]') ?? null,
        { label: "continue-last banner" },
      );
      expect(
        harness.container.querySelector('[data-testid="daily-continue-last-title"]')?.textContent,
      ).toBe("Authorized Outline");

      const openButton = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="daily-continue-last-open"]',
      );
      expect(openButton).not.toBeNull();
      act(() => {
        openButton?.click();
      });
      await waitForCondition(
        () => harness?.container.querySelector('[data-testid="doc-route-probe"]') ?? null,
        { label: "document route probe" },
      );
      const probe = harness.container.querySelector('[data-testid="doc-route-probe"]');
      expect(probe?.getAttribute("data-doc-id")).toBe(targetDoc.id);
      expect(probe?.getAttribute("data-node-id")).toBe(targetNode.id);
    } finally {
      await handle.unmount();
    }
  });

  it("dismisses for today, clears permanently, and hides inaccessible or trashed documents without leaking stale titles", async () => {
    harness = installWebDomHarness({ url: `${ORIGIN}/`, locale: "en-US" });
    const date = getTodayDailyDate();
    const dailyDoc = makeTestDoc({
      id: asDocumentId("doc_daily_dismiss"),
      kind: "outline",
      dailyDate: date,
      title: date,
    });
    const targetDoc = makeTestDoc({
      id: asDocumentId("doc_continue_dismiss"),
      kind: "outline",
      title: "Stored Title Never Leaks",
      dailyDate: null,
    });
    const identity = makeContinueIdentity();
    writeContinueLastOutline(identity, {
      docId: targetDoc.id,
      nodeId: asOutlineNodeId("nod_continue_dismiss"),
      updatedAt: "2026-12-04T08:00:00.000Z",
    });
    const fetchImpl = createDailyMockFetch({
      date,
      dailyDoc,
      dailyNodes: [],
      targetDoc,
      targetNodes: [],
    });
    let mounted = await mountDaily({ date, fetchImpl });
    try {
      await waitForCondition(
        () => harness?.container.querySelector('[data-testid="daily-continue-last-banner"]') ?? null,
        { label: "continue-last banner before dismiss" },
      );
      const dismiss = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="daily-continue-last-dismiss"]',
      );
      act(() => {
        dismiss?.click();
      });
      await waitForCondition(
        () =>
          harness?.container.querySelector('[data-testid="daily-continue-last-banner"]') === null
            ? true
            : null,
        { label: "banner hidden after dismiss" },
      );
      expect(readContinueLastOutline(identity)?.dismissedDate).toBe(date);
    } finally {
      await mounted.handle.unmount();
    }

    const hiddenDoc = makeTestDoc({
      id: asDocumentId("doc_continue_hidden"),
      kind: "outline",
      title: "Secret Hidden Outline",
      trashedAt: "2026-12-04T09:00:00.000Z",
      dailyDate: null,
    });
    clearContinueLastOutline(identity);
    writeContinueLastOutline(identity, {
      docId: hiddenDoc.id,
      nodeId: asOutlineNodeId("nod_hidden"),
      updatedAt: "2026-12-04T09:00:00.000Z",
    });
    mounted = await mountDaily({
      date,
      fetchImpl: createDailyMockFetch({
        date,
        dailyDoc,
        dailyNodes: [],
        targetDoc: hiddenDoc,
        targetNodes: [],
      }),
    });
    try {
      await waitForCondition(
        () => (mounted.handle.container.querySelector('[data-outline-item]') ? true : null),
        { label: "daily editor ready for hidden doc check" },
      );
      expect(harness.container.querySelector('[data-testid="daily-continue-last-banner"]')).toBeNull();
      expect(harness.container.textContent).not.toContain("Secret Hidden Outline");
    } finally {
      await mounted.handle.unmount();
    }

    const freshDoc = makeTestDoc({
      id: asDocumentId("doc_continue_clear"),
      kind: "outline",
      title: "Clearable Outline",
      dailyDate: null,
    });
    clearContinueLastOutline(identity);
    writeContinueLastOutline(identity, {
      docId: freshDoc.id,
      nodeId: asOutlineNodeId("nod_clear"),
      updatedAt: "2026-12-04T10:00:00.000Z",
    });
    mounted = await mountDaily({
      date,
      fetchImpl: createDailyMockFetch({
        date,
        dailyDoc,
        dailyNodes: [],
        targetDoc: freshDoc,
        targetNodes: [makeTestNode({ id: asOutlineNodeId("nod_clear"), documentId: freshDoc.id })],
      }),
    });
    try {
      await waitForCondition(
        () => harness?.container.querySelector('[data-testid="daily-continue-last-clear"]') ?? null,
        { label: "continue-last clear button" },
      );
      const clear = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="daily-continue-last-clear"]',
      );
      act(() => {
        clear?.click();
      });
      await waitForCondition(
        () =>
          harness?.container.querySelector('[data-testid="daily-continue-last-banner"]') === null
            ? true
            : null,
        { label: "banner hidden after clear" },
      );
      expect(readContinueLastOutline(identity)).toBeNull();
      let remaining = 0;
      for (let index = 0; index < harness.window.localStorage.length; index += 1) {
        const key = harness.window.localStorage.key(index);
        if (key?.startsWith(CONTINUE_LAST_OUTLINE_STORAGE_PREFIX)) remaining += 1;
      }
      expect(remaining).toBe(0);
    } finally {
      await mounted.handle.unmount();
    }
  });

  it("highlights the recorded node in today's outline and expands a collapsed ancestor", async () => {
    harness = installWebDomHarness({ url: `${ORIGIN}/`, locale: "en-US" });
    const date = getTodayDailyDate();
    const dailyDoc = makeTestDoc({
      id: asDocumentId("doc_daily_expand"),
      kind: "outline",
      dailyDate: date,
      title: date,
    });
    const parent = makeTestNode({
      id: asOutlineNodeId("nod_parent_collapsed"),
      documentId: dailyDoc.id,
      contentMarkdown: "Parent",
      contentText: "Parent",
      collapsed: true,
      orderKey: "a0",
    });
    const child = makeTestNode({
      id: asOutlineNodeId("nod_child_target"),
      documentId: dailyDoc.id,
      parentNodeId: parent.id,
      contentMarkdown: "Child target",
      contentText: "Child target",
      collapsed: false,
      orderKey: "a0",
    });
    const identity = makeContinueIdentity();
    writeContinueLastOutline(identity, {
      docId: dailyDoc.id,
      nodeId: child.id,
      updatedAt: "2026-12-04T08:00:00.000Z",
    });
    const { handle } = await mountDaily({
      date,
      fetchImpl: createDailyMockFetch({
        date,
        dailyDoc,
        dailyNodes: [parent, child],
      }),
    });
    try {
      await waitForCondition(
        () => harness?.container.querySelector('[data-testid="daily-continue-last-open"]') ?? null,
        { label: "continue-last open button" },
      );
      const open = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="daily-continue-last-open"]',
      );
      act(() => {
        open?.click();
      });
      await waitForCondition(
        () =>
          harness?.container.querySelector(
            '[data-outline-item][data-node-id="nod_child_target"]',
          ) ?? null,
        { label: "highlighted child node revealed" },
      );
      const childEl = harness.container.querySelector(
        '[data-outline-item][data-node-id="nod_child_target"]',
      );
      expect(childEl?.className ?? "").toContain("bg-brand-subtle");
    } finally {
      await handle.unmount();
    }
  });
});
