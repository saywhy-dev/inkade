import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asOutlineNodeId,
  asSpaceId,
  asWorkspaceId,
  type OutlineNodeId,
} from "@inkade/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useState } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestSpace,
  WEB_TEST_ISO,
} from "../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
  type RenderedAppHandle,
} from "../../test-utils/render-with-app.tsx";
import {
  clearRouteContextSnapshots,
  recordRouteContextSnapshot,
} from "../shell/useWorkspaceListReturnRestore.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { DocumentDetailView } from "./DocumentDetailView.tsx";
import { useDocumentMirrorAndLinks } from "./useDocumentMirrorAndLinks.ts";

describe("Wave 2 Docs #fragment wikilinks and reading scroll restoration", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    clearRouteContextSnapshots();
    useWorkspaceShellStore.getState().resetTransientNavigationState();
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("parses #fragment in useDocumentMirrorAndLinks.handleOpenWikilink for heading, nodeId, and comment", async () => {
    harness = installWebDomHarness({ url: "https://inkade.test/docs/doc_src", locale: "en-US" });
    harness.window.scrollTo = () => {};
    const space = makeTestSpace({ id: asSpaceId("spc_docs_w2"), name: "Docs Space" });
    const targetDoc = makeTestDoc({
      id: asDocumentId("doc_target_frag"),
      spaceId: space.id,
      title: "Architecture",
    });

    let openWikilink: ((target: string, event?: MouseEvent) => void) | null = null;
    function MirrorProbe() {
      const [, setHighlighted] = useState<OutlineNodeId | null>(null);
      const links = useDocumentMirrorAndLinks({
        documentId: asDocumentId("doc_src"),
        workspaceDocs: [targetDoc],
        isLgUp: true,
        setHighlightedNodeId: setHighlighted,
      });
      openWikilink = links.handleOpenWikilink;
      return <div data-testid="mirror-probe">ready</div>;
    }

    const rootRoute = createRootRoute({ component: MirrorProbe });
    const docsRoute = createRoute({ getParentRoute: () => rootRoute, path: "/docs/$docId", component: () => null });
    const router = createRouter({
      routeTree: rootRoute.addChildren([docsRoute]),
      history: createMemoryHistory({ initialEntries: ["/docs/doc_src"] }),
    });
    const navSpy = spyOn(router, "navigate");
    const queryClient = createTestQueryClient();
    const client = createTestInkadeClient();

    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      await waitForCondition(() => (openWikilink ? true : null), { label: "mirror hook mounted" });

      act(() => openWikilink?.("Architecture#Key%20Invariants"));
      expect(navSpy.mock.calls.at(-1)?.[0]).toMatchObject({
        to: "/docs/$docId",
        params: { docId: targetDoc.id },
        search: { heading: "Key Invariants" },
      });

      const nodeId = asOutlineNodeId("nod_frag_1");
      act(() => openWikilink?.(`Architecture#${nodeId}`));
      expect(navSpy.mock.calls.at(-1)?.[0]).toMatchObject({
        to: "/docs/$docId",
        params: { docId: targetDoc.id },
        search: { nodeId },
      });

      const commentId = asEntityCommentId("cmt_frag_1");
      act(() => openWikilink?.(`Architecture#${commentId}`));
      expect(navSpy.mock.calls.at(-1)?.[0]).toMatchObject({
        to: "/docs/$docId",
        params: { docId: targetDoc.id },
        search: { comment: commentId },
      });

      const modClick = new harness.window.MouseEvent("click", { metaKey: true, cancelable: true });
      act(() => openWikilink?.(`Architecture#${nodeId}`, modClick));
      expect(modClick.defaultPrevented).toBe(true);
      expect(navSpy.mock.calls.at(-1)?.[0]).toMatchObject({
        to: ".",
        replace: false,
      });
      expect(useWorkspaceShellStore.getState().pendingPeekOp).toMatchObject({
        op: "push",
        docId: targetDoc.id,
        anchor: { nodeId },
      });
    } finally {
      navSpy.mockRestore();
      await queryClient.cancelQueries();
    }
  });

  it("restores DocumentDetailView reading scroll on mount and after closing HistoryReview while reusing reviewDiff and preserving ?peek=", async () => {
    harness = installWebDomHarness({
      url: "https://inkade.test/docs/doc_scroll_w2?peek=doc:doc_peek_w2",
      locale: "en-US",
    });
    harness.window.scrollTo = () => {};
    clearRouteContextSnapshots();

    const space = makeTestSpace({ id: asSpaceId("spc_doc_scroll"), name: "Reading" });
    const doc = makeTestDoc({
      id: asDocumentId("doc_scroll_w2"),
      spaceId: space.id,
      kind: "article",
      title: "Long Design Doc",
      contentMarkdown: "# Intro\n\nParagraph content.\n\n## Details\n\nMore text.",
      version: 2,
    });

    recordRouteContextSnapshot(`/docs/${doc.id}`, {
      kind: "doc",
      scrollTop: 310,
      headingSlug: "details",
    });

    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      let payload: unknown = { ok: true };
      if (url.includes("/whoami")) {
        payload = {
          principalId: "usr_docs_w2",
          workspaceId: asWorkspaceId("ws_default"),
          scope: { permission: "admin", spaceIds: "*" },
        };
      } else if (url.includes("/revisions/")) {
        payload = {
          revision: {
            id: "rev_1",
            documentId: doc.id,
            version: 1,
            contentMarkdown: "# Intro\n\nOld text.",
            createdAt: WEB_TEST_ISO,
          },
        };
      } else if (url.includes("/revisions")) {
        payload = {
          revisions: [
            { id: "rev_1", documentId: doc.id, version: 1, createdAt: WEB_TEST_ISO },
            { id: "rev_2", documentId: doc.id, version: 2, createdAt: WEB_TEST_ISO },
          ],
        };
      } else if (url.includes(`/api/v1/documents/${doc.id}`)) {
        payload = { document: doc, nodes: [] };
      } else if (url.includes("/api/v1/documents")) {
        payload = { documents: [doc], total: 1, hasMore: false };
      } else if (url.includes("/api/v1/spaces")) {
        payload = { spaces: [space] };
      } else if (url.includes("/api/v1/comments")) {
        payload = { comments: [] };
      } else if (url.includes("/api/v1/backlinks") || url.includes("/backlinks")) {
        payload = { backlinks: [] };
      } else if (url.includes("/thread-bindings")) {
        payload = { bindings: [] };
      }
      return Promise.resolve(
        new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });

    function DocRouteWrapper({ initialReviewDiff }: { readonly initialReviewDiff?: boolean }) {
      const navigation = useAppNavigation();
      return (
        <DocumentDetailView
          documentId={doc.id}
          initialReviewDiff={initialReviewDiff}
          onConsumeReviewDiff={() => navigation.openDocument(doc.id, { replace: true })}
          spaces={[space]}
          workspaceDocs={[doc]}
        />
      );
    }

    const rootRoute = createRootRoute();
    const docRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/docs/$docId",
      component: () => <DocRouteWrapper />,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([docRoute]),
      history: createMemoryHistory({
        initialEntries: [`/docs/${doc.id}?peek=doc:doc_peek_w2`],
      }),
    });
    const queryClient = createTestQueryClient();

    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      // 1) Snapshot restores reading scrollTop === 310 on initial mount (with ?peek= ignored in restoreKey).
      const viewport = await waitForCondition(
        () =>
          Array.from(harness!.container.querySelectorAll<HTMLDivElement>("div")).find(
            (div) => div.scrollTop === 310,
          ) ?? null,
        { label: "mount reading scroll restored to 310" },
      );

      // Scroll slightly further and emit scroll event so lastSavedReadingPosition records 345, then open HistoryReview.
      act(() => {
        viewport.scrollTop = 345;
        viewport.dispatchEvent(new Event("scroll"));
        useWorkspaceShellStore.getState().requestDocumentReview(doc.id, 1);
      });

      await waitForCondition(
        () => harness!.container.querySelector('[data-slot="document-history-review"]'),
        { label: "history review opened cleanly" },
      );

      const closeBtn = Array.from(harness.container.querySelectorAll<HTMLButtonElement>("button")).find(
        (btn) => btn.textContent?.includes("Close diff"),
      );
      expect(closeBtn).toBeDefined();
      act(() => {
        closeBtn?.click();
      });

      await waitForCondition(
        () => harness!.container.querySelector('[data-slot="document-history-review"]') === null,
        { label: "history review closed" },
      );

      // Closing HistoryReview restores pre-review reading scroll (345).
      await waitForCondition(
        () =>
          Array.from(harness!.container.querySelectorAll("div")).some((div) => div.scrollTop === 345)
            ? true
            : null,
        { label: "reading scroll restored to 345 after closing HistoryReview" },
      );

      // 2) Entering with initialReviewDiff=true consumes ?reviewDiff in-place while preserving ?peek=.
      const diffRoot = createRootRoute();
      const diffDocRoute = createRoute({
        getParentRoute: () => diffRoot,
        path: "/docs/$docId",
        component: () => <DocRouteWrapper initialReviewDiff />,
      });
      const diffRouter = createRouter({
        routeTree: diffRoot.addChildren([diffDocRoute]),
        history: createMemoryHistory({
          initialEntries: [`/docs/${doc.id}?reviewDiff=true&peek=doc:doc_peek_w2`],
        }),
      });
      await rendered.unmount();
      rendered = await renderWithApp(<RouterProvider router={diffRouter} />, {
        container: harness.container,
        client,
        queryClient,
      });

      await waitForCondition(
        () => {
          const search = diffRouter.state.location.search as {
            readonly reviewDiff?: unknown;
            readonly peek?: unknown;
          };
          return search.reviewDiff === undefined && search.peek === "doc:doc_peek_w2" ? true : null;
        },
        { label: "reviewDiff consumed with ?peek= preserved" },
      );
    } finally {
      await queryClient.cancelQueries();
    }
  });
});
