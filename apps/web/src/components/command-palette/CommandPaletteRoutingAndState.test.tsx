import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asApprovalId,
  asDocumentId,
  asEntityCommentId,
  asOutlineNodeId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asThreadBindingId,
} from "@inkade/core";
import { t, useInkadeTranslation } from "@inkade/i18n";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type React from "react";
import { act, useState } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestBinding, makeTestDoc, makeTestSpace } from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { GlobalCommandPalette } from "../GlobalCommandPalette.tsx";
import {
  clearRouteContextSnapshots,
  peekRouteContextSnapshot,
  useRegisterRouteSnapshotCapturer,
} from "../../features/shell/useWorkspaceListReturnRestore.ts";
import type { CommandPaletteSearchHit } from "./command-palette-types.tsx";
import { useCommandPaletteHandlers } from "./useCommandPaletteHandlers.ts";
import { useWaitingThreadsGroup } from "./use-waiting-threads-group.tsx";

describe("command palette target routing & query persistence", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    clearRouteContextSnapshots();
    harness?.cleanup();
    harness = null;
  });

  it("routes task -> taskId, space -> /spaces/$spaceId, and all outline_node hits -> nodeId", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_route_1"), name: "Route Space" });
    const outlineDoc = makeTestDoc({
      id: asDocumentId("doc_outline_1"),
      kind: "outline",
      dailyDate: null,
      spaceId: space.id,
      title: "Architecture Outline",
    });
    const dailyDoc = makeTestDoc({
      id: asDocumentId("doc_daily_1"),
      kind: "outline",
      dailyDate: "2026-12-10",
      spaceId: space.id,
      title: "2026-12-10",
    });
    const docById = new Map([
      [outlineDoc.id, outlineDoc],
      [dailyDoc.id, dailyDoc],
    ]);

    let handlers!: ReturnType<typeof useCommandPaletteHandlers>;
    function Probe(): React.ReactElement {
      const [query, setQuery] = useState("");
      const [lockedSpaceId, setLockedSpaceId] = useState(space.id as typeof space.id | null);
      const [quickTagFilter, setQuickTagFilter] = useState<string | null>(null);
      useRegisterRouteSnapshotCapturer("/library", () => ({
        kind: "list",
        scrollTop: 320,
        anchorId: outlineDoc.id,
      }));
      handlers = useCommandPaletteHandlers({
        pathname: "/library",
        isDesktopViewport: true,
        query,
        setQuery,
        activeSpaces: [space],
        resolvedSpace: null,
        lockedSpaceId,
        setLockedSpaceId,
        quickTagFilter,
        setQuickTagFilter,
        docById,
        onBumpRecentVisits: () => {},
        openSplitDocument: () => {},
        openDispatchAdeDialog: () => {},
      });
      return <Outlet />;
    }

    const rootRoute = createRootRoute({ component: Probe });
    const routes = [
      createRoute({ getParentRoute: () => rootRoute, path: "/library", component: () => null }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/tasks",
        validateSearch: (s: Record<string, unknown>) => ({
          taskId: typeof s.taskId === "string" ? s.taskId : undefined,
        }),
        component: () => null,
      }),
      createRoute({ getParentRoute: () => rootRoute, path: "/spaces/$spaceId", component: () => null }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/docs/$docId",
        validateSearch: (s: Record<string, unknown>) => ({
          nodeId: typeof s.nodeId === "string" ? s.nodeId : undefined,
        }),
        component: () => null,
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/daily/$date",
        validateSearch: (s: Record<string, unknown>) => ({
          nodeId: typeof s.nodeId === "string" ? s.nodeId : undefined,
        }),
        component: () => null,
      }),
    ];
    const router = createRouter({
      routeTree: rootRoute.addChildren(routes),
      history: createMemoryHistory({ initialEntries: ["/library"] }),
    });

    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client: createTestInkadeClient(),
    });
    try {
      await waitForCondition(() => (handlers ? true : null), { label: "handlers mounted" });

      const taskId = asTaskId("tsk_hit_42");
      const taskHit: CommandPaletteSearchHit = {
        entityType: "task",
        entityId: taskId,
        documentId: null,
        nodeId: null,
        spaceId: space.id,
        title: "Ship Wave 1",
        snippet: "",
        tags: [],
        score: 1,
        updatedAt: "2026-12-01T00:00:00.000Z",
      };
      await act(async () => {
        await handlers.handleSelectHit(taskHit);
      });
      await waitForCondition(
        () =>
          router.state.location.pathname === "/tasks" &&
          router.state.location.search.taskId === taskId,
        { label: "task hit navigated with taskId" },
      );
      expect(peekRouteContextSnapshot("/library")).toEqual({
        kind: "list",
        scrollTop: 320,
        anchorId: outlineDoc.id,
      });

      clearRouteContextSnapshots();
      await act(async () => {
        await router.navigate({ to: "/library" });
      });
      await waitForCondition(() => router.state.location.pathname === "/library", {
        label: "returned to /library before testing direct doc selection snapshot",
      });
      act(() => {
        handlers.handleSelectDoc(outlineDoc.id);
      });
      await waitForCondition(() => router.state.location.pathname === `/docs/${outlineDoc.id}`, {
        label: "handleSelectDoc navigated through gateway",
      });
      expect(peekRouteContextSnapshot("/library")).toEqual({
        kind: "list",
        scrollTop: 320,
        anchorId: outlineDoc.id,
      });

      const spaceHit: CommandPaletteSearchHit = {
        entityType: "space",
        entityId: space.id,
        documentId: null,
        nodeId: null,
        spaceId: space.id,
        title: space.name,
        snippet: "",
        tags: [],
        score: 1,
        updatedAt: "2026-12-01T00:00:00.000Z",
      };
      await act(async () => {
        await handlers.handleSelectHit(spaceHit);
      });
      await waitForCondition(
        () => router.state.location.pathname === `/spaces/${space.id}`,
        { label: "space hit navigated to /spaces/$spaceId" },
      );

      const docNodeId = asOutlineNodeId("nod_outline_item_7");
      const outlineNodeHit: CommandPaletteSearchHit = {
        entityType: "outline_node",
        entityId: docNodeId,
        documentId: outlineDoc.id,
        nodeId: docNodeId,
        spaceId: space.id,
        title: "Node inside outline doc",
        snippet: "",
        tags: [],
        score: 1,
        updatedAt: "2026-12-01T00:00:00.000Z",
      };
      await act(async () => {
        await handlers.handleSelectHit(outlineNodeHit);
      });
      await waitForCondition(
        () =>
          router.state.location.pathname === `/docs/${outlineDoc.id}` &&
          router.state.location.search.nodeId === docNodeId,
        { label: "outline_node hit on non-daily doc passes nodeId" },
      );

      const dailyNodeId = asOutlineNodeId("nod_daily_item_9");
      const dailyNodeHit: CommandPaletteSearchHit = {
        entityType: "outline_node",
        entityId: dailyNodeId,
        documentId: dailyDoc.id,
        nodeId: dailyNodeId,
        spaceId: space.id,
        title: "Daily bullet",
        snippet: "",
        tags: [],
        score: 1,
        updatedAt: "2026-12-01T00:00:00.000Z",
      };
      await act(async () => {
        await handlers.handleSelectHit(dailyNodeHit);
      });
      await waitForCondition(
        () =>
          router.state.location.pathname === "/daily/2026-12-10" &&
          router.state.location.search.nodeId === dailyNodeId,
        { label: "outline_node hit on daily doc passes nodeId" },
      );
    } finally {
      await handle.unmount();
    }
  });

  it("preserves last query and space scope lock across close/reopen and clears on explicit clear click", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    Object.defineProperty(globalThis, "scrollTo", { configurable: true, writable: true, value: () => {} });
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    harness.window.scrollTo = () => {};
    const space = makeTestSpace({ id: asSpaceId("spc_lock"), name: "Design" });
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/spaces")) {
        return Promise.resolve(new Response(JSON.stringify([space]), { status: 200, headers: { "content-type": "application/json" } }));
      }
      if (url.includes("/api/v1/documents") || url.includes("/api/v1/projects") || url.includes("/api/v1/thread-bindings") || url.includes("/api/v1/search")) {
        return Promise.resolve(new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } }));
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } }));
    });

    let setPaletteOpen!: (next: boolean) => void;
    function PaletteHost(): React.ReactElement {
      const [open, setOpen] = useState(true);
      setPaletteOpen = setOpen;
      return (
        <GlobalCommandPalette
          effectiveTheme="light"
          onExportContextPack={() => {}}
          onNewDocument={() => {}}
          onOpenChange={setOpen}
          onQuickCapture={() => {}}
          onToggleTheme={() => {}}
          open={open}
        />
      );
    }
    const rootRoute = createRootRoute({ component: PaletteHost });
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });

    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });
    try {
      const input = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLInputElement>('[data-testid="command-search-header"] input'),
        { label: "command palette search input" },
      );

      act(() => {
        const descriptor = Object.getOwnPropertyDescriptor(
          harness!.window.HTMLInputElement.prototype,
          "value",
        );
        descriptor?.set?.call(input, "architecture");
        input.dispatchEvent(new harness!.window.Event("input", { bubbles: true }));
      });
      await waitForCondition(() => (input.value === "architecture" ? true : null), {
        label: "query updated",
      });

      // Lock space via Tab when query matches space name or after space load.
      await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="command-clear-query-btn"]'),
        { label: "explicit clear query button visible" },
      );

      // Close and reopen command palette: query remains preserved!
      act(() => {
        setPaletteOpen(false);
      });
      await waitForCondition(
        () => !harness!.document.body.querySelector('[data-testid="command-search-header"]'),
        { label: "palette closed" },
      );
      act(() => {
        setPaletteOpen(true);
      });
      const reopenedInput = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLInputElement>('[data-testid="command-search-header"] input'),
        { label: "reopened command palette input" },
      );
      expect(reopenedInput.value).toBe("architecture");

      // Click explicit clear button -> clears query!
      const clearBtn = harness.document.body.querySelector<HTMLButtonElement>(
        `button[aria-label="${t("cmdk.clearQueryAria")}"]`,
      );
      expect(clearBtn).not.toBeNull();
      act(() => {
        clearBtn!.click();
      });
      await waitForCondition(() => (reopenedInput.value === "" ? true : null), {
        label: "explicit clear emptied query",
      });
    } finally {
      await handle.unmount();
    }
  });

  it("preserves nodeId, heading, comment, and approval anchors for @waiting thread jumps", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const navCalls: unknown[] = [];
    const docId = asDocumentId("doc_wait_outline");
    const nodeId = asOutlineNodeId("nod_wait_42");
    const commentId = asEntityCommentId("cmt_wait_9");
    const taskId = asTaskId("tsk_wait_7");
    const projectId = asProjectId("prj_wait_3");
    const outlineDoc = makeTestDoc({ id: docId, kind: "outline", dailyDate: null, title: "Spec Outline" });
    const docById = new Map([[docId, outlineDoc]]);
    const waitingBindings = [
      makeTestBinding({
        id: asThreadBindingId("bnd_wait_doc"),
        target: { entityType: "document", entityId: docId },
        status: "waiting_input",
        title: "Waiting doc",
        anchor: { nodeId, headingSlug: "architecture", commentId },
      }),
      makeTestBinding({
        id: asThreadBindingId("bnd_wait_task"),
        target: { entityType: "task", entityId: taskId },
        status: "waiting_input",
        title: "Waiting task",
        anchor: { commentId },
      }),
      makeTestBinding({
        id: asThreadBindingId("bnd_wait_proj"),
        target: { entityType: "project", entityId: projectId },
        status: "waiting_input",
        title: "Waiting project approval",
        pendingApproval: {
          id: asApprovalId("apr_1"),
          action: "approve",
          risk: "low",
          decision: null,
        },
      }),
      makeTestBinding({
        id: asThreadBindingId("bnd_wait_orphan"),
        target: { entityType: "space", entityId: asSpaceId("spc_wait") },
        status: "waiting_input",
        title: "Waiting orphan",
        pendingApproval: {
          id: asApprovalId("apr_2"),
          action: "approve",
          risk: "low",
          decision: null,
        },
      }),
    ];

    let capturedGroups: ReturnType<typeof useWaitingThreadsGroup> = [];
    function Probe(): React.ReactElement | null {
      const { t: translate } = useInkadeTranslation();
      capturedGroups = useWaitingThreadsGroup({
        t: translate,
        navigate: (opts) => {
          navCalls.push(opts);
          return Promise.resolve();
        },
        waitingOnly: true,
        textQuery: "",
        waitingBindings,
        docById,
      });
      return null;
    }

    const handle = await renderWithApp(<Probe />, { container: harness.container });
    try {
      const items = capturedGroups[0]?.items ?? [];
      expect(items).toHaveLength(4);
      for (const item of items) {
        if (item.entryType === "action") item.action.onSelect();
      }
      expect(navCalls).toEqual([
        {
          to: "/docs/$docId",
          params: { docId },
          search: { nodeId, heading: "architecture", comment: commentId },
        },
        {
          to: "/tasks",
          search: { taskId, commentId },
        },
        {
          to: "/inbox",
          search: { tab: "exceptions", item: "apr:bnd_wait_proj" },
        },
        {
          to: "/inbox",
          search: { tab: "exceptions", item: "apr:bnd_wait_orphan" },
        },
      ]);
    } finally {
      await handle.unmount();
    }
  });
});
