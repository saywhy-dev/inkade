import { asDocumentId, type AdeThreadBinding, type ShareLink } from "@inkade/core";
import { enUS } from "@inkade/i18n";
import { InkadeClient } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import React, { act } from "react";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../test-utils/rn-screen-harness.tsx";
import type { EditorCanvasWebViewHandle } from "./editor-canvas-handle.ts";
import type { EditorCanvasWebViewProps } from "./EditorCanvasWebView.tsx";

let Clipboard: typeof import("expo-clipboard");
let createMobileSeedState: typeof import("../test-utils/rn-mock-client.ts").createMobileSeedState;
let createMockInkadeFetch: typeof import("../test-utils/rn-mock-client.ts").createMockInkadeFetch;
type Controller = ReturnType<
  typeof import("./useDocumentDetailController.ts").useDocumentDetailController
>;

function parseRequestBodyJson(body: unknown): Record<string, unknown> {
  if (typeof body !== "string" || !body.trim()) return {};
  return JSON.parse(body) as Record<string, unknown>;
}

function requireRecord(value: Record<string, unknown> | null): Record<string, unknown> {
  if (!value) throw new Error("expected recorded payload");
  return value;
}

function asInputElement(el: HTMLElement): HTMLInputElement {
  return el as HTMLInputElement;
}

let useDocumentDetailControllerHook: typeof import("./useDocumentDetailController.ts").useDocumentDetailController;
let DocumentCanvasSurface: typeof import("./DocumentCanvasSurface.tsx").DocumentCanvasSurface;
let DocumentSheetsHost: typeof import("./DocumentSheetsHost.tsx").DocumentSheetsHost;
let resetCanvasWebViewForTesting: (() => void) | null = null;

let activeScreen: RenderedMobileScreen | null = null;
let latestCanvasProps: Partial<EditorCanvasWebViewProps> = {};
let rewriteCalls: Array<{
  readonly documentId: string;
  readonly originalText: string;
  readonly rewrittenText: string;
  readonly requestId?: string | undefined;
}> = [];
let nextRewriteAck: { readonly applied: boolean; readonly error?: string | undefined } | null = {
  applied: true,
};
let nullCanvasApplyMode = false;

function createStubCanvas(): EditorCanvasWebViewHandle {
  return {
    sendMessage: () => undefined,
    flushNow: () => Promise.resolve(true),
    execCommand: () => undefined,
    insertAtTrigger: () => undefined,
    scrollToHeading: () => undefined,
    setMode: () => undefined,
    applyRewrite: (input) => {
      rewriteCalls.push({
        documentId: input.documentId,
        originalText: input.originalText,
        rewrittenText: input.rewrittenText,
        requestId: input.requestId,
      });
      if (nextRewriteAck) {
        const ack = nextRewriteAck;
        queueMicrotask(() => {
          latestCanvasProps.onRewriteApplied?.({
            documentId: input.documentId,
            requestId: input.requestId,
            applied: ack.applied,
            ...(ack.error ? { error: ack.error } : {}),
          });
        });
      }
    },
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
    React.useImperativeHandle(ref, () => (nullCanvasApplyMode ? null : handle) as EditorCanvasWebViewHandle);
    return React.createElement("div", { "data-testid": "fake-ai-canvas" });
  },
);

beforeAll(async () => {
  await ensureRnModuleMocks();
  Clipboard = await import("expo-clipboard");
  const mockClientMod = await import("../test-utils/rn-mock-client.ts");
  createMobileSeedState = mockClientMod.createMobileSeedState;
  createMockInkadeFetch = mockClientMod.createMockInkadeFetch;
  const canvasSurface = await import("./DocumentCanvasSurface.tsx");
  canvasSurface.setDocumentCanvasWebViewForTesting(FakeCanvas);
  resetCanvasWebViewForTesting = () => {
    canvasSurface.setDocumentCanvasWebViewForTesting(null);
  };
  DocumentCanvasSurface = canvasSurface.DocumentCanvasSurface;
  DocumentSheetsHost = (await import("./DocumentSheetsHost.tsx")).DocumentSheetsHost;
  useDocumentDetailControllerHook = (
    await import("./useDocumentDetailController.ts")
  ).useDocumentDetailController;
});

