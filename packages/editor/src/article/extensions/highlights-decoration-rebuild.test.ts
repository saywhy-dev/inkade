import { afterAll, beforeAll, describe, expect, it, mock } from "bun:test";
import { initInkadeI18n } from "@inkade/i18n";
import { Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import type { DocumentHighlight, HighlightId } from "@inkade/core";
import { installEditorDomEnv, type EditorDomEnv } from "../../test-utils/dom-env.ts";

/**
 * Every full `buildHighlightDecorations` pass starts with `createNormalizedTextIndex`, so counting
 * that call is a precise proxy for "did a keystroke rebuild the whole highlight index?".
 */
let textIndexBuilds = 0;

// Snapshot the real module before replacing it: reading the live namespace binding after
// `mock.module` resolves back to the mock and recurses.
const coreSnapshot = { ...(await import("@inkade/core")) };
const realCreateNormalizedTextIndex = coreSnapshot.createNormalizedTextIndex;
await mock.module("@inkade/core", () => ({
  ...coreSnapshot,
  createNormalizedTextIndex: ((text: string) => {
    textIndexBuilds += 1;
    return realCreateNormalizedTextIndex(text);
  }) as typeof realCreateNormalizedTextIndex,
}));

const { inkadeHighlightsDecorationKey, InkadeHighlightsDecorationExtension, REFRESH_HIGHLIGHT_DECORATIONS_META } =
  await import("./highlights-decoration.ts");

function makeHighlight(index: number): DocumentHighlight {
  return {
    id: `hl_${index}` as HighlightId,
    documentId: "doc_highlight" as DocumentHighlight["documentId"],
    workspaceId: "ws_highlight" as DocumentHighlight["workspaceId"],
    anchorKind: "quote",
    color: "amber",
    quote: `anchored clause ${index}`,
    prefixContext: "",
    suffixContext: "",
    noteMarkdown: "",
    bindingId: null,
    status: "open",
    resolvedAt: null,
    resolvedByType: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

let highlights: DocumentHighlight[] = [makeHighlight(0), makeHighlight(1), makeHighlight(2)];

function makeEditor(env: EditorDomEnv): Editor {
  return new Editor({
    element: env.document.createElement("div"),
    extensions: [
      StarterKit,
      InkadeHighlightsDecorationExtension.configure({
        getHighlights: () => highlights,
        getActiveHighlightId: () => null,
        getHoveredHighlightId: () => null,
      }),
    ],
    content: [
      "Paragraph with anchored clause 0 inside it.",
      "",
      "Another paragraph with anchored clause 1 inside it.",
      "",
      "Third paragraph with anchored clause 2 inside it.",
    ].join("\n"),
  });
}

function countMarks(editor: Editor): number {
  return editor.view.dom.querySelectorAll('mark[data-inkade-mark="true"]').length;
}

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

describe("highlight decoration rebuild scope", () => {
  it("builds the text index once on init and never again for plain document edits", () => {
    const env = installEditorDomEnv({ locale: "en-US" });
    highlights = [makeHighlight(0), makeHighlight(1), makeHighlight(2)];
    const editor = makeEditor(env);
    try {
      expect(textIndexBuilds).toBe(1);
      expect(countMarks(editor)).toBe(3);

      for (let index = 0; index < 10; index += 1) {
        editor.view.dispatch(editor.state.tr.insertText("x", 1));
      }
      // Pure edits remap the existing DecorationSet; the 120k-char text index is not rebuilt.
      expect(textIndexBuilds).toBe(1);
      expect(countMarks(editor)).toBe(3);
    } finally {
      editor.destroy();
      env.cleanup();
    }
  });

  it("rebuilds only when the highlight list identity changes or a refresh is requested", () => {
    const env = installEditorDomEnv({ locale: "en-US" });
    highlights = [makeHighlight(0), makeHighlight(1), makeHighlight(2)];
    const editor = makeEditor(env);
    try {
      const buildsAfterInit = textIndexBuilds;

      highlights = [makeHighlight(0), makeHighlight(1), makeHighlight(2), makeHighlight(3)];
      editor.view.dispatch(editor.state.tr.insertText("y", 1));
      expect(textIndexBuilds).toBe(buildsAfterInit + 1);
      expect(countMarks(editor)).toBe(3);

      editor.view.dispatch(
        editor.state.tr.setMeta(inkadeHighlightsDecorationKey, REFRESH_HIGHLIGHT_DECORATIONS_META),
      );
      expect(textIndexBuilds).toBe(buildsAfterInit + 2);
      expect(inkadeHighlightsDecorationKey.getState(editor.state)?.decorations).toBeDefined();
    } finally {
      editor.destroy();
      env.cleanup();
    }
  });

  it("keeps a highlight decoration across an edit that breaks its anchor until an explicit refresh", () => {
    const env = installEditorDomEnv({ locale: "en-US" });
    highlights = [makeHighlight(0)];
    const editor = makeEditor(env);
    try {
      expect(countMarks(editor)).toBe(1);
      // Rewrite the anchored phrase: a rebuild would drop the decoration immediately.
      let clausePos: number | null = null;
      editor.state.doc.descendants((node, pos) => {
        if (clausePos !== null) return false;
        if (node.isText && node.text?.includes("anchored clause 0")) {
          clausePos = pos + node.text.indexOf("anchored clause 0");
        }
        return true;
      });
      expect(clausePos).not.toBeNull();
      editor.view.dispatch(
        editor.state.tr.insertText(
          "completely unrelated wording",
          clausePos ?? 0,
          (clausePos ?? 0) + "anchored clause 0".length,
        ),
      );
      expect(countMarks(editor)).toBe(1);

      editor.view.dispatch(
        editor.state.tr.setMeta(inkadeHighlightsDecorationKey, REFRESH_HIGHLIGHT_DECORATIONS_META),
      );
      expect(countMarks(editor)).toBe(0);
    } finally {
      editor.destroy();
      env.cleanup();
    }
  });
});
