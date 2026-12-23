import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it, mock } from "bun:test";
import { act } from "react";
import { asDocumentAssetId } from "@inkade/core";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";

await mock.module("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({
  default: "mock-pdf-worker-url",
}));

await mock.module("pdfjs-dist", () => {
  const fakePage = {
    getViewport: ({ scale }: { readonly scale: number }) => ({
      width: 600 * scale,
      height: 800 * scale,
      transform: [scale, 0, 0, scale, 0, 0],
      clone: () => ({ width: 600 * scale, height: 800 * scale }),
    }),
    render: () => ({ promise: Promise.resolve(), cancel: () => undefined }),
    getTextContent: () => Promise.resolve({ items: [], styles: {} }),
  };
  const fakeDoc = {
    numPages: 1,
    getPage: () => Promise.resolve(fakePage),
    destroy: () => Promise.resolve(),
  };
  class OutputScale {
    readonly sx = 1;
    readonly sy = 1;
    readonly scaled = false;
  }
  class TextLayer {
    render(): Promise<void> {
      return Promise.resolve();
    }
    cancel(): void {
      // no-op
    }
  }
  return {
    GlobalWorkerOptions: { workerSrc: "" },
    OutputScale,
    TextLayer,
    getDocument: () => ({
      promise: Promise.resolve(fakeDoc),
      destroy: () => Promise.resolve(),
    }),
  };
});

const { PdfStudyViewer } = await import("./PdfStudyViewer.tsx");

function findDistillButton(container: HTMLElement): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((el) =>
    (el.textContent ?? "").includes("Distill Page with AI"),
  );
  if (!button) throw new Error("Expected distill button");
  return button;
}

describe("PdfStudyViewer background extraction state", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("renders an info extracting banner and disables AI distill until extraction completes", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const assetId = asDocumentAssetId("ast_pdf_extracting_1");
    const fetchPdfBytes = () => Promise.resolve(new Uint8Array([1, 2, 3]));
    const handle = await renderWithApp(
      <PdfStudyViewer
        annotations={[]}
        assetId={assetId}
        extracting
        fetchPdfBytes={fetchPdfBytes}
        onDistillPage={() => undefined}
      />,
      { container: harness.container },
    );
    try {
      const banner = await waitForCondition(
        () => harness!.container.querySelector<HTMLElement>('[data-testid="pdf-extracting-banner"]'),
        { label: "PDF extracting banner" },
      );
      expect(banner.getAttribute("data-tone")).toBe("info");
      expect(banner.textContent).toContain("PDF preview ready");
      expect(banner.textContent).toContain(
        "Page count and full-text search index are being extracted in the background",
      );

      const disabledDistill = await waitForCondition(
        () => {
          const button = Array.from(
            harness!.container.querySelectorAll<HTMLButtonElement>("button"),
          ).find((el) => (el.textContent ?? "").includes("Distill Page with AI"));
          return button?.disabled ? button : null;
        },
        { label: "disabled distill button" },
      );
      expect(disabledDistill.disabled).toBe(true);
      expect(disabledDistill.getAttribute("title")).toBe(
        "Unavailable until background extraction finishes",
      );

      await handle.rerender(
        <PdfStudyViewer
          annotations={[]}
          assetId={assetId}
          extracting={false}
          fetchPdfBytes={fetchPdfBytes}
          onDistillPage={() => undefined}
        />,
      );
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="pdf-extracting-banner"]') === null,
        { label: "extracting banner removed" },
      );
      const enabledDistill = findDistillButton(harness.container);
      expect(enabledDistill.disabled).toBe(false);
      expect(enabledDistill.getAttribute("title")).toBeNull();

      // Zooming must preserve the same PdfPageCanvas DOM node instead of remounting via scale key.
      const pageBeforeZoom = await waitForCondition(
        () => harness!.container.querySelector<HTMLElement>('[data-pdf-page="1"]'),
        { label: "page 1 before zoom" },
      );
      const zoomInBtn = harness.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Zoom in"]',
      );
      expect(zoomInBtn).not.toBeNull();
      await act(async () => {
        zoomInBtn?.click();
        await Promise.resolve();
      });
      const pageAfterZoom = harness.container.querySelector<HTMLElement>('[data-pdf-page="1"]');
      expect(pageAfterZoom).toBe(pageBeforeZoom);
    } finally {
      await handle.unmount();
    }
  });
});
