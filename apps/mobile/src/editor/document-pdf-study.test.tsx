import { asDocumentId, type DocumentAsset } from "@inkade/core";
import { InkadeClient, inkadeQueryKeys } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import React from "react";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../test-utils/rn-screen-harness.tsx";
import type { EditorCanvasWebViewHandle } from "./editor-canvas-handle.ts";

let createMobileSeedState: typeof import("../test-utils/rn-mock-client.ts").createMobileSeedState;
let createMockInkadeFetch: typeof import("../test-utils/rn-mock-client.ts").createMockInkadeFetch;
type Controller = ReturnType<
  typeof import("./useDocumentDetailController.ts").useDocumentDetailController
>;

function parseRequestBodyJson(body: unknown): Record<string, unknown> {
  if (typeof body !== "string" || !body.trim()) return {};
  return JSON.parse(body) as Record<string, unknown>;
}

let useDocumentDetailControllerHook: typeof import("./useDocumentDetailController.ts").useDocumentDetailController;
let DocumentTopChrome: typeof import("./DocumentDetailChromeOverlay.tsx").DocumentTopChrome;
let DocumentPdfStudyView: typeof import("./DocumentPdfStudyView.tsx").DocumentPdfStudyView;

let activeScreen: RenderedMobileScreen | null = null;
let pdfViewCalls: Array<{ readonly activeView: string; readonly page?: number | undefined }> = [];

function createRecordingCanvas(): EditorCanvasWebViewHandle {
  return {
    sendMessage: () => undefined,
    flushNow: () => Promise.resolve(true),
    execCommand: () => undefined,
    insertAtTrigger: () => undefined,
    scrollToHeading: () => undefined,
    setMode: () => undefined,
    applyRewrite: () => undefined,
    setPdfStudyView: (activeView, page) => {
      pdfViewCalls.push({ activeView, page });
    },
    setImeSuppressed: () => undefined,
    setKeyboardInset: () => undefined,
    clearSelection: () => undefined,
    syncTheme: () => undefined,
    findSetQuery: () => undefined,
    findStep: () => undefined,
    findClose: () => undefined,
  };
}

beforeAll(async () => {
  await ensureRnModuleMocks();
  const mockClientMod = await import("../test-utils/rn-mock-client.ts");
  createMobileSeedState = mockClientMod.createMobileSeedState;
  createMockInkadeFetch = mockClientMod.createMockInkadeFetch;
  useDocumentDetailControllerHook = (
    await import("./useDocumentDetailController.ts")
  ).useDocumentDetailController;
  DocumentTopChrome = (await import("./DocumentDetailChromeOverlay.tsx")).DocumentTopChrome;
  DocumentPdfStudyView = (await import("./DocumentPdfStudyView.tsx")).DocumentPdfStudyView;
});

afterEach(async () => {
  pdfViewCalls = [];
  if (activeScreen) {
    const s = activeScreen;
    activeScreen = null;
    await s.unmount();
  }
});

