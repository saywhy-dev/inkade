import { describe, expect, test, afterEach, beforeAll, afterAll } from "bun:test";
import {
  asDocumentId,
  asUserId,
  asWorkspaceId,
  type DocumentAsset,
} from "@inkade/core";
import { InkadeClient } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import React, { act } from "react";
import {
  ensureRnModuleMocks,
  getRouterCalls,
  resetRnMocks,
  setMockCanGoBack,
  setMockPlatformOs,
  setMockRouteParams,
  triggerMockHardwareBackPress,
  triggerMockPreventRemove,
} from "../../src/test-utils/rn-module-mocks.ts";
import {
  createMockInkadeFetch,
  createMobileSeedState,
} from "../../src/test-utils/rn-mock-client.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../src/test-utils/rn-screen-harness.tsx";
import type {
  EditorCanvasWebViewHandle,
  EditorCanvasWebViewProps,
} from "../../src/editor/EditorCanvasWebView.tsx";

let RootLayout: React.ComponentType;
let IndexGateScreen: React.ComponentType;
let NotFoundScreen: React.ComponentType;
let DocumentDetailScreen: React.ComponentType;
let TaskDetailRouteScreen: React.ComponentType;
let LibraryTabScreen: React.ComponentType;
let SpaceHubRouteScreen: React.ComponentType;
let ProjectDetailRouteScreen: React.ComponentType;
let setDocumentCanvasWebViewForTesting: (
  component: typeof import("../../src/editor/EditorCanvasWebView.tsx").EditorCanvasWebView | null,
) => void;
let navigateToTab: typeof import("../../src/navigation/mobile-navigation.ts").navigateToTab;
let navigateBackOrFallback: typeof import("../../src/navigation/mobile-navigation.ts").navigateBackOrFallback;
let capturePendingDeepLink: typeof import("../../src/shell/pending-deep-link.ts").capturePendingDeepLink;
let clearPendingDeepLink: typeof import("../../src/shell/pending-deep-link.ts").clearPendingDeepLink;
let consumePendingDeepLink: typeof import("../../src/shell/pending-deep-link.ts").consumePendingDeepLink;
let formatPendingDeepLinkScopeKey: typeof import("../../src/shell/pending-deep-link.ts").formatPendingDeepLinkScopeKey;
let peekPendingDeepLink: typeof import("../../src/shell/pending-deep-link.ts").peekPendingDeepLink;
let useAppStore: typeof import("../../src/store/app-store.ts").useAppStore;
let clearCachedWhoami: typeof import("../../src/store/whoami-cache.ts").clearCachedWhoami;
let saveCachedWhoami: typeof import("../../src/store/whoami-cache.ts").saveCachedWhoami;
let useDocumentDetailControllerHook: typeof import("../../src/editor/useDocumentDetailController.ts").useDocumentDetailController;
let useLibraryTabStateHook: typeof import("../../src/features/library/useLibraryTabState.ts").useLibraryTabState;

let activeScreen: RenderedMobileScreen | null = null;

interface CanvasRecording {
  readonly flushReasons: string[];
  readonly handle: EditorCanvasWebViewHandle;
}

const canvasMountCounts = { count: 0 };
const canvasRecordings: CanvasRecording[] = [];
const FakeCanvasView = React.forwardRef<
  EditorCanvasWebViewHandle,
  EditorCanvasWebViewProps
>(function FakeCanvasView(props, ref) {
  const [rec] = React.useState<CanvasRecording>(() => {
    canvasMountCounts.count += 1;
    const flushReasons: string[] = [];
    return {
      flushReasons,
      handle: {
        sendMessage: () => undefined,
        flushNow: (reason) => {
          flushReasons.push(reason ?? "default");
          return Promise.resolve(true);
        },
        execCommand: () => undefined,
        insertAtTrigger: () => undefined,
        scrollToHeading: () => undefined,
        setMode: () => undefined,
        applyRewrite: () => undefined,
        setPdfStudyView: () => undefined,
        setImeSuppressed: () => undefined,
        setKeyboardInset: () => undefined,
        clearSelection: () => undefined,
        syncTheme: () => undefined,
        findSetQuery: () => undefined,
        findStep: () => undefined,
        findClose: () => undefined,
      },
    };
  });
  React.useLayoutEffect(() => {
    canvasRecordings.push(rec);
    return () => {
      const idx = canvasRecordings.indexOf(rec);
      if (idx >= 0) {
        canvasRecordings.splice(idx, 1);
      }
    };
  }, [rec]);
  React.useImperativeHandle(ref, () => rec.handle, [rec]);
  return React.createElement("div", {
    "data-testid": props.testID ?? "fake-canvas",
  });
});

