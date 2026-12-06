import type { ExtractedArticle } from "@inkade/clipper-core/extractor";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { PageTranslate } from "./page-actions.ts";
import { useReaderState } from "./use-reader-state.ts";

function makeFakeArticle(url = "https://example.com/post"): ExtractedArticle {
  return {
    url,
    title: "Reader Title",
    markdown: "# Reader Title\n\nBody",
    excerpt: "Body",
    htmlSnapshot: "<article><p>Body</p></article>",
    cleanHtml: "<article><p>Body</p></article>",
    imageUrls: [],
    meta: { domain: "example.com", schemaTypes: [] },
    variables: {},
    extractor: "dom",
  };
}

function createDomEnvironment() {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "https://example.com/post",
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

describe("@inkade/clipper useReaderState concurrency", () => {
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

  afterAll(() => {
    restoreDom?.();
  });

  test("extracts exactly once under React StrictMode and never invokes extract inside state updater", async () => {
    const env = createDomEnvironment();
    restoreDom = env.restore;
    let extractCalls = 0;
    let resolveArticle!: (article: ExtractedArticle) => void;
    const extractArticle = (): Promise<ExtractedArticle> => {
      extractCalls += 1;
      return new Promise<ExtractedArticle>((resolve) => {
        resolveArticle = resolve;
      });
    };

    let latestState!: ReturnType<typeof useReaderState>;
    const t = ((key: string) => key) as PageTranslate;
    function Harness() {
      latestState = useReaderState({
        pushToast: () => {},
        t,
        extractArticle,
      });
      return null;
    }

    root = createRoot(env.rootEl);
    act(() => {
      root!.render(
        <StrictMode>
          <Harness />
        </StrictMode>,
      );
    });

    act(() => {
      latestState.toggleReader();
    });
    expect(extractCalls).toBe(1);
    expect(latestState.readerOpen).toBe(true);
    expect(latestState.readerLoading).toBe(true);

    await act(async () => {
      resolveArticle(makeFakeArticle());
      await Promise.resolve();
    });
    expect(extractCalls).toBe(1);
    expect(latestState.readerArticle?.title).toBe("Reader Title");
    expect(latestState.readerLoading).toBe(false);
  });

  test("cancels in-flight extraction when reader closes before promise resolves", async () => {
    const env = createDomEnvironment();
    restoreDom = env.restore;
    let resolveStale!: (article: ExtractedArticle) => void;
    const extractArticle = (): Promise<ExtractedArticle> =>
      new Promise<ExtractedArticle>((resolve) => {
        resolveStale = resolve;
      });

    let latestState!: ReturnType<typeof useReaderState>;
    const t = ((key: string) => key) as PageTranslate;
    function Harness() {
      latestState = useReaderState({
        pushToast: () => {},
        t,
        extractArticle,
      });
      return null;
    }

    root = createRoot(env.rootEl);
    act(() => {
      root!.render(<Harness />);
    });

    act(() => {
      latestState.toggleReader();
    });
    expect(latestState.readerOpen).toBe(true);

    act(() => {
      latestState.closeReader();
    });
    expect(latestState.readerOpen).toBe(false);
    expect(latestState.readerLoading).toBe(false);

    await act(async () => {
      resolveStale(makeFakeArticle("https://example.com/stale"));
      await Promise.resolve();
    });
    expect(latestState.readerOpen).toBe(false);
    expect(latestState.readerArticle).toBeNull();
  });
});
