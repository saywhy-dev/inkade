import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asProjectId, asSpaceId } from "@inkade/core";
import { t } from "@inkade/i18n";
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
import { InkadeApiError } from "@inkade/sdk";
import { parseKeybinding } from "tinykeys";
import { SettingsModal } from "../../components/SettingsModal.tsx";
import { ShellShortcutsBridge } from "../../components/shell/ShellShortcutsBridge.tsx";
import { useAppShellLifecycle } from "../../components/shell/useAppShellLifecycle.ts";
import type { EmbedConfig } from "../../lib/embed-config.ts";
import { SettingsLayout } from "../../pages/settings/SettingsLayout.tsx";
import { SettingsPage } from "../../pages/SettingsPage.tsx";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc, makeTestProject, makeTestSpace } from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { ProjectDetailView } from "../projects/ProjectDetailView.tsx";
import { DocumentDetailView } from "../docs/DocumentDetailView.tsx";
import { UnsavedBlockerOwnerProvider, useUnsavedChangesBlocker } from "./navigation.ts";
import {
  clearUnsavedNavigationBlocker,
  getUnsavedNavigationBlocker,
  resolveUnsavedBlockerForTransition,
  useWorkspaceShellStore,
} from "./workspace-shell-store.ts";
import { getAppHistoryService } from "./app-history.ts";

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

