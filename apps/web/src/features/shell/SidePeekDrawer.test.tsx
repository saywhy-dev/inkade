import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId } from "@inkade/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { InkadeApiError } from "@inkade/sdk";
import type React from "react";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestSpace,
} from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import {
  UnsavedBlockerOwnerProvider,
  useAppNavigation,
  useOptionalRouterPeekLocation,
  useUnsavedChangesBlocker,
} from "./navigation.ts";
import { useAppShellLifecycle } from "../../components/shell/useAppShellLifecycle.ts";
import type { EmbedConfig } from "../../lib/embed-config.ts";
import { clearUnsavedNavigationBlocker, getUnsavedNavigationBlocker, useWorkspaceShellStore } from "./workspace-shell-store.ts";
import { useWorkspaceTabsStore } from "./workspace-tabs-store.ts";
import { consumeRouteContextSnapshot, useRegisterRouteSnapshotCapturer } from "./useWorkspaceListReturnRestore.ts";
import { SidePeekDrawer } from "./SidePeekDrawer.tsx";

const TEST_EMBED_CONFIG: EmbedConfig = {
  embed: false,
  chrome: "full",
  hidden: [],
  hideSidebar: false,
  hideTopbar: false,
  hideInspector: false,
  hideMobileNav: false,
  hideQuickCapture: false,
  themeOverride: null,
  density: "comfortable",
  readonly: false,
  hostId: null,
  embedTicket: null,
};

function createTestPeekRouter(
  initialUrl = "/library",
  options?: {
    readonly onExposeNav?: (nav: ReturnType<typeof useAppNavigation>) => void;
    readonly dirtyMain?: boolean;
  },
) {
  function ShellRoot(): React.ReactElement {
    const navigation = useAppNavigation();
    options?.onExposeNav?.(navigation);
    useAppShellLifecycle(TEST_EMBED_CONFIG);
    return (
      <>
        <Outlet />
        <SidePeekDrawer />
      </>
    );
  }
  const rootRoute = createRootRoute({ component: ShellRoot });
  function LibraryRouteProbe() {
    useRegisterRouteSnapshotCapturer("/library", () => ({
      kind: "list",
      scrollTop: 240,
      anchorId: "doc_peek_1",
    }));
    return <div data-testid="library-base-route" />;
  }
  function DocRouteProbe() {
    useUnsavedChangesBlocker(Boolean(options?.dirtyMain), "Main unsaved edits", {
      owner: "main-doc",
    });
    return <div data-testid="full-doc-page-route" />;
  }
  const libraryRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/library",
    component: LibraryRouteProbe,
  });
  const projectsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/projects",
    component: () => <div data-testid="projects-base-route" />,
  });
  const tasksRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/tasks",
    component: () => <div data-testid="tasks-base-route" />,
  });
  const trashRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/trash",
    component: () => <div data-testid="trash-base-route" />,
  });
  const docRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/docs/$docId",
    component: DocRouteProbe,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([libraryRoute, projectsRoute, tasksRoute, trashRoute, docRoute]),
    history: createMemoryHistory({ initialEntries: [initialUrl] }),
  });
}