beforeAll(async () => {
  await ensureRnModuleMocks();
  const canvasSurface = await import("../../src/editor/DocumentCanvasSurface.tsx");
  setDocumentCanvasWebViewForTesting = canvasSurface.setDocumentCanvasWebViewForTesting;
  RootLayout = (await import("../_layout.tsx")).default;
  IndexGateScreen = (await import("../index.tsx")).default;
  NotFoundScreen = (await import("../+not-found.tsx")).default;
  DocumentDetailScreen = (await import("../doc/[docId].tsx")).default;
  TaskDetailRouteScreen = (await import("../task/[taskId].tsx")).default;
  LibraryTabScreen = (await import("../(tabs)/library.tsx")).default;
  SpaceHubRouteScreen = (await import("../space/[spaceId].tsx")).default;
  ProjectDetailRouteScreen = (await import("../project/[projectId].tsx")).default;
  ({ navigateToTab, navigateBackOrFallback } = await import(
    "../../src/navigation/mobile-navigation.ts"
  ));
  ({
    capturePendingDeepLink,
    clearPendingDeepLink,
    consumePendingDeepLink,
    formatPendingDeepLinkScopeKey,
    peekPendingDeepLink,
  } = await import("../../src/shell/pending-deep-link.ts"));
  ({ useAppStore } = await import("../../src/store/app-store.ts"));
  ({ clearCachedWhoami, saveCachedWhoami } = await import("../../src/store/whoami-cache.ts"));
  ({ useDocumentDetailController: useDocumentDetailControllerHook } = await import(
    "../../src/editor/useDocumentDetailController.ts"
  ));
  ({ useLibraryTabState: useLibraryTabStateHook } = await import(
    "../../src/features/library/useLibraryTabState.ts"
  ));
});

afterAll(() => {
  setDocumentCanvasWebViewForTesting(null);
});

afterEach(async () => {
  setDocumentCanvasWebViewForTesting(null);
  canvasMountCounts.count = 0;
  canvasRecordings.length = 0;
  clearPendingDeepLink();
  clearCachedWhoami();
  setMockPlatformOs("ios");
  setMockCanGoBack(true);
  if (activeScreen) {
    const s = activeScreen;
    activeScreen = null;
    await s.unmount();
  }
  resetRnMocks();
});

