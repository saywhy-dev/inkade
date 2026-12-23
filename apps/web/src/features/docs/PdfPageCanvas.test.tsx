import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { PdfPageCanvas } from "./PdfPageCanvas.tsx";

interface MockObserverRecord {
  readonly element: Element;
  readonly callback: IntersectionObserverCallback;
  disconnected: boolean;
}

function makeMockPdfDoc() {
  const renderCalls: number[] = [];
  const cancelCalls: number[] = [];

  const pdfDoc = {
    getPage: (pageNumber: number) =>
      Promise.resolve({
        getViewport: ({ scale }: { scale: number }) => ({
          width: 600 * scale,
          height: 800 * scale,
          transform: [scale, 0, 0, scale, 0, 0],
          clone: () => ({ width: 600 * scale, height: 800 * scale }),
        }),
        render: ({ canvas }: { canvas: HTMLCanvasElement }) => {
          renderCalls.push(pageNumber);
          const task = {
            promise: Promise.resolve().then(() => {
              canvas.dataset.renderedPage = String(pageNumber);
            }),
            cancel: () => {
              cancelCalls.push(pageNumber);
            },
          };
          return task;
        },
        getTextContent: () =>
          Promise.resolve({
            items: [],
            styles: {},
          }),
      }),
  } as unknown as PDFDocumentProxy;

  return { pdfDoc, renderCalls, cancelCalls };
}

function installMockIntersectionObserver(win: WebDomHarness["window"]) {
  const records: MockObserverRecord[] = [];
  const prevGlobal = globalThis.IntersectionObserver;
  const prevWinDesc = Object.getOwnPropertyDescriptor(win, "IntersectionObserver");

  class MockIntersectionObserver implements IntersectionObserver {
    readonly root = null;
    readonly rootMargin: string;
    readonly scrollMargin = "0px";
    readonly thresholds: readonly number[];
    private readonly callback: IntersectionObserverCallback;
    private readonly observed: MockObserverRecord[] = [];

    constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
      this.callback = callback;
      this.rootMargin = options?.rootMargin ?? "0px";
      const rawThreshold = options?.threshold ?? 0;
      this.thresholds = Array.isArray(rawThreshold) ? rawThreshold : [rawThreshold];
    }

    observe(element: Element): void {
      const rec: MockObserverRecord = {
        element,
        callback: this.callback,
        disconnected: false,
      };
      this.observed.push(rec);
      records.push(rec);
    }

    unobserve(): void {}

    disconnect(): void {
      for (const rec of this.observed) {
        rec.disconnected = true;
      }
    }

    takeRecords(): IntersectionObserverEntry[] {
      return [];
    }
  }

  globalThis.IntersectionObserver = MockIntersectionObserver;
  Object.defineProperty(win, "IntersectionObserver", {
    configurable: true,
    writable: true,
    value: MockIntersectionObserver,
  });

  const emitIntersection = (pageNumber: number, isIntersecting: boolean, ratio = isIntersecting ? 0.8 : 0) => {
    for (const rec of records) {
      if (rec.disconnected) continue;
      if (rec.element.getAttribute("data-pdf-page") === String(pageNumber)) {
        const entry = {
          target: rec.element,
          isIntersecting,
          intersectionRatio: ratio,
        } as unknown as IntersectionObserverEntry;
        rec.callback([entry], {} as IntersectionObserver);
      }
    }
  };

  return {
    records,
    emitIntersection,
    restore: () => {
      globalThis.IntersectionObserver = prevGlobal;
      if (prevWinDesc) {
        Object.defineProperty(win, "IntersectionObserver", prevWinDesc);
      } else {
        Reflect.deleteProperty(win, "IntersectionObserver");
      }
    },
  };
}

