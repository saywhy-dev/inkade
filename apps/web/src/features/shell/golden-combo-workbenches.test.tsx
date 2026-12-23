import "../../test-utils/bootstrap-dom.ts";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import {
  asApprovalId,
  asAttachmentId,
  asDocumentId,
  asProjectId,
  asShareLinkId,
  asSpaceId,
  asTaskId,
  asThreadBindingId,
  asWorkflowStateId,
  asWorkspaceId,
  type EntityLinkRecord,
  type ShareLink,
} from "@inkade/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type React from "react";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestBinding,
  makeTestDoc,
  makeTestProject,
  makeTestSpace,
  makeTestTask,
  WEB_TEST_ISO,
} from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { inkadeQueryKeys } from "@inkade/sdk";
import { DailyCreatedTodaySection } from "../daily/DailyCreatedTodaySection.tsx";
import { DailyFocusRail } from "../daily/DailyFocusRail.tsx";
import { useDailyEffectsAndNav } from "../daily/useDailyEffectsAndNav.ts";
import type { DailyWorkspaceState } from "../daily/useDailyWorkspace.ts";
import { InboxDetailPane } from "../inbox/InboxDetailPane.tsx";
import type { useInboxTriage } from "../inbox/useInboxTriage.ts";
import { ProjectRelatedDocumentsSection } from "../projects/ProjectRelatedDocumentsSection.tsx";
import { useAppNavigation } from "../shell/navigation.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { TaskDetailDrawer } from "../tasks/TaskDetailDrawer.tsx";
import { ShareLinksSettings } from "../../pages/settings/ShareLinksSettings.tsx";
import { AttachmentsTable } from "../../pages/settings/storage/AttachmentsTable.tsx";
import { TrashDocumentRow } from "../../pages/trash/TrashListViews.tsx";

function createWorkbenchTestRouter(initialEntry: string, component: () => React.ReactElement) {
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const baseRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: initialEntry.split("?")[0]!,
    component,
  });
  const docRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/docs/$docId",
    component: () => <div data-testid="full-doc-route" />,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([baseRoute, docRoute]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
}