describe("Wave 4 Mobile Global Navigation & Parity", () => {
  test("4.1 preserves cold-start pendingDeepLink through RootLayout bootstrap and rejects cross-account/workspace replay", async () => {
    const seed = createMobileSeedState();
    const scopeAccountA = formatPendingDeepLinkScopeKey({
      baseUrl: "https://inkade.test",
      authMode: "token",
      whoami: seed.whoami,
      activeWorkspaceId: seed.whoami.workspaceId,
    });
    const scopeAccountB = formatPendingDeepLinkScopeKey({
      baseUrl: "https://inkade.test",
      authMode: "token",
      whoami: {
        ...seed.whoami,
        principalKind: "user",
        userId: asUserId("usr_other_account"),
      },
      activeWorkspaceId: seed.whoami.workspaceId,
    });
    const scopeWorkspace2 = formatPendingDeepLinkScopeKey({
      baseUrl: "https://inkade.test",
      authMode: "token",
      whoami: seed.whoami,
      activeWorkspaceId: asWorkspaceId("wks_other"),
    });

    // Save cached whoami from Account A so cold-start booting binds scope cleanly
    saveCachedWhoami(seed.whoami, { baseUrl: "https://inkade.test", authMode: "token" });
    useAppStore.getState().setConnectionBooting();
    expect(capturePendingDeepLink("/doc/doc_cold_1?page=2")).toBe(true);

    // Cross-account and cross-workspace checks fail closed & evict mismatched link
    expect(peekPendingDeepLink({ scopeKey: scopeAccountB })).toBeNull();
    expect(peekPendingDeepLink({ scopeKey: scopeAccountA })).toBeNull();

    // Re-capture under Account A and verify cross-workspace rejection too
    expect(capturePendingDeepLink("/doc/doc_cold_2?page=4")).toBe(true);
    expect(consumePendingDeepLink({ scopeKey: scopeWorkspace2 })).toBeNull();
    expect(peekPendingDeepLink({ scopeKey: scopeAccountA })).toBeNull();

    // Verify cold-start deep link preserved across RootLayout mount -> connection ready -> IndexGateScreen
    // Disable local vault auto-start for this remote-boot test so RootLayout stays booting without credentials.
    const { setMobileLocalVaultEnabledForTesting } = await import(
      "../../src/shell/local-vault-flag.ts"
    );
    setMobileLocalVaultEnabledForTesting(false);
    try {
      const coldStartScreen = await renderMobileScreen(
        <>
          <RootLayout />
          <IndexGateScreen />
        </>,
        { connected: false },
      );
      activeScreen = coldStartScreen;
      saveCachedWhoami(seed.whoami, { baseUrl: "https://inkade.test", authMode: "token" });
      useAppStore.getState().setConnectionBooting();
      expect(capturePendingDeepLink("/doc/doc_cold_keep?page=3")).toBe(true);
      act(() => {
        useAppStore.getState().setConnectionReady({
          baseUrl: "https://inkade.test",
          authMode: "token",
          token: "tok_test",
          whoami: seed.whoami,
        });
      });
      await coldStartScreen.waitFor(() =>
        coldStartScreen.routerCalls.some(
          (call) => call.method === "replace" && call.target === "/doc/doc_cold_keep?page=3",
        ),
      );
      expect(consumePendingDeepLink({ scopeKey: scopeAccountA })).toBeNull();
      await coldStartScreen.unmount();
      activeScreen = null;
    } finally {
      setMobileLocalVaultEnabledForTesting(null);
    }
  });

  test("4.2 navigateToTab uses dismissTo, navigateBackOrFallback respects canGoBack, and /task/[taskId] supports Space/Project drill-down", async () => {
    const calls: Array<{ method: string; target?: unknown }> = [];
    let allowBack = true;
    const mockNav = {
      canGoBack: () => allowBack,
      back: () => calls.push({ method: "back" }),
      replace: (target: unknown) => calls.push({ method: "replace", target }),
      dismissTo: (target: unknown) => calls.push({ method: "dismissTo", target }),
    };
    navigateToTab(mockNav, "inbox", { threadId: "thr_1" });
    expect(calls).toContainEqual({ method: "dismissTo", target: "/(tabs)/inbox?threadId=thr_1" });

    navigateBackOrFallback(mockNav, "/(tabs)/tasks");
    expect(calls).toContainEqual({ method: "back" });
    allowBack = false;
    navigateBackOrFallback(mockNav, "/(tabs)/tasks");
    expect(calls).toContainEqual({ method: "replace", target: "/(tabs)/tasks" });

    // SpaceHub task row drills down to /task/[taskId]
    const spaceScreen = await renderMobileScreen(<SpaceHubRouteScreen />, {
      routeParams: { spaceId: "spc_research" },
    });
    await spaceScreen.waitFor(() => spaceScreen.queryByTestId("space-hub-tab-tasks"));
    await spaceScreen.press(spaceScreen.getByTestId("space-hub-tab-tasks"));
    await spaceScreen.waitFor(() => spaceScreen.queryByTestId("space-hub-task-tsk_mobile_done"));
    await spaceScreen.press(spaceScreen.getByTestId("space-hub-task-tsk_mobile_done"));
    expect(spaceScreen.routerCalls).toContainEqual({
      method: "push",
      target: "/task/tsk_mobile_done",
    });
    await spaceScreen.unmount();

    // Project detail task row drills down to /task/[taskId]?projectId=...
    resetRnMocks();
    const projectScreen = await renderMobileScreen(<ProjectDetailRouteScreen />, {
      routeParams: { projectId: "prj_mobile" },
    });
    await projectScreen.waitFor(() => projectScreen.queryByTestId("project-task-row-tsk_mobile_open"));
    await projectScreen.press(projectScreen.getByTestId("project-task-row-tsk_mobile_open"));
    expect(projectScreen.routerCalls).toContainEqual({
      method: "push",
      target: "/task/tsk_mobile_open?projectId=prj_mobile",
    });
    await projectScreen.unmount();

    // Standalone /task/[taskId] screen renders and routes Back using navigateBackOrFallback
    resetRnMocks();
    const taskScreen = await renderMobileScreen(<TaskDetailRouteScreen />, {
      routeParams: { taskId: "tsk_mobile_open" },
      routeLocation: { pathname: "/task/tsk_mobile_open", segmentList: ["task", "[taskId]"] },
    });
    activeScreen = taskScreen;
    setMockCanGoBack(false);
    await taskScreen.waitFor(() => taskScreen.queryByTestId("task-detail-screen"));
    await taskScreen.waitFor(() => taskScreen.queryByTestId("task-detail-delete-btn"));
    await taskScreen.press(taskScreen.getByAriaLabel("Back"));
    expect(taskScreen.routerCalls).toContainEqual({
      method: "replace",
      target: "/(tabs)/tasks",
    });
  });

  test("4.3 single-WebView in-stack trail stores extended state and intercepts usePreventRemove + Android BackHandler", async () => {
    setDocumentCanvasWebViewForTesting(FakeCanvasView);
    type Ctrl = ReturnType<typeof useDocumentDetailControllerHook>;
    let probeCtrl: Ctrl | null = null;
    function Probe(): React.ReactElement {
      const ctrl = useDocumentDetailControllerHook(
        asDocumentId("doc_article_1"),
        "read",
        "nod_root_1",
        "cmt_root_1",
        false,
        3,
      );
      probeCtrl = ctrl;
      const surfaceDoc = ctrl.canvasDocument ?? ctrl.document;
      return (
        <div data-testid="ctrl-probe">
          {surfaceDoc ? (
            <FakeCanvasView
              ref={ctrl.canvasRef}
              document={surfaceDoc}
              mode={ctrl.mode}
              isDirty={ctrl.isDirty}
              testID="single-webview"
            />
          ) : null}
          <span data-testid="active-doc-id">{ctrl.document?.id ?? "none"}</span>
          <span data-testid="trail-depth">{String(ctrl.inStackTrailDepth)}</span>
          <span data-testid="active-mode">{ctrl.mode}</span>
          <span data-testid="dirty-flag">{String(ctrl.isDirty)}</span>
        </div>
      );
    }

    const screen = await renderMobileScreen(<Probe />);
    activeScreen = screen;
    const otherDocs = screen.seedState.documents.filter((d) => d.id !== "doc_article_1" && !d.trashedAt);
    const docIdB = otherDocs[0]!.id;
    const docIdC = otherDocs[1]!.id;
    await screen.waitFor(() => probeCtrl?.document?.id === "doc_article_1");

    // Multi-hop navigation inside single WebView: doc_article_1 -> docIdB -> docIdC
    act(() => {
      probeCtrl!.handleRequestEditMode({ kind: "request_edit_mode", documentId: "doc_article_1" });
    });
    await act(async () => {
      await probeCtrl!.handleNavigateDocumentInStack(docIdB);
    });
    await screen.waitFor(() => probeCtrl?.document?.id === docIdB);
    expect(screen.getByTestId("trail-depth").textContent).toBe("1");

    await act(async () => {
      await probeCtrl!.handleNavigateDocumentInStack(docIdC);
    });
    await screen.waitFor(() => probeCtrl?.document?.id === docIdC);
    expect(screen.getByTestId("trail-depth").textContent).toBe("2");
    expect(canvasMountCounts.count).toBe(1);

    // Native iOS edge-swipe / beforeRemove pops in-place instead of leaving WebView
    const preventFirst = triggerMockPreventRemove();
    expect(preventFirst).toEqual({ prevented: true, repeated: false });
    await screen.waitFor(() => probeCtrl?.document?.id === docIdB);
    expect(screen.getByTestId("trail-depth").textContent).toBe("1");

    // Native iOS edge-swipe / beforeRemove pops final trail item & restores edit mode + node/comment/page params
    const preventSecond = triggerMockPreventRemove();
    expect(preventSecond).toEqual({ prevented: true, repeated: false });
    await screen.waitFor(() => probeCtrl?.document?.id === "doc_article_1");
    expect(screen.getByTestId("trail-depth").textContent).toBe("0");
    expect(screen.getByTestId("active-mode").textContent).toBe("edit");
    const lastSetParams = [...getRouterCalls()]
      .reverse()
      .find((call) => call.method === "setParams")?.target as Record<string, unknown> | undefined;
    expect(lastSetParams).toMatchObject({
      docId: "doc_article_1",
      mode: "edit",
      nodeId: "nod_root_1",
      commentId: "cmt_root_1",
      page: "3",
    });

    // Empty trail + dirty document on usePreventRemove flushes via exitDocumentWithFlush & repeats
    act(() => {
      probeCtrl!.setIsDirty(true);
    });
    await screen.waitFor(() => probeCtrl?.isDirty === true);
    const preventDirtyExit = triggerMockPreventRemove();
    expect(preventDirtyExit.prevented).toBe(true);
    await screen.waitFor(() =>
      getRouterCalls().some((call) => call.method === "back"),
    );
    expect(canvasRecordings[0]?.flushReasons).toContain("navigate_back");
    await screen.unmount();
    activeScreen = null;

    // Android hardware BackHandler pops non-empty trail in-place and runs exitDocumentWithFlush when empty
    let androidCtrl: Ctrl | null = null;
    function AndroidProbeInner(): React.ReactElement {
      const ctrl = useDocumentDetailControllerHook(asDocumentId("doc_article_1"), "read");
      androidCtrl = ctrl;
      const surfaceDoc = ctrl.canvasDocument ?? ctrl.document;
      return surfaceDoc ? (
        <FakeCanvasView
          ref={ctrl.canvasRef}
          document={surfaceDoc}
          mode={ctrl.mode}
          isDirty={ctrl.isDirty}
          testID="android-webview"
        />
      ) : (
        <div data-testid="android-loading" />
      );
    }
    function AndroidHost(): React.ReactElement {
      const [ready, setReady] = React.useState(false);
      React.useEffect(() => {
        setMockPlatformOs("android");
        setReady(true);
      }, []);
      return ready ? <AndroidProbeInner /> : <div data-testid="android-boot" />;
    }
    const androidScreen = await renderMobileScreen(<AndroidHost />);
    activeScreen = androidScreen;
    await androidScreen.waitFor(() => androidCtrl?.document?.id === "doc_article_1");
    await act(async () => {
      await androidCtrl!.handleNavigateDocumentInStack(docIdB);
    });
    await androidScreen.waitFor(() => androidCtrl?.document?.id === docIdB);
    expect(androidCtrl!.inStackTrailDepth).toBe(1);
    let handledTrail = false;
    act(() => {
      handledTrail = triggerMockHardwareBackPress();
    });
    expect(handledTrail).toBe(true);
    await androidScreen.waitFor(() => androidCtrl?.document?.id === "doc_article_1");
    expect(androidCtrl!.inStackTrailDepth).toBe(0);
    setMockCanGoBack(false);
    let handledExit = false;
    act(() => {
      handledExit = triggerMockHardwareBackPress();
    });
    expect(handledExit).toBe(true);
    await androidScreen.waitFor(() =>
      getRouterCalls().some((call) => call.method === "replace" && call.target === "/space/spc_research"),
    );
  });

  test("4.4 Document Space breadcrumb, Library spaceId clear without resurrection, doc?page=, and +not-found", async () => {
    // 1. Clickable Space breadcrumb on Doc detail + page query forwarding to PDF study
    setDocumentCanvasWebViewForTesting(FakeCanvasView);
    const baseSeed = createMobileSeedState();
    const baseFetch = createMockInkadeFetch(baseSeed);
    const pdfAsset: DocumentAsset = {
      id: "ast_nav_pdf_1" as DocumentAsset["id"],
      workspaceId: baseSeed.whoami.workspaceId,
      attachmentId: "att_1" as DocumentAsset["attachmentId"],
      companionDocumentId: asDocumentId("doc_article_1"),
      assetKind: "pdf",
      filename: "nav.pdf",
      mimeType: "application/pdf",
      byteSize: 4096,
      pageCount: 3,
      annotations: [],
      extractedPages: [
        { page: 1, text: "Page 1 intro" },
        { page: 2, text: "Page 2 sync deep dive" },
        { page: 3, text: "Page 3 closing" },
      ],
      createdAt: "2026-12-10T00:00:00.000Z",
      updatedAt: "2026-12-10T00:00:00.000Z",
    };
    const customClient = new InkadeClient({
      baseUrl: "https://inkade.test",
      fetch: async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        const path = new URL(url, "https://inkade.test").pathname;
        if (path === "/api/v1/documents/doc_article_1/pdf-asset") {
          return new Response(JSON.stringify({ asset: pdfAsset }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return baseFetch(input, init);
      },
    });

    const docPageScreen = await renderMobileScreen(
      <InkadeSdkProvider client={customClient}>
        <DocumentDetailScreen />
      </InkadeSdkProvider>,
      {
        routeParams: { docId: "doc_article_1", page: "2" },
        routeLocation: { pathname: "/doc/doc_article_1", segmentList: ["doc", "[docId]"] },
      },
    );
    await docPageScreen.waitFor(() => docPageScreen.queryByTestId("doc-pdf-study-view"));
    expect(docPageScreen.getByTestId("doc-pdf-page-indicator").textContent).toContain("2");
    await docPageScreen.unmount();

    resetRnMocks();
    const docChromeScreen = await renderMobileScreen(<DocumentDetailScreen />, {
      routeParams: { docId: "doc_article_1" },
      routeLocation: { pathname: "/doc/doc_article_1", segmentList: ["doc", "[docId]"] },
    });
    await docChromeScreen.waitFor(() => docChromeScreen.queryByTestId("doc-space-breadcrumb"));
    await docChromeScreen.press(docChromeScreen.getByTestId("doc-space-breadcrumb"));
    expect(docChromeScreen.routerCalls).toContainEqual({
      method: "push",
      target: "/space/spc_research",
    });
    await docChromeScreen.press(docChromeScreen.getByTestId("doc-meta-pill"));
    await docChromeScreen.waitFor(() => docChromeScreen.queryByTestId("doc-relations-sheet"));
    await docChromeScreen.unmount();

    // 2. Library spaceId clear does not resurrect when switching segment Documents <-> Projects
    resetRnMocks();
    let libState: ReturnType<typeof useLibraryTabStateHook> | null = null;
    function LibraryStateProbe(): React.ReactElement {
      const state = useLibraryTabStateHook({ view: "documents", spaceId: "spc_research" });
      libState = state;
      return (
        <div>
          <span data-testid="lib-space">{state.selectedSpaceId ?? "none"}</span>
          <span data-testid="lib-view">{state.viewMode}</span>
        </div>
      );
    }
    const libProbeScreen = await renderMobileScreen(<LibraryStateProbe />, {
      routeParams: { view: "documents", spaceId: "spc_research" },
    });
    await libProbeScreen.waitFor(() => libState !== null);
    expect(libProbeScreen.getByTestId("lib-space").textContent).toBe("spc_research");
    act(() => {
      libState!.setSelectedSpaceId(null);
    });
    expect(libProbeScreen.getByTestId("lib-space").textContent).toBe("none");
    act(() => {
      libState!.handleSelectViewMode("projects");
      setMockRouteParams({ view: "projects", spaceId: "spc_research" });
    });
    expect(libProbeScreen.getByTestId("lib-view").textContent).toBe("projects");
    expect(libProbeScreen.getByTestId("lib-space").textContent).toBe("none");
    await libProbeScreen.unmount();

    // Ensure LibraryTabScreen renders cleanly too
    const libTabScreen = await renderMobileScreen(<LibraryTabScreen />, {
      routeLocation: { pathname: "/(tabs)/library", segmentList: ["(tabs)", "library"] },
    });
    await libTabScreen.waitFor(() => libTabScreen.queryByTestId("library-view-segmented-control"));
    await libTabScreen.unmount();

    // 3. +not-found screen renders localized state & routes safely back or to Library
    resetRnMocks();
    const notFoundScreen = await renderMobileScreen(<NotFoundScreen />);
    activeScreen = notFoundScreen;
    setMockCanGoBack(false);
    await notFoundScreen.waitFor(() => notFoundScreen.queryByTestId("not-found-empty-state"));
    await notFoundScreen.press(notFoundScreen.getByAriaLabel("Back"));
    expect(notFoundScreen.routerCalls).toContainEqual({
      method: "replace",
      target: "/(tabs)/library",
    });
  });

  test("4.5 document back/error/preventRemove fall back to owning Space or Library when canGoBack() is false", async () => {
    setDocumentCanvasWebViewForTesting(FakeCanvasView);

    // 1. Loaded document top-bar Back with empty native stack falls back to owning Space Hub
    const spaceDocScreen = await renderMobileScreen(<DocumentDetailScreen />, {
      routeParams: { docId: "doc_article_1" },
      routeLocation: { pathname: "/doc/doc_article_1", segmentList: ["doc", "[docId]"] },
    });
    activeScreen = spaceDocScreen;
    setMockCanGoBack(false);
    await spaceDocScreen.waitFor(() => spaceDocScreen.queryByTestId("doc-header-back-btn"));
    await spaceDocScreen.waitFor(() => spaceDocScreen.queryByTestId("doc-space-breadcrumb"));
    await spaceDocScreen.press(spaceDocScreen.getByTestId("doc-header-back-btn"));
    await spaceDocScreen.waitFor(() =>
      spaceDocScreen.routerCalls.some(
        (call) => call.method === "replace" && call.target === "/space/spc_research",
      ),
    );
    await spaceDocScreen.unmount();
    activeScreen = null;

    // 2. Missing/unloaded document error screen Back with empty native stack falls back to Library
    resetRnMocks();
    const missingDocScreen = await renderMobileScreen(<DocumentDetailScreen />, {
      routeParams: { docId: "doc_missing_404" },
      routeLocation: { pathname: "/doc/doc_missing_404", segmentList: ["doc", "[docId]"] },
    });
    activeScreen = missingDocScreen;
    setMockCanGoBack(false);
    await missingDocScreen.waitFor(() => missingDocScreen.container.querySelector('[aria-label="Back"]'));
    await missingDocScreen.press(missingDocScreen.getByAriaLabel("Back"));
    await missingDocScreen.waitFor(() =>
      missingDocScreen.routerCalls.some(
        (call) => call.method === "replace" && call.target === "/(tabs)/library",
      ),
    );
    await missingDocScreen.unmount();
    activeScreen = null;

    // 3. usePreventRemove dirty empty-trail exit with canGoBack()===false flushes and replaces with owning Space
    resetRnMocks();
    type Ctrl = ReturnType<typeof useDocumentDetailControllerHook>;
    let probeCtrl: Ctrl | null = null;
    function DirtyColdProbe(): React.ReactElement {
      const ctrl = useDocumentDetailControllerHook(asDocumentId("doc_article_1"), "read");
      probeCtrl = ctrl;
      const surfaceDoc = ctrl.canvasDocument ?? ctrl.document;
      return surfaceDoc ? (
        <FakeCanvasView
          ref={ctrl.canvasRef}
          document={surfaceDoc}
          mode={ctrl.mode}
          isDirty={ctrl.isDirty}
          testID="cold-dirty-webview"
        />
      ) : (
        <div data-testid="cold-dirty-loading" />
      );
    }
    const dirtyScreen = await renderMobileScreen(<DirtyColdProbe />);
    activeScreen = dirtyScreen;
    setMockCanGoBack(false);
    await dirtyScreen.waitFor(() => probeCtrl?.document?.id === "doc_article_1");
    act(() => {
      probeCtrl!.setIsDirty(true);
    });
    await dirtyScreen.waitFor(() => probeCtrl?.isDirty === true);
    const prevented = triggerMockPreventRemove();
    expect(prevented.prevented).toBe(true);
    await dirtyScreen.waitFor(() =>
      getRouterCalls().some(
        (call) => call.method === "replace" && call.target === "/space/spc_research",
      ),
    );
    expect(canvasRecordings[0]?.flushReasons).toContain("navigate_back");
  });
});
