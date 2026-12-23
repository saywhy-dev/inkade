import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { enUS, InkadeI18nProvider } from "@inkade/i18n";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  exportMermaidPng,
  exportMermaidSvg,
  MermaidZoomDialog,
} from "../index.ts";
import * as mermaidTheme from "./mermaid-theme.ts";
import {
  useMermaidDiagramSvg,
  useMermaidSvgAutoFit,
} from "./MermaidZoomView.tsx";
import {
  flushEditorTasks,
  installEditorDomEnv,
  type EditorDomEnv,
} from "../test-utils/dom-env.ts";

function findButtonByText(root: ParentNode, text: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
    btn.textContent?.includes(text),
  );
}

const SAMPLE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60" viewBox="0 0 120 60"><rect width="120" height="60" /></svg>';

describe("MermaidZoomView and helpers", () => {
  let domEnv: EditorDomEnv | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
  });

  afterEach(async () => {
    if (root) {
      const current = root;
      root = null;
      await act(async () => {
        current.unmount();
        await Promise.resolve();
      });
    }
    await flushEditorTasks();
    domEnv?.cleanup();
    domEnv = null;
  });

  it("handles blank and disabled Mermaid charts safely and renders MermaidZoomDialog interactions", async () => {
    const mountRoot = createRoot(domEnv!.container);
    root = mountRoot;
    let latestState: ReturnType<typeof useMermaidDiagramSvg> = { safeSvg: null, error: null };

    function Harness({
      chart,
      enabled,
      open,
      onOpenChange,
    }: {
      chart: string;
      enabled: boolean;
      open: boolean;
      onOpenChange: (next: boolean) => void;
    }): React.ReactElement {
      const ref = React.useRef<HTMLDivElement>(null);
      const state = useMermaidDiagramSvg({
        chart,
        theme: "light",
        enabled,
        errorFallback: "Mermaid failed",
      });
      latestState = state;
      useMermaidSvgAutoFit(ref, SAMPLE_SVG, open);
      return (
        <div>
          <div ref={ref} dangerouslySetInnerHTML={{ __html: SAMPLE_SVG }} />
          <MermaidZoomDialog
            onOpenChange={onOpenChange}
            open={open}
            safeSvg={SAMPLE_SVG}
            theme="light"
          />
        </div>
      );
    }

    const openChanges: boolean[] = [];
    await act(async () => {
      mountRoot.render(
        <InkadeI18nProvider locale="en-US">
          <Harness
            chart="   "
            enabled={false}
            onOpenChange={(next) => openChanges.push(next)}
            open
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    expect(latestState).toEqual({ safeSvg: null, error: null });
    expect(domEnv!.document.body.textContent).toContain(enUS.reader.diagramPreview);
    expect(domEnv!.document.body.textContent).toContain("100%");

    // Zoom in, zoom out, reset
    const zoomInBtn = domEnv!.document.body.querySelector<HTMLButtonElement>(
      `button[aria-label="${enUS.reader.zoomIn}"]`,
    );
    const zoomOutBtn = domEnv!.document.body.querySelector<HTMLButtonElement>(
      `button[aria-label="${enUS.reader.zoomOut}"]`,
    );
    expect(zoomInBtn).not.toBeNull();
    expect(zoomOutBtn).not.toBeNull();

    await act(async () => {
      zoomInBtn!.click();
      await Promise.resolve();
    });
    expect(domEnv!.document.body.textContent).toContain("125%");

    await act(async () => {
      zoomOutBtn!.click();
      await Promise.resolve();
    });
    expect(domEnv!.document.body.textContent).toContain("100%");

    // Pan & wheel zoom on viewport
    const viewport = [...domEnv!.document.body.querySelectorAll<HTMLDivElement>("div")].find((el) =>
      el.className.includes("cursor-grab"),
    );
    expect(viewport).toBeDefined();
    await act(async () => {
      viewport!.dispatchEvent(
        new MouseEvent("pointerdown", { clientX: 10, clientY: 10, bubbles: true }),
      );
      viewport!.dispatchEvent(
        new MouseEvent("pointermove", { clientX: 35, clientY: 25, bubbles: true }),
      );
      viewport!.dispatchEvent(
        new MouseEvent("pointerup", { clientX: 35, clientY: 25, bubbles: true }),
      );
      const wheelEvent = new Event("wheel", { bubbles: true, cancelable: true });
      Object.defineProperty(wheelEvent, "deltaY", { value: -100 });
      viewport!.dispatchEvent(wheelEvent);
      await Promise.resolve();
    });

    await act(async () => {
      findButtonByText(domEnv!.document.body, enUS.reader.resetView)?.click();
      await Promise.resolve();
    });
    expect(domEnv!.document.body.textContent).toContain("100%");

    // Null guards on export helpers + SVG export with stubbed createObjectURL
    exportMermaidSvg(null);
    exportMermaidPng(null, "light");

    const createObjDesc = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
    const revokeObjDesc = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
    const urlsCreated: string[] = [];
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: () => {
        const u = "blob:mermaid-test";
        urlsCreated.push(u);
        return u;
      },
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: () => {},
    });
    try {
      exportMermaidSvg(SAMPLE_SVG);
      expect(urlsCreated.length).toBe(1);
    } finally {
      if (createObjDesc) Object.defineProperty(URL, "createObjectURL", createObjDesc);
      if (revokeObjDesc) Object.defineProperty(URL, "revokeObjectURL", revokeObjDesc);
    }
  });

  it("does not re-run sanitizeMermaidSvg on cache hits", async () => {
    const chart = "graph TD\nCACHE_HIT_SANITIZE-->B";
    const key = mermaidTheme.buildMermaidCacheKey(chart, "light");
    mermaidTheme.setCachedMermaidSvg(key, SAMPLE_SVG);

    const sanitizeSpy = spyOn(mermaidTheme, "sanitizeMermaidSvg");
    const mountRoot = createRoot(domEnv!.container);
    root = mountRoot;
    let latestState: ReturnType<typeof useMermaidDiagramSvg> = { safeSvg: null, error: null };

    function CacheHarness(): React.ReactElement {
      latestState = useMermaidDiagramSvg({
        chart,
        theme: "light",
        enabled: true,
        errorFallback: "Mermaid failed",
      });
      return <div data-svg-len={latestState.safeSvg?.length ?? 0} />;
    }

    try {
      await act(async () => {
        mountRoot.render(<CacheHarness />);
        await Promise.resolve();
      });

      expect(latestState.error).toBeNull();
      expect(latestState.safeSvg).toContain("<svg");
      // Cache entry was already sanitized on write; initial state + effect + return must not re-sanitize.
      expect(sanitizeSpy).toHaveBeenCalledTimes(0);
    } finally {
      sanitizeSpy.mockRestore();
    }
  });

  it("uses computed host canvas background instead of hardcoded #0e1015 when exporting PNG", () => {
    const hostEl = domEnv!.document.createElement("div");
    hostEl.style.setProperty("--background", "#f5efe2");
    domEnv!.document.body.appendChild(hostEl);
    expect(mermaidTheme.resolveMermaidExportBackground("dark", hostEl)).toBe("#f5efe2");

    const fillStyles: string[] = [];
    const canvasProto = domEnv!.window.HTMLCanvasElement.prototype;
    const origGetContextDesc = Object.getOwnPropertyDescriptor(canvasProto, "getContext");
    const origToBlobDesc = Object.getOwnPropertyDescriptor(canvasProto, "toBlob");
    Object.defineProperty(canvasProto, "getContext", {
      configurable: true,
      writable: true,
      value: () => ({
        set fillStyle(val: string) {
          fillStyles.push(val);
        },
        fillRect: () => {},
        drawImage: () => {},
      }),
    });
    Object.defineProperty(canvasProto, "toBlob", {
      configurable: true,
      writable: true,
      value: (cb: (b: Blob | null) => void) => cb(new Blob(["png"], { type: "image/png" })),
    });
    const createObjDesc = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
    const revokeObjDesc = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
    const prevImage = globalThis.Image;
    class FakeImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        this.onload?.();
      }
    }
    globalThis.Image = FakeImage as unknown as typeof Image;
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: () => "blob:mermaid-png-test",
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: () => {},
    });

    try {
      exportMermaidPng(
        SAMPLE_SVG,
        "dark",
        mermaidTheme.resolveMermaidExportBackground("dark", hostEl),
      );
      expect(fillStyles).toEqual(["#f5efe2"]);
    } finally {
      globalThis.Image = prevImage;
      if (origGetContextDesc) Object.defineProperty(canvasProto, "getContext", origGetContextDesc);
      if (origToBlobDesc) Object.defineProperty(canvasProto, "toBlob", origToBlobDesc);
      if (createObjDesc) Object.defineProperty(URL, "createObjectURL", createObjDesc);
      if (revokeObjDesc) Object.defineProperty(URL, "revokeObjectURL", revokeObjDesc);
    }
  });

  it("observes subtree [data-skin] and [data-accent] mutations via probeRef and passes probe to render", async () => {
    const renderCalls: Array<{
      readonly skin?: string | undefined;
      readonly accent?: string | undefined;
      readonly probe?: HTMLElement | null | undefined;
    }> = [];
    const renderSpy = spyOn(mermaidTheme, "renderMermaidDiagram").mockImplementation(
      (_id, _chart, _theme, options) => {
        renderCalls.push({
          skin: options?.skin,
          accent: options?.accent,
          probe: options?.probe ?? null,
        });
        return Promise.resolve(SAMPLE_SVG);
      },
    );
    let capturedProbe: HTMLDivElement | null = null;

    function SkinHarness(): React.ReactElement {
      const hostRef = React.useRef<HTMLDivElement>(null);
      React.useEffect(() => {
        capturedProbe = hostRef.current;
      }, []);
      const state = useMermaidDiagramSvg({
        chart: "graph TD\nMUTATION_SKIN_TEST-->B",
        theme: "light",
        probeRef: hostRef,
        enabled: true,
        errorFallback: "Mermaid failed",
      });
      return <div data-has-svg={String(Boolean(state.safeSvg))} ref={hostRef} />;
    }

    try {
      const boundary = domEnv!.document.createElement("div");
      boundary.setAttribute("data-inkade-skin-boundary", "true");
      boundary.setAttribute("data-skin", "inkade");
      boundary.setAttribute("data-accent", "blue");
      const inner = domEnv!.document.createElement("div");
      boundary.appendChild(inner);
      domEnv!.container.appendChild(boundary);

      const innerRoot = createRoot(inner);
      root = innerRoot;
      await act(async () => {
        innerRoot.render(<SkinHarness />);
        await Promise.resolve();
        await Promise.resolve();
      });

      const deadline1 = Date.now() + 500;
      while (renderCalls.length < 1 && Date.now() < deadline1) {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 10));
        });
      }
      expect(renderCalls.length).toBeGreaterThanOrEqual(1);
      expect(renderCalls[0]?.skin).toBe("inkade");
      expect(renderCalls[0]?.accent).toBe("blue");
      expect(renderCalls[0]?.probe).toBe(capturedProbe);

      const countBeforeSwitch = renderCalls.length;
      await act(async () => {
        boundary.setAttribute("data-skin", "linear");
        boundary.setAttribute("data-accent", "rose");
        await Promise.resolve();
        await Promise.resolve();
      });

      const deadline2 = Date.now() + 500;
      while (renderCalls.length <= countBeforeSwitch && Date.now() < deadline2) {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 10));
        });
      }
      expect(renderCalls.length).toBeGreaterThan(countBeforeSwitch);
      const latest = renderCalls.at(-1);
      expect(latest?.skin).toBe("linear");
      expect(latest?.accent).toBe("rose");
      expect(latest?.probe).toBe(capturedProbe);
    } finally {
      renderSpy.mockRestore();
    }
  });
});
