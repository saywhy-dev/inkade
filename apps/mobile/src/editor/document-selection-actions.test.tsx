import { asDocumentId } from "@inkade/core";
import type { MobileCanvasToHostMessage } from "@inkade/core/pure";
import { enUS } from "@inkade/i18n";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import React, { act } from "react";
import type { OutboxMutationRecord } from "@inkade/sync-engine";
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
type Controller = ReturnType<
  typeof import("./useDocumentDetailController.ts").useDocumentDetailController
>;

interface CommentCreateOp {
  readonly op: "relation.mutate";
  readonly relation: "entity_comment";
  readonly action: "create";
  readonly targetType: string;
  readonly targetId: string;
  readonly spaceId: string;
  readonly input: {
    readonly anchorKind: string;
    readonly color: string;
    readonly bodyMarkdown: string;
    readonly anchor?: {
      readonly quote?: string;
      readonly prefixContext?: string;
      readonly suffixContext?: string;
    };
  };
}

interface TaskUpsertOp {
  readonly op: "object.upsert";
  readonly entityType: "task";
  readonly payload: {
    readonly spaceId: string;
    readonly title: string;
    readonly descriptionMarkdown: string;
    readonly properties?: Record<string, unknown>;
    readonly parseQuickSyntax?: boolean;
  };
}

function asCommentCreate(record: OutboxMutationRecord): CommentCreateOp | null {
  const op = record.op as unknown as Record<string, unknown>;
  if (op.op !== "relation.mutate" || op.relation !== "entity_comment" || op.action !== "create") {
    return null;
  }
  return record.op as unknown as CommentCreateOp;
}

function asTaskUpsert(record: OutboxMutationRecord): TaskUpsertOp | null {
  const op = record.op as unknown as Record<string, unknown>;
  if (op.op !== "object.upsert" || op.entityType !== "task") return null;
  return record.op as unknown as TaskUpsertOp;
}

let clearSelectionCalls = 0;
let latestCanvasHandle: EditorCanvasWebViewHandle | null = null;
let latestCanvasProps: Partial<EditorCanvasWebViewProps> = {};
let probeCtrl: Controller | null = null;
let activeScreen: RenderedMobileScreen | null = null;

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
    setKeyboardInset: () => undefined,
    clearSelection: () => {
      clearSelectionCalls += 1;
    },
    syncTheme: () => undefined,
    findSetQuery: () => undefined,
    findStep: () => undefined,
    findClose: () => undefined,
  };
}

/** Only the WebView transport boundary is faked; the real controller/sheets/actions remain. */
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

let Clipboard: typeof import("expo-clipboard");
let useDocumentDetailControllerHook: typeof import("./useDocumentDetailController.ts").useDocumentDetailController;
let DocumentCanvasSurface: typeof import("./DocumentCanvasSurface.tsx").DocumentCanvasSurface;
let DocumentSheetsHost: typeof import("./DocumentSheetsHost.tsx").DocumentSheetsHost;