describe("Wave 1 navigation closure & keyed draft guard", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    clearUnsavedNavigationBlocker();
    useWorkspaceShellStore.getState().resetTransientNavigationState();
    harness?.cleanup();
    harness = null;
  });

  it("isolates concurrent main-doc and peek-doc dirty blockers without cross-clobbering", async () => {
    harness = installWebDomHarness({ locale: "en-US", url: "http://localhost/docs/doc_main?peek=doc:doc_peek" });
    let mainDiscardCalls = 0;
    let peekDiscardCalls = 0;
    let setShowPeek!: (show: boolean) => void;

    function MainEditorProbe(): React.ReactElement {
      useUnsavedChangesBlocker(true, "Main unsaved edits", {
        onDiscardAndLeave: () => {
          mainDiscardCalls += 1;
        },
        onSaveAndLeave: () => true,
      });
      return <div data-testid="main-editor">Main</div>;
    }

    function PeekEditorProbe(): React.ReactElement {
      useUnsavedChangesBlocker(true, "Peek unsaved edits", {
        onDiscardAndLeave: () => {
          peekDiscardCalls += 1;
        },
        onSaveAndLeave: () => true,
      });
      return <div data-testid="peek-editor">Peek</div>;
    }

    function ConcurrentHost(): React.ReactElement {
      const [showPeek, _setShowPeek] = useState(true);
      setShowPeek = _setShowPeek;
      return (
        <div>
          <UnsavedBlockerOwnerProvider owner="main-doc">
            <MainEditorProbe />
          </UnsavedBlockerOwnerProvider>
          {showPeek ? (
            <UnsavedBlockerOwnerProvider owner="peek-doc">
              <PeekEditorProbe />
            </UnsavedBlockerOwnerProvider>
          ) : null}
        </div>
      );
    }

    const handle = await renderWithApp(<ConcurrentHost />, { container: harness.container });
    try {
      expect(getUnsavedNavigationBlocker("main-doc").shouldBlock).toBe(true);
      expect(getUnsavedNavigationBlocker("peek-doc").shouldBlock).toBe(true);

      // Opening/closing ?peek on same pathname only arbitrates peek-doc, never main-doc.
      const peekCloseResolved = resolveUnsavedBlockerForTransition({
        currentPathname: "/docs/doc_main",
        nextPathname: "/docs/doc_main",
        currentSearch: { peek: "doc:doc_peek" },
        nextSearch: {},
      });
      expect(peekCloseResolved.owner).toBe("peek-doc");
      expect(peekCloseResolved.confirmMessage).toBe("Peek unsaved edits");

      // Only opening/switching peek while peek is clean does not trigger main-doc blocker.
      useWorkspaceShellStore.getState().setUnsavedBlockerForOwner("peek-doc", {
        shouldBlock: false,
        confirmMessage: "",
      });
      const cleanPeekSwitch = resolveUnsavedBlockerForTransition({
        currentPathname: "/docs/doc_main",
        nextPathname: "/docs/doc_main",
        currentSearch: {},
        nextSearch: { peek: "doc:doc_peek_2" },
      });
      expect(cleanPeekSwitch.shouldBlock).toBe(false);

      // Re-dirty peek and then unmount only peek-doc: main-doc blocker remains intact.
      useWorkspaceShellStore.getState().setUnsavedBlockerForOwner("peek-doc", {
        shouldBlock: true,
        confirmMessage: "Peek unsaved edits",
        options: {
          onDiscardAndLeave: () => {
            peekDiscardCalls += 1;
          },
        },
      });
      act(() => {
        setShowPeek(false);
      });
      expect(getUnsavedNavigationBlocker("peek-doc").shouldBlock).toBe(false);
      expect(getUnsavedNavigationBlocker("main-doc").shouldBlock).toBe(true);
      expect(getUnsavedNavigationBlocker("main-doc").confirmMessage).toBe("Main unsaved edits");
      expect(mainDiscardCalls).toBe(0);
      expect(peekDiscardCalls).toBe(0);
    } finally {
      await handle.unmount();
    }
  });

  it("lifecycle controller proceeds only for blocked peek-doc while keeping main-doc blocker registered", async () => {
    harness = installWebDomHarness({ locale: "en-US", url: "http://localhost/tasks?peek=doc:doc_p" });
    Object.defineProperty(globalThis, "scrollTo", { configurable: true, writable: true, value: () => {} });
    window.scrollTo = () => {};
    let lifecycle!: ReturnType<typeof useAppShellLifecycle>;
    let mainDiscardCalls = 0;
    let peekDiscardCalls = 0;

    function LifecycleHost(): React.ReactElement {
      lifecycle = useAppShellLifecycle(TEST_EMBED_CONFIG);
      return <Outlet />;
    }

    const rootRoute = createRootRoute({ component: LifecycleHost });
    const tasksRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/tasks",
      validateSearch: (search: Record<string, unknown>) => ({
        peek: typeof search.peek === "string" ? search.peek : undefined,
      }),
      component: () => <div data-testid="tasks-page">Tasks</div>,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([tasksRoute]),
      history: createMemoryHistory({ initialEntries: ["/tasks?peek=doc:doc_p"] }),
    });
    const client = createTestInkadeClient();

    useWorkspaceShellStore.getState().setUnsavedBlockerForOwner("main-doc", {
      shouldBlock: true,
      confirmMessage: "Main draft dirty",
      options: {
        onDiscardAndLeave: () => {
          mainDiscardCalls += 1;
        },
      },
    });
    useWorkspaceShellStore.getState().setUnsavedBlockerForOwner("peek-doc", {
      shouldBlock: true,
      confirmMessage: "Peek draft dirty",
      options: {
        onDiscardAndLeave: () => {
          peekDiscardCalls += 1;
        },
      },
    });

    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });
    try {
      await waitForCondition(() => (lifecycle ? true : null), { label: "lifecycle mounted" });

      act(() => {
        void router.navigate({ to: "/tasks", search: {} });
      });

      await waitForCondition(() => (lifecycle.blockerBlocked ? true : null), {
        label: "peek blocker active",
      });
      expect(lifecycle.unsavedConfirmMessage).toBe("Peek draft dirty");

      act(() => {
        lifecycle.handleUnsavedDiscardAndLeave();
      });

      await waitForCondition(() => !router.state.location.search.peek && !lifecycle.blockerBlocked, {
        label: "peek closed after discard",
      });
      expect(peekDiscardCalls).toBe(1);
      expect(mainDiscardCalls).toBe(0);
      expect(getUnsavedNavigationBlocker("main-doc").shouldBlock).toBe(true);
    } finally {
      await handle.unmount();
    }
  });

  it("handles Cmd+[ / Cmd+] and Alt+ArrowLeft / Alt+ArrowRight outside editors and yields inside ProseMirror and inputs", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const rootRoute = createRootRoute({
      component: () => (
        <>
          <ShellShortcutsBridge
            enableWorkspaceTabs={false}
            hideQuickCapture={false}
            isDesktop
            isSettingsRoute={false}
            onNavigate={() => {}}
            onNavigateRawPath={() => {}}
            onOpenQuickCapture={() => {}}
            onOpenShortcuts={() => {}}
            onSetSidebarCollapsed={() => {}}
            onToggleCommandPalette={() => {}}
            onToggleRightRail={() => {}}
            onToggleSettingsModal={() => {}}
            pathname={router.state.location.pathname}
            searchStr=""
            sidebarCollapsed={false}
          />
          <Outlet />
        </>
      ),
    });
    const routes = ["/daily", "/library"].map((path) =>
      createRoute({
        getParentRoute: () => rootRoute,
        path,
        component: () => (
          <div>
            <input data-testid="plain-input" />
            <div className="ProseMirror" contentEditable="true" data-testid="tiptap-editor">
              <p>Editable</p>
            </div>
          </div>
        ),
      }),
    );
    const router = createRouter({
      routeTree: rootRoute.addChildren(routes),
      history: createMemoryHistory({ initialEntries: ["/daily"] }),
    });
    getAppHistoryService(router);

    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      await waitForCondition(() => harness!.container.querySelector('[data-testid="tiptap-editor"]'), {
        label: "initial editor route mounted",
      });
      await act(async () => {
        await router.navigate({ to: "/library" });
      });
      expect(router.state.location.pathname).toBe("/library");

      const parsedMod = parseKeybinding("$mod+[")[0]?.[0] ?? [];
      const modKey = parsedMod.includes("Meta") ? { metaKey: true } : { ctrlKey: true };

      // 1. Inside ProseMirror editor, Cmd+[ must yield (no navigation, defaultPrevented === false).
      const pmPara = harness.container.querySelector('[data-testid="tiptap-editor"] p')!;
      const pmEvent = new harness.window.KeyboardEvent("keydown", {
        key: "[",
        ...modKey,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        pmPara.dispatchEvent(pmEvent);
      });
      expect(pmEvent.defaultPrevented).toBe(false);
      expect(router.state.location.pathname).toBe("/library");

      // 2. Inside text input, Cmd+[ must also yield.
      const inputEl = harness.container.querySelector<HTMLInputElement>('[data-testid="plain-input"]')!;
      const inputEvent = new harness.window.KeyboardEvent("keydown", {
        key: "[",
        ...modKey,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        inputEl.dispatchEvent(inputEvent);
      });
      expect(inputEvent.defaultPrevented).toBe(false);
      expect(router.state.location.pathname).toBe("/library");

      // 3. Outside editors, Cmd+[ navigates Back and calls preventDefault().
      const docEvent = new harness.window.KeyboardEvent("keydown", {
        key: "[",
        ...modKey,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        harness!.window.document.body.dispatchEvent(docEvent);
      });
      expect(docEvent.defaultPrevented).toBe(true);
      await waitForCondition(() => (router.state.location.pathname === "/daily" ? true : null), {
        label: "navigated back to /daily via Cmd+[",
      });

      // 4. Outside editors, Alt+ArrowRight navigates Forward.
      const forwardEvent = new harness.window.KeyboardEvent("keydown", {
        key: "ArrowRight",
        altKey: true,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        harness!.window.document.body.dispatchEvent(forwardEvent);
      });
      expect(forwardEvent.defaultPrevented).toBe(true);
      await waitForCondition(() => (router.state.location.pathname === "/library" ? true : null), {
        label: "navigated forward to /library via Alt+ArrowRight",
      });
    } finally {
      await handle.unmount();
    }
  });

  it("switches Settings sections with replace: true and returns in 1 step from SettingsModal target on Escape or Back click", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    Object.defineProperty(globalThis, "scrollTo", { configurable: true, writable: true, value: () => {} });
    window.scrollTo = () => {};
    let modalOpen = true;

    const rootRoute = createRootRoute({ component: () => <Outlet /> });
    const libraryRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/library",
      component: () => (
        <SettingsModal
          open={modalOpen}
          onOpenChange={(next) => {
            modalOpen = next;
          }}
        />
      ),
    });
    const settingsRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/settings/$section",
      component: () => {
        const params = settingsRoute.useParams();
        return <SettingsPage section={params.section} />;
      },
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([libraryRoute, settingsRoute]),
      history: createMemoryHistory({ initialEntries: ["/library"] }),
    });
    const historySvc = getAppHistoryService(router)!;

    const client = createTestInkadeClient();
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });
    try {
      const workspaceSettingsBtn = await waitForCondition(
        () =>
          [...harness!.document.body.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
            btn.textContent?.includes(t("settings.goToWorkspaceSettingsLink")),
          ),
        { label: "SettingsModal Open Workspace Settings button" },
      );

      act(() => {
        workspaceSettingsBtn.click();
      });

      await waitForCondition(() => (router.state.location.pathname.startsWith("/settings/") ? true : null), {
        label: "navigated to workspace settings",
      });
      expect(historySvc.getSnapshot().settingsReturnTarget).toBe("/library");
      const settingsIndex = router.state.location.state.__TSR_index;

      const syncLink = await waitForCondition(
        () =>
          [...harness!.container.querySelectorAll<HTMLAnchorElement>("a")].find((a) =>
            a.getAttribute("href")?.includes("/settings/sync"),
          ),
        { label: "Settings sync section link" },
      );
      act(() => {
        syncLink.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
      });
      await waitForCondition(() => (router.state.location.pathname === "/settings/sync" ? true : null), {
        label: "switched to /settings/sync",
      });
      // Replace mode guarantees __TSR_index stays equal across sub-section clicks.
      expect(router.state.location.state.__TSR_index).toBe(settingsIndex);

      // Escape returns straight back to pre-Settings /library in one step.
      const escEvent = new harness.window.KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        harness!.window.dispatchEvent(escEvent);
      });
      await waitForCondition(() => (router.state.location.pathname === "/library" ? true : null), {
        label: "returned to /library in 1 step on Escape",
      });
    } finally {
      await handle.unmount();
    }
  });

  it("renders SettingsLayout Back button with unified return behavior instead of hardcoded /daily", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const rootRoute = createRootRoute({ component: () => <Outlet /> });
    const tasksRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/tasks",
      component: () => <div data-testid="tasks-screen">Tasks</div>,
    });
    const settingsRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/settings/$section",
      component: () => (
        <SettingsLayout activeSection="general">
          <div>Body</div>
        </SettingsLayout>
      ),
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([tasksRoute, settingsRoute]),
      history: createMemoryHistory({ initialEntries: ["/tasks", "/settings/general"] }),
    });
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client: createTestInkadeClient(),
    });
    try {
      const backBtn = await waitForCondition(
        () =>
          [...harness!.container.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
            btn.textContent?.includes(t("settings.backToWorkspace")),
          ),
        { label: "Settings Back to Workspace button" },
      );
      act(() => {
        backBtn.click();
      });
      await waitForCondition(() => (router.state.location.pathname === "/tasks" ? true : null), {
        label: "returned to /tasks from Settings back button",
      });
    } finally {
      await handle.unmount();
    }
  });

  it("uses origin-aware return labels and navigateBackOrFallback in ProjectDetailView and DocumentDetailView", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    Object.defineProperty(globalThis, "scrollTo", { configurable: true, writable: true, value: () => {} });
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    harness.window.scrollTo = () => {};

    const project = makeTestProject({ id: asProjectId("prj_nav"), name: "Nav Project", spaceId: asSpaceId("spc_sub") });
    const space = makeTestSpace({ id: asSpaceId("spc_sub"), name: "Sub Space" });
    const missingDocId = asDocumentId("doc_missing_nav");

    const client = createTestInkadeClient();
    client.projects.get = () => Promise.resolve(project);
    client.spaces.list = () => Promise.resolve([space]);
    client.documents.list = () => Promise.resolve([makeTestDoc({ id: asDocumentId("doc_other") })]);
    client.tasks.list = () => Promise.resolve([]);
    client.threadBindings.list = () => Promise.resolve([]);
    client.documents.get = () =>
      Promise.reject(new InkadeApiError(404, "NOT_FOUND", "Document not found"));

    const rootRoute = createRootRoute({ component: () => <Outlet /> });
    const originRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/inbox",
      component: () => <div data-testid="origin-inbox">Inbox</div>,
    });
    const projectRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/projects/$projectId",
      component: () => <ProjectDetailView projectId={project.id} />,
    });
    const docRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/docs/$docId",
      component: () => <DocumentDetailView documentId={missingDocId} />,
    });

    const router = createRouter({
      routeTree: rootRoute.addChildren([originRoute, projectRoute, docRoute]),
      history: createMemoryHistory({ initialEntries: ["/inbox", `/projects/${project.id}`] }),
    });
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });
    try {
      const projBackBtn = await waitForCondition(
        () => harness!.container.querySelector<HTMLButtonElement>('[data-testid="project-detail-header"] button[aria-label]'),
        { label: "Project back button mounted" },
      );
      expect(projBackBtn.getAttribute("aria-label")).toBe(t("nav.backToPrevious"));
      expect(projBackBtn.getAttribute("title")).toBe(t("nav.backToPrevious"));

      act(() => {
        projBackBtn.click();
      });
      await waitForCondition(() => (router.state.location.pathname === "/inbox" ? true : null), {
        label: "Project returned to /inbox",
      });

      // Navigate into missing document from /inbox and click Back -> returns to /inbox via navigateBackOrFallback.
      await act(async () => {
        await router.navigate({ to: "/docs/$docId", params: { docId: missingDocId } });
      });
      const notFoundCard = await waitForCondition(
        () => harness!.container.querySelector<HTMLElement>('[data-testid="document-not-found-card"]'),
        { label: "missing doc card mounted" },
      );
      const docBackBtn = [...notFoundCard.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
        b.textContent?.includes(t("nav.backToPrevious")),
      );
      expect(docBackBtn).toBeDefined();
      act(() => {
        docBackBtn!.click();
      });
      await waitForCondition(() => (router.state.location.pathname === "/inbox" ? true : null), {
        label: "missing document returned to origin /inbox",
      });
    } finally {
      await handle.unmount();
    }
  });
});