describe("PdfPageCanvas viewport bitmap & TextLayer recycling", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("releases offscreen canvas bitmaps and TextLayer DOM across 10 scrolling pages while preserving container dimensions", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const observer = installMockIntersectionObserver(harness.window);
    const { pdfDoc } = makeMockPdfDoc();
    const visibilityEvents: Array<{ page: number; visible: boolean }> = [];

    const pages = Array.from({ length: 10 }, (_, idx) => idx + 1);
    const handle = await renderWithApp(
      <div>
        {pages.map((pageNumber) => (
          <PdfPageCanvas
            activeFlashAnnotationId={null}
            annotations={[]}
            key={pageNumber}
            onVisiblePage={(page, visible) => visibilityEvents.push({ page, visible })}
            pageNumber={pageNumber}
            pdfDoc={pdfDoc}
            readOnly
            scale={1}
          />
        ))}
      </div>,
      { container: harness.container },
    );

    let unmounted = false;
    try {
      // Initially pages 1-3 render eagerly. Wait for page 1 canvas to be sized and inject textLayer child.
      const page1Container = harness.container.querySelector<HTMLDivElement>('[data-pdf-page="1"]')!;
      const page1Canvas = page1Container.querySelector<HTMLCanvasElement>("canvas")!;

      await waitForCondition(() => page1Canvas.width > 0 && page1Canvas.height > 0, {
        label: "page 1 rendered canvas dimensions",
      });
      const renderedWidth = page1Container.style.width;
      const renderedHeight = page1Container.style.height;
      expect(renderedWidth).toBe("600px");
      expect(renderedHeight).toBe("800px");

      // Scroll sequentially through pages 1..10, keeping only the current page intersecting.
      for (const activePage of pages) {
        await act(async () => {
          for (const page of pages) {
            observer.emitIntersection(page, page === activePage, page === activePage ? 0.9 : 0);
          }
          await Promise.resolve();
          await Promise.resolve();
        });

        const activeContainer = harness.container.querySelector<HTMLDivElement>(
          `[data-pdf-page="${activePage}"]`,
        )!;
        const activeCanvas = activeContainer.querySelector<HTMLCanvasElement>("canvas")!;
        const activeTextLayer = activeContainer.querySelector<HTMLDivElement>(".textLayer")!;

        await waitForCondition(() => activeCanvas.width > 0 && activeCanvas.height > 0, {
          label: `page ${activePage} active canvas render`,
        });

        // Simulate TextLayer span nodes populated by pdf.js
        const span = harness.document.createElement("span");
        span.textContent = `Page ${activePage} text`;
        activeTextLayer.appendChild(span);
      }

      // After scrolling to page 10, pages 1..9 must have released canvas backing store and textLayer children.
      for (let page = 1; page <= 9; page += 1) {
        const containerEl = harness.container.querySelector<HTMLDivElement>(
          `[data-pdf-page="${page}"]`,
        )!;
        const canvasEl = containerEl.querySelector<HTMLCanvasElement>("canvas")!;
        const textLayerEl = containerEl.querySelector<HTMLDivElement>(".textLayer")!;
        expect(canvasEl.width).toBe(0);
        expect(canvasEl.height).toBe(0);
        expect(textLayerEl.childNodes.length).toBe(0);
        // Placeholder dimensions stay intact so scroll offset never jumps.
        expect(containerEl.style.width).toBe("600px");
        expect(containerEl.style.height).toBe("800px");
      }

      // Active page 10 stays rendered.
      const page10Canvas = harness.container
        .querySelector<HTMLDivElement>('[data-pdf-page="10"]')!
        .querySelector<HTMLCanvasElement>("canvas")!;
      const page10TextLayer = harness.container
        .querySelector<HTMLDivElement>('[data-pdf-page="10"]')!
        .querySelector<HTMLDivElement>(".textLayer")!;
      expect(page10Canvas.width).toBeGreaterThan(0);
      expect(page10Canvas.height).toBeGreaterThan(0);
      expect(page10TextLayer.childNodes.length).toBe(1);
      expect(visibilityEvents.length).toBeGreaterThan(0);

      // Unmounting releases the active page surface synchronously as well.
      await handle.unmount();
      unmounted = true;
      expect(page10Canvas.width).toBe(0);
      expect(page10Canvas.height).toBe(0);
      expect(page10TextLayer.childNodes.length).toBe(0);
    } finally {
      if (!unmounted) {
        await handle.unmount();
      }
      observer.restore();
    }
  });

  it("keeps mix-blend-multiply without dark:mix-blend-screen and adds Sepia paper styling", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const { pdfDoc } = makeMockPdfDoc();
    const handle = await renderWithApp(
      <div data-paper="sepia">
        <PdfPageCanvas
          activeFlashAnnotationId={null}
          annotations={[
            {
              id: "ann_dark_sepia",
              page: 1,
              rects: [{ x: 0.1, y: 0.2, width: 0.4, height: 0.05 }],
              quote: "Readable in dark & sepia",
              color: "amber",
              createdAt: "2026-12-01T00:00:00.000Z",
              updatedAt: "2026-12-01T00:00:00.000Z",
            },
          ]}
          pageNumber={1}
          pdfDoc={pdfDoc}
          readOnly
          scale={1}
        />
      </div>,
      { container: harness.container },
    );

    try {
      const pageEl = harness.container.querySelector<HTMLDivElement>('[data-pdf-page="1"]')!;
      expect(pageEl.className).toContain("in-data-[paper=sepia]:bg-[var(--paper-sepia)]");
      expect(pageEl.className).toContain("in-data-[paper=sepia]:sepia-[0.16]");

      const hlEl = harness.container.querySelector<HTMLDivElement>(
        '[data-pdf-annotation-id="ann_dark_sepia"]',
      )!;
      expect(hlEl.className).toContain("mix-blend-multiply");
      expect(hlEl.className).not.toContain("mix-blend-screen");
    } finally {
      await handle.unmount();
    }
  });

  it("scales placeholder dimensions and retains canvas pixels during zoom re-render", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const observer = installMockIntersectionObserver(harness.window);
    let resolveScale2Render: (() => void) | null = null;
    const pdfDoc: PDFDocumentProxy = {
      getPage: () =>
        Promise.resolve({
          getViewport: ({ scale }: { scale: number }) => ({
            width: 600 * scale,
            height: 800 * scale,
            transform: [scale, 0, 0, scale, 0, 0],
            clone: () => ({ width: 600 * scale, height: 800 * scale }),
          }),
          render: ({ canvas, viewport }: { canvas: HTMLCanvasElement; viewport: { width: number } }) => {
            if (viewport.width > 600) {
              return {
                promise: new Promise<void>((resolve) => {
                  resolveScale2Render = resolve;
                }),
                cancel: () => undefined,
              };
            }
            return {
              promise: Promise.resolve().then(() => {
                canvas.dataset.renderedWidth = String(viewport.width);
              }),
              cancel: () => undefined,
            };
          },
          getTextContent: () => Promise.resolve({ items: [], styles: {} }),
        }),
    } as never;

    const handle = await renderWithApp(
      <PdfPageCanvas
        activeFlashAnnotationId={null}
        annotations={[]}
        pageNumber={1}
        pdfDoc={pdfDoc}
        readOnly
        scale={1}
      />,
      { container: harness.container },
    );

    try {
      const pageEl = harness.container.querySelector<HTMLDivElement>('[data-pdf-page="1"]');
      const canvasEl = pageEl?.querySelector<HTMLCanvasElement>("canvas");
      expect(pageEl).not.toBeNull();
      expect(canvasEl).not.toBeNull();
      await waitForCondition(() => (canvasEl?.width ?? 0) > 0, { label: "initial PDF render" });
      const prevCanvasWidth = canvasEl?.width ?? 0;

      await handle.rerender(
        <PdfPageCanvas
          activeFlashAnnotationId={null}
          annotations={[]}
          pageNumber={1}
          pdfDoc={pdfDoc}
          readOnly
          scale={1.5}
        />,
      );

      // Placeholder updates immediately without zeroing the previous frame mid-zoom.
      expect(pageEl?.style.width).toBe("900px");
      expect(pageEl?.style.height).toBe("1200px");
      expect(canvasEl?.width).toBeGreaterThanOrEqual(prevCanvasWidth);

      await act(async () => {
        resolveScale2Render?.();
        await Promise.resolve();
      });
    } finally {
      await handle.unmount();
      observer.restore();
    }
  });

  it("serializes rapid zoom renders so cancelled tasks never overlap page.render or blank the canvas", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const observer = installMockIntersectionObserver(harness.window);
    let activeRenderCount = 0;
    let maxConcurrentRenders = 0;
    const resolvers = new Map<number, () => void>();
    const cancelledScales: number[] = [];

    const pdfDoc: PDFDocumentProxy = {
      getPage: () =>
        Promise.resolve({
          getViewport: ({ scale }: { scale: number }) => ({
            width: 600 * scale,
            height: 800 * scale,
            transform: [scale, 0, 0, scale, 0, 0],
            clone: () => ({ width: 600 * scale, height: 800 * scale }),
          }),
          render: ({ canvas, viewport }: { canvas: HTMLCanvasElement; viewport: { width: number } }) => {
            const scaleVal = Math.round((viewport.width / 600) * 10) / 10;
            activeRenderCount += 1;
            maxConcurrentRenders = Math.max(maxConcurrentRenders, activeRenderCount);
            let finish!: () => void;
            const promise = new Promise<void>((resolve) => {
              finish = () => {
                activeRenderCount -= 1;
                canvas.dataset.renderedScale = String(scaleVal);
                resolve();
              };
            });
            resolvers.set(scaleVal, finish);
            return {
              promise,
              cancel: () => {
                cancelledScales.push(scaleVal);
                finish();
              },
            };
          },
          getTextContent: () => Promise.resolve({ items: [], styles: {} }),
        }),
    } as never;

    const handle = await renderWithApp(
      <PdfPageCanvas
        activeFlashAnnotationId={null}
        annotations={[]}
        pageNumber={1}
        pdfDoc={pdfDoc}
        readOnly
        scale={1}
      />,
      { container: harness.container },
    );

    try {
      const canvasEl = harness.container.querySelector<HTMLCanvasElement>("canvas")!;
      await waitForCondition(() => resolvers.has(1), { label: "scale 1 render started" });
      await act(async () => {
        resolvers.get(1)?.();
        await Promise.resolve();
      });
      await waitForCondition(() => canvasEl.dataset.renderedScale === "1", {
        label: "scale 1 completed",
      });

      // Rapidly zoom 1.5 -> 2.0 while 1.5 is in-flight.
      await handle.rerender(
        <PdfPageCanvas
          activeFlashAnnotationId={null}
          annotations={[]}
          pageNumber={1}
          pdfDoc={pdfDoc}
          readOnly
          scale={1.5}
        />,
      );
      await waitForCondition(() => resolvers.has(1.5), { label: "scale 1.5 render started" });

      await handle.rerender(
        <PdfPageCanvas
          activeFlashAnnotationId={null}
          annotations={[]}
          pageNumber={1}
          pdfDoc={pdfDoc}
          readOnly
          scale={2}
        />,
      );
      await waitForCondition(() => resolvers.has(2), { label: "scale 2 render started after 1.5 settled" });
      await act(async () => {
        resolvers.get(2)?.();
        await Promise.resolve();
      });
      await waitForCondition(() => canvasEl.dataset.renderedScale === "2", {
        label: "scale 2 rendered without blanking",
      });

      expect(maxConcurrentRenders).toBe(1);
      expect(cancelledScales).toContain(1.5);
      expect(canvasEl.width).toBe(1200);
      expect(canvasEl.height).toBe(1600);
    } finally {
      await handle.unmount();
      observer.restore();
    }
  });
});
