import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { asDocumentId } from "@inkade/core";
import type { MobileCanvasToHostMessage } from "@inkade/core/pure";
import React, { act } from "react";
import { emitMockKeyboardEvent, resetMockKeyboard } from "../test-utils/rn-mock-host-env.ts";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../test-utils/rn-screen-harness.tsx";
import type { EditorCanvasWebViewHandle } from "./editor-canvas-handle.ts";
import type { EditorCanvasWebViewProps } from "./EditorCanvasWebView.tsx";

type ReadSelectionMessage = Extract<
  MobileCanvasToHostMessage,
  { readonly kind: "read_selection_change" }
>;
type RequestEditModeMessage = Extract<
  MobileCanvasToHostMessage,
  { readonly kind: "request_edit_mode" }
>;
type Controller = ReturnType<
  typeof import("./useDocumentDetailController.ts").useDocumentDetailController
>;

interface RecordingCanvas {
  readonly calls: string[];
  readonly handle: EditorCanvasWebViewHandle;
}

function createRecordingCanvas(): RecordingCanvas {
  const calls: string[] = [];
  return {
    calls,
    handle: {
      sendMessage: () => undefined,
      flushNow: () => Promise.resolve(true),
      execCommand: (command) => {
        calls.push(`exec:${command}`);
      },
      insertAtTrigger: () => undefined,
      scrollToHeading: () => undefined,
      setMode: (mode) => {
        calls.push(`mode:${mode}`);
      },
      applyRewrite: () => undefined,
      setPdfStudyView: () => undefined,
      setImeSuppressed: (suppressed) => {
        calls.push(`ime:${suppressed}`);
      },
      setKeyboardInset: (insetPx) => {
        calls.push(`inset:${insetPx}`);
      },
      clearSelection: () => undefined,
      syncTheme: () => undefined,
      findSetQuery: () => undefined,
      findStep: () => undefined,
      findClose: () => undefined,
    },
  };
}

function lastInset(recording: RecordingCanvas): number | undefined {
  for (let index = recording.calls.length - 1; index >= 0; index -= 1) {
    const call = recording.calls[index];
    if (call?.startsWith("inset:")) return Number(call.slice("inset:".length));
  }
  return undefined;
}

function countCalls(recording: RecordingCanvas, prefix: string): number {
  return recording.calls.filter((call) => call.startsWith(prefix)).length;
}

/** Route mounts the real controller/chrome; only the WebView transport boundary is faked. */
const mountedCanvases: RecordingCanvas[] = [];

function latestMountedCanvas(): RecordingCanvas {
  const recording = mountedCanvases[mountedCanvases.length - 1];
  if (!recording) throw new Error("expected a mounted canvas handle");
  return recording;
}

const FakeEditorCanvasWebView = React.forwardRef<
  EditorCanvasWebViewHandle,
  EditorCanvasWebViewProps
>(function FakeEditorCanvasWebView(props, ref) {
  const recordingRef = React.useRef<RecordingCanvas | null>(null);
  if (recordingRef.current === null) {
    recordingRef.current = createRecordingCanvas();
    mountedCanvases.push(recordingRef.current);
  }
  React.useImperativeHandle(ref, () => recordingRef.current!.handle, []);
  return React.createElement("div", {
    "data-testid": typeof props.testID === "string" ? props.testID : "fake-canvas",
  });
});

let NativeDocumentDetailScreen: React.ComponentType;
let useDocumentDetailControllerHook: typeof import("./useDocumentDetailController.ts").useDocumentDetailController;
let probeCtrl: Controller | null = null;
let activeScreen: RenderedMobileScreen | null = null;