describe("Golden Combo non-library workbenches default to URL SidePeek", () => {
  const prevWebGl2Descriptor = Object.getOwnPropertyDescriptor(globalThis, "WebGL2RenderingContext");
  const prevWebGlDescriptor = Object.getOwnPropertyDescriptor(globalThis, "WebGLRenderingContext");
  const prevImageDataDescriptor = Object.getOwnPropertyDescriptor(globalThis, "ImageData");
  const prevScrollToDescriptor = Object.getOwnPropertyDescriptor(globalThis, "scrollTo");
  let GraphPage: typeof import("../../pages/GraphPage.tsx").GraphPage;
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  function installWorkbenchHarness() {
    const h = installWebDomHarness({ locale: "en-US" });
    Object.defineProperty(globalThis, "scrollTo", {
      configurable: true,
      writable: true,
      value: () => {},
    });
    h.window.scrollTo = () => {};
    h.window.HTMLElement.prototype.scrollTo = () => {};
    return h;
  }

  beforeAll(async () => {
    if (typeof (globalThis as Record<string, unknown>)["WebGL2RenderingContext"] === "undefined") {
      Object.defineProperty(globalThis, "WebGL2RenderingContext", {
        configurable: true,
        writable: true,
        value: {
          BYTE: 0x1400,
          UNSIGNED_BYTE: 0x1401,
          SHORT: 0x1402,
          UNSIGNED_SHORT: 0x1403,
          INT: 0x1404,
          UNSIGNED_INT: 0x1405,
          FLOAT: 0x1406,
          POINTS: 0x0000,
          LINES: 0x0001,
          TRIANGLES: 0x0004,
          FRAMEBUFFER: 0x8d40,
        },
      });
    }
    if (typeof (globalThis as Record<string, unknown>)["WebGLRenderingContext"] === "undefined") {
      Object.defineProperty(globalThis, "WebGLRenderingContext", {
        configurable: true,
        writable: true,
        value: (globalThis as Record<string, unknown>)["WebGL2RenderingContext"],
      });
    }
    if (typeof (globalThis as Record<string, unknown>)["ImageData"] === "undefined") {
      Object.defineProperty(globalThis, "ImageData", {
        configurable: true,
        writable: true,
        value: class TestImageData {
          readonly data: Uint8ClampedArray;
          readonly width: number;
          readonly height: number;
          constructor(dataOrWidth: Uint8ClampedArray | number, widthOrHeight: number, height?: number) {
            if (typeof dataOrWidth === "number") {
              this.width = dataOrWidth;
              this.height = widthOrHeight;
              this.data = new Uint8ClampedArray(Math.max(1, this.width * this.height * 4));
            } else {
              this.data = dataOrWidth;
              this.width = widthOrHeight;
              this.height = height ?? Math.max(1, Math.floor(dataOrWidth.length / (widthOrHeight * 4)));
            }
          }
        },
      });
    }
    ({ GraphPage } = await import("../../pages/GraphPage.tsx"));
  });

  afterAll(() => {
    if (prevWebGl2Descriptor) {
      Object.defineProperty(globalThis, "WebGL2RenderingContext", prevWebGl2Descriptor);
    } else {
      delete (globalThis as Record<string, unknown>)["WebGL2RenderingContext"];
    }
    if (prevWebGlDescriptor) {
      Object.defineProperty(globalThis, "WebGLRenderingContext", prevWebGlDescriptor);
    } else {
      delete (globalThis as Record<string, unknown>)["WebGLRenderingContext"];
    }
    if (prevImageDataDescriptor) {
      Object.defineProperty(globalThis, "ImageData", prevImageDataDescriptor);
    } else {
      delete (globalThis as Record<string, unknown>)["ImageData"];
    }
    if (prevScrollToDescriptor) {
      Object.defineProperty(globalThis, "scrollTo", prevScrollToDescriptor);
    } else {
      delete (globalThis as Record<string, unknown>)["scrollTo"];
    }
  });

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
    useWorkspaceShellStore.getState().resetTransientNavigationState();
  });

  it("opens linked documents in URL SidePeek from TaskDetailDrawer while temporarily suppressing TaskDetailDrawer", async () => {
    harness = installWorkbenchHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_tsk") });
    const doc = makeTestDoc({ id: asDocumentId("doc_task_linked"), spaceId: space.id, title: "Task Reference" });
    const task = makeTestTask({
      id: asTaskId("tsk_ref_1"),
      spaceId: space.id,
      title: "Review [[Task Reference]]",
      statusId: asWorkflowStateId("wfs_todo"),
    });

    let nav!: ReturnType<typeof useAppNavigation>;
    const router = createWorkbenchTestRouter("/tasks?taskId=tsk_ref_1", () => {
      nav = useAppNavigation();
      return (
        <TaskDetailDrawer
          onOpenChange={() => {}}
          onSave={() => {}}
          open
          spaces={[space]}
          task={task}
          todayDate="2026-12-10"
          workspaceDocs={[doc]}
        />
      );
    });

    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });

    const linkedBtn = await waitForCondition(
      () => harness!.document.body.querySelector<HTMLButtonElement>(`[data-testid="task-linked-doc-${doc.id}"]`),
      { label: "task linked doc button rendered" },
    );
    act(() => {
      linkedBtn.click();
    });

    await waitForCondition(
      () => (router.state.location.search as { readonly peek?: unknown }).peek === `doc:${doc.id}`,
      { label: "task linked doc opens URL ?peek" },
    );
    expect(router.state.location.pathname).toBe("/tasks");
    // Suppresses TaskDetailDrawer while SidePeek is active, then restores on close
    await waitForCondition(
      () => harness!.document.body.querySelector(`[data-testid="task-linked-doc-${doc.id}"]`) === null,
      { label: "TaskDetailDrawer suspended while ?peek active" },
    );
    act(() => {
      nav.closeSidePeek();
    });
    await waitForCondition(
      () => harness!.document.body.querySelector(`[data-testid="task-linked-doc-${doc.id}"]`) !== null,
      { label: "TaskDetailDrawer restored when SidePeek closes" },
    );
  });

  it("opens related project docs, Daily sections/wikilinks, Settings links, Inbox approvals, and Trash preview in URL SidePeek", async () => {
    harness = installWorkbenchHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_golden") });
    const doc = makeTestDoc({
      id: asDocumentId("doc_golden_1"),
      spaceId: space.id,
      title: "Golden Target Doc",
      slug: "golden-target-doc",
    });
    const project = makeTestProject({ id: asProjectId("prj_golden"), spaceId: space.id, name: "Golden Project" });
    const projectLink: EntityLinkRecord = {
      id: "lnk_1" as EntityLinkRecord["id"],
      workspaceId: asWorkspaceId("ws_default"),
      srcType: "project",
      srcId: project.id,
      srcSpaceId: space.id,
      dstType: "document",
      dstId: doc.id,
      dstSpaceId: space.id,
      dstUnresolvedKey: null,
      relationKind: "relates_to",
      anchor: null,
      reanchorStatus: "anchored",
      version: 1,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    };
    const shareLink: ShareLink = {
      id: asShareLinkId("shr_golden"),
      workspaceId: asWorkspaceId("ws_default"),
      documentId: doc.id,
      token: "tok_golden",
      expiresAt: null,
      revokedAt: null,
      createdAt: WEB_TEST_ISO,
    };
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/share-links")) {
        return Promise.resolve(new Response(JSON.stringify({ shareLinks: [shareLink] }), { status: 200 }));
      }
      if (url.includes("/api/v1/links")) {
        return Promise.resolve(new Response(JSON.stringify({ links: [projectLink] }), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });
    client.spaces.list = () => Promise.resolve([space]);
    client.documents.list = () => Promise.resolve([doc]);
    client.links.list = () => Promise.resolve([projectLink]);
    client.shareLinks.list = () => Promise.resolve([shareLink]);
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [space]);
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), [doc]);
    queryClient.setQueryData(
      inkadeQueryKeys.entityLinks({ srcType: "project", srcId: project.id }),
      [projectLink],
    );
    queryClient.setQueryData(inkadeQueryKeys.shareLinks(), [shareLink]);

    // 1) Projects Overview Related Documents primary click -> SidePeek
    const projRouter = createWorkbenchTestRouter(`/projects/${project.id}`, () => (
      <ProjectRelatedDocumentsSection
        project={project}
        readonly={false}
        spaceArticles={[doc]}
      />
    ));
    rendered = await renderWithApp(<RouterProvider router={projRouter} />, {
      container: harness.container,
      client,
      queryClient,
    });
    const projDocBtn = await waitForCondition(
      () =>
        Array.from(harness!.container.querySelectorAll<HTMLButtonElement>("button")).find(
          (b) => b.textContent?.trim() === doc.title,
        ) ?? null,
      { label: "project related doc button" },
    );
    act(() => {
      projDocBtn.click();
    });
    await waitForCondition(
      () => (projRouter.state.location.search as { readonly peek?: unknown }).peek === `doc:${doc.id}`,
      { label: "Project related doc click opens ?peek" },
    );
    await rendered.unmount();

    // 2) Daily Created Today, Focus Rail & wikilink nav -> SidePeek
    let triggerDailyWikilink!: (title: string) => void;
    let dailyNav!: ReturnType<typeof useAppNavigation>;
    const dailyRouter = createWorkbenchTestRouter("/daily", () => {
      const navigation = useAppNavigation();
      dailyNav = navigation;
      const navHook = useDailyEffectsAndNav({
        t: ((k: string) => k) as never,
        navigation,
        isReadOnly: false,
        activeDate: "2026-12-10",
        dailyDoc: null,
        dailyCreated: false,
        activeNodes: [],
        defaultDailyTemplateId: null,
        applyTemplateMutate: () => {},
        allDocs: [doc],
        setFocusRailOpen: () => {},
        serendipitySectionRef: { current: null },
      });
      triggerDailyWikilink = navHook.handleOpenDocument;
      const dailyState = {
        t: (k: string) => k,
        navigation,
        isReadOnly: false,
        todayStr: "2026-04-06",
        focusRailOpen: true,
        allDocsQuery: { isPending: false, isError: false, refetch: () => Promise.resolve() },
        dailyQuery: { isPending: false, isError: false },
        allBindingsQuery: { isPending: false, isError: false, refetch: () => Promise.resolve() },
        spaces: [space],
        createdTodayDocs: [doc],
        focusRailTasks: [],
        yesterdayRolloverTasks: [],
        scheduleTaskForTodayMutation: { isPending: false, mutate: () => {} },
        toggleFocusTaskMutation: { isPending: false, mutate: () => {} },
        scheduleBuckets: { morning: [], afternoon: [], evening: [], unslotted: [] },
        totalPlannedMinutes: 0,
        pendingAdeBindings: [],
        unreadAgentDocsCount: 0,
        serendipityPicks: [{ doc, ageDays: 5, reason: "thematic" }],
        quotingDocId: null,
        handleQuoteToToday: () => Promise.resolve(),
      } as unknown as DailyWorkspaceState;
      return (
        <div>
          <DailyCreatedTodaySection state={dailyState} />
          <DailyFocusRail state={dailyState} />
        </div>
      );
    });
    rendered = await renderWithApp(<RouterProvider router={dailyRouter} />, {
      container: harness.container,
      client,
      queryClient,
    });
    const createdItemBtn = await waitForCondition(
      () =>
        Array.from(harness!.container.querySelectorAll<HTMLButtonElement>("button")).find((btn) =>
          btn.textContent?.includes(doc.title),
        ) ?? null,
      { label: "daily created today button" },
    );
    act(() => {
      createdItemBtn.click();
    });
    await waitForCondition(
      () => (dailyRouter.state.location.search as { readonly peek?: unknown }).peek === `doc:${doc.id}`,
      { label: "DailyCreatedToday opens ?peek" },
    );
    act(() => {
      dailyNav.closeSidePeek();
    });
    await waitForCondition(
      () => (dailyRouter.state.location.search as { readonly peek?: unknown }).peek === undefined,
      { label: "Daily peek cleared before wikilink check" },
    );
    act(() => {
      triggerDailyWikilink("Golden Target Doc");
    });
    await waitForCondition(
      () => (dailyRouter.state.location.search as { readonly peek?: unknown }).peek === `doc:${doc.id}`,
      { label: "Daily wikilink opens ?peek" },
    );
    await rendered.unmount();

    // 3) Settings ShareLinksSettings + AttachmentsTable -> SidePeek
    const settingsRouter = createWorkbenchTestRouter("/settings/shares", () => (
      <div>
        <ShareLinksSettings />
        <AttachmentsTable
          attachments={[
            {
              id: asAttachmentId("att_s_1"),
              workspaceId: asWorkspaceId("ws_default"),
              documentId: doc.id,
              filename: "spec.png",
              mimeType: "image/png",
              byteSize: 100,
              createdAt: WEB_TEST_ISO,
            } as never,
          ]}
          bindingByAttachmentId={
            new Map([
              [
                asAttachmentId("att_s_1"),
                {
                  id: "bnd_att" as never,
                  attachmentId: asAttachmentId("att_s_1"),
                  entityType: "document",
                  entityId: doc.id,
                  createdAt: WEB_TEST_ISO,
                } as never,
              ],
            ])
          }
          orphanIdSet={new Set()}
        />
      </div>
    ));
    rendered = await renderWithApp(<RouterProvider router={settingsRouter} />, {
      container: harness.container,
      client,
      queryClient,
    });
    const shareDocBtn = await waitForCondition(
      () => harness!.container.querySelector<HTMLButtonElement>(`[data-testid="share-link-doc-${doc.id}"]`),
      { label: "ShareLinksSettings doc peek button" },
    );
    act(() => {
      shareDocBtn.click();
    });
    await waitForCondition(
      () => (settingsRouter.state.location.search as { readonly peek?: unknown }).peek === `doc:${doc.id}`,
      { label: "Settings share link opens ?peek over /settings/shares" },
    );
    expect(settingsRouter.state.location.pathname).toBe("/settings/shares");
    const attDocBtn = await waitForCondition(
      () => harness!.container.querySelector<HTMLButtonElement>(`[data-testid="attachment-linked-doc-${doc.id}"]`),
      { label: "AttachmentsTable doc peek button" },
    );
    act(() => {
      settingsRouter.history.replace("/settings/shares");
      attDocBtn.click();
    });
    await waitForCondition(
      () => (settingsRouter.state.location.search as { readonly peek?: unknown }).peek === `doc:${doc.id}`,
      { label: "AttachmentsTable doc link opens ?peek over /settings/shares" },
    );
    expect(settingsRouter.state.location.pathname).toBe("/settings/shares");
    await rendered.unmount();

    // 4) Agent approval (InboxBlockingQuestionView via InboxDetailPane) -> SidePeek
    const approvalBinding = makeTestBinding({
      id: asThreadBindingId("bnd_approval_peek"),
      target: { entityType: "document", entityId: doc.id },
      status: "waiting_input",
      pendingApproval: {
        id: asApprovalId("apr_peek_1"),
        action: "document.patch",
        risk: "low",
        question: "Approve update?",
      },
    });
    const noopMutation = { isPending: false, mutate: () => {}, mutateAsync: () => Promise.resolve(undefined) };
    const inboxRouter = createWorkbenchTestRouter("/inbox", () => {
      const navigation = useAppNavigation();
      const triage = {
        t: (k: string) => k,
        navigation,
        isReadOnly: false,
        allDocs: [doc],
        docsById: new Map([[doc.id, doc]]),
        docTitlesRecord: { [doc.id]: doc.title },
        spaces: [space],
        targetSpaces: [space],
        moveMenuOpen: false,
        setMoveMenuOpen: () => {},
        snoozePopoverOpen: false,
        setSnoozePopoverOpen: () => {},
        customSnoozeDate: "",
        setCustomSnoozeDate: () => {},
        todayStr: "2026-12-10",
        fullDoc: undefined,
        fullDocQuery: { isPending: false },
        inboxSpaceId: space.id,
        selectedItem: {
          id: `binding:${approvalBinding.id}`,
          kind: "blocking_question",
          bucket: "exceptions",
          priority: 0,
          sortAt: WEB_TEST_ISO,
          title: "Agent Waiting",
          subtitle: "Approve update?",
          unread: true,
          snoozedUntil: null,
          binding: approvalBinding,
        },
        setMobileDetailOpen: () => {},
        backToQueueAndRestoreFocus: () => {},
        steeringDraftById: {},
        steeringModeById: {},
        setSteeringDraftById: () => {},
        setSteeringModeById: () => {},
        cancelingBindingId: null,
        snoozeItemMutation: noopMutation,
        toggleUnreadMutation: noopMutation,
        approveBindingMutation: noopMutation,
        undoApprovalMutation: noopMutation,
        archiveBindingMutation: noopMutation,
        cancelBindingMutation: noopMutation,
        dismissBriefingMutation: noopMutation,
        retryBindingMutation: noopMutation,
        retryBriefingMutation: noopMutation,
        releaseBindingMutation: noopMutation,
        steerBindingMutation: noopMutation,
      } as unknown as ReturnType<typeof useInboxTriage>;
      return <InboxDetailPane triage={triage} />;
    });
    rendered = await renderWithApp(<RouterProvider router={inboxRouter} />, {
      container: harness.container,
      client,
      queryClient,
    });
    const approvalDocBtn = await waitForCondition(
      () => harness!.container.querySelector<HTMLButtonElement>('[data-testid="inbox-context-open-target"]'),
      { label: "approval inspect doc button" },
    );
    act(() => {
      approvalDocBtn.click();
    });
    await waitForCondition(
      () => (inboxRouter.state.location.search as { readonly peek?: unknown }).peek === `doc:${doc.id}`,
      { label: "Agent approval opens ?peek over /inbox" },
    );
    await rendered.unmount();

    // 5) Trash readonly preview -> SidePeek
    const trashRouter = createWorkbenchTestRouter("/trash", () => {
      const navigation = useAppNavigation();
      return (
        <TrashDocumentRow
          canHardDelete
          doc={{ ...doc, trashedAt: WEB_TEST_ISO }}
          hardDeleteReady={false}
          isDeleting={false}
          isReadOnly={false}
          isRestoring={false}
          kindLabel="Article"
          onHardDelete={() => {}}
          onPreview={(item) => navigation.openSidePeek(item.id)}
          onRestore={() => {}}
          onToggleSelected={() => {}}
          selected={false}
          space={space}
        />
      );
    });
    rendered = await renderWithApp(<RouterProvider router={trashRouter} />, {
      container: harness.container,
      queryClient,
    });
    const previewBtn = await waitForCondition(
      () => harness!.container.querySelector<HTMLButtonElement>(`[data-testid="trash-preview-btn-${doc.id}"]`),
      { label: "trash row preview button" },
    );
    act(() => {
      previewBtn.click();
    });
    await waitForCondition(
      () => (trashRouter.state.location.search as { readonly peek?: unknown }).peek === `doc:${doc.id}`,
      { label: "Trash preview opens ?peek over /trash" },
    );
    await queryClient.cancelQueries();
  });

  it("opens Graph document node primary action in URL SidePeek without navigating off /graph", async () => {
    harness = installWorkbenchHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_g_peek") });
    const doc = makeTestDoc({ id: asDocumentId("doc_graph_peek"), spaceId: space.id, title: "Graph Node Doc" });
    const graphPayload = {
      nodes: [
        {
          id: doc.id,
          entityType: "document" as const,
          spaceId: space.id,
          kind: "article" as const,
          title: doc.title,
          slug: doc.slug,
          tags: [],
          updatedAt: WEB_TEST_ISO,
          degree: 0,
        },
      ],
      edges: [],
      layoutVersion: "v1",
    };
    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.documents.list = () => Promise.resolve([doc]);
    client.documents.get = () => Promise.resolve(doc);
    client.workspace.graph = () => Promise.resolve(graphPayload as never);

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [space]);
    queryClient.setQueryData(inkadeQueryKeys.document(doc.id), doc);
    queryClient.setQueryData(
      inkadeQueryKeys.workspaceGraph({ includeSemantic: false, includeIsolated: true }),
      graphPayload,
    );

    const canvasProto = harness.window.HTMLCanvasElement.prototype;
    const origGetContextDesc = Object.getOwnPropertyDescriptor(canvasProto, "getContext");
    const fakeWebGl2 = new Proxy(
      {
        canvas: null,
        drawingBufferWidth: 100,
        drawingBufferHeight: 100,
        isContextLost: () => false,
        getExtension: () => ({ loseContext: () => {} }),
        getSupportedExtensions: () => ["EXT_color_buffer_float", "WEBGL_lose_context"],
        getShaderInfoLog: () => "",
        getProgramInfoLog: () => "",
        getShaderParameter: () => true,
        getProgramParameter: () => true,
        getParameter: () => 16,
        checkFramebufferStatus: () => 1,
      },
      {
        get(target, prop) {
          if (prop in target) {
            const recordTarget = target as Readonly<Record<PropertyKey, unknown>>;
            return recordTarget[prop];
          }
          if (typeof prop === "string" && prop.toUpperCase() === prop) return 1;
          return noopFn;
        },
      },
    );
    const noopFn = (): Record<string, never> => ({});
    canvasProto.getContext = function (
      this: HTMLCanvasElement,
      type: string,
      options?: unknown,
    ) {
      if (type === "webgl2") return fakeWebGl2 as unknown as WebGL2RenderingContext;
      const origFn =
        typeof origGetContextDesc?.value === "function"
          ? (origGetContextDesc.value as (contextId: string, opts?: unknown) => unknown)
          : undefined;
      const ctx2d = (origFn ? origFn.call(this, type, options) : null) as
        | (CanvasRenderingContext2D & Partial<Record<string, unknown>>)
        | null;
      if (type === "2d" && ctx2d) {
        return new Proxy(ctx2d, {
          get(target, prop) {
            if (prop === "getImageData") {
              return typeof target.getImageData === "function"
                ? target.getImageData.bind(target)
                : (_x: number, _y: number, w: number, h: number) =>
                    ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)), width: w, height: h }) as ImageData;
            }
            if (prop === "measureText") {
              return typeof target.measureText === "function"
                ? target.measureText.bind(target)
                : () => ({ width: 20, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 });
            }
            if (prop in target) {
              const recordTarget = target as unknown as Readonly<Record<PropertyKey, unknown>>;
              const val = recordTarget[prop];
              return typeof val === "function"
                ? (val as (...args: readonly unknown[]) => unknown).bind(target)
                : val;
            }
            return noopFn;
          },
        });
      }
      return ctx2d;
    } as typeof canvasProto.getContext;

    const origWidthDesc = Object.getOwnPropertyDescriptor(
      harness.window.HTMLElement.prototype,
      "offsetWidth",
    );
    const origHeightDesc = Object.getOwnPropertyDescriptor(
      harness.window.HTMLElement.prototype,
      "offsetHeight",
    );
    Object.defineProperty(harness.window.HTMLElement.prototype, "offsetWidth", {
      configurable: true,
      get: () => 800,
    });
    Object.defineProperty(harness.window.HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get: () => 600,
    });

    try {
      const graphRouter = createWorkbenchTestRouter("/graph", () => (
        <GraphPage
          urlState={{ isolated: true, selectedNodeId: doc.id }}
          onUrlStateChange={() => {}}
        />
      ));
      rendered = await renderWithApp(<RouterProvider router={graphRouter} />, {
        container: harness.container,
        client,
        queryClient,
      });

      const openPrimary = await waitForCondition(
        () => harness!.container.querySelector<HTMLButtonElement>('[data-testid="graph-drawer-open-primary"]'),
        { label: "GraphNodeDrawer primary button rendered" },
      );
      act(() => {
        openPrimary.click();
      });
      await waitForCondition(
        () => (graphRouter.state.location.search as { readonly peek?: unknown }).peek === `doc:${doc.id}`,
        { label: "Graph drawer primary click opens ?peek over /graph" },
      );
      expect(graphRouter.state.location.pathname).toBe("/graph");
    } finally {
      if (origWidthDesc) {
        Object.defineProperty(harness.window.HTMLElement.prototype, "offsetWidth", origWidthDesc);
      }
      if (origHeightDesc) {
        Object.defineProperty(harness.window.HTMLElement.prototype, "offsetHeight", origHeightDesc);
      }
      if (origGetContextDesc) {
        Object.defineProperty(canvasProto, "getContext", origGetContextDesc);
      }
      await queryClient.cancelQueries();
    }
  });
});