function SelectionProbe(): React.ReactElement {
  const ctrl = useDocumentDetailControllerHook(asDocumentId("doc_article_1"), "read");
  probeCtrl = ctrl;
  return React.createElement(
    "div",
    { "data-testid": "selection-probe" },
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
  activeScreen = await renderMobileScreen(React.createElement(SelectionProbe), {
    isOnline: true,
  });
  const screen = activeScreen;
  await screen.waitFor(() => probeCtrl?.document);
  await screen.waitFor(() => typeof latestCanvasProps.onReadSelectionChange === "function");
  if (!probeCtrl) throw new Error("expected a mounted document controller");
  if (latestCanvasHandle) probeCtrl.canvasRef.current = latestCanvasHandle;
  return screen;
}

const ACTIVE_QUOTE = "Offline-first sync notes.";

async function emitSelection(
  screen: RenderedMobileScreen,
  overrides: Partial<ReadSelectionMessage> = {},
): Promise<void> {
  await act(async () => {
    (
      latestCanvasProps.onReadSelectionChange as (message: ReadSelectionMessage) => void
    )({
      kind: "read_selection_change",
      documentId: "doc_article_1",
      active: true,
      quote: ACTIVE_QUOTE,
      prefixContext: "before ",
      suffixContext: " after",
      rect: { top: 120, left: 18, width: 210, height: 22 },
      ...overrides,
    });
    await Promise.resolve();
  });
  await screen.waitFor(() => screen.queryByTestId("doc-selection-action-bar"));
}

function controller(): Controller {
  if (!probeCtrl) throw new Error("expected a mounted document controller");
  return probeCtrl;
}

async function waitForCommentCreate(screen: RenderedMobileScreen): Promise<CommentCreateOp> {
  return screen.waitFor(async () => {
    const mutations = await screen.outboxStore.listMutations();
    for (const record of mutations) {
      const op = asCommentCreate(record);
      if (op) return op;
    }
    return null;
  });
}

async function waitForTaskUpsert(screen: RenderedMobileScreen): Promise<TaskUpsertOp> {
  return screen.waitFor(async () => {
    const mutations = await screen.outboxStore.listMutations();
    for (const record of mutations) {
      const op = asTaskUpsert(record);
      if (op) return op;
    }
    return null;
  });
}

beforeAll(async () => {
  await ensureRnModuleMocks();
  const canvasSurface = await import("./DocumentCanvasSurface.tsx");
  canvasSurface.setDocumentCanvasWebViewForTesting(FakeEditorCanvasWebView);
  Clipboard = await import("expo-clipboard");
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
  clearSelectionCalls = 0;
  latestCanvasHandle = null;
  latestCanvasProps = {};
  probeCtrl = null;
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

describe("native selection action bar", () => {
  test("renders the three selection actions only while a non-empty quote is active", async () => {
    const screen = await renderProbe();
    expect(screen.queryByTestId("doc-selection-action-bar")).toBeNull();

    await emitSelection(screen);
    expect(screen.getByTestId("doc-selection-annotate-btn")).toBeTruthy();
    expect(screen.getByTestId("doc-selection-quote-btn")).toBeTruthy();
    expect(screen.getByTestId("doc-selection-task-btn")).toBeTruthy();
    expect(screen.getByTestId("doc-selection-action-bar").closest("[aria-label]")?.getAttribute("aria-label")).toBe(
      enUS.mobile.doc.selectionActionsA11y,
    );
    // The selection bar replaces the reader dock instead of stacking on top of it.
    expect(screen.queryByTestId("doc-reader-floating-bar")).toBeNull();

    await act(async () => {
      (
        latestCanvasProps.onReadSelectionChange as (message: ReadSelectionMessage) => void
      )({
        kind: "read_selection_change",
        documentId: "doc_article_1",
        active: false,
      });
      await Promise.resolve();
    });
    await screen.waitFor(() => screen.queryByTestId("doc-selection-action-bar") === null);
    await screen.waitFor(() => screen.queryByTestId("doc-reader-floating-bar"));
  });
});

describe("serialized Craft-style selection note sheet", () => {
  test("opens through useSerialSheetTransition without overlapping the relations Modal", async () => {
    const screen = await renderProbe();
    await screen.press(screen.getByTestId("doc-reader-relations-btn"));
    await screen.waitFor(() => screen.queryByTestId("doc-relations-sheet"));

    await emitSelection(screen);
    await screen.press(screen.getByTestId("doc-selection-annotate-btn"));

    let overlapped = false;
    await screen.waitFor(() => {
      const relations = screen.queryByTestId("doc-relations-sheet");
      const noteSheet = screen.queryByTestId("doc-selection-note-sheet");
      if (relations && noteSheet) overlapped = true;
      return noteSheet;
    });

    expect(overlapped).toBe(false);
    expect(screen.queryByTestId("doc-relations-sheet")).toBeNull();
    expect(screen.getByTestId("doc-selection-note-quote").textContent).toBe(ACTIVE_QUOTE);
    for (const color of ["amber", "emerald", "blue", "rose"] as const) {
      expect(screen.getByTestId(`doc-selection-note-color-${color}`)).toBeTruthy();
    }
    expect(screen.getByTestId("doc-selection-note-highlight-btn")).toBeTruthy();
    expect(screen.getByTestId("doc-selection-note-save-btn")).toBeTruthy();
  });

  test("keeps the opened sheet on its anchor snapshot when the live canvas selection clears", async () => {
    const screen = await renderProbe();
    await emitSelection(screen);
    await screen.press(screen.getByTestId("doc-selection-annotate-btn"));
    await screen.waitFor(() => screen.queryByTestId("doc-selection-note-sheet"));

    // A native Modal can blur the WebView and collapse the DOM selection; the snapshot must win.
    await act(async () => {
      (
        latestCanvasProps.onReadSelectionChange as (message: ReadSelectionMessage) => void
      )({
        kind: "read_selection_change",
        documentId: "doc_article_1",
        active: false,
      });
      await Promise.resolve();
    });

    await screen.waitFor(() => screen.queryByTestId("doc-selection-action-bar") === null);
    expect(screen.getByTestId("doc-selection-note-sheet")).toBeTruthy();
    expect(screen.getByTestId("doc-selection-note-quote").textContent).toBe(ACTIVE_QUOTE);
  });
});

describe("Highlight & Note persistence", () => {
  test("saves the chosen swatch, quote anchor context, and optional note body", async () => {
    const screen = await renderProbe();
    await emitSelection(screen);
    await screen.press(screen.getByTestId("doc-selection-annotate-btn"));
    await screen.waitFor(() => screen.queryByTestId("doc-selection-note-sheet"));

    await screen.press(screen.getByTestId("doc-selection-note-color-blue"));
    await screen.changeText(
      screen.getByTestId("doc-selection-note-input") as HTMLTextAreaElement,
      "Keep this decision.",
    );
    await screen.press(screen.getByTestId("doc-selection-note-save-btn"));

    const op = await waitForCommentCreate(screen);
    expect(op.targetType).toBe("document");
    expect(op.targetId).toBe("doc_article_1");
    expect(op.spaceId).toBe("spc_research");
    expect(op.input.anchorKind).toBe("text_quote");
    // `blue` is a highlight color; entity comments persist the shared `sky` comment color.
    expect(op.input.color).toBe("sky");
    expect(op.input.anchor).toEqual({
      quote: ACTIVE_QUOTE,
      prefixContext: "before ",
      suffixContext: " after",
    });
    expect(op.input.bodyMarkdown).toBe("Keep this decision.");

    await screen.waitFor(() => clearSelectionCalls === 1);
    await screen.waitFor(() => screen.queryByTestId("doc-selection-action-bar") === null);
    await screen.waitFor(() => screen.queryByTestId("doc-selection-note-sheet") === null);
    expect(screen.getByText(enUS.mobile.doc.selectionNoteSavedToast)).toBeTruthy();
  });

  test("Highlight Only persists an amber text_quote comment with an empty body", async () => {
    const screen = await renderProbe();
    await emitSelection(screen);
    await screen.press(screen.getByTestId("doc-selection-annotate-btn"));
    await screen.waitFor(() => screen.queryByTestId("doc-selection-note-sheet"));

    await screen.press(screen.getByTestId("doc-selection-note-highlight-btn"));

    const op = await waitForCommentCreate(screen);
    expect(op.input.color).toBe("amber");
    expect(op.input.bodyMarkdown).toBe("");
    expect(op.input.anchor?.quote).toBe(ACTIVE_QUOTE);
    await screen.waitFor(() => clearSelectionCalls === 1);
  });
});

describe("Copy Quote", () => {
  test("copies an attributed Markdown blockquote and clears the selection", async () => {
    const screen = await renderProbe();
    await emitSelection(screen);
    await screen.press(screen.getByTestId("doc-selection-quote-btn"));

    await screen.waitFor(async () => (await Clipboard.getStringAsync()).length > 0);
    const copied = await Clipboard.getStringAsync();
    expect(copied).toBe(`> ${ACTIVE_QUOTE}\n\n— [[Mobile Architecture Blueprint]]`);

    await screen.waitFor(() => clearSelectionCalls === 1);
    await screen.waitFor(() => screen.queryByTestId("doc-selection-action-bar") === null);
    expect(screen.getByText(enUS.mobile.doc.selectionQuoteCopiedToast)).toBeTruthy();
  });
});

describe("Create linked task", () => {
  test("creates a first-class task with parseQuickSyntax false and sourceDocumentId", async () => {
    const screen = await renderProbe();
    await emitSelection(screen);
    await screen.press(screen.getByTestId("doc-selection-task-btn"));

    const op = await waitForTaskUpsert(screen);
    expect(op.payload.spaceId).toBe("spc_research");
    expect(op.payload.title).toBe(ACTIVE_QUOTE);
    expect(op.payload.descriptionMarkdown).toBe(
      `> ${ACTIVE_QUOTE}\n\n[[Mobile Architecture Blueprint]]`,
    );
    expect(op.payload.properties).toEqual({
      sourceDocumentId: "doc_article_1",
      sourceSpaceId: "spc_research",
    });
    expect(op.payload.parseQuickSyntax).toBe(false);

    await screen.waitFor(() => clearSelectionCalls === 1);
    await screen.waitFor(() => screen.queryByTestId("doc-selection-action-bar") === null);
    expect(screen.getByText(enUS.mobile.doc.selectionTaskCreatedToast)).toBeTruthy();
  });

  test("caps the derived title at 120 characters without splitting a surrogate pair", async () => {
    const screen = await renderProbe();
    const longQuote = `${"🙂".repeat(80)} tail`;
    await emitSelection(screen, { quote: longQuote });
    await screen.press(screen.getByTestId("doc-selection-task-btn"));

    const op = await waitForTaskUpsert(screen);
    expect(op.payload.title.length).toBeLessThanOrEqual(120);
    expect(op.payload.title.endsWith("…")).toBe(true);
    // No lone surrogate may survive the boundary cut.
    expect(op.payload.title).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(op.payload.title).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  });
});

describe("empty selection boundary", () => {
  test("never creates a comment or task and never clears selection for an empty quote", async () => {
    const screen = await renderProbe();

    await act(async () => {
      (
        latestCanvasProps.onReadSelectionChange as (message: ReadSelectionMessage) => void
      )({
        kind: "read_selection_change",
        documentId: "doc_article_1",
        active: true,
        quote: "   ",
      });
      await Promise.resolve();
    });
    expect(screen.queryByTestId("doc-selection-action-bar")).toBeNull();

    let saved = true;
    await act(async () => {
      const ctrl = controller();
      const emptyAnchor = { documentId: "doc_article_1", quote: "   " };
      saved = await ctrl.handleSaveSelectionNote(
        { selection: emptyAnchor, color: "amber", bodyMarkdown: "should not persist" },
        ctrl.handleClearSelection,
      );
      await ctrl.handleCreateTaskFromSelection(emptyAnchor, ctrl.handleClearSelection);
      await Promise.resolve();
    });

    expect(saved).toBe(false);
    expect(await screen.outboxStore.listMutations()).toHaveLength(0);
    expect(clearSelectionCalls).toBe(0);
  });
});

describe("selection module hygiene", () => {
  test("uses semantic borderless tokens instead of raw palette compatibility keys", async () => {
    const files = [
      "./DocumentSelectionActionBar.tsx",
      "./DocumentSelectionNoteSheet.tsx",
      "./useDocumentActions.ts",
      "./DocumentSheetsHost.tsx",
      "./DocumentDetailChromeOverlay.tsx",
    ] as const;
    for (const file of files) {
      const source = await Bun.file(new URL(file, import.meta.url)).text();
      expect(source).not.toMatch(
        /\bcolors\.(?:background|card|border|input|primary|ground|onPrimary)\b/,
      );
    }
  });
});
