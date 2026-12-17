import { enUS } from "@inkade/i18n";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import React, { act } from "react";
import { useAppStore } from "../store/app-store.ts";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../test-utils/rn-screen-harness.tsx";
import type { EditorCanvasWebViewHandle } from "./editor-canvas-handle.ts";
import type { EditorCanvasWebViewProps } from "./EditorCanvasWebView.tsx";

let DocumentReadHeader: typeof import("./DocumentReaderChrome.tsx").DocumentReadHeader;
let DocumentMetadataStrip: typeof import("./DocumentReaderChrome.tsx").DocumentMetadataStrip;
let DocumentReaderFloatingBar: typeof import("./DocumentReaderChrome.tsx").DocumentReaderFloatingBar;
let DocumentEditHeader: typeof import("./DocumentEditChrome.tsx").DocumentEditHeader;
let MobileEditorFormatMatrix: typeof import("./MobileEditorFormatMatrix.tsx").MobileEditorFormatMatrix;
let useDocumentDetailControllerHook: typeof import("./useDocumentDetailController.ts").useDocumentDetailController;
let DocumentCanvasSurface: typeof import("./DocumentCanvasSurface.tsx").DocumentCanvasSurface;
let DocumentTopChrome: typeof import("./DocumentDetailChromeOverlay.tsx").DocumentTopChrome;
let resetCanvasWebViewForTesting: (() => void) | null = null;
type Controller = ReturnType<
  typeof import("./useDocumentDetailController.ts").useDocumentDetailController
>;
let activeScreen: RenderedMobileScreen | null = null;
let latestCanvasProps: Partial<EditorCanvasWebViewProps> = {};

function createStubCanvas(): EditorCanvasWebViewHandle {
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
  function FakeCanvas(props, ref) {
    latestCanvasProps = props;
    const [handle] = React.useState(createStubCanvas);
    React.useImperativeHandle(ref, () => handle, [handle]);
    return React.createElement("div", { "data-testid": "fake-ergo-canvas" });
  },
);

beforeAll(async () => {
  await ensureRnModuleMocks();
  const canvasSurface = await import("./DocumentCanvasSurface.tsx");
  canvasSurface.setDocumentCanvasWebViewForTesting(FakeCanvas);
  resetCanvasWebViewForTesting = () => {
    canvasSurface.setDocumentCanvasWebViewForTesting(null);
  };
  DocumentCanvasSurface = canvasSurface.DocumentCanvasSurface;
  DocumentReadHeader = (await import("./DocumentReaderChrome.tsx")).DocumentReadHeader;
  DocumentMetadataStrip = (await import("./DocumentReaderChrome.tsx")).DocumentMetadataStrip;
  DocumentReaderFloatingBar = (await import("./DocumentReaderChrome.tsx")).DocumentReaderFloatingBar;
  DocumentEditHeader = (await import("./DocumentEditChrome.tsx")).DocumentEditHeader;
  MobileEditorFormatMatrix = (await import("./MobileEditorFormatMatrix.tsx")).MobileEditorFormatMatrix;
  useDocumentDetailControllerHook = (
    await import("./useDocumentDetailController.ts")
  ).useDocumentDetailController;
  DocumentTopChrome = (await import("./DocumentDetailChromeOverlay.tsx")).DocumentTopChrome;
});

afterEach(async () => {
  useAppStore.getState().setReaderToolbarPinned(false);
  latestCanvasProps = {};
  if (activeScreen) {
    const s = activeScreen;
    activeScreen = null;
    await s.unmount();
  }
});

afterAll(() => {
  resetCanvasWebViewForTesting?.();
  resetCanvasWebViewForTesting = null;
});

