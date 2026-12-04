import { describe, expect, it } from "bun:test";
import * as core from "@inkade/core";
import {
  asDocumentId,
  asHighlightId,
  asWorkspaceId,
  type DocumentHighlight,
  type ReaderTypographyPrefs,
} from "@inkade/core";
import { JSDOM } from "jsdom";
import React, { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { collectTextSegments, unwrapInkadeMarks, wrapTextRangeWithMark } from "./reader-dom-helpers.ts";
import { useReaderInteractions } from "./use-reader-interactions.ts";

function installDomEnv() {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "http://localhost/",
  });
  const win = dom.window;
  const prev = {
    IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
    window: globalThis.window,
    document: globalThis.document,
    Node: globalThis.Node,
    Element: globalThis.Element,
    HTMLElement: globalThis.HTMLElement,
    Text: globalThis.Text,
    Range: globalThis.Range,
    NodeFilter: globalThis.NodeFilter,
    getComputedStyle: globalThis.getComputedStyle,
  };
  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true,
    window: win,
    document: win.document,
    Node: win.Node,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    Text: win.Text,
    Range: win.Range,
    NodeFilter: win.NodeFilter,
    getComputedStyle: win.getComputedStyle.bind(win),
  });
  return {
    dom,
    restore: () => {
      Object.assign(globalThis, prev);
      win.close();
    },
  };
}

