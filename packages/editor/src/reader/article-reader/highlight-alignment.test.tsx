import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  asEntityCommentId,
  asSpaceId,
  asWorkspaceId,
  createNormalizedTextIndex,
  matchHighlightAnchorContextualWithIndex,
  type EntityCommentRecord,
  type ReaderTypographyPrefs,
} from "@inkade/core";
import { initInkadeI18n } from "@inkade/i18n";
import { Editor } from "@tiptap/react";
import { Markdown } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import {
  InkadeHighlightsDecorationExtension,
} from "../../article/extensions/highlights-decoration.ts";
import { installEditorDomEnv } from "../../test-utils/dom-env.ts";
import {
  collectTextSegments,
  resolveRangeTextOffsets,
} from "./reader-dom-helpers.ts";
import { useReaderInteractions } from "./use-reader-interactions.ts";

function makeComment(partial: {
  readonly id: string;
  readonly quote: string;
  readonly prefixContext?: string;
  readonly suffixContext?: string;
}): EntityCommentRecord {
  return {
    id: asEntityCommentId(partial.id),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_default"),
    targetType: "document",
    targetId: "doc_align",
    parentId: null,
    anchorKind: "text_quote",
    color: "amber",
    anchor: {
      quote: partial.quote,
      prefixContext: partial.prefixContext ?? "",
      suffixContext: partial.suffixContext ?? "",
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

describe("Cross-block comment anchor alignment and contextual >=24-char fallback", () => {
  it("aligns block-boundary spacing between Reader collectTextSegments and Editor textBetween", async () => {
    const env = installEditorDomEnv({ locale: "en-US" });
    try {
      const prose = env.document.createElement("div");
      prose.className = "inkade-prose";
      prose.innerHTML =
        "<p>Alpha paragraph ends <strong>here</strong>.</p><p>Bravo paragraph starts now.</p><blockquote><p>Quoted line one.</p><p>Quoted line two.</p></blockquote>";

      const { fullText, segments } = collectTextSegments(prose);
      expect(fullText).toBe(
        "Alpha paragraph ends here. Bravo paragraph starts now. Quoted line one. Quoted line two.",
      );

      const p1StrongText = prose.querySelectorAll("p")[0]!.querySelector("strong")!.firstChild!;
      const p2Text = prose.querySelectorAll("p")[1]!.firstChild!;
      const range = env.document.createRange();
      range.setStart(p1StrongText, 0);
      range.setEnd(p2Text, "Bravo paragraph".length);

      const offsets = resolveRangeTextOffsets(segments, range);
      expect(offsets).not.toBeNull();
      const capturedQuote = fullText.slice(offsets!.start, offsets!.end).trim();
      expect(capturedQuote).toBe("here. Bravo paragraph");

      const editor = new Editor({
        element: env.document.createElement("div"),
        extensions: [
          StarterKit,
          Markdown,
          InkadeHighlightsDecorationExtension.configure({
            getComments: () => [
              makeComment({
                id: "cmt_cross",
                quote: capturedQuote,
                prefixContext: "Alpha paragraph ends ",
                suffixContext: " starts now.",
              }),
            ],
            getActiveCommentId: () => null,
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

      const editorMarks = [...editor.view.dom.querySelectorAll("mark[data-comment-id='cmt_cross']")];
      expect(editorMarks.length).toBeGreaterThanOrEqual(2);
      const joinedEditorText = editorMarks.map((el) => el.textContent ?? "").join("");
      expect(joinedEditorText).toContain("here.");
      expect(joinedEditorText).toContain("Bravo paragraph");
      editor.destroy();
      await Promise.resolve();
    } finally {
      env.cleanup();
    }
  });

  it("prevents >=24-char partial fallback from jumping to unrelated earlier occurrence in both Reader and Editor", async () => {
    const env = installEditorDomEnv({ locale: "en-US" });
    try {
      const container = env.container;
      const root = createRoot(container);

      const sharedEdge = "Shared architectural boundary clause ";
      const md = [
        `Intro section one. ${sharedEdge}remains unchanged in alpha module. End alpha.`,
        "",
        `Target section two. ${sharedEdge}governs strict beta invariants. End beta.`,
      ].join("\n");

      const editedQuote = `${sharedEdge}was rewritten completely beyond recognition`;
      const comments: EntityCommentRecord[] = [
        makeComment({
          id: "cmt_ctx",
          quote: editedQuote,
          prefixContext: "Target section two. ",
          suffixContext: "governs strict beta invariants.",
        }),
      ];

      const idx = createNormalizedTextIndex(md);
      const ctxMatch = matchHighlightAnchorContextualWithIndex(idx, {
        quote: editedQuote,
        prefixContext: comments[0]!.anchor?.prefixContext,
        suffixContext: comments[0]!.anchor?.suffixContext,
      });
      expect(ctxMatch).not.toBeNull();
      expect(md.slice(0, ctxMatch!.start)).toContain("Target section two.");

      const orphanMatch = matchHighlightAnchorContextualWithIndex(idx, {
        quote: editedQuote,
        prefixContext: "Deleted gamma chapter:",
        suffixContext: "completely vanished epilogue.",
      });
      expect(orphanMatch).toBeNull();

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
          comments,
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
      expect(paragraphs[0]!.querySelectorAll("mark[data-comment-id='cmt_ctx']").length).toBe(0);
      expect(paragraphs[1]!.querySelectorAll("mark[data-comment-id='cmt_ctx']").length).toBe(1);

      const editor = new Editor({
        element: env.document.createElement("div"),
        extensions: [
          StarterKit,
          Markdown,
          InkadeHighlightsDecorationExtension.configure({
            getComments: () => comments,
            getActiveCommentId: () => null,
          }),
        ],
        content: md,
        contentType: "markdown",
      });

      const editorParagraphs = editor.view.dom.querySelectorAll("p");
      expect(editorParagraphs[0]!.querySelectorAll("mark[data-comment-id='cmt_ctx']").length).toBe(0);
      expect(editorParagraphs[1]!.querySelectorAll("mark[data-comment-id='cmt_ctx']").length).toBe(1);

      editor.destroy();
      act(() => {
        root.unmount();
      });
      await Promise.resolve();
    } finally {
      env.cleanup();
    }
  });
});
