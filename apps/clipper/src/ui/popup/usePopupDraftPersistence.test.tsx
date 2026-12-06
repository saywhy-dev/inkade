import { afterEach, describe, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { PopupDraft } from "../../shared/storage/types.ts";
import { usePopupDraftPersistence } from "./usePopupDraftPersistence.ts";

function setupDom() {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "https://example.com/",
  });
  const savedWindow = globalThis.window;
  const savedDocument = globalThis.document;
  const savedAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined })
    .IS_REACT_ACT_ENVIRONMENT;

  (globalThis as unknown as { window: unknown }).window = dom.window;
  (globalThis as unknown as { document: unknown }).document = dom.window.document;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
    true;

  return {
    rootEl: dom.window.document.getElementById("root")!,
    restore: () => {
      (globalThis as unknown as { window: unknown }).window = savedWindow;
      (globalThis as unknown as { document: unknown }).document = savedDocument;
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
        savedAct;
      dom.window.close();
    },
  };
}

describe("@inkade/clipper usePopupDraftPersistence debounce cancellation", () => {
  let root: Root | null = null;
  let restoreDom: (() => void) | null = null;

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    restoreDom?.();
    restoreDom = null;
  });

  test("discardDraft cancels pending debounced save so cleared draft is never ghost-persisted", async () => {
    const env = setupDom();
    restoreDom = env.restore;
    const saved: Array<Omit<PopupDraft, "savedAt">> = [];
    let clearedCount = 0;

    let api!: ReturnType<typeof usePopupDraftPersistence>;
    function Harness({ title }: { readonly title: string }) {
      api = usePopupDraftPersistence({
        enabled: true,
        url: "https://example.com/article",
        title,
        tagsList: ["alpha"],
        spaceId: "",
        highlightNote: "",
        aiSummaryText: "",
        personalNote: "",
        bodyOverride: "",
        saveDraft: (draft) => {
          saved.push(draft);
          return Promise.resolve();
        },
        clearDraft: () => {
          clearedCount += 1;
          return Promise.resolve();
        },
      });
      return null;
    }

    root = createRoot(env.rootEl);
    act(() => {
      root!.render(<Harness title="Draft v1" />);
    });

    // Clear draft immediately before the 350ms debounce fires.
    act(() => {
      api.discardDraft();
    });
    expect(clearedCount).toBe(1);

    await new Promise((resolve) => setTimeout(resolve, 420));
    expect(saved).toHaveLength(0);

    // Editing again after discard resumes draft saving cleanly.
    act(() => {
      api.resumeDraftSaving();
      root!.render(<Harness title="Draft v2" />);
    });
    await new Promise((resolve) => setTimeout(resolve, 420));
    expect(saved).toHaveLength(1);
    expect(saved[0]?.title).toBe("Draft v2");
  });

  test("unmounting flushes pending unsaved draft immediately without data loss", async () => {
    const env = setupDom();
    restoreDom = env.restore;
    const saved: Array<Omit<PopupDraft, "savedAt">> = [];

    function Harness({ title }: { readonly title: string }) {
      usePopupDraftPersistence({
        enabled: true,
        url: "https://example.com/article",
        title,
        tagsList: [],
        spaceId: "",
        highlightNote: "",
        aiSummaryText: "",
        personalNote: "Unsaved note before close",
        bodyOverride: "",
        saveDraft: (draft) => {
          saved.push(draft);
          return Promise.resolve();
        },
        clearDraft: () => Promise.resolve(),
      });
      return null;
    }

    root = createRoot(env.rootEl);
    act(() => {
      root!.render(<Harness title="Unsaved before unmount" />);
    });
    act(() => {
      root!.unmount();
    });
    root = null;

    await new Promise((resolve) => setTimeout(resolve, 420));
    expect(saved).toHaveLength(1);
    expect(saved[0]?.title).toBe("Unsaved before unmount");
    expect(saved[0]?.personalNote).toBe("Unsaved note before close");
  });
});