describe("Wave 3.4 Single-Screen PDF Study", () => {
  test("hides top PDF toggle when client.pdf.getByDocument returns null", async () => {
    const baseFetch = createMockInkadeFetch(createMobileSeedState());
    const customFetch = async (
      input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const path = new URL(url, "http://127.0.0.1:3456").pathname;
      if (path === "/api/v1/documents/doc_article_1/pdf-asset") {
        return new Response(JSON.stringify({ asset: null }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return baseFetch(input, init);
    };
    const customClient = new InkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      fetch: customFetch,
    });
    let probeCtrl: Controller | null = null;
    function readNoPdfCtrl(): Controller {
      if (!probeCtrl) throw new Error("expected controller");
      return probeCtrl;
    }

    function NoPdfProbe(): React.ReactElement {
      const ctrl = useDocumentDetailControllerHook(asDocumentId("doc_article_1"), "read");
      probeCtrl = ctrl;
      return <DocumentTopChrome ctrl={ctrl} isCollapsedReadChrome={false} />;
    }

    const screen = await renderMobileScreen(
      <InkadeSdkProvider client={customClient}>
        <NoPdfProbe />
      </InkadeSdkProvider>,
    );
    activeScreen = screen;
    await screen.waitFor(() => probeCtrl && !probeCtrl.pdfStudy.isLoading);
    expect(readNoPdfCtrl().pdfStudy.hasAsset).toBe(false);
    expect(screen.queryByTestId("doc-pdf-study-toggle")).toBeNull();
  });

  test("shows PDF/Outline toggle when asset exists, supports page/zoom, 4-color highlight CRUD, distillPage, and injectable renderer", async () => {
    let asset: DocumentAsset = {
      id: "ast_pdf_1" as DocumentAsset["id"],
      workspaceId: "wks_1" as DocumentAsset["workspaceId"],
      attachmentId: "att_1" as DocumentAsset["attachmentId"],
      companionDocumentId: asDocumentId("doc_article_1"),
      assetKind: "pdf",
      filename: "architecture.pdf",
      pageCount: 3,
      annotations: [
        {
          id: "ann_existing",
          page: 2,
          rects: [{ x: 0.1, y: 0.2, width: 0.5, height: 0.05 }],
          quote: "Page 2 existing highlight",
          color: "blue",
          noteNodeId: null,
          noteDocumentId: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      extractedPages: [
        { page: 1, text: "Page one architecture intro." },
        { page: 2, text: "Page two sync protocol invariants." },
        { page: 3, text: "Page three verification summary." },
      ],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      mimeType: null,
      byteSize: null,
    };

    let createdColor: string | null = null;
    let deletedAnnotationId: string | null = null;
    let distilledPage: number | null = null;
    const baseFetch = createMockInkadeFetch(createMobileSeedState());

    const customFetch = async (
      input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const path = new URL(url, "http://127.0.0.1:3456").pathname;
      const method = (init?.method ?? "GET").toUpperCase();

      if (path === "/api/v1/documents/doc_article_1/pdf-asset" && method === "GET") {
        return new Response(JSON.stringify({ asset }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (path === "/api/v1/pdf-assets/ast_pdf_1/annotations" && method === "POST") {
        const body = parseRequestBodyJson(init?.body) as {
          readonly page: number;
          readonly quote: string;
          readonly color: "amber" | "emerald" | "blue" | "rose";
        };
        createdColor = body.color;
        const created = {
          id: "ann_new_rose",
          page: body.page,
          rects: [{ x: 0.1, y: 0.2, width: 0.7, height: 0.05 }],
          quote: body.quote,
          color: body.color,
          noteNodeId: null,
          noteDocumentId: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        };
        asset = { ...asset, annotations: [...asset.annotations, created] };
        return new Response(JSON.stringify({ asset, annotation: created, createdNode: null }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (path === "/api/v1/pdf-assets/ast_pdf_1/annotations/ann_existing" && method === "DELETE") {
        deletedAnnotationId = "ann_existing";
        asset = {
          ...asset,
          annotations: asset.annotations.filter((a) => a.id !== "ann_existing"),
        };
        return new Response(JSON.stringify({ asset }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (path === "/api/v1/pdf-assets/ast_pdf_1/distill-page" && method === "POST") {
        const body = parseRequestBodyJson(init?.body) as { readonly page: number };
        distilledPage = body.page;
        return new Response(
          JSON.stringify({
            assetId: asset.id,
            page: body.page,
            summaryMarkdown: "- Key distilled takeaway",
            createdNode: {
              id: "nod_distill_1",
              documentId: asDocumentId("doc_article_1"),
              parentNodeId: null,
              orderKey: "a9",
              contentMarkdown: "- Key distilled takeaway",
              contentText: "Key distilled takeaway",
              checked: null,
              collapsed: false,
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
            usedFallback: false,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return baseFetch(input, init);
    };

    const customClient = new InkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      fetch: customFetch,
    });
    let probeCtrl: Controller | null = null;
    const canvasHandle = createRecordingCanvas();
    const rendererPagesSeen: number[] = [];

    function PdfProbe(): React.ReactElement {
      const ctrl = useDocumentDetailControllerHook(asDocumentId("doc_article_1"), "read");
      probeCtrl = ctrl;
      ctrl.canvasRef.current = canvasHandle;
      return (
        <div>
          <DocumentTopChrome ctrl={ctrl} isCollapsedReadChrome={false} />
          {ctrl.pdfStudy.hasAsset && ctrl.pdfStudy.activeView === "pdf" ? (
            <DocumentPdfStudyView
              study={ctrl.pdfStudy}
              renderPageSurface={(input) => {
                rendererPagesSeen.push(input.page);
                return (
                  <div data-testid="custom-pdf-page-surface">
                    {`custom:${input.page}:${Math.round(input.zoomScale * 100)}:${input.pageText}`}
                  </div>
                );
              }}
            />
          ) : null}
        </div>
      );
    }

    const screen = await renderMobileScreen(
      <InkadeSdkProvider client={customClient}>
        <PdfProbe />
      </InkadeSdkProvider>,
    );
    activeScreen = screen;

    const invalidatedKeys: string[] = [];
    const origInvalidate = screen.queryClient.invalidateQueries.bind(screen.queryClient);
    screen.queryClient.invalidateQueries = (filters?: Parameters<typeof origInvalidate>[0]) => {
      if (filters?.queryKey) invalidatedKeys.push(JSON.stringify(filters.queryKey));
      return origInvalidate(filters);
    };

    await screen.waitFor(() => screen.queryByTestId("doc-pdf-study-toggle"));

    // Toggle to PDF view
    await screen.press(screen.getByText("PDF"));
    await screen.waitFor(() => screen.queryByTestId("doc-pdf-study-view"));
    expect(pdfViewCalls[0]).toEqual({ activeView: "pdf", page: 1 });
    expect(screen.getByTestId("custom-pdf-page-surface").textContent).toContain("Page one architecture");

    // Next page & zoom in
    await screen.press(screen.getByTestId("doc-pdf-next-page-btn"));
    await screen.waitFor(() => probeCtrl?.pdfStudy.currentPage === 2);
    await screen.press(screen.getByTestId("doc-pdf-zoom-in-btn"));
    await screen.waitFor(() => screen.getByTestId("doc-pdf-zoom-label").textContent === "125%");
    expect(rendererPagesSeen).toContain(2);

    // 4-color highlight popover -> create rose highlight + delete existing highlight
    await screen.press(screen.getByTestId("doc-pdf-highlight-trigger-btn"));
    await screen.waitFor(() => screen.queryByTestId("doc-pdf-highlight-popover"));
    for (const color of ["amber", "emerald", "blue", "rose"] as const) {
      expect(screen.getByTestId(`doc-pdf-highlight-color-${color}`)).toBeTruthy();
    }
    await screen.press(screen.getByTestId("doc-pdf-highlight-color-rose"));
    await screen.changeText(
      screen.getByTestId("doc-pdf-highlight-quote-input") as HTMLInputElement,
      "Sync protocol invariants",
    );
    await screen.press(screen.getByTestId("doc-pdf-highlight-confirm-btn"));
    await screen.waitFor(() => createdColor === "rose");

    await screen.press(screen.getByTestId("doc-pdf-annotation-delete-ann_existing"));
    await screen.waitFor(() => deletedAnnotationId === "ann_existing");

    // Distill current page
    await screen.press(screen.getByTestId("doc-pdf-distill-btn"));
    await screen.waitFor(() => distilledPage === 2);

    expect(invalidatedKeys).toContain(
      JSON.stringify(inkadeQueryKeys.pdfAssetByDocument(asDocumentId("doc_article_1"))),
    );
    expect(invalidatedKeys).toContain(
      JSON.stringify(inkadeQueryKeys.outlineNodes(asDocumentId("doc_article_1"))),
    );
  });
});
