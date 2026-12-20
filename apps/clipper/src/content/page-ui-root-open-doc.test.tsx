import { afterEach, describe, expect, test } from "bun:test";
import { asDocumentId } from "@inkade/core/clipper-lite";
import { enUS } from "@inkade/i18n";
import { initInkadeI18n } from "@inkade/i18n/clipper";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { installWebExtMock, type InstalledWebExtMock } from "../test-helpers/mock-webext.ts";
import { makeSampleArticle } from "../test-helpers/fixtures.ts";
import { CLIPPER_MESSAGES } from "../shared/runtime-protocol.ts";
import { PageUiRoot, type PageUiControllerHandles } from "./PageUiRoot.tsx";

describe("@inkade/clipper PageUiRoot open-in-Inkade failure reporting", () => {
  let root: Root | null = null;
  let webExt: InstalledWebExtMock | null = null;
  let restoreDom: (() => void) | null = null;

  afterEach(async () => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }
    webExt?.restore();
    webExt = null;
    restoreDom?.();
    restoreDom = null;
  });

  test("reports background channel failure through a pushToast error instead of swallowing it", async () => {
    initInkadeI18n("en-US");
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
      url: "https://example.com/post",
    });
    const savedWindow = globalThis.window;
    const savedDocument = globalThis.document;
    const savedAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined })
      .IS_REACT_ACT_ENVIRONMENT;
    (globalThis as unknown as { window: unknown }).window = dom.window;
    (globalThis as unknown as { document: unknown }).document = dom.window.document;
    (dom.window as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame = (
      cb: FrameRequestCallback,
    ) => setTimeout(() => cb(Date.now()), 0);
    (dom.window as unknown as { cancelAnimationFrame: unknown }).cancelAnimationFrame = (
      id: number,
    ) => clearTimeout(id);
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
      true;
    restoreDom = () => {
      (globalThis as unknown as { window: unknown }).window = savedWindow;
      (globalThis as unknown as { document: unknown }).document = savedDocument;
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
        savedAct;
      dom.window.close();
    };

    const host = dom.window.document.createElement("div");
    dom.window.document.body.appendChild(host);
    const shadowRoot = host.attachShadow({ mode: "open" });
    const rootEl = dom.window.document.getElementById("root")!;

    webExt = installWebExtMock({
      runtimeSendMessage: (message) => {
        const type = (message as { readonly type?: unknown }).type;
        if (type === CLIPPER_MESSAGES.uiExtractForReader) {
          return Promise.resolve({ ok: true, article: makeSampleArticle() });
        }
        if (type === CLIPPER_MESSAGES.uiOpenDoc) {
          return Promise.reject(new Error("Receiving end does not exist"));
        }
        return Promise.resolve({ ok: true });
      },
    });

    let handles: PageUiControllerHandles | null = null;
    root = createRoot(rootEl);
    act(() => {
      root?.render(
        <PageUiRoot
          shadowRoot={shadowRoot}
          initialFloatingToolbar={false}
          initialHighlightColor="amber"
          initialReaderTheme="light"
          initialReaderFontSize={16}
          initialReaderFontFamily="sans"
          initialReaderLineHeight="standard"
          initialReaderWidth="default"
          initialSurfaceTheme="light"
          initialAccentPreset="mono"
          initialDisabledToolbarDomains={[]}
          onBindHandles={(next) => {
            handles = next;
          }}
        />,
      );
    });

    act(() => {
      handles?.setHighlightsState(asDocumentId("doc_open_1"), []);
      handles?.toggleReader();
    });
    const deadline = Date.now() + 2_000;
    while (!rootEl.textContent?.includes(enUS.clipper.readerSavedOpenBtn)) {
      if (Date.now() > deadline) throw new Error("Reader overlay did not open in time");
      await act(async () => {
        await Promise.resolve();
      });
    }

    const openBtn = Array.from(rootEl.querySelectorAll("button")).find((button) =>
      (button.textContent ?? "").includes(enUS.clipper.readerSavedOpenBtn),
    );
    expect(openBtn).toBeTruthy();
    await act(async () => {
      openBtn!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    expect(rootEl.textContent).toContain("Could not open in Inkade: Unknown error");
    expect(rootEl.textContent).not.toContain("Receiving end does not exist");

    webExt.restore();
    webExt = installWebExtMock({
      runtimeSendMessage: (message) => {
        const type = (message as { readonly type?: unknown }).type;
        if (type === CLIPPER_MESSAGES.uiOpenDoc) {
          return Promise.reject(Object.assign(new Error("Request timed out"), { name: "TimeoutError" }));
        }
        return Promise.resolve({ ok: true });
      },
    });
    await act(async () => {
      openBtn!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(rootEl.textContent).toContain(enUS.clipper.errorTimeout);
    expect(rootEl.textContent).not.toContain("TIMEOUT");
  });
});