describe("Reader NormalizedTextIndex, zero-normalize unwrap, and primitive prefs deps", () => {
  it("reuses NormalizedTextIndex for 50 highlights across a 50KB document significantly faster than baseline", () => {
    const createNormalizedTextIndex = (
      core as unknown as {
        createNormalizedTextIndex?: (text: string) => unknown;
      }
    ).createNormalizedTextIndex;
    const matchHighlightAnchorWithIndex = (
      core as unknown as {
        matchHighlightAnchorWithIndex?: (
          index: unknown,
          anchor: core.AnchorSpec,
        ) => core.AnchorMatchResult | null;
      }
    ).matchHighlightAnchorWithIndex;

    expect(typeof createNormalizedTextIndex).toBe("function");
    expect(typeof matchHighlightAnchorWithIndex).toBe("function");

    const paragraph =
      "Inkade dual-engine editor preserves **stable** `nodeId` anchors across `whitespace`   and   formatting boundaries. ";
    const repeats = Math.ceil(51_200 / paragraph.length);
    const largeDoc = Array.from(
      { length: repeats },
      (_, idx) => `Section ${idx}: ${paragraph}`,
    ).join("\n\n");

    const anchors: core.AnchorSpec[] = Array.from({ length: 50 }, (_, idx) => ({
      quote: `section ${idx * 3}: inkade dual-engine editor preserves stable nodeid anchors`,
      prefixContext: idx === 0 ? "" : "boundaries.",
      suffixContext: "across whitespace",
    }));

    // Baseline: 50x matchHighlightAnchor without cached index
    const tBase0 = performance.now();
    const baselineResults = anchors.map((a) => core.matchHighlightAnchor(largeDoc, a));
    const baselineMs = performance.now() - tBase0;

    // Indexed: build index once and reuse 50x
    const tIdx0 = performance.now();
    const index = createNormalizedTextIndex!(largeDoc);
    const indexedResults = anchors.map((a) => matchHighlightAnchorWithIndex!(index, a));
    const indexedMs = performance.now() - tIdx0;

    console.log(
      `[reader-perf] 50 highlights x 50KB doc: baseline=${baselineMs.toFixed(2)}ms indexed=${indexedMs.toFixed(2)}ms`,
    );

    expect(indexedResults).toEqual(baselineResults);
    expect(indexedResults.every((r) => r !== null)).toBe(true);
    expect(indexedMs).toBeLessThan(baselineMs);
  });

  it("unwraps dynamic marks without calling parent.normalize() and preserves React-adjacent Text nodes", () => {
    const env = installDomEnv();
    try {
      const p = env.dom.window.document.createElement("p");
      const reactTextA = env.dom.window.document.createTextNode("Alpha ");
      const reactTextB = env.dom.window.document.createTextNode("Bravo Charlie Delta");
      p.append(reactTextA, reactTextB);

      let normalizeCalls = 0;
      const origNormalize = p.normalize.bind(p);
      p.normalize = () => {
        normalizeCalls += 1;
        origNormalize();
      };

      const { segments } = collectTextSegments(p);
      wrapTextRangeWithMark(segments, 12, 19, {
        "data-highlight-id": "hl_1",
        "data-color": "amber",
      });
      expect(p.querySelectorAll("mark[data-inkade-dynamic-mark]").length).toBe(1);

      unwrapInkadeMarks(p);

      expect(normalizeCalls).toBe(0);
      expect(p.querySelectorAll("mark[data-inkade-dynamic-mark]").length).toBe(0);
      // Both React-managed Text nodes remain connected and unmerged
      expect(reactTextA.parentNode).toBe(p);
      expect(reactTextB.parentNode).toBe(p);
      expect(p.textContent).toBe("Alpha Bravo Charlie Delta");
      expect(reactTextA.nodeValue).toBe("Alpha ");
      expect(reactTextB.nodeValue).toBe("Bravo Charlie Delta");
    } finally {
      env.restore();
    }
  });

  it("does not re-run highlight DOM marking when prefs object identity changes with identical values", () => {
    const env = installDomEnv();
    try {
      const container = env.dom.window.document.getElementById("root")!;
      const root = createRoot(container);

      const highlights: DocumentHighlight[] = [
        {
          id: asHighlightId("hl_1"),
          workspaceId: asWorkspaceId("ws_default"),
          documentId: asDocumentId("doc_1"),
          quote: "highlighted phrase",
          prefixContext: "This is a ",
          suffixContext: " inside prose.",
          color: "amber",
          noteMarkdown: "",
          status: "open",
          bindingId: null,
          resolvedAt: null,
          resolvedByType: null,
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      ];

      let wrapQueryCount = 0;

      const EMPTY_BINDINGS: readonly core.AdeThreadBinding[] = [];

      function ReaderHarness({ prefs }: { readonly prefs: ReaderTypographyPrefs }) {
        const rootRef = useRef<HTMLDivElement | null>(null);
        const proseRef = useRef<HTMLDivElement | null>(null);
        const progressBarRef = useRef<HTMLDivElement | null>(null);

        useReaderInteractions({
          docId: "doc_1",
          docTitle: "Doc",
          contentMarkdown: "This is a highlighted phrase inside prose.",
          renderedMarkdown: "This is a highlighted phrase inside prose.",
          toc: [],
          showToc: false,
          highlights,
          bindings: EMPTY_BINDINGS,
          prefs,
          enableKeyboardNav: false,
          rootRef,
          proseRef,
          progressBarRef,
        });

        const attachProseRef = React.useCallback((el: HTMLDivElement | null) => {
          if (el && proseRef.current !== el) {
            const origQSA = el.querySelectorAll.bind(el);
            el.querySelectorAll = (selector: string) => {
              if (selector.includes("data-inkade-dynamic-mark")) {
                wrapQueryCount += 1;
              }
              return origQSA(selector);
            };
          }
          proseRef.current = el;
        }, []);

        return React.createElement(
          "div",
          { ref: rootRef },
          React.createElement("div", { ref: progressBarRef }),
          React.createElement(
            "div",
            { ref: attachProseRef },
            React.createElement("p", null, "This is a highlighted phrase inside prose."),
          ),
        );
      }

      act(() => {
        root.render(
          React.createElement(ReaderHarness, {
            prefs: { fontFamily: "sans", fontSize: "base", measure: "72ch", paper: "default" },
          }),
        );
      });
      const initialWrapCount = wrapQueryCount;
      expect(initialWrapCount).toBeGreaterThan(0);

      // Re-render with a fresh prefs object carrying the exact same primitive values
      act(() => {
        root.render(
          React.createElement(ReaderHarness, {
            prefs: { fontFamily: "sans", fontSize: "base", measure: "72ch", paper: "default" },
          }),
        );
      });

      expect(wrapQueryCount).toBe(initialWrapCount);

      act(() => {
        root.unmount();
      });
    } finally {
      env.restore();
    }
  });
});