describe("Wave 3.2 Document Read/Edit Ergonomics & Matrix", () => {
  test("Read top bar omits title into body H1, keeps slim [Find | Edit | More], and Edit keeps top-right accent Done ✓ CTA", async () => {
    const screen = await renderMobileScreen(
      <ViewHost
        readHeader={
          <DocumentReadHeader
            title="Sunk Title"
            completedTasks={0}
            totalTasks={0}
            onBack={() => undefined}
            onPressTaskRing={() => undefined}
            onOpenFind={() => undefined}
            onEnterEdit={() => undefined}
            onOpenMore={() => undefined}
          />
        }
        metaStrip={
          <DocumentMetadataStrip
            title="Sunk Title"
            space={null}
            kind="article"
            tagCount={0}
            onPress={() => undefined}
          />
        }
        editHeader={
          <DocumentEditHeader
            title="Sunk Title"
            canUndo
            canRedo
            syncLabel="Saved"
            onDone={() => undefined}
            onUndo={() => undefined}
            onRedo={() => undefined}
            onOpenMore={() => undefined}
          />
        }
        floatingBar={
          <DocumentReaderFloatingBar
            visible
            annotationsCount={3}
            progress={0.64}
            onOpenToc={() => undefined}
            onOpenRelations={() => undefined}
            onOpenTypography={() => undefined}
            onOpenMore={() => undefined}
          />
        }
      />,
    );
    activeScreen = screen;

    const readHeader = screen.getByTestId("doc-read-header");
    expect(readHeader.textContent).not.toContain("Sunk Title");
    expect(screen.getByTestId("doc-header-find-btn")).toBeTruthy();
    expect(screen.getByTestId("doc-header-edit-btn")).toBeTruthy();
    expect(screen.getByTestId("doc-header-more-capsule-btn")).toBeTruthy();

    const bodyH1 = screen.getByTestId("doc-body-title-h1");
    expect(bodyH1.textContent).toBe("Sunk Title");

    const doneBtn = screen.getByTestId("doc-edit-done-btn");
    expect(doneBtn.textContent).toContain(`${enUS.mobile.common.done} ✓`);
    // Edit header orders leading controls before top-right Done CTA
    const editHeader = screen.getByTestId("doc-edit-header");
    expect(editHeader.lastElementChild).toBe(doneBtn);

    const progressTrack = screen.getByTestId("doc-reading-progress-track");
    const progressFill = screen.getByTestId("doc-reading-progress-fill");
    const edgeWrap = screen.getByTestId("doc-reader-scroll-edge-wrap");
    expect(progressTrack).toBeTruthy();
    expect(progressFill.getAttribute("data-style")).toContain("64%");
    expect(screen.getByTestId("scroll-edge-mask")).toBeTruthy();
    expect(edgeWrap.compareDocumentPosition(progressTrack) & Node.DOCUMENT_POSITION_FOLLOWING).toBeGreaterThan(0);
    const edgeWrapStyle = edgeWrap.getAttribute("data-style") ?? "";
    expect(edgeWrapStyle).not.toContain("backgroundColor");
    expect(edgeWrapStyle).not.toContain("opacity");
    const dockWrapStyle = screen.getByTestId("doc-reader-dock-wrap").getAttribute("data-style") ?? "";
    expect(dockWrapStyle).toContain("backgroundColor");
  });

  test("3-row Bear format matrix switches row 2 to Outline outdent/indent/focus when docKind is outline", async () => {
    const fired: string[] = [];
    const screen = await renderMobileScreen(
      <MobileEditorFormatMatrix
        visible
        docKind="outline"
        selection={null}
        onExecCommand={(cmd) => fired.push(cmd)}
        onOpenTrigger={() => undefined}
      />,
    );
    activeScreen = screen;

    const matrix = screen.getByTestId("editor-format-matrix");
    const grid = matrix.firstElementChild;
    expect(grid?.children.length).toBe(3);

    expect(screen.getByTestId("format-matrix-outline-row")).toBeTruthy();
    await screen.press(screen.getByTestId("format-matrix-outdent"));
    await screen.press(screen.getByTestId("format-matrix-indent"));
    await screen.press(screen.getByTestId("format-matrix-focus"));
    expect(fired).toEqual(["outdent", "indent", "zoomIn"]);
  });

  test("honors readerToolbarPinned from app-store so downward scroll never auto-hides reader chrome", async () => {
    useAppStore.getState().setReaderToolbarPinned(true);

    let capturedCtrl: Controller | null = null;
    function readCapturedCtrl(): Controller {
      if (!capturedCtrl) throw new Error("expected captured controller");
      return capturedCtrl;
    }
    function PinnedProbe(): React.ReactElement {
      const ctrl = useDocumentDetailControllerHook(
        "doc_article_1" as ReturnType<typeof import("@inkade/core").asDocumentId>,
        "read",
      );
      capturedCtrl = ctrl;
      return (
        <div>
          <DocumentTopChrome ctrl={ctrl} isCollapsedReadChrome={ctrl.chromeHidden} />
          {ctrl.document ? (
            <DocumentCanvasSurface
              ctrl={ctrl}
              document={ctrl.document}
              canvasMarginBottom={0}
              readHiddenBottomClearance={0}
            />
          ) : null}
        </div>
      );
    }

    const screen = await renderMobileScreen(<PinnedProbe />);
    activeScreen = screen;
    await screen.waitFor(() => capturedCtrl?.document);
    await screen.waitFor(() => typeof latestCanvasProps.onScrollDirection === "function");

    await act(async () => {
      latestCanvasProps.onScrollDirection?.({ direction: "down", scrollY: 320 });
      await Promise.resolve();
    });

    expect(readCapturedCtrl().chromeHidden).toBe(false);
    expect(screen.queryByTestId("doc-read-header")).toBeTruthy();
  });

  test("zero -16 negative margins, raw TextInput, or raw Switch remain in editor sheets", async () => {
    const sheetFiles = [
      "./DocumentSheets.tsx",
      "./DocumentRelationsTabs.tsx",
      "./DocumentRevisionsSheet.tsx",
      "./DocumentTriggerSheet.tsx",
      "./DocumentSelectionNoteSheet.tsx",
      "./DocumentAiAdeSheet.tsx",
      "./DocumentPdfStudyView.tsx",
    ] as const;
    for (const file of sheetFiles) {
      const source = await Bun.file(new URL(file, import.meta.url)).text();
      expect(source).not.toMatch(/marginHorizontal:\s*-16/);
      expect(source).not.toMatch(/\b<TextInput\b/);
      expect(source).not.toMatch(/\b<Switch\b/);
      expect(source).not.toMatch(
        /\bcolors\.(?:background|card|border|input|primary|ground|onPrimary)\b/,
      );
    }
  });
});

function ViewHost(props: {
  readonly readHeader: React.ReactElement;
  readonly metaStrip: React.ReactElement;
  readonly editHeader: React.ReactElement;
  readonly floatingBar: React.ReactElement;
}): React.ReactElement {
  return (
    <div>
      {props.readHeader}
      {props.metaStrip}
      {props.editHeader}
      {props.floatingBar}
    </div>
  );
}