function ProbeScreen(props: { readonly initialDocId?: string | undefined }): React.ReactElement {
  const [docId, setDocId] = React.useState(props.initialDocId ?? "doc_article_1");
  const ctrl = useDocumentDetailControllerHook(asDocumentId(docId), "read");
  probeCtrl = ctrl;
  return React.createElement(
    "div",
    { "data-testid": "probe-root" },
    React.createElement("span", { "data-testid": "probe-mode" }, ctrl.mode),
    React.createElement(
      "span",
      { "data-testid": "probe-kind" },
      ctrl.document?.kind ?? "loading",
    ),
    React.createElement(
      "span",
      { "data-testid": "probe-read-quote" },
      ctrl.readSelection?.quote ?? "none",
    ),
    React.createElement(
      "button",
      {
        "data-testid": "probe-request-edit",
        onClick: () => {
          const request: RequestEditModeMessage = { kind: "request_edit_mode", documentId: docId };
          ctrl.handleRequestEditMode(request);
        },
      },
      "request edit",
    ),
    React.createElement(
      "button",
      {
        "data-testid": "probe-select",
        onClick: () => {
          const selection: ReadSelectionMessage = {
            kind: "read_selection_change",
            documentId: docId,
            active: true,
            quote: "Offline-first sync notes.",
          };
          ctrl.handleReadSelectionChange(selection);
        },
      },
      "select",
    ),
    React.createElement(
      "button",
      {
        "data-testid": "probe-clear",
        onClick: () => {
          ctrl.handleReadSelectionChange({
            kind: "read_selection_change",
            documentId: docId,
            active: false,
          });
        },
      },
      "clear",
    ),
    React.createElement(
      "button",
      { "data-testid": "probe-switch-doc", onClick: () => setDocId("doc_daily_today") },
      "switch doc",
    ),
  );
}

async function renderProbe(initialDocId?: string): Promise<RenderedMobileScreen> {
  const screen = await renderMobileScreen(
    React.createElement(ProbeScreen, initialDocId ? { initialDocId } : {}),
  );
  activeScreen = screen;
  await screen.waitFor(() => probeCtrl?.document);
  return screen;
}

function installRecordingCanvas(ctrl: Controller | null): RecordingCanvas {
  if (!ctrl) throw new Error("expected a controller instance");
  const recording = createRecordingCanvas();
  ctrl.canvasRef.current = recording.handle;
  return recording;
}

