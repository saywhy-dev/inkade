import { asDocumentId } from "@inkade/core";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import React, { act } from "react";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../test-utils/rn-screen-harness.tsx";
import type { EditorCanvasWebViewHandle } from "./editor-canvas-handle.ts";
import type { EditorCanvasWebViewProps } from "./EditorCanvasWebView.tsx";

type Controller = ReturnType<
  typeof import("./useDocumentDetailController.ts").useDocumentDetailController
>;

function createStubCanvasHandle(): EditorCanvasWebViewHandle {
  return {
    sendMessage: () => undefined,
    flushNow: () => Promise.resolve(true),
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
  };
}

const FakeCanvas = React.forwardRef<EditorCanvasWebViewHandle, EditorCanvasWebViewProps>(
  function FakeCanvas(_props, ref) {
    const [handle] = React.useState(createStubCanvasHandle);
    React.useImperativeHandle(ref, () => handle, [handle]);
    return React.createElement("div", { "data-testid": "fake-lazy-canvas" });
  },
);

let NativeDocumentDetailScreen: React.ComponentType;
let useDocumentDetailControllerHook: typeof import("./useDocumentDetailController.ts").useDocumentDetailController;
let DocumentSheetsHost: typeof import("./DocumentSheetsHost.tsx").DocumentSheetsHost;
let setDocumentCanvasWebViewForTesting: typeof import("./DocumentCanvasSurface.tsx").setDocumentCanvasWebViewForTesting;
let activeScreen: RenderedMobileScreen | null = null;
let latestCtrl: Controller | null = null;

function LazyProbe(props: { readonly mode: "read" | "edit" }): React.ReactElement | null {
  const ctrl = useDocumentDetailControllerHook(asDocumentId("doc_article_1"), props.mode);
  React.useLayoutEffect(() => {
    latestCtrl = ctrl;
  }, [ctrl]);
  if (!ctrl.document) return null;
  return React.createElement(
    "div",
    { "data-testid": "lazy-probe-root" },
    React.createElement(DocumentSheetsHost, { ctrl, document: ctrl.document }),
  );
}

function countByPath(
  requests: readonly { readonly method: string; readonly path: string }[],
  path: string,
): number {
  return requests.filter((req) => req.method === "GET" && req.path === path).length;
}

async function unmountScreen(): Promise<void> {
  if (!activeScreen) return;
  await activeScreen.unmount();
  activeScreen = null;
  latestCtrl = null;
}

beforeAll(async () => {
  await ensureRnModuleMocks();
  const surface = await import("./DocumentCanvasSurface.tsx");
  setDocumentCanvasWebViewForTesting = surface.setDocumentCanvasWebViewForTesting;
  setDocumentCanvasWebViewForTesting(FakeCanvas);
  NativeDocumentDetailScreen = (await import("../../app/doc/[docId].tsx")).default;
  useDocumentDetailControllerHook = (await import("./useDocumentDetailController.ts"))
    .useDocumentDetailController;
  DocumentSheetsHost = (await import("./DocumentSheetsHost.tsx")).DocumentSheetsHost;
});

afterEach(async () => {
  await unmountScreen();
});

afterAll(() => {
  setDocumentCanvasWebViewForTesting(null);
});

describe("Task 3.2: lazy gating for mobile secondary document queries", () => {
  test("issues zero requests for backlinks, related, revisions, and workspaceDocs on initial screen open", async () => {
    activeScreen = await renderMobileScreen(React.createElement(NativeDocumentDetailScreen), {
      routeParams: { docId: "doc_article_1", mode: "read" },
      isOnline: true,
    });
    const screen = activeScreen;
    await screen.waitFor(() => screen.queryByTestId("doc-body-title-h1"));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    expect(countByPath(screen.requests, "/api/v1/documents/doc_article_1/backlinks")).toBe(0);
    expect(countByPath(screen.requests, "/api/v1/documents/doc_article_1/related")).toBe(0);
    expect(countByPath(screen.requests, "/api/v1/documents/doc_article_1/revisions")).toBe(0);
    expect(countByPath(screen.requests, "/api/v1/documents")).toBe(0);
  });

  test("enables backlinks/related on Relations open, workspaceDocs on Backlinks tab or Trigger picker, and revisions on Revisions sheet", async () => {
    activeScreen = await renderMobileScreen(React.createElement(LazyProbe, { mode: "read" }), {
      isOnline: true,
    });
    const screen = activeScreen;
    await screen.waitFor(() => screen.queryByTestId("lazy-probe-root"));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    expect(countByPath(screen.requests, "/api/v1/documents/doc_article_1/backlinks")).toBe(0);
    expect(countByPath(screen.requests, "/api/v1/documents/doc_article_1/related")).toBe(0);
    expect(countByPath(screen.requests, "/api/v1/documents/doc_article_1/revisions")).toBe(0);
    expect(countByPath(screen.requests, "/api/v1/documents")).toBe(0);

    act(() => {
      latestCtrl?.setActiveSheet({ kind: "relations", tab: "annotations" });
    });
    await screen.waitFor(
      () =>
        countByPath(screen.requests, "/api/v1/documents/doc_article_1/backlinks") > 0 &&
        countByPath(screen.requests, "/api/v1/documents/doc_article_1/related") > 0,
    );
    expect(countByPath(screen.requests, "/api/v1/documents/doc_article_1/revisions")).toBe(0);
    expect(countByPath(screen.requests, "/api/v1/documents")).toBe(0);

    await screen.press(screen.getByTestId("doc-relations-tab-backlinks"));
    await screen.waitFor(() => countByPath(screen.requests, "/api/v1/documents") > 0);

    act(() => {
      latestCtrl?.setActiveSheet({ kind: "revisions" });
    });
    await screen.waitFor(
      () => countByPath(screen.requests, "/api/v1/documents/doc_article_1/revisions") > 0,
    );
  });

  test("keeps workspaceDocs disabled on edit mount until a doc-link/tag trigger picker opens, while wikilinks resolve via local replica", async () => {
    activeScreen = await renderMobileScreen(React.createElement(LazyProbe, { mode: "edit" }), {
      isOnline: true,
      seedSqliteDocs: [
        {
          id: asDocumentId("doc_daily_today"),
          title: "Daily Note",
          contentMarkdown: "- Ship mobile component test suite",
          kind: "outline",
        },
      ],
    });
    const screen = activeScreen;
    await screen.waitFor(() => screen.queryByTestId("lazy-probe-root"));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    expect(countByPath(screen.requests, "/api/v1/documents")).toBe(0);

    act(() => {
      latestCtrl?.handleNavigateWikilink("doc_daily_today");
    });
    await screen.waitFor(
      () =>
        latestCtrl?.document?.id === asDocumentId("doc_daily_today") &&
        screen.routerCalls.some(
          (call) => call.method === "setParams" && JSON.stringify(call.target).includes("doc_daily_today"),
        ),
    );
    expect(countByPath(screen.requests, "/api/v1/documents")).toBe(0);

    act(() => {
      latestCtrl?.setActiveSheet({
        kind: "trigger",
        triggerKind: "wikilink",
        trigger: { kind: "wikilink", query: "", from: 0, to: 2 },
      });
    });
    await screen.waitFor(() => countByPath(screen.requests, "/api/v1/documents") > 0);
  });
});
