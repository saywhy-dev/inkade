import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import React, { act } from "react";
import {
  emitMockKeyboardEvent,
  MOCK_SAFE_AREA_INSETS,
  resetMockKeyboard,
} from "../test-utils/rn-mock-host-env.ts";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../test-utils/rn-screen-harness.tsx";
import type { EditorCanvasWebViewHandle } from "./editor-canvas-handle.ts";
import type { EditorCanvasWebViewProps } from "./EditorCanvasWebView.tsx";

/**
 * Regression: the native edit dock must never shrink the canvas WebView while the host also
 * publishes `set_keyboard_inset`. The canvas calibrates the caret against
 * `window.innerHeight - insetPx - 28`, so a second reservation in native flow (the dock in flex
 * flow plus `canvasMarginBottom`) makes that boundary negative and scrolls the caret off the top of
 * the WebView. Bottom occlusion therefore has exactly one owner: the canvas inset in edit mode.
 */
const publishedInsets: number[] = [];

/** `MobileEditorKeyboardToolbar` `minHeight`; the dock's own share of the edit inset. */
const TOOLBAR_PX = 54;
/** `MobileEditorFormatMatrix` deck height docked beneath the toolbar while the IME is closed. */
const FORMAT_MATRIX_DECK_PX = 260;
/** Keyboard height emitted by the mocked OS keyboard (`DEFAULT_KEYBOARD_EVENT`). */
const MOCK_KEYBOARD_HEIGHT_PX = 336;

function createRecordingCanvas(): EditorCanvasWebViewHandle {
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
    setKeyboardInset: (insetPx) => {
      publishedInsets.push(insetPx);
    },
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
>(function FakeEditorCanvasWebView(_props, ref) {
  const [handle] = React.useState(createRecordingCanvas);
  React.useImperativeHandle(ref, () => handle, [handle]);
  return React.createElement("div", { "data-testid": "fake-doc-canvas" });
});

let NativeDocumentDetailScreen: React.ComponentType;
let activeScreen: RenderedMobileScreen | null = null;

function readRenderedStyle(element: Element): Record<string, unknown> {
  const raw = element.getAttribute("data-style");
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

async function renderDocRoute(mode: "read" | "edit"): Promise<RenderedMobileScreen> {
  activeScreen = await renderMobileScreen(React.createElement(NativeDocumentDetailScreen), {
    routeParams: { docId: "doc_article_1", mode },
    isOnline: true,
  });
  const screen = activeScreen;
  await screen.waitFor(() => screen.queryByTestId("fake-doc-canvas"));
  return screen;
}

async function emitKeyboardShow(height: number): Promise<void> {
  await act(async () => {
    emitMockKeyboardEvent("keyboardWillShow", {
      endCoordinates: { height, screenX: 0, screenY: 508 },
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
}

function lastPublishedInset(): number {
  const last = publishedInsets.at(-1);
  if (last === undefined) throw new Error("expected a published keyboard inset");
  return last;
}

beforeAll(async () => {
  await ensureRnModuleMocks();
  const canvasSurface = await import("./DocumentCanvasSurface.tsx");
  canvasSurface.setDocumentCanvasWebViewForTesting(FakeEditorCanvasWebView);
  NativeDocumentDetailScreen = (await import("../../app/doc/[docId].tsx")).default;
});

afterAll(async () => {
  const canvasSurface = await import("./DocumentCanvasSurface.tsx");
  canvasSurface.setDocumentCanvasWebViewForTesting(null);
});

afterEach(async () => {
  publishedInsets.length = 0;
  resetMockKeyboard();
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

describe("edit dock occlusion ownership on the real document route", () => {
  test("publishes keyboard + toolbar as a canvas inset while native flow reserves nothing", async () => {
    const screen = await renderDocRoute("edit");
    const canvasWrap = screen.getByTestId("doc-canvas-wrap");
    await screen.waitFor(() => screen.queryByTestId("doc-edit-bottom-dock"));

    // The dock floats over a full-height canvas instead of consuming flex space above it.
    expect(readRenderedStyle(screen.getByTestId("doc-edit-bottom-dock"))).toEqual({
      position: "absolute",
      left: 0,
      right: 0,
      bottom: 0,
    });

    // Closed IME still occludes the toolbar dock + safe-area bottom inset, owned by the canvas.
    await screen.waitFor(() => publishedInsets.length > 0);
    expect(lastPublishedInset()).toBe(TOOLBAR_PX + MOCK_SAFE_AREA_INSETS.bottom);
    expect(readRenderedStyle(canvasWrap).marginBottom ?? 0).toBe(0);

    await emitKeyboardShow(MOCK_KEYBOARD_HEIGHT_PX);

    await screen.waitFor(() => lastPublishedInset() === MOCK_KEYBOARD_HEIGHT_PX + TOOLBAR_PX);
    // The WebView keeps the whole viewport: `window.innerHeight - inset - 28` stays positive, so
    // caret calibration can never scroll the caret above the top of the canvas.
    expect(readRenderedStyle(canvasWrap).marginBottom ?? 0).toBe(0);

    // Non-sticky hosts still lift the toolbar above the IME, but the lift lives inside the dock
    // overlay instead of shrinking the canvas a second time.
    const toolbarLift = screen.getByTestId("doc-editor-keyboard-toolbar").parentElement;
    if (!toolbarLift) throw new Error("expected the toolbar fallback container");
    expect(readRenderedStyle(toolbarLift).marginBottom).toBe(
      MOCK_KEYBOARD_HEIGHT_PX - MOCK_SAFE_AREA_INSETS.bottom,
    );
  });

  test("publishes the format matrix deck plus toolbar and still reserves nothing natively", async () => {
    const screen = await renderDocRoute("edit");
    const canvasWrap = screen.getByTestId("doc-canvas-wrap");
    const formatMatrixButton = screen.getByTestId("editor-toolbar-formatMatrix");

    await screen.press(formatMatrixButton);
    await screen.waitFor(() => screen.queryByTestId("editor-format-matrix"));

    await screen.waitFor(
      () =>
        lastPublishedInset() ===
        FORMAT_MATRIX_DECK_PX + TOOLBAR_PX + MOCK_SAFE_AREA_INSETS.bottom,
    );
    expect(readRenderedStyle(canvasWrap).marginBottom ?? 0).toBe(0);
  });

  test("read mode publishes a zero inset and keeps the canvas full height", async () => {
    const screen = await renderDocRoute("read");
    const canvasWrap = screen.getByTestId("doc-canvas-wrap");

    await screen.waitFor(() => publishedInsets.length > 0);
    expect(publishedInsets.every((inset) => inset === 0)).toBe(true);
    expect(readRenderedStyle(canvasWrap).marginBottom ?? 0).toBe(0);
    expect(screen.queryByTestId("doc-edit-bottom-dock")).toBeNull();
  });
});