async function emitKeyboardShow(height: number): Promise<void> {
  await act(async () => {
    emitMockKeyboardEvent("keyboardWillShow", {
      endCoordinates: { height, screenX: 0, screenY: 508 },
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
}

async function emitKeyboardHide(): Promise<void> {
  await act(async () => {
    emitMockKeyboardEvent("keyboardWillHide", {
      endCoordinates: { height: 0, screenX: 0, screenY: 812 },
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
}

beforeAll(async () => {
  await ensureRnModuleMocks();
  const canvasSurface = await import("./DocumentCanvasSurface.tsx");
  canvasSurface.setDocumentCanvasWebViewForTesting(FakeEditorCanvasWebView);
  useDocumentDetailControllerHook = (
    await import("./useDocumentDetailController.ts")
  ).useDocumentDetailController;
  NativeDocumentDetailScreen = (await import("../../app/doc/[docId].tsx")).default;
});

afterAll(async () => {
  const canvasSurface = await import("./DocumentCanvasSurface.tsx");
  canvasSurface.setDocumentCanvasWebViewForTesting(null);
});

afterEach(async () => {
  probeCtrl = null;
  mountedCanvases.length = 0;
  resetMockKeyboard();
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

describe("request_edit_mode host guard", () => {
  test("taps prose on an article in read mode enter edit mode and focus the canvas", async () => {
    const screen = await renderProbe();
    expect(screen.getByTestId("probe-kind").textContent).toBe("article");
    const recording = installRecordingCanvas(probeCtrl);

    await screen.press(screen.getByTestId("probe-request-edit"));

    expect(screen.getByTestId("probe-mode").textContent).toBe("edit");
    expect(recording.calls).toContain("mode:edit");
    expect(recording.calls).toContain("exec:focus");
  });

  test("an outline note in read mode also enters edit mode", async () => {
    const screen = await renderProbe();
    const switchDoc = screen.getByTestId("probe-switch-doc");
    await screen.press(switchDoc);
    await screen.waitFor(() => probeCtrl?.document?.kind === "outline");
    const recording = installRecordingCanvas(probeCtrl);

    await screen.press(screen.getByTestId("probe-request-edit"));

    expect(screen.getByTestId("probe-mode").textContent).toBe("edit");
    expect(recording.calls).toContain("mode:edit");
    expect(recording.calls).toContain("exec:focus");
  });

  test("a clip never leaves read mode and never touches the canvas mode/focus", async () => {
    const screen = await renderProbe("doc_clip_1");
    expect(screen.getByTestId("probe-kind").textContent).toBe("clip");
    const recording = installRecordingCanvas(probeCtrl);

    await screen.press(screen.getByTestId("probe-request-edit"));

    expect(screen.getByTestId("probe-mode").textContent).toBe("read");
    expect(countCalls(recording, "mode:")).toBe(0);
    expect(countCalls(recording, "exec:focus")).toBe(0);
  });

  test("ignores request_edit_mode once the document is already editing", async () => {
    const screen = await renderProbe();
    const recording = installRecordingCanvas(probeCtrl);
    await screen.press(screen.getByTestId("probe-request-edit"));
    expect(screen.getByTestId("probe-mode").textContent).toBe("edit");
    const focusCallsAfterEnter = countCalls(recording, "exec:focus");

    await screen.press(screen.getByTestId("probe-request-edit"));

    expect(screen.getByTestId("probe-mode").textContent).toBe("edit");
    expect(countCalls(recording, "exec:focus")).toBe(focusCallsAfterEnter);
    expect(countCalls(recording, "mode:edit")).toBe(1);
  });
});

describe("read-mode selection state", () => {
  test("tracks an active read selection and clears on inactive selection_change", async () => {
    const screen = await renderProbe();
    expect(screen.getByTestId("probe-read-quote").textContent).toBe("none");

    await screen.press(screen.getByTestId("probe-select"));
    expect(screen.getByTestId("probe-read-quote").textContent).toBe("Offline-first sync notes.");

    await screen.press(screen.getByTestId("probe-clear"));
    expect(screen.getByTestId("probe-read-quote").textContent).toBe("none");
  });

  test("clears the read selection when smart tap-to-edit enters edit mode", async () => {
    const screen = await renderProbe();
    installRecordingCanvas(probeCtrl);
    await screen.press(screen.getByTestId("probe-select"));
    expect(screen.getByTestId("probe-read-quote").textContent).toBe("Offline-first sync notes.");

    await screen.press(screen.getByTestId("probe-request-edit"));

    expect(screen.getByTestId("probe-mode").textContent).toBe("edit");
    expect(screen.getByTestId("probe-read-quote").textContent).toBe("none");
  });

  test("resets the read selection when the route switches documents", async () => {
    const screen = await renderProbe();
    await screen.press(screen.getByTestId("probe-select"));
    expect(screen.getByTestId("probe-read-quote").textContent).toBe("Offline-first sync notes.");

    await screen.press(screen.getByTestId("probe-switch-doc"));
    await screen.waitFor(() => probeCtrl?.document?.kind === "outline");

    expect(screen.getByTestId("probe-read-quote").textContent).toBe("none");
    expect(screen.getByTestId("probe-mode").textContent).toBe("read");
  });
});

describe("effective canvas keyboard inset sync", () => {
  test("pushes toolbar/keyboard/matrix occlusion to the canvas and resets to zero in read mode", async () => {
    const screen = await renderMobileScreen(React.createElement(NativeDocumentDetailScreen), {
      routeParams: { docId: "doc_article_1" },
    });
    activeScreen = screen;
    await screen.waitFor(() => screen.queryByTestId("doc-read-header"));
    const recording = latestMountedCanvas();
    await screen.waitFor(() => lastInset(recording) === 0);

    await screen.press(screen.getByTestId("doc-header-edit-btn"));
    await screen.waitFor(() => screen.queryByTestId("doc-edit-header"));
    await screen.waitFor(() => lastInset(recording) === 54 + 34);

    await emitKeyboardShow(336);
    await screen.waitFor(() => lastInset(recording) === 336 + 54);

    await emitKeyboardHide();
    await screen.waitFor(() => lastInset(recording) === 54 + 34);

    await screen.press(screen.getByTestId("editor-toolbar-formatMatrix"));
    await screen.waitFor(() => lastInset(recording) === 54 + 260 + 34);

    await screen.press(screen.getByTestId("editor-toolbar-formatMatrix"));
    await screen.waitFor(() => lastInset(recording) === 54 + 34);

    await screen.press(screen.getByTestId("doc-edit-done-btn"));
    await screen.waitFor(() => screen.queryByTestId("doc-read-header"));
    await screen.waitFor(() => lastInset(recording) === 0);
  });
});