afterEach(async () => {
  latestCanvasProps = {};
  rewriteCalls = [];
  nextRewriteAck = { applied: true };
  nullCanvasApplyMode = false;
  await Clipboard.setStringAsync("");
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

function buildSseResponse(events: readonly unknown[]): Response {
  const chunks = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(chunks, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

describe("Wave 3.3 Calibrated Inline AI, ADE Dispatch, Public Share & Markdown Export", () => {
  test("Mode A streams rewriteStream diff and applies via bridge; Mode B upserts threadBindings without /capture", async () => {
    let upsertedPayload: Record<string, unknown> | null = null;
    let shareCreatedPayload: Record<string, unknown> | null = null;
    const rewritePayloads: Array<Record<string, unknown>> = [];
    let exportedDocId: string | null = null;
    let shouldFailRewrite = false;
    let abortObserved = false;
    const baseFetch = createMockInkadeFetch(createMobileSeedState());

    const customFetch = async (
      input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const path = new URL(url, "http://127.0.0.1:3456").pathname;
      const method = (init?.method ?? "GET").toUpperCase();

      if (path === "/api/v1/ai/rewrite/stream" && method === "POST") {
        rewritePayloads.push(parseRequestBodyJson(init?.body));
        if (init?.signal) {
          init.signal.addEventListener("abort", () => {
            abortObserved = true;
          });
        }
        if (shouldFailRewrite) {
          return new Response(JSON.stringify({ message: "upstream error" }), { status: 500 });
        }
        return buildSseResponse([
          { type: "delta", text: "Calibrated " },
          { type: "delta", text: "summary text." },
          { type: "done", fullText: "Calibrated summary text." },
        ]);
      }

      if (path === "/api/v1/ask" && method === "POST") {
        return buildSseResponse([
          { type: "delta", text: "Contextual answer." },
          {
            type: "done",
            fullText: "Contextual answer.",
            citations: [],
            fallbackMode: false,
            provider: "test",
            model: "test",
          },
        ]);
      }

      if (path === "/api/v1/thread-bindings" && method === "POST") {
        upsertedPayload = parseRequestBodyJson(init?.body);
        const externalThreadId =
          typeof upsertedPayload.externalThreadId === "string"
            ? upsertedPayload.externalThreadId
            : "ext_1";
        const title =
          typeof upsertedPayload.title === "string" ? upsertedPayload.title : "@doc";
        const lastSummary =
          typeof upsertedPayload.lastSummary === "string" ? upsertedPayload.lastSummary : "";
        const binding: AdeThreadBinding = {
          id: "bnd_test_1" as AdeThreadBinding["id"],
          workspaceId: "wks_1" as AdeThreadBinding["workspaceId"],
          spaceId: "spc_research" as AdeThreadBinding["spaceId"],
          target: { entityType: "document", entityId: "doc_article_1" },
          anchor: upsertedPayload.anchor as Record<string, unknown>,
          adeKind: "codex",
          externalWorkspaceId: null,
          externalThreadId,
          deepLink: null,
          title,
          status: "queued",
          lastSummary,
          unreadResult: false,
          lastSyncedAt: "2026-01-01T00:00:00.000Z",
          createdAt: "2026-01-01T00:00:00.000Z",
          activities: [],
          lastAckAt: null,
          cancelRequestedAt: null,
          leaseExpiresAt: null,
          releasedAt: null,
          targetTitle: null,
          createdByTokenId: null,
          tokenScopeSummary: null,
          runningSince: null,
          parentBindingId: null,
          progressSteps: [],
          pendingApproval: null,
          steeringQueue: [],
        };
        return new Response(JSON.stringify({ binding }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      if (path === "/api/v1/share-links" && method === "POST") {
        shareCreatedPayload = parseRequestBodyJson(init?.body);
        const shareLink: ShareLink = {
          id: "shr_1" as ShareLink["id"],
          workspaceId: "wks_1" as ShareLink["workspaceId"],
          documentId: asDocumentId("doc_article_1"),
          token: "tok_public_abc",
          expiresAt: null,
          revokedAt: null,
          createdAt: "2026-01-01T00:00:00.000Z",
        };
        return new Response(JSON.stringify({ shareLink }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      if (path === "/api/v1/documents/doc_article_1/export" && method === "GET") {
        exportedDocId = "doc_article_1";
        return new Response("# Exported Title\n\nBody markdown.", {
          status: 200,
          headers: { "content-type": "text/markdown" },
        });
      }

      return baseFetch(input, init);
    };

    const customClient = new InkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      fetch: customFetch,
    });
    let probeCtrl: Controller | null = null;
    function readProbe(): Controller {
      if (!probeCtrl) throw new Error("expected controller");
      return probeCtrl;
    }

    function Probe(): React.ReactElement {
      const ctrl = useDocumentDetailControllerHook(asDocumentId("doc_article_1"), "read");
      probeCtrl = ctrl;
      return ctrl.document ? (
        <div>
          <DocumentCanvasSurface
            ctrl={ctrl}
            document={ctrl.document}
            canvasMarginBottom={0}
            readHiddenBottomClearance={0}
          />
          <DocumentSheetsHost ctrl={ctrl} document={ctrl.document} />
        </div>
      ) : (
        <div />
      );
    }

    const screen = await renderMobileScreen(
      <InkadeSdkProvider client={customClient}>
        <Probe />
      </InkadeSdkProvider>,
    );
    activeScreen = screen;
    await screen.waitFor(() => probeCtrl?.document);
    await screen.waitFor(() => typeof latestCanvasProps.onReadSelectionChange === "function");

    // 1. Trigger selection -> selection action bar exposes AI & ADE buttons
    await act(async () => {
      latestCanvasProps.onReadSelectionChange?.({
        kind: "read_selection_change",
        documentId: "doc_article_1",
        active: true,
        quote: "Offline-first sync notes.",
        prefixContext: "Intro ",
        suffixContext: " End",
      });
      await Promise.resolve();
    });
    await screen.waitFor(() => screen.queryByTestId("doc-selection-ai-btn"));
    expect(screen.queryByTestId("doc-selection-ade-btn")).toBeNull();

    // 2. Open AI sheet -> simulate stream failure -> selection remains intact
    shouldFailRewrite = true;
    await screen.press(screen.getByTestId("doc-selection-ai-btn"));
    await screen.waitFor(() => screen.queryByTestId("doc-ai-ade-sheet"));
    await screen.changeText(
      asInputElement(screen.getByTestId("doc-ai-rewrite-input")),
      "Tighten wording",
    );
    await screen.press(screen.getByTestId("doc-ai-rewrite-submit-btn"));
    await screen.waitFor(() => screen.queryByTestId("doc-ai-ade-error"));
    expect(readProbe().readSelection?.active).toBe(true);

    // 3. Retry stream successfully -> inspect red/green diff -> apply via bridge
    // Default outbound payload must NOT silently send full document / 4000-char contextMarkdown.
    expect(rewritePayloads).toHaveLength(1);
    expect(rewritePayloads[0]?.contextMarkdown).toBeUndefined();
    expect(screen.getByTestId("doc-ai-outbound-scope-notice").textContent).toContain(
      enUS.outboundScope.selectionOnly,
    );
    shouldFailRewrite = false;
    await screen.press(screen.getByTestId("doc-ai-rewrite-submit-btn"));
    await screen.waitFor(() => screen.queryByTestId("doc-ai-diff-preview"));
    expect(screen.getByTestId("doc-ai-diff-preview").textContent).toContain("Calibrated summary text.");
    await screen.press(screen.getByTestId("doc-ai-apply-btn"));
    await screen.waitFor(() => rewriteCalls.length === 1);
    expect(rewriteCalls[0]).toMatchObject({
      documentId: "doc_article_1",
      originalText: "Offline-first sync notes.",
      rewrittenText: "Calibrated summary text.",
    });
    expect(rewriteCalls[0]?.requestId).toBeTruthy();
    await screen.waitFor(() => screen.queryByTestId("doc-ai-ade-sheet") === null);

    // 4. dispatch_selection with intent="ask_agent" opens Contextual Ask tab (no fake ade tab, never POSTs thread-bindings)
    await act(async () => {
      latestCanvasProps.onDispatchSelection?.({
        documentId: "doc_article_1",
        quote: "Offline-first sync notes.",
        intent: "ask_agent",
        prefixContext: "Header ",
        suffixContext: " footer",
      });
      await Promise.resolve();
    });
    await screen.waitFor(() => screen.queryByTestId("doc-ai-ask-submit-btn"));
    const openedSheet = readProbe().activeSheet;
    expect(openedSheet?.kind === "aiAde" ? openedSheet.initialTab : null).toBe("ask");
    expect(openedSheet?.kind === "aiAde" ? openedSheet.selection : null).toEqual({
      documentId: "doc_article_1",
      quote: "Offline-first sync notes.",
      prefixContext: "Header ",
      suffixContext: " footer",
    });
    expect(screen.queryByTestId("doc-ade-submit-btn")).toBeNull();
    expect(upsertedPayload).toBeNull();
    expect(
      screen.routerCalls.filter((c) => JSON.stringify(c.target ?? "").includes("/capture")),
    ).toHaveLength(0);

    await screen.changeText(
      asInputElement(screen.getByTestId("doc-ai-ask-input")),
      "What does this mean?",
    );
    await screen.press(screen.getByTestId("doc-ai-ask-submit-btn"));
    await screen.waitFor(() => screen.queryByTestId("doc-ai-ask-answer"));
    expect(screen.getByTestId("doc-ai-ask-answer").textContent).toContain("Contextual answer.");

    // 5. Excerpt to Daily, Public Share & Export Markdown in DocumentMoreSheet
    await act(async () => {
      readProbe().setActiveSheet({ kind: "more" });
      await Promise.resolve();
    });
    await screen.waitFor(() => screen.queryByTestId("doc-more-excerpt-daily-btn"));
    await screen.press(screen.getByTestId("doc-more-excerpt-daily-btn"));

    await act(async () => {
      readProbe().setActiveSheet({ kind: "more" });
      await Promise.resolve();
    });
    await screen.waitFor(() => screen.queryByTestId("doc-more-share-btn"));
    await screen.press(screen.getByTestId("doc-more-share-btn"));
    await screen.waitFor(() => shareCreatedPayload !== null);
    expect(requireRecord(shareCreatedPayload)).toEqual({ documentId: "doc_article_1" });
    await screen.waitFor(
      () =>
        screen.queryByText(enUS.mobile.doc.shareLinkCreated) ||
        screen.queryByText(enUS.mobile.doc.shareLinkFailed),
    );
    expect(screen.queryByText(enUS.mobile.doc.shareLinkCreated)).toBeTruthy();
    const sharedClip = await Clipboard.getStringAsync();
    expect(sharedClip).toContain("/share/tok_public_abc");

    await act(async () => {
      readProbe().setActiveSheet({ kind: "more" });
      await Promise.resolve();
    });
    await screen.waitFor(() => screen.queryByTestId("doc-more-copy-md-btn"));
    expect(screen.queryByTestId("doc-more-share-text-btn")).toBeTruthy();
    expect(screen.queryByTestId("doc-more-export-md-btn")).toBeTruthy();
    expect(screen.queryByTestId("doc-more-share-btn")).toBeTruthy();
    const clipBeforeExport = await Clipboard.getStringAsync();
    await screen.press(screen.getByTestId("doc-more-export-md-btn"));
    await screen.waitFor(() => exportedDocId === "doc_article_1");
    // Exporting a .md file must never silently overwrite the clipboard.
    expect(await Clipboard.getStringAsync()).toBe(clipBeforeExport);
    expect(abortObserved).toBe(false);
    expect(enUS.mobile.doc.shareLinkCreated).toBeTruthy();
  });

  test("aborting an in-flight AI stream triggers AbortSignal and preserves active selection", async () => {
    let signalAborted = false;
    const baseFetch = createMockInkadeFetch(createMobileSeedState());
    const customFetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const path = new URL(url, "http://127.0.0.1:3456").pathname;
      if (path === "/api/v1/ai/rewrite/stream") {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            signalAborted = true;
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        });
      }
      return baseFetch(input, init);
    };

    const customClient = new InkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      fetch: customFetch,
    });
    let probeCtrl: Controller | null = null;
    function readAbortProbe(): Controller {
      if (!probeCtrl) throw new Error("expected controller");
      return probeCtrl;
    }

    function AbortProbe(): React.ReactElement {
      const ctrl = useDocumentDetailControllerHook(asDocumentId("doc_article_1"), "read");
      probeCtrl = ctrl;
      return ctrl.document ? (
        <div>
          <DocumentCanvasSurface
            ctrl={ctrl}
            document={ctrl.document}
            canvasMarginBottom={0}
            readHiddenBottomClearance={0}
          />
          <DocumentSheetsHost ctrl={ctrl} document={ctrl.document} />
        </div>
      ) : (
        <div />
      );
    }

    const screen = await renderMobileScreen(
      <InkadeSdkProvider client={customClient}>
        <AbortProbe />
      </InkadeSdkProvider>,
    );
    activeScreen = screen;
    await screen.waitFor(() => probeCtrl?.document);

    await act(async () => {
      latestCanvasProps.onReadSelectionChange?.({
        kind: "read_selection_change",
        documentId: "doc_article_1",
        active: true,
        quote: "Keep this selection on abort.",
      });
      await Promise.resolve();
    });
    await screen.waitFor(() => screen.queryByTestId("doc-selection-ai-btn"));
    await screen.press(screen.getByTestId("doc-selection-ai-btn"));
    await screen.waitFor(() => screen.queryByTestId("doc-ai-rewrite-submit-btn"));

    await screen.press(screen.getByTestId("doc-ai-rewrite-submit-btn"));
    await screen.waitFor(() => screen.queryByTestId("doc-ai-cancel-btn"));
    await screen.press(screen.getByTestId("doc-ai-cancel-btn"));

    await screen.waitFor(() => signalAborted === true);
    expect(readAbortProbe().readSelection?.active).toBe(true);
    expect(readAbortProbe().readSelection?.quote).toBe("Keep this selection on abort.");
  });

  test("keeps AI rewrite sheet open with error and preserves selection when canvas rejects with MATCH_NOT_FOUND or canvas is unmounted", async () => {
    const baseFetch = createMockInkadeFetch(createMobileSeedState());
    const customFetch = async (
      input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const path = new URL(url, "http://127.0.0.1:3456").pathname;
      if (path === "/api/v1/ai/rewrite/stream") {
        return buildSseResponse([
          { type: "delta", text: "Rewritten quote." },
          { type: "done", fullText: "Rewritten quote." },
        ]);
      }
      return baseFetch(input, init);
    };

    const customClient = new InkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      fetch: customFetch,
    });
    let probeCtrl: Controller | null = null;
    function readRejectProbe(): Controller {
      if (!probeCtrl) throw new Error("expected controller");
      return probeCtrl;
    }

    function RejectProbe(): React.ReactElement {
      const ctrl = useDocumentDetailControllerHook(asDocumentId("doc_article_1"), "read");
      probeCtrl = ctrl;
      return ctrl.document ? (
        <div>
          <DocumentCanvasSurface
            ctrl={ctrl}
            document={ctrl.document}
            canvasMarginBottom={0}
            readHiddenBottomClearance={0}
          />
          <DocumentSheetsHost ctrl={ctrl} document={ctrl.document} />
        </div>
      ) : (
        <div />
      );
    }

    const screen = await renderMobileScreen(
      <InkadeSdkProvider client={customClient}>
        <RejectProbe />
      </InkadeSdkProvider>,
    );
    activeScreen = screen;
    await screen.waitFor(() => probeCtrl?.document);
    await screen.waitFor(() => typeof latestCanvasProps.onRewriteApplied === "function");

    await act(async () => {
      latestCanvasProps.onReadSelectionChange?.({
        kind: "read_selection_change",
        documentId: "doc_article_1",
        active: true,
        quote: "Formatted **selection** quote",
      });
      await Promise.resolve();
    });
    await screen.press(await screen.waitFor(() => screen.queryByTestId("doc-selection-ai-btn")));
    await screen.waitFor(() => screen.queryByTestId("doc-ai-rewrite-submit-btn"));
    await screen.press(screen.getByTestId("doc-ai-rewrite-submit-btn"));
    await screen.waitFor(() => screen.queryByTestId("doc-ai-apply-btn"));

    // 1. Canvas rejects with MATCH_NOT_FOUND -> sheet stays open, shows error, no success toast
    nextRewriteAck = { applied: false, error: "MATCH_NOT_FOUND" };
    await screen.press(screen.getByTestId("doc-ai-apply-btn"));
    const errorEl = await screen.waitFor(() => screen.queryByTestId("doc-ai-ade-error"));
    expect(errorEl.textContent).toContain(enUS.mobile.doc.aiRewriteApplyFailed);
    expect(screen.queryByTestId("doc-ai-ade-sheet")).toBeTruthy();
    expect(screen.queryByText(enUS.mobile.doc.aiRewriteApplied)).toBeNull();
    expect(readRejectProbe().readSelection?.active).toBe(true);

    // 2. Null canvasRef -> fails closed immediately with no success toast
    nullCanvasApplyMode = true;
    await act(async () => {
      readRejectProbe().setActiveSheet({
        kind: "aiAde",
        initialTab: "rewrite",
        selection: { documentId: "doc_article_1", quote: "Formatted **selection** quote" },
      });
      await Promise.resolve();
    });
    await screen.press(screen.getByTestId("doc-ai-rewrite-submit-btn"));
    await screen.waitFor(() => screen.queryByTestId("doc-ai-apply-btn"));
    const result = await readRejectProbe().handleApplyAiRewrite({
      documentId: "doc_article_1",
      originalText: "Formatted **selection** quote",
      rewrittenText: "Rewritten quote.",
    });
    expect(result).toEqual({ applied: false, error: "DOCUMENT_MISMATCH" });
    expect(screen.queryByText(enUS.mobile.doc.aiRewriteApplied)).toBeNull();
  });

  test("L5-P2-4: surfaces clipboard failure toast without pretending share link succeeded", async () => {
    const { useAppStore } = await import("../store/app-store.ts");
    let shareCreated = false;
    const baseFetch = createMockInkadeFetch(createMobileSeedState());
    const shareFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (new URL(url, "http://127.0.0.1:3456").pathname === "/api/v1/share-links") {
        shareCreated = true;
        return new Response(
          JSON.stringify({
            shareLink: {
              id: "shr_clip_fail",
              workspaceId: "wks_1",
              documentId: "doc_article_1",
              token: "tok_clip_fail",
              expiresAt: null,
              revokedAt: null,
              createdAt: "2026-01-01T00:00:00.000Z",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return baseFetch(input, init);
    };
    const customClient = new InkadeClient({ baseUrl: "http://127.0.0.1:3456", fetch: shareFetch });
    let probeCtrl: Controller | null = null;
    function Probe(): React.ReactElement {
      const ctrl = useDocumentDetailControllerHook(asDocumentId("doc_article_1"), "read");
      probeCtrl = ctrl;
      return ctrl.document ? (
        <div>
          <DocumentCanvasSurface ctrl={ctrl} document={ctrl.document} canvasMarginBottom={0} readHiddenBottomClearance={0} />
          <DocumentSheetsHost ctrl={ctrl} document={ctrl.document} />
        </div>
      ) : (
        <div />
      );
    }
    const screen = await renderMobileScreen(
      <InkadeSdkProvider client={customClient}>
        <Probe />
      </InkadeSdkProvider>,
    );
    activeScreen = screen;
    await screen.waitFor(() => probeCtrl?.document);
    const clipSpy = spyOn(Clipboard, "setStringAsync").mockRejectedValueOnce(
      new Error("clipboard denied"),
    );
    try {
      await act(async () => {
        await probeCtrl?.handleCreateShareLink();
      });
      expect(shareCreated).toBe(true);
      const toasts = useAppStore.getState().toasts;
      expect(toasts.some((toast) => toast.message === enUS.mobile.doc.shareLinkCopyFailed)).toBe(true);
      expect(toasts.some((toast) => toast.message === enUS.mobile.doc.shareLinkCreated)).toBe(false);
    } finally {
      clipSpy.mockRestore();
    }
  });
});
