import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { InkadeI18nProvider } from "@inkade/i18n";
import { act } from "react";
import {
  createRoot,
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { InlineDocumentTitle } from "./InlineDocumentTitle.tsx";

describe("InlineDocumentTitle unmount & document-switch flush integrity", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("flushes pending debounced title edits on unmount and attributes them to the original documentId on switch", () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const commits: Array<{ title: string; docId: string | undefined; keepalive?: boolean }> = [];
    const container = harness.container;
    const win = harness.window;
    const root = createRoot(container);
    let unmounted = false;

    try {
      act(() => {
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
      act(() => {
        h1!.textContent = "Edited A Before Switch";
        h1!.dispatchEvent(new win.Event("input", { bubbles: true }));
      });

      act(() => {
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
      act(() => {
        h1!.textContent = "Edited B Before PageHide";
        h1!.dispatchEvent(new win.Event("input", { bubbles: true }));
        win.dispatchEvent(new win.Event("beforeunload"));
        win.dispatchEvent(new win.Event("pagehide"));
      });

      expect(commits).toEqual([
        { title: "Edited A Before Switch", docId: "doc_A" },
        { title: "Edited B Before PageHide", docId: "doc_B", keepalive: true },
      ]);

      // Edit B again without blur and unmount (simulating SPA navigation)
      act(() => {
        h1!.textContent = "Edited B Before Unmount";
        h1!.dispatchEvent(new win.Event("input", { bubbles: true }));
      });

      act(() => {
        root.unmount();
        unmounted = true;
      });

      expect(commits).toEqual([
        { title: "Edited A Before Switch", docId: "doc_A" },
        { title: "Edited B Before PageHide", docId: "doc_B", keepalive: true },
        { title: "Edited B Before Unmount", docId: "doc_B" },
      ]);
    } finally {
      if (!unmounted) {
        act(() => {
          root.unmount();
        });
      }
    }
  });
});
