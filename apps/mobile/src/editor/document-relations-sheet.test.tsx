import { asDocumentId } from "@inkade/core";
import type { MobileCanvasTocHeading } from "@inkade/core/pure";
import { enUS } from "@inkade/i18n";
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

type TocUpdatedHandler = (payload: {
  readonly documentId: string;
  readonly headings: readonly MobileCanvasTocHeading[];
}) => void;

const SHEET_TEST_ID = "doc-relations-sheet";
const TOC_TAB_TEST_ID = "doc-relations-tab-toc";
const ANNOTATIONS_TAB_TEST_ID = "doc-relations-tab-annotations";

const TOC_HEADINGS: readonly MobileCanvasTocHeading[] = [
  { id: "sec-introduction", level: 1, text: "Introduction" },
  { id: "sec-sync", level: 2, text: "Offline sync" },
  { id: "sec-boundaries", level: 3, text: "Trust boundaries" },
];

let activeScreen: RenderedMobileScreen | null = null;
let probeCtrl: Controller | null = null;
let latestCanvasProps: Partial<EditorCanvasWebViewProps> = {};
let latestCanvasHandle: EditorCanvasWebViewHandle | null = null;
let scrollToHeadingCalls: string[] = [];

/** Only the WebView transport is faked; the real controller, chrome overlay, and sheets run. */
function createRecordingCanvas(): EditorCanvasWebViewHandle {
  return {
    sendMessage: () => undefined,
    flushNow: () => Promise.resolve(true),
    execCommand: () => undefined,
    insertAtTrigger: () => undefined,
    scrollToHeading: (headingId: string) => {
      scrollToHeadingCalls.push(headingId);
    },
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

const FakeEditorCanvasWebView = React.forwardRef<
  EditorCanvasWebViewHandle,
  EditorCanvasWebViewProps
>(function FakeEditorCanvasWebView(props, ref) {
  latestCanvasProps = props;
  const [handle] = React.useState(() => {
    const created = createRecordingCanvas();
    latestCanvasHandle = created;
    return created;
  });
  React.useImperativeHandle(ref, () => handle, [handle]);
  return React.createElement("div", { "data-testid": "fake-doc-canvas" });
});

let useDocumentDetailControllerHook: typeof import("./useDocumentDetailController.ts").useDocumentDetailController;
let DocumentCanvasSurface: typeof import("./DocumentCanvasSurface.tsx").DocumentCanvasSurface;
let DocumentSheetsHost: typeof import("./DocumentSheetsHost.tsx").DocumentSheetsHost;

function DocumentDetailProbe(): React.ReactElement {
  const ctrl = useDocumentDetailControllerHook(asDocumentId("doc_article_1"), "read");
  probeCtrl = ctrl;
  return React.createElement(
    "div",
    { "data-testid": "relations-probe" },
    ctrl.document
      ? React.createElement(
          React.Fragment,
          null,
          React.createElement(DocumentCanvasSurface, {
            ctrl,
            document: ctrl.document,
            canvasMarginBottom: 0,
            readHiddenBottomClearance: 0,
          }),
          React.createElement(DocumentSheetsHost, { ctrl, document: ctrl.document }),
        )
      : null,
  );
}

async function renderProbe(): Promise<RenderedMobileScreen> {
  activeScreen = await renderMobileScreen(React.createElement(DocumentDetailProbe), {
    isOnline: true,
  });
  const screen = activeScreen;
  await screen.waitFor(() => probeCtrl?.document);
  await screen.waitFor(() => typeof latestCanvasProps.onTocUpdated === "function");
  if (!probeCtrl) throw new Error("expected a mounted document controller");
  if (latestCanvasHandle) probeCtrl.canvasRef.current = latestCanvasHandle;
  return screen;
}

async function emitTocHeadings(
  screen: RenderedMobileScreen,
  headings: readonly MobileCanvasTocHeading[],
): Promise<void> {
  await act(async () => {
    (latestCanvasProps.onTocUpdated as TocUpdatedHandler)({
      documentId: "doc_article_1",
      headings,
    });
    await Promise.resolve();
  });
  await screen.waitFor(() => screen.queryByTestId("doc-reader-floating-bar"));
}

async function openSheetFromFloatingBar(
  screen: RenderedMobileScreen,
  testID: "doc-reader-toc-btn" | "doc-reader-relations-btn",
): Promise<void> {
  await screen.press(screen.getByTestId(testID));
  await screen.waitFor(() => screen.queryByTestId(SHEET_TEST_ID));
}

beforeAll(async () => {
  await ensureRnModuleMocks();
  const canvasSurface = await import("./DocumentCanvasSurface.tsx");
  canvasSurface.setDocumentCanvasWebViewForTesting(FakeEditorCanvasWebView);
  useDocumentDetailControllerHook = (
    await import("./useDocumentDetailController.ts")
  ).useDocumentDetailController;
  DocumentCanvasSurface = canvasSurface.DocumentCanvasSurface;
  DocumentSheetsHost = (await import("./DocumentSheetsHost.tsx")).DocumentSheetsHost;
});

afterAll(async () => {
  const canvasSurface = await import("./DocumentCanvasSurface.tsx");
  canvasSurface.setDocumentCanvasWebViewForTesting(null);
});

afterEach(async () => {
  scrollToHeadingCalls = [];
  latestCanvasHandle = null;
  latestCanvasProps = {};
  probeCtrl = null;
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

describe("unified Bear-style document relations sheet", () => {
  test("doc-reader-toc-btn opens the toc tab with all five tabs and the migrated heading list", async () => {
    const screen = await renderProbe();
    await emitTocHeadings(screen, TOC_HEADINGS);

    for (const testId of [
      "doc-reader-floating-bar",
      "doc-reader-toc-btn",
      "doc-reader-typography-btn",
      "doc-reader-relations-btn",
      "doc-header-more-btn",
    ]) {
      expect(screen.getByTestId(testId)).toBeTruthy();
    }

    await openSheetFromFloatingBar(screen, "doc-reader-toc-btn");

    for (const tab of ["toc", "annotations", "backlinks", "related", "stats"] as const) {
      expect(screen.getByTestId(`doc-relations-tab-${tab}`)).toBeTruthy();
    }
    expect(screen.getByTestId(TOC_TAB_TEST_ID).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId(ANNOTATIONS_TAB_TEST_ID).getAttribute("aria-selected")).toBe("false");

    for (const heading of TOC_HEADINGS) {
      expect(screen.getByTestId(`doc-toc-heading-${heading.id}`).textContent).toContain(
        heading.text,
      );
    }
    // The retired standalone TOC sheet must not mount next to the unified sheet.
    expect(screen.queryByTestId("doc-toc-sheet")).toBeNull();
  });

  test("selecting a toc heading scrolls the canvas through canvasRef and closes the sheet", async () => {
    const screen = await renderProbe();
    await emitTocHeadings(screen, TOC_HEADINGS);
    await openSheetFromFloatingBar(screen, "doc-reader-toc-btn");
    expect(scrollToHeadingCalls).toEqual([]);

    await screen.press(screen.getByTestId("doc-toc-heading-sec-sync"));

    await screen.waitFor(() => screen.queryByTestId(SHEET_TEST_ID) === null);
    expect(scrollToHeadingCalls).toEqual(["sec-sync"]);
    await screen.waitFor(() => screen.queryByTestId("doc-reader-floating-bar"));
  });

  test("doc-reader-relations-btn opens the annotations tab and every tab renders its own body", async () => {
    const screen = await renderProbe();
    await emitTocHeadings(screen, TOC_HEADINGS);
    await openSheetFromFloatingBar(screen, "doc-reader-relations-btn");

    expect(screen.getByTestId(ANNOTATIONS_TAB_TEST_ID).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId(TOC_TAB_TEST_ID).getAttribute("aria-selected")).toBe("false");
    // Seed fixture `doc_article_1` carries one annotation card with a delete action.
    expect(screen.getByAriaLabel(enUS.reader.deleteHighlight)).toBeTruthy();

    await screen.press(screen.getByTestId(TOC_TAB_TEST_ID));
    await screen.waitFor(
      () => screen.getByTestId(TOC_TAB_TEST_ID).getAttribute("aria-selected") === "true",
    );
    expect(screen.getByTestId("doc-toc-heading-sec-introduction")).toBeTruthy();

    await screen.press(screen.getByTestId("doc-relations-tab-backlinks"));
    await screen.waitFor(() => screen.queryByText(enUS.reader.backlinksEmptyTitle));
    expect(screen.getByText(enUS.reader.backlinksEmptyTitle)).toBeTruthy();

    await screen.press(screen.getByTestId("doc-relations-tab-related"));
    await screen.waitFor(() => screen.queryByTestId("doc-related-hide-same-tag-row"));
    expect(screen.getByTestId("doc-related-hide-same-tag-row")).toBeTruthy();

    await screen.press(screen.getByTestId("doc-relations-tab-stats"));
    await screen.waitFor(() => screen.queryByTestId("doc-stats-bento-grid"));
    expect(screen.getByTestId("doc-stats-bento-grid")).toBeTruthy();
  });

  test("renders the empty toc state when the canvas reports no headings", async () => {
    const { DocumentRelationsSheet } = await import("./DocumentRelationsSheet.tsx");
    const screen = await renderMobileScreen(
      <DocumentRelationsSheet
        visible
        initialTab="toc"
        tocHeadings={[]}
        onSelectHeading={() => undefined}
        comments={[]}
        backlinks={[]}
        relatedDocs={[]}
        workspaceDocs={[]}
        onNavigateDocument={() => undefined}
        onClose={() => undefined}
      />,
    );
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId(SHEET_TEST_ID));
    expect(screen.getByTestId(TOC_TAB_TEST_ID).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText(enUS.mobile.doc.tocEmpty)).toBeTruthy();
    expect(screen.queryByTestId("doc-reader-floating-bar")).toBeNull();
  });

  test("retires DocumentTocSheet from its modules, chrome state, and editor barrel", async () => {
    const editorBarrel = await import("./index.ts");
    expect("DocumentTocSheet" in editorBarrel).toBe(false);
    expect("DocumentTocSheetProps" in editorBarrel).toBe(false);

    const retiredGuards: readonly { readonly file: string; readonly forbidden: readonly string[] }[] = [
      {
        file: "DocumentSheets.tsx",
        forbidden: ["DocumentTocSheet", "DocumentTocSheetProps", "doc-toc-sheet"],
      },
      {
        file: "index.ts",
        forbidden: ["DocumentTocSheet", "DocumentTocSheetProps"],
      },
      {
        file: "DocumentSheetsHost.tsx",
        forbidden: ["DocumentTocSheet", "doc-toc-sheet", 'kind: "toc"'],
      },
      {
        file: "DocumentDetailChromeOverlay.tsx",
        forbidden: ["DocumentTocSheet", 'kind: "toc"'],
      },
      {
        file: "useDocumentChromeState.ts",
        forbidden: ['kind: "toc"'],
      },
    ];
    for (const guard of retiredGuards) {
      const source = await Bun.file(new URL(`./${guard.file}`, import.meta.url)).text();
      for (const forbidden of guard.forbidden) {
        expect(source.includes(forbidden)).toBe(false);
      }
    }

    // The unified sheet must still own the toc tab and canvas scroll seam, so the guards above
    // cannot pass by simply deleting the feature.
    const hostSource = await Bun.file(
      new URL("./DocumentSheetsHost.tsx", import.meta.url),
    ).text();
    expect(hostSource.includes("tocHeadings={ctrl.tocHeadings}")).toBe(true);
    expect(hostSource.includes("scrollToHeading")).toBe(true);

    const overlaySource = await Bun.file(
      new URL("./DocumentDetailChromeOverlay.tsx", import.meta.url),
    ).text();
    expect(overlaySource.includes('{ kind: "relations", tab: "toc" }')).toBe(true);
    expect(overlaySource.includes('{ kind: "relations", tab: "annotations" }')).toBe(true);

    const sheetSource = await Bun.file(
      new URL("./DocumentRelationsSheet.tsx", import.meta.url),
    ).text();
    expect(
      sheetSource.includes('"toc" | "annotations" | "backlinks" | "related" | "stats"'),
    ).toBe(true);

    const tabsModule = await import("./DocumentRelationsTabs.tsx");
    expect(typeof tabsModule.TocTabView).toBe("function");
  });
});
