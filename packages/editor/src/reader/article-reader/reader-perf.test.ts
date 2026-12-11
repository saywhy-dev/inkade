import { describe, expect, it } from "bun:test";
import * as core from "@inkade/core";
import {
  asEntityCommentId,
  asSpaceId,
  asWorkspaceId,
  type EntityCommentRecord,
  type ReaderTypographyPrefs,
} from "@inkade/core";
import React, { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { installEditorDomEnv } from "../../test-utils/dom-env.ts";
import { collectTextSegments, unwrapInkadeMarks, wrapTextRangeWithMark } from "./reader-dom-helpers.ts";
import { useReaderInteractions } from "./use-reader-interactions.ts";

describe("Reader NormalizedTextIndex, zero-normalize unwrap, and primitive prefs deps", () => {
  it("reuses NormalizedTextIndex for 50 comments across a 50KB document significantly faster than baseline", () => {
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

    const tBase0 = performance.now();
    const baselineResults = anchors.map((a) => core.matchHighlightAnchor(largeDoc, a));
    const baselineMs = performance.now() - tBase0;

    const tIdx0 = performance.now();
    const index = createNormalizedTextIndex!(largeDoc);
    const indexedResults = anchors.map((a) => matchHighlightAnchorWithIndex!(index, a));
    const indexedMs = performance.now() - tIdx0;

    console.log(
      `[reader-perf] 50 comments x 50KB doc: baseline=${baselineMs.toFixed(2)}ms indexed=${indexedMs.toFixed(2)}ms`,
    );

    expect(indexedResults).toEqual(baselineResults);
    expect(indexedResults.every((r) => r !== null)).toBe(true);
    expect(indexedMs).toBeLessThan(baselineMs);
  });

  it("unwraps dynamic marks without calling parent.normalize() and preserves React-adjacent Text nodes", () => {
    const env = installEditorDomEnv();
    try {
      const p = env.document.createElement("p");
      const reactTextA = env.document.createTextNode("Alpha ");
      const reactTextB = env.document.createTextNode("Bravo Charlie Delta");
      p.append(reactTextA, reactTextB);

      let normalizeCalls = 0;
      const origNormalize = p.normalize.bind(p);
      p.normalize = () => {
        normalizeCalls += 1;
        origNormalize();
      };

      const { segments } = collectTextSegments(p);
      wrapTextRangeWithMark(segments, 12, 19, {
        "data-comment-id": "cmt_1",
        "data-highlight-id": "cmt_1",
        "data-color": "amber",
      });
      expect(p.querySelectorAll("mark[data-inkade-dynamic-mark]").length).toBe(1);

      unwrapInkadeMarks(p);

      expect(normalizeCalls).toBe(0);
      expect(p.querySelectorAll("mark[data-inkade-dynamic-mark]").length).toBe(0);
      expect(reactTextA.parentNode).toBe(p);
      expect(reactTextB.parentNode).toBe(p);
      expect(p.textContent).toBe("Alpha Bravo Charlie Delta");
      expect(reactTextA.nodeValue).toBe("Alpha ");
      expect(reactTextB.nodeValue).toBe("Bravo Charlie Delta");
    } finally {
      env.cleanup();
    }
  });

  it("preserves rendered comment mark range and DOM node identity when prefs object identity changes with identical values", () => {
    const env = installEditorDomEnv();
    try {
      const root = createRoot(env.container);

      const comments: EntityCommentRecord[] = [
        {
          id: asEntityCommentId("cmt_1"),
          workspaceId: asWorkspaceId("ws_default"),
          spaceId: asSpaceId("spc_default"),
          targetType: "document",
          targetId: "doc_1",
          parentId: null,
          anchorKind: "text_quote",
          color: "amber",
          anchor: {
            quote: "highlighted phrase",
            prefixContext: "This is a ",
            suffixContext: " inside prose.",
          },
          bodyMarkdown: "",
          status: "open",
          trustTier: "owner_authored",
          authorType: "human",
          authorId: "usr_1",
          authorName: "Owner",
          bindingId: null,
          wakeEventId: null,
          sentToAgentAt: null,
          resolvedAt: null,
          resolvedByType: null,
          version: 1,
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
          deletedAt: null,
        },
      ];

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
          comments,
          bindings: EMPTY_BINDINGS,
          prefs,
          enableKeyboardNav: false,
          rootRef,
          proseRef,
          progressBarRef,
        });

        return React.createElement(
          "div",
          { ref: rootRef },
          React.createElement("div", { ref: progressBarRef }),
          React.createElement(
            "div",
            { ref: proseRef, "data-testid": "reader-prose" },
            React.createElement("p", null, "This is a highlighted phrase inside prose."),
          ),
        );
      }

      try {
        act(() => {
          root.render(
            React.createElement(ReaderHarness, {
              prefs: { fontFamily: "sans", fontSize: "base", measure: "72ch", paper: "default" },
            }),
          );
        });

        const prose = env.container.querySelector('[data-testid="reader-prose"]')!;
        const marksBefore = Array.from(prose.querySelectorAll("mark[data-inkade-dynamic-mark]"));
        expect(marksBefore).toHaveLength(1);
        const markBefore = marksBefore[0]!;
        expect(markBefore.textContent).toBe("highlighted phrase");
        expect(markBefore.getAttribute("data-comment-id")).toBe("cmt_1");
        expect(markBefore.getAttribute("data-color")).toBe("amber");
        expect(prose.textContent).toBe("This is a highlighted phrase inside prose.");

        act(() => {
          root.render(
            React.createElement(ReaderHarness, {
              prefs: { fontFamily: "sans", fontSize: "base", measure: "72ch", paper: "default" },
            }),
          );
        });

        const marksAfter = Array.from(prose.querySelectorAll("mark[data-inkade-dynamic-mark]"));
        expect(marksAfter).toHaveLength(1);
        expect(marksAfter[0]).toBe(markBefore);
        expect(marksAfter[0]?.textContent).toBe("highlighted phrase");
        expect(prose.textContent).toBe("This is a highlighted phrase inside prose.");
      } finally {
        act(() => {
          root.unmount();
        });
      }
    } finally {
      env.cleanup();
    }
  });
});
