import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asHighlightId,
  asWorkspaceId,
  createNormalizedTextIndex,
  matchHighlightAnchorContextualWithIndex,
  type DocumentHighlight,
  type ReaderTypographyPrefs,
} from "@inkade/core";
import { initInkadeI18n } from "@inkade/i18n";
import { Editor } from "@tiptap/react";
import { Markdown } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { JSDOM } from "jsdom";
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import {
  InkadeHighlightsDecorationExtension,
} from "../../article/extensions/highlights-decoration.ts";
import {
  collectTextSegments,
  resolveRangeTextOffsets,
} from "./reader-dom-helpers.ts";
import { useReaderInteractions } from "./use-reader-interactions.ts";

function installDomEnv() {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "http://localhost/",
    pretendToBeVisual: true,
  });
  const win = dom.window;
  const prev = {
    IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    Node: globalThis.Node,
    Element: globalThis.Element,
    HTMLElement: globalThis.HTMLElement,
    Text: globalThis.Text,
    Range: globalThis.Range,
    NodeFilter: globalThis.NodeFilter,
    DOMParser: globalThis.DOMParser,
    getComputedStyle: globalThis.getComputedStyle,
  };
  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true,
    window: win,
    document: win.document,
    navigator: win.navigator,
    Node: win.Node,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    Text: win.Text,
    Range: win.Range,
    NodeFilter: win.NodeFilter,
    DOMParser: win.DOMParser,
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