function clickElement(el: Element | null | undefined): void {
  if (!el) throw new Error("Expected clickable element");
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

describe("SidePeekDrawer URL-driven stackable drawer", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
    clearUnsavedNavigationBlocker();
    useWorkspaceShellStore.getState().resetTransientNavigationState();
  });

  it("opens via URL ?peek=doc:<id>, navigates full page, and closes on Esc / close", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.scrollTo = () => {};
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    const space = makeTestSpace({ id: asSpaceId("spc_peek_1"), name: "Peek Space" });
    const doc = makeTestDoc({
      id: asDocumentId("doc_peek_1"),
      spaceId: space.id,
      title: "Side Peek Spec",
      contentMarkdown: "# Side Peek Spec\n\nDetailed preview body.",
      contentText: "Side Peek Spec Detailed preview body.",
    });

    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.propertySchemas.list = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([doc]);
    client.documents.get = () => Promise.resolve(doc);
    client.documents.listRevisions = () => Promise.resolve([]);
    client.documents.listBacklinks = () => Promise.resolve([]);
    client.documents.unlinkedMentions = () => Promise.resolve([]);
    client.documents.related = () => Promise.resolve([]);
    client.comments.list = () => Promise.resolve([]);
    client.threadBindings.list = () => Promise.resolve([]);
    client.attachments.list = () => Promise.resolve([]);
    client.entityAttachments.list = () => Promise.resolve([]);
    client.tags.list = () => Promise.resolve([]);
    client.tasks.list = () => Promise.resolve([]);

    let nav!: ReturnType<typeof useAppNavigation>;
    const router = createTestPeekRouter("/library", {
      onExposeNav: (n) => {
        nav = n;
      },
    });
    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });

    expect(harness.document.body.querySelector('[data-testid="side-peek-drawer"]')).toBeNull();

    act(() => {
      nav.openSidePeek(doc.id);
    });

    const drawer = await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="side-peek-drawer"]'),
      { label: "side peek drawer open" },
    );

    await waitForCondition(
      () => drawer.textContent?.includes("Side Peek Spec") === true,
      { label: "side peek document loaded", timeoutMs: 4000 },
    );
    expect(drawer.getAttribute("data-inkade-overlay-owner")).toBe("side-peek-drawer");
    expect((router.state.location.search as { readonly peek?: unknown }).peek).toBe(`doc:${doc.id}`);

    act(() => {
      harness!.window.dispatchEvent(
        new harness!.window.KeyboardEvent("keydown", { key: "f", metaKey: true, bubbles: true, cancelable: true }),
      );
    });
    await waitForCondition(
      () => drawer.querySelector('[data-testid="document-find-bar"]') !== null,
      { label: "Cmd+F opens find bar inside SidePeekDrawer via overlayOwnerId self-exclusion" },
    );

    act(() => {
      harness!.document.dispatchEvent(
        new harness!.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });

    await waitForCondition(
      () => (router.state.location.search as { readonly peek?: unknown }).peek === undefined,
      { label: "side peek closed via Escape and stripped ?peek" },
    );

    act(() => {
      nav.openSidePeek(doc.id);
    });

    const fullPageBtn = await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="side-peek-full-page-btn"]'),
      { label: "full page button in side peek" },
    );
    clickElement(fullPageBtn);

    await waitForCondition(
      () => router.state.location.pathname === `/docs/${doc.id}`,
      { label: "navigated to full page document route" },
    );
    expect((router.state.location.search as { readonly peek?: unknown }).peek).toBeUndefined();
    const restoredSnapshot = consumeRouteContextSnapshot("/library");
    expect(restoredSnapshot?.kind === "list" ? restoredSnapshot.scrollTop : undefined).toBe(240);
  });

  it("stacks drill-down wikilinks inside SidePeek, unwinds one layer per Escape or Back, and replaces on sibling switch", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.scrollTo = () => {};
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    const space = makeTestSpace({ id: asSpaceId("spc_peek_stack"), name: "Stack Space" });
    const docA = makeTestDoc({
      id: asDocumentId("doc_peek_a"),
      spaceId: space.id,
      title: "Doc Alpha",
      slug: "doc-alpha",
      contentMarkdown: "# Doc Alpha\n\nLink to [[Doc Beta]]",
    });
    const docB = makeTestDoc({
      id: asDocumentId("doc_peek_b"),
      spaceId: space.id,
      title: "Doc Beta",
      slug: "doc-beta",
      contentMarkdown: "# Doc Beta\n\nBeta body",
    });
    const docC = makeTestDoc({
      id: asDocumentId("doc_peek_c"),
      spaceId: space.id,
      title: "Doc Gamma",
      slug: "doc-gamma",
      contentMarkdown: "# Doc Gamma",
    });
    const byId = new Map([
      [docA.id, docA],
      [docB.id, docB],
      [docC.id, docC],
    ]);

    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.propertySchemas.list = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([docA, docB, docC]);
    client.documents.get = (id) => Promise.resolve(byId.get(id)!);
    client.documents.listRevisions = () => Promise.resolve([]);
    client.documents.listBacklinks = () => Promise.resolve([]);
    client.documents.unlinkedMentions = () => Promise.resolve([]);
    client.documents.related = () => Promise.resolve([]);
    client.comments.list = () => Promise.resolve([]);
    client.threadBindings.list = () => Promise.resolve([]);
    client.attachments.list = () => Promise.resolve([]);
    client.entityAttachments.list = () => Promise.resolve([]);
    client.tags.list = () => Promise.resolve([]);
    client.tasks.list = () => Promise.resolve([]);

    let nav!: ReturnType<typeof useAppNavigation>;
    const router = createTestPeekRouter("/tasks", {
      onExposeNav: (n) => {
        nav = n;
      },
    });
    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });

    // Primary open from /tasks pushes ?peek=doc:doc_peek_a
    const startIdx = router.history.location.state?.__TSR_index ?? 0;
    act(() => {
      nav.openSidePeek(docA.id);
    });
    await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="side-peek-drawer"]')?.textContent?.includes("Doc Alpha"),
      { label: "docA loaded in side peek" },
    );
    expect(useWorkspaceShellStore.getState().peekStack).toEqual([docA.id]);
    expect(harness.document.body.querySelector('[data-testid="side-peek-back-btn"]')).toBeNull();

    // Sibling switch replaces top without growing peekStack
    act(() => {
      nav.openSidePeek(docC.id);
    });
    await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="side-peek-drawer"]')?.textContent?.includes("Doc Gamma"),
      { label: "sibling docC replaced top of peekStack" },
    );
    expect(useWorkspaceShellStore.getState().peekStack).toEqual([docC.id]);
    expect((router.history.location.state?.__TSR_index ?? 0) - startIdx).toBe(1);

    // Drill-down inside SidePeek pushes onto peekStack and shows back button
    const wikilink = await waitForCondition(
      () => {
        act(() => {
          nav.openSidePeek(docA.id);
        });
        return harness!.document.body.querySelector<HTMLElement>('[data-testid="side-peek-drawer"]');
      },
      { label: "switch to docA" },
    );
    await waitForCondition(
      () => wikilink.textContent?.includes("Doc Alpha") === true,
      { label: "docA rendered in drawer" },
    );

    const linkBtn = await waitForCondition(
      () =>
        Array.from(wikilink.querySelectorAll<HTMLElement>("a, button, [data-wikilink]")).find((el) =>
          el.textContent?.includes("Doc Beta"),
        ) ?? null,
      { label: "wikilink to Doc Beta rendered inside SidePeek" },
    );
    clickElement(linkBtn);

    await waitForCondition(
      () => (router.state.location.search as { readonly peek?: unknown }).peek === `doc:${docB.id}`,
      { label: "wikilink inside SidePeek drilled down to docB without leaving /tasks" },
    );
    expect(router.state.location.pathname).toBe("/tasks");
    expect(useWorkspaceShellStore.getState().peekStack).toEqual([docA.id, docB.id]);

    await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="side-peek-back-btn"]'),
      { label: "in-drawer back button shown on nested peek" },
    );

    // First Escape unwinds single layer (docB -> docA), prevents default/closing drawer
    const firstEscape = new harness.window.KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      harness!.document.dispatchEvent(firstEscape);
    });
    await waitForCondition(
      () => (router.state.location.search as { readonly peek?: unknown }).peek === `doc:${docA.id}`,
      { label: "first Escape unwound docB -> docA" },
    );
    expect(firstEscape.defaultPrevented).toBe(true);
    expect(harness.document.body.querySelector('[data-testid="side-peek-drawer"]')).not.toBeNull();
    expect(useWorkspaceShellStore.getState().peekStack).toEqual([docA.id]);

    // Push docB again and test in-drawer Back button
    act(() => {
      nav.openSidePeek(docB.id, { drillDown: true });
    });
    await waitForCondition(
      () => (router.state.location.search as { readonly peek?: unknown }).peek === `doc:${docB.id}`,
      { label: "re-pushed docB" },
    );
    clickElement(
      await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="side-peek-back-btn"]'),
        { label: "back button visible again" },
      ),
    );
    await waitForCondition(
      () => (router.state.location.search as { readonly peek?: unknown }).peek === `doc:${docA.id}`,
      { label: "in-drawer Back unwound to docA" },
    );

    // Final Escape closes SidePeek cleanly while keeping /tasks mounted underneath
    act(() => {
      harness!.document.dispatchEvent(
        new harness!.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    await waitForCondition(
      () => (router.state.location.search as { readonly peek?: unknown }).peek === undefined,
      { label: "second Escape closed SidePeek completely" },
    );
    expect(router.state.location.pathname).toBe("/tasks");
    expect(harness.container.querySelector('[data-testid="tasks-base-route"]')).not.toBeNull();
  });

  it("auto-closes on base pathname change and renders recoverable dismiss state on malformed or missing ?peek", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.scrollTo = () => {};
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    const space = makeTestSpace({ id: asSpaceId("spc_err"), name: "Err Space" });
    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.documents.get = (docId) =>
      Promise.reject(new InkadeApiError(404, "NOT_FOUND", `Document ${docId} missing`));

    let nav!: ReturnType<typeof useAppNavigation>;
    const router = createTestPeekRouter("/library?peek=malformed_param", {
      onExposeNav: (n) => {
        nav = n;
      },
    });
    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });

    // Malformed ?peek renders recoverable card with dismiss button that strips ?peek
    const invalidCard = await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="side-peek-invalid-card"]'),
      { label: "malformed peek recoverable card" },
    );
    expect(invalidCard).not.toBeNull();
    clickElement(harness.document.body.querySelector('[data-testid="side-peek-dismiss-btn"]'));
    await waitForCondition(
      () => (router.state.location.search as { readonly peek?: unknown }).peek === undefined,
      { label: "dismiss stripped malformed peek param" },
    );
    expect(harness.container.querySelector('[data-testid="library-base-route"]')).not.toBeNull();

    // Missing document ?peek=doc:<missing> renders ViewLoadErrorCard whose Close preview strips ?peek cleanly
    act(() => {
      nav.openSidePeek(asDocumentId("doc_missing_404"));
    });
    const notFoundBtn = await waitForCondition(
      () => {
        const card = harness!.document.body.querySelector('[data-testid="document-not-found-card"]');
        return card?.querySelector("button") ?? null;
      },
      { label: "missing peek doc renders recoverable ViewLoadErrorCard", timeoutMs: 4000 },
    );
    clickElement(notFoundBtn);
    await waitForCondition(
      () => (router.state.location.search as { readonly peek?: unknown }).peek === undefined,
      { label: "not-found action strips ?peek without crashing base route" },
    );
    expect(harness.container.querySelector('[data-testid="library-base-route"]')).not.toBeNull();

    // Base pathname transition auto-closes SidePeek and resets peekStack
    act(() => {
      nav.openSidePeek(asDocumentId("doc_missing_404"));
    });
    await waitForCondition(
      () => (router.state.location.search as { readonly peek?: unknown }).peek === "doc:doc_missing_404",
      { label: "peek reopened on library" },
    );
    act(() => {
      nav.openProjects();
    });
    await waitForCondition(
      () => router.state.location.pathname === "/projects",
      { label: "navigated to /projects" },
    );
    expect((router.state.location.search as { readonly peek?: unknown }).peek).toBeUndefined();
    expect(useWorkspaceShellStore.getState().peekStack).toEqual([]);
  });

  it("arbitrates only peek-doc unsaved blocker on close and preserves concurrent main-doc draft protection", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.scrollTo = () => {};
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    const space = makeTestSpace({ id: asSpaceId("spc_dirty"), name: "Dirty Space" });
    const mainDoc = makeTestDoc({ id: asDocumentId("doc_main"), spaceId: space.id, title: "Main Doc" });
    const peekDoc = makeTestDoc({ id: asDocumentId("doc_peek"), spaceId: space.id, title: "Peek Doc" });
    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.documents.list = () => Promise.resolve([mainDoc, peekDoc]);
    client.documents.get = (id) => Promise.resolve(id === mainDoc.id ? mainDoc : peekDoc);

    let mainDiscards = 0;
    let peekDiscards = 0;
    let nav!: ReturnType<typeof useAppNavigation>;
    let lifecycle!: ReturnType<typeof useAppShellLifecycle>;

    function DirtyProbeRoot(): React.ReactElement {
      nav = useAppNavigation();
      lifecycle = useAppShellLifecycle(TEST_EMBED_CONFIG);
      return <Outlet />;
    }

    function DocWithPeekDirtyProbe() {
      const { peekRaw } = useOptionalRouterPeekLocation();
      useUnsavedChangesBlocker(true, "Main unsaved edits", {
        owner: "main-doc",
        onDiscardAndLeave: () => {
          mainDiscards += 1;
        },
      });
      return peekRaw ? (
        <UnsavedBlockerOwnerProvider owner="peek-doc">
          <PeekDirtySubProbe onDiscard={() => { peekDiscards += 1; }} />
        </UnsavedBlockerOwnerProvider>
      ) : null;
    }

    const rootRoute = createRootRoute({ component: DirtyProbeRoot });
    const docRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/docs/$docId",
      component: DocWithPeekDirtyProbe,
    });
    function PeekDirtySubProbe({
      onDiscard,
    }: {
      readonly onDiscard: () => void;
    }): React.ReactElement | null {
      useUnsavedChangesBlocker(true, "Peek unsaved edits", {
        onDiscardAndLeave: onDiscard,
      });
      return null;
    }

    const projectsRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/projects",
      component: () => <div data-testid="projects-after-main" />,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([docRoute, projectsRoute]),
      history: createMemoryHistory({ initialEntries: ["/docs/doc_main?peek=doc:doc_peek"] }),
    });

    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });

    expect(getUnsavedNavigationBlocker("main-doc").shouldBlock).toBe(true);
    expect(getUnsavedNavigationBlocker("peek-doc").shouldBlock).toBe(true);

    // Closing peek blocks ONLY with peek-doc message and preserves main-doc after discard
    act(() => {
      nav.closeSidePeek();
    });
    await waitForCondition(
      () => (lifecycle.blockerBlocked ? true : null),
      { label: "peek-doc unsaved blocker prompt shown on closeSidePeek" },
    );
    expect(lifecycle.unsavedConfirmMessage).toBe("Peek unsaved edits");

    act(() => {
      lifecycle.handleUnsavedDiscardAndLeave();
    });
    await waitForCondition(
      () => (router.state.location.search as { readonly peek?: unknown }).peek === undefined && !lifecycle.blockerBlocked,
      { label: "peek stripped after discarding peek edits" },
    );
    expect(peekDiscards).toBe(1);
    expect(mainDiscards).toBe(0);
    expect(getUnsavedNavigationBlocker("main-doc").shouldBlock).toBe(true);
    expect(getUnsavedNavigationBlocker("main-doc").confirmMessage).toBe("Main unsaved edits");

    // Subsequent main-doc navigation still triggers main-doc unsaved blocker
    act(() => {
      nav.openProjects();
    });
    await waitForCondition(
      () => (lifecycle.blockerBlocked ? true : null),
      { label: "main-doc unsaved blocker still active after peek closed" },
    );
    expect(lifecycle.unsavedConfirmMessage).toBe("Main unsaved edits");
  });

  it("opens trashed document preview in readonly mode when SidePeek is open on /trash", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.scrollTo = () => {};
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    const space = makeTestSpace({ id: asSpaceId("spc_trash_peek"), name: "Trash Space" });
    const trashedDoc = makeTestDoc({
      id: asDocumentId("doc_trashed_peek"),
      spaceId: space.id,
      title: "Trashed Readonly Note",
      contentMarkdown: "# Trashed Readonly Note\n\nArchived text.",
      trashedAt: "2026-12-01T00:00:00.000Z",
    });

    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.propertySchemas.list = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([]);
    client.documents.get = () => Promise.resolve(trashedDoc);
    client.documents.listRevisions = () => Promise.resolve([]);
    client.documents.listBacklinks = () => Promise.resolve([]);
    client.documents.unlinkedMentions = () => Promise.resolve([]);
    client.documents.related = () => Promise.resolve([]);
    client.comments.list = () => Promise.resolve([]);
    client.threadBindings.list = () => Promise.resolve([]);
    client.attachments.list = () => Promise.resolve([]);
    client.entityAttachments.list = () => Promise.resolve([]);
    client.tags.list = () => Promise.resolve([]);
    client.tasks.list = () => Promise.resolve([]);

    const router = createTestPeekRouter(`/trash?peek=doc:${trashedDoc.id}`);
    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });

    const drawer = await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="side-peek-drawer"]'),
      { label: "trash readonly side peek drawer open" },
    );
    await waitForCondition(
      () => drawer.textContent?.includes("Trashed Readonly Note") === true,
      { label: "trashed doc rendered in side peek", timeoutMs: 4000 },
    );
    // Readonly mode omits edit toggle button
    expect(drawer.querySelector('[data-testid="doc-mode-toggle"]')).toBeNull();
  });

  it("preserves wikilink #heading fragment when drilling down inside SidePeek and forwards anchor on full-page expand", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.scrollTo = () => {};
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    const space = makeTestSpace({ id: asSpaceId("spc_frag_peek"), name: "Frag Space" });
    const docA = makeTestDoc({
      id: asDocumentId("doc_frag_a"),
      spaceId: space.id,
      title: "Source Peek Doc",
      slug: "source-peek-doc",
      contentMarkdown: "# Source Peek Doc\n\nJump to [[Target Peek Doc#Deep Section]].",
    });
    const docB = makeTestDoc({
      id: asDocumentId("doc_frag_b"),
      spaceId: space.id,
      title: "Target Peek Doc",
      slug: "target-peek-doc",
      contentMarkdown: "# Target Peek Doc\n\n## Deep Section\n\nSection details.",
    });
    const byId = new Map([
      [docA.id, docA],
      [docB.id, docB],
    ]);

    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.propertySchemas.list = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([docA, docB]);
    client.documents.get = (id) => Promise.resolve(byId.get(id)!);
    client.documents.listRevisions = () => Promise.resolve([]);
    client.documents.listBacklinks = () => Promise.resolve([]);
    client.documents.unlinkedMentions = () => Promise.resolve([]);
    client.documents.related = () => Promise.resolve([]);
    client.comments.list = () => Promise.resolve([]);
    client.threadBindings.list = () => Promise.resolve([]);
    client.attachments.list = () => Promise.resolve([]);
    client.entityAttachments.list = () => Promise.resolve([]);
    client.tags.list = () => Promise.resolve([]);
    client.tasks.list = () => Promise.resolve([]);

    const router = createTestPeekRouter(`/library?peek=doc:${docA.id}`);
    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });

    const drawer = await waitForCondition(
      () => harness!.document.body.querySelector<HTMLElement>('[data-testid="side-peek-drawer"]'),
      { label: "source doc peek open" },
    );
    const linkBtn = await waitForCondition(
      () =>
        Array.from(drawer.querySelectorAll<HTMLElement>("a, button, [data-wikilink]")).find((el) =>
          el.textContent?.includes("Target Peek Doc"),
        ) ?? null,
      { label: "wikilink with #Deep Section rendered in SidePeek" },
    );
    clickElement(linkBtn);

    await waitForCondition(
      () => (router.state.location.search as { readonly peek?: unknown }).peek === `doc:${docB.id}`,
      { label: "drilled down to target doc in SidePeek" },
    );
    expect(useWorkspaceShellStore.getState().peekAnchorsByDocId[docB.id]).toEqual({
      heading: "Deep Section",
    });

    // Expanding SidePeek to Full Page forwards the preserved heading anchor to /docs/$docId
    const fullPageBtn = await waitForCondition(
      () => harness!.document.body.querySelector<HTMLElement>('[data-testid="side-peek-full-page-btn"]'),
      { label: "open full page button visible" },
    );
    clickElement(fullPageBtn);
    await waitForCondition(
      () =>
        router.state.location.pathname === `/docs/${docB.id}` &&
        (router.state.location.search as { readonly heading?: unknown }).heading === "Deep Section",
      { label: "full-page expand preserved heading fragment" },
    );
  });

  it("hides expand-split below 1440px and promotes clean or confirmed dirty peek-doc into SplitPane at >=1440px", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.scrollTo = () => {};
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    useWorkspaceTabsStore.getState().closeSplit();

    const origMatchMedia = harness.window.matchMedia;
    const origGlobalMatchMedia = globalThis.matchMedia;
    let isWide = false;
    const listeners = new Set<(event: MediaQueryListEvent) => void>();
    const customMatchMedia = ((query: string) => ({
      matches: query.includes("1440") ? isWide : false,
      media: query,
      onchange: null,
      addListener: (cb: (event: MediaQueryListEvent) => void) => {
        listeners.add(cb);
      },
      removeListener: (cb: (event: MediaQueryListEvent) => void) => {
        listeners.delete(cb);
      },
      addEventListener: (_type: string, cb: EventListenerOrEventListenerObject) => {
        if (typeof cb === "function") listeners.add(cb);
      },
      removeEventListener: (_type: string, cb: EventListenerOrEventListenerObject) => {
        if (typeof cb === "function") listeners.delete(cb);
      },
      dispatchEvent: () => false,
    })) as typeof origMatchMedia;
    const setWide = (next: boolean): void => {
      isWide = next;
      const ev = { matches: next, media: "(min-width: 1440px)" } as MediaQueryListEvent;
      for (const cb of listeners) cb(ev);
    };
    harness.window.matchMedia = customMatchMedia;
    globalThis.matchMedia = customMatchMedia;

    const space = makeTestSpace({ id: asSpaceId("spc_promote"), name: "Promote Space" });
    const doc = makeTestDoc({ id: asDocumentId("doc_promote_1"), spaceId: space.id, title: "Promote Note" });
    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.documents.list = () => Promise.resolve([doc]);
    client.documents.get = () => Promise.resolve(doc);

    let nav!: ReturnType<typeof useAppNavigation>;
    let lifecycle!: ReturnType<typeof useAppShellLifecycle>;
    let peekDirty = false;
    let savedCalls = 0;

    function PromoteRoot(): React.ReactElement {
      nav = useAppNavigation();
      lifecycle = useAppShellLifecycle(TEST_EMBED_CONFIG);
      return (
        <>
          <Outlet />
          <SidePeekDrawer />
        </>
      );
    }
    const rootRoute = createRootRoute({ component: PromoteRoot });
    const libraryRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/library",
      component: () => <div data-testid="library-promote-base" />,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([libraryRoute]),
      history: createMemoryHistory({ initialEntries: [`/library?peek=doc:${doc.id}`] }),
    });

    try {
      rendered = await renderWithApp(<RouterProvider router={router} />, {
        container: harness.container,
        client,
      });

      await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="side-peek-full-page-btn"]'),
        { label: "side peek rendered below 1440px" },
      );
      expect(harness.document.body.querySelector('[data-testid="side-peek-expand-split-btn"]')).toBeNull();

      // Resize to >=1440px and verify clean promotion clears ?peek= and opens SplitPane
      act(() => {
        setWide(true);
      });
      const expandBtn = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="side-peek-expand-split-btn"]'),
        { label: "expand-split visible at >=1440px" },
      );
      clickElement(expandBtn);
      await waitForCondition(
        () =>
          (router.state.location.search as { readonly peek?: unknown }).peek === undefined &&
          useWorkspaceTabsStore.getState().splitOpen &&
          useWorkspaceTabsStore.getState().splitDocId === doc.id,
        { label: "clean expand promoted docId to SplitPane and cleared ?peek" },
      );
      expect(useWorkspaceShellStore.getState().peekStack).toEqual([]);

      // Reopen peek with dirty peek-doc blocker and verify Keep Editing cancels, then Save & Leave promotes
      useWorkspaceTabsStore.getState().closeSplit();
      peekDirty = true;
      act(() => {
        nav.openSidePeek(doc.id);
      });
      const dirtyExpandBtn = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="side-peek-expand-split-btn"]'),
        { label: "dirty expand-split button visible" },
      );
      await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="side-peek-drawer"]')?.textContent?.includes("Promote Note"),
        { label: "dirty peek doc mounted before arming unsaved blocker" },
      );
      act(() => {
        useWorkspaceShellStore.getState().setUnsavedBlockerForOwner("peek-doc", {
          shouldBlock: peekDirty,
          confirmMessage: "Unsaved peek draft",
          options: {
            onSaveAndLeave: () => {
              savedCalls += 1;
              return Promise.resolve(true);
            },
          },
        });
      });
      clickElement(dirtyExpandBtn);
      await waitForCondition(() => (lifecycle.blockerBlocked ? true : null), {
        label: "dirty peek-doc blocks promotion",
      });
      expect(lifecycle.unsavedConfirmMessage).toBe("Unsaved peek draft");

      // Keep editing clears pending split promotion and returns blocker to idle
      act(() => {
        lifecycle.handleUnsavedKeepEditing();
      });
      await waitForCondition(() => (!lifecycle.blockerBlocked ? true : null), {
        label: "blocker cleared after keep editing",
      });
      expect(useWorkspaceShellStore.getState().pendingPeekSplitDocId).toBeNull();
      expect(useWorkspaceTabsStore.getState().splitOpen).toBe(false);

      // Save & Leave flushes draft, strips ?peek=, clears stack, and opens SplitPane
      clickElement(dirtyExpandBtn);
      await waitForCondition(() => (lifecycle.blockerBlocked ? true : null), {
        label: "dirty peek-doc blocks second promotion",
      });
      act(() => {
        lifecycle.handleUnsavedSaveAndLeave();
      });
      await waitForCondition(
        () =>
          savedCalls === 1 &&
          (router.state.location.search as { readonly peek?: unknown }).peek === undefined &&
          useWorkspaceTabsStore.getState().splitOpen &&
          useWorkspaceTabsStore.getState().splitDocId === doc.id,
        { label: "save-and-leave promoted docId into SplitPane" },
      );
      expect(useWorkspaceShellStore.getState().peekStack).toEqual([]);
    } finally {
      harness.window.matchMedia = origMatchMedia;
      globalThis.matchMedia = origGlobalMatchMedia;
      useWorkspaceTabsStore.getState().closeSplit();
    }
  });
});
