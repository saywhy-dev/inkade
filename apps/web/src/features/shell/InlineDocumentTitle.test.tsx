import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { initInkadeI18n, InkadeI18nProvider } from "@inkade/i18n";
import { JSDOM } from "jsdom";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { InlineDocumentTitle } from "./InlineDocumentTitle.tsx";

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

describe("InlineDocumentTitle unmount & document-switch flush integrity", () => {
  it("flushes pending debounced title edits on unmount and attributes them to the original documentId on switch", async () => {
    const dom = new JSDOM("<!doctype html><body><div id='root'></div></body>");
    const prevGlobals = {
      window: globalThis.window,
      document: globalThis.document,
      Node: globalThis.Node,
      Element: globalThis.Element,
      HTMLElement: globalThis.HTMLElement,
      Event: globalThis.Event,
    };
    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      Node: dom.window.Node,
      Element: dom.window.Element,
      HTMLElement: dom.window.HTMLElement,
      Event: dom.window.Event,
    });

    const commits: Array<{ title: string; docId: string | undefined; keepalive?: boolean }> = [];
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);

    try {
      flushSync(() => {
        root.render(
          <InkadeI18nProvider>
            <InlineDocumentTitle
              documentId="doc_A"
              onCommitTitle={(title, docId, options) =>
                commits.push({
                  title,
                  docId,
                  ...(options?.keepalive ? { keepalive: true } : {}),
                })
              }
              title="Original A"
            />
          </InkadeI18nProvider>,
        );
      });

      const h1 = container.querySelector<HTMLElement>('[data-testid="document-inline-title"]');
      expect(h1?.textContent).toBe("Original A");

      // Edit without blur and immediately switch documentId (well inside 750ms debounce)
      h1!.textContent = "Edited A Before Switch";
      h1!.dispatchEvent(new dom.window.Event("input", { bubbles: true }));

      flushSync(() => {
        root.render(
          <InkadeI18nProvider>
            <InlineDocumentTitle
              documentId="doc_B"
              onCommitTitle={(title, docId, options) =>
                commits.push({
                  title,
                  docId,
                  ...(options?.keepalive ? { keepalive: true } : {}),
                })
              }
              title="Original B"
            />
          </InkadeI18nProvider>,
        );
      });

      expect(commits).toEqual([{ title: "Edited A Before Switch", docId: "doc_A" }]);
      expect(h1?.textContent).toBe("Original B");

      // Edit B without blur and trigger beforeunload + pagehide (idempotent unload flush)
      h1!.textContent = "Edited B Before PageHide";
      h1!.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      dom.window.dispatchEvent(new dom.window.Event("beforeunload"));
      dom.window.dispatchEvent(new dom.window.Event("pagehide"));

      expect(commits).toEqual([
        { title: "Edited A Before Switch", docId: "doc_A" },
        { title: "Edited B Before PageHide", docId: "doc_B", keepalive: true },
      ]);

      // Edit B again without blur and unmount (simulating SPA navigation)
      h1!.textContent = "Edited B Before Unmount";
      h1!.dispatchEvent(new dom.window.Event("input", { bubbles: true }));

      flushSync(() => {
        root.unmount();
      });

      expect(commits).toEqual([
        { title: "Edited A Before Switch", docId: "doc_A" },
        { title: "Edited B Before PageHide", docId: "doc_B", keepalive: true },
        { title: "Edited B Before Unmount", docId: "doc_B" },
      ]);
      await new Promise((resolve) => setTimeout(resolve, 10));
    } finally {
      Object.assign(globalThis, prevGlobals);
      dom.window.close();
    }
  });
});