function makeHighlight(partial: {
  readonly id: string;
  readonly quote: string;
  readonly prefixContext?: string;
  readonly suffixContext?: string;
}): DocumentHighlight {
  return {
    id: asHighlightId(partial.id),
    workspaceId: asWorkspaceId("ws_default"),
    documentId: asDocumentId("doc_align"),
    quote: partial.quote,
    prefixContext: partial.prefixContext ?? "",
    suffixContext: partial.suffixContext ?? "",
    color: "amber",
    noteMarkdown: "",
    status: "open",
    bindingId: null,
    resolvedAt: null,
    resolvedByType: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

const DEFAULT_PREFS: ReaderTypographyPrefs = {
  fontFamily: "sans",
  fontSize: "base",
  measure: "72ch",
  paper: "default",
};

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

describe("Cross-block highlight alignment and contextual >=24-char fallback", () => {
  it("aligns block-boundary spacing between Reader collectTextSegments and Editor textBetween", async () => {
    const env = installDomEnv();
    try {
      const prose = env.dom.window.document.createElement("div");
      prose.className = "inkade-prose";
      prose.innerHTML =
        "<p>Alpha paragraph ends <strong>here</strong>.</p><p>Bravo paragraph starts now.</p><blockquote><p>Quoted line one.</p><p>Quoted line two.</p></blockquote>";

      const { fullText, segments } = collectTextSegments(prose);
      expect(fullText).toBe(
        "Alpha paragraph ends here. Bravo paragraph starts now. Quoted line one. Quoted line two.",
      );

      // Selection spanning across two paragraphs resolves aligned quote + prefix/suffix
      const p1StrongText = prose.querySelectorAll("p")[0]!.querySelector("strong")!.firstChild!;
      const p2Text = prose.querySelectorAll("p")[1]!.firstChild!;
      const range = env.dom.window.document.createRange();
      range.setStart(p1StrongText, 0);
      range.setEnd(p2Text, "Bravo paragraph".length);

      const offsets = resolveRangeTextOffsets(segments, range);
      expect(offsets).not.toBeNull();
      const capturedQuote = fullText.slice(offsets!.start, offsets!.end).trim();
      expect(capturedQuote).toBe("here. Bravo paragraph");

      // Editor ProseMirror doc produces the identical normalized match across blocks
      const editor = new Editor({
        element: env.dom.window.document.createElement("div"),
        extensions: [
          StarterKit,
          Markdown,
          InkadeHighlightsDecorationExtension.configure({
            getHighlights: () => [
              makeHighlight({
                id: "hl_cross",
                quote: capturedQuote,
                prefixContext: "Alpha paragraph ends ",
                suffixContext: " starts now.",
              }),
            ],
            getActiveHighlightId: () => null,
          }),
        ],
        content: [
          "Alpha paragraph ends **here**.",
          "",
          "Bravo paragraph starts now.",
          "",
          "> Quoted line one.",
          ">",
          "> Quoted line two.",
        ].join("\n"),
        contentType: "markdown",
      });

      const editorMarks = [...editor.view.dom.querySelectorAll("mark[data-highlight-id='hl_cross']")];
      expect(editorMarks.length).toBeGreaterThanOrEqual(2);
      const joinedEditorText = editorMarks.map((el) => el.textContent ?? "").join("");
      expect(joinedEditorText).toContain("here.");
      expect(joinedEditorText).toContain("Bravo paragraph");
      editor.destroy();
      await Promise.resolve();
    } finally {
      env.restore();
    }
  });

  it("prevents >=24-char partial fallback from jumping to unrelated earlier occurrence in both Reader and Editor", async () => {
    const env = installDomEnv();
    try {
      const container = env.dom.window.document.getElementById("root")!;
      const root = createRoot(container);

      const sharedEdge = "Shared architectural boundary clause ";
      const md = [
        `Intro section one. ${sharedEdge}remains unchanged in alpha module. End alpha.`,
        "",
        `Target section two. ${sharedEdge}governs strict beta invariants. End beta.`,
      ].join("\n");

      // Simulate middle/tail edit on a >=24-char quote anchored specifically in section two
      const editedQuote = `${sharedEdge}was rewritten completely beyond recognition`;
      const highlights: DocumentHighlight[] = [
        makeHighlight({
          id: "hl_ctx",
          quote: editedQuote,
          prefixContext: "Target section two. ",
          suffixContext: "governs strict beta invariants.",
        }),
      ];

      // 1. Direct index check confirms contextual fallback picks section two, not section one
      const idx = createNormalizedTextIndex(md);
      const ctxMatch = matchHighlightAnchorContextualWithIndex(idx, {
        quote: editedQuote,
        prefixContext: highlights[0]!.prefixContext,
        suffixContext: highlights[0]!.suffixContext,
      });
      expect(ctxMatch).not.toBeNull();
      expect(md.slice(0, ctxMatch!.start)).toContain("Target section two.");

      // 2. When context points to an unrecoverable deleted section, it returns null instead of jumping to alpha
      const orphanMatch = matchHighlightAnchorContextualWithIndex(idx, {
        quote: editedQuote,
        prefixContext: "Deleted gamma chapter:",
        suffixContext: "completely vanished epilogue.",
      });
      expect(orphanMatch).toBeNull();

      // 3. Reader useReaderInteractions places the dynamic <mark> on section two, never section one
      function ReaderContextualHarness() {
        const rootRef = useRef<HTMLDivElement | null>(null);
        const proseRef = useRef<HTMLDivElement | null>(null);
        const progressBarRef = useRef<HTMLDivElement | null>(null);

        useReaderInteractions({
          docId: "doc_ctx",
          docTitle: "Contextual Test",
          contentMarkdown: md,
          renderedMarkdown: md,
          toc: [],
          showToc: false,
          highlights,
          bindings: [],
          prefs: DEFAULT_PREFS,
          enableKeyboardNav: false,
          rootRef,
          proseRef,
          progressBarRef,
        });

        return (
          <div ref={rootRef}>
            <div ref={progressBarRef} />
            <div className="inkade-prose" ref={proseRef}>
              <p>{`Intro section one. ${sharedEdge}remains unchanged in alpha module. End alpha.`}</p>
              <p>{`Target section two. ${sharedEdge}governs strict beta invariants. End beta.`}</p>
            </div>
          </div>
        );
      }

      act(() => {
        root.render(<ReaderContextualHarness />);
      });

      const paragraphs = container.querySelectorAll("p");
      expect(paragraphs[0]!.querySelectorAll("mark[data-highlight-id='hl_ctx']").length).toBe(0);
      expect(paragraphs[1]!.querySelectorAll("mark[data-highlight-id='hl_ctx']").length).toBe(1);

      // 4. Editor InkadeHighlightsDecorationExtension also decorates section two, never section one
      const editor = new Editor({
        element: env.dom.window.document.createElement("div"),
        extensions: [
          StarterKit,
          Markdown,
          InkadeHighlightsDecorationExtension.configure({
            getHighlights: () => highlights,
            getActiveHighlightId: () => null,
          }),
        ],
        content: md,
        contentType: "markdown",
      });

      const editorParagraphs = editor.view.dom.querySelectorAll("p");
      expect(editorParagraphs[0]!.querySelectorAll("mark[data-highlight-id='hl_ctx']").length).toBe(0);
      expect(editorParagraphs[1]!.querySelectorAll("mark[data-highlight-id='hl_ctx']").length).toBe(1);

      editor.destroy();
      act(() => {
        root.unmount();
      });
      await Promise.resolve();
    } finally {
      env.restore();
    }
  });
});
