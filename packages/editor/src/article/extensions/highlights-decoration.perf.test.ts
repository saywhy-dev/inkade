import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { initInkadeI18n } from "@inkade/i18n";
import { EditorState } from "@tiptap/pm/state";
import { Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import type { DocumentHighlight, HighlightId } from "@inkade/core";
import { installEditorDomEnv, type EditorDomEnv } from "../../test-utils/dom-env.ts";
import {
  inkadeHighlightsDecorationKey,
  InkadeHighlightsDecorationExtension,
  REFRESH_HIGHLIGHT_DECORATIONS_META,
} from "./highlights-decoration.ts";

const HIGHLIGHT_COUNT = 50;
const PARAGRAPH_COUNT = 120;
const PARAGRAPH_CHARS = 1_000;

function markerFor(index: number): string {
  return `highlighted clause number ${index}`;
}

function buildContent(): string {
  const paragraphs: string[] = [];
  for (let index = 0; index < PARAGRAPH_COUNT; index += 1) {
    const filler = "lorem ipsum dolor sit amet ".repeat(Math.ceil(PARAGRAPH_CHARS / 27));
    const marker = index < HIGHLIGHT_COUNT ? ` ${markerFor(index)} ` : " ";
    paragraphs.push(`${filler.slice(0, PARAGRAPH_CHARS / 2)}${marker}${filler.slice(0, PARAGRAPH_CHARS / 2)}`);
  }
  return paragraphs.join("\n\n");
}

function buildHighlights(): DocumentHighlight[] {
  return Array.from({ length: HIGHLIGHT_COUNT }, (_, index) => ({
    id: `hl_${index}` as HighlightId,
    documentId: "doc_perf" as DocumentHighlight["documentId"],
    workspaceId: "ws_perf" as DocumentHighlight["workspaceId"],
    anchorKind: "quote",
    color: "amber",
    quote: markerFor(index),
    prefixContext: "",
    suffixContext: "",
    noteMarkdown: "",
    bindingId: null,
    status: "open",
    resolvedAt: null,
    resolvedByType: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  }));
}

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
    content: buildContent(),
  });
}

let highlights: DocumentHighlight[] = [];

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

describe("highlight decorations plugin state", () => {
  it("keeps anchored marks across document edits and re-anchors on explicit refresh", () => {
    const env = installEditorDomEnv({ locale: "en-US" });
    highlights = buildHighlights();
    const editor = makeEditor(env);
    try {
      const markCount = (): number =>
        editor.view.dom.querySelectorAll(`mark[data-inkade-mark="true"]`).length;
      expect(markCount()).toBeGreaterThan(0);
      const beforeEdit = markCount();

      // Pure document edit: decorations must be remapped, never dropped and never rebuilt from scratch.
      editor.view.dispatch(editor.state.tr.insertText("typed ", 1));
      expect(markCount()).toBe(beforeEdit);

      // Explicit re-anchor path stays available for callers that need fresh offsets.
      editor.view.dispatch(
        editor.state.tr.setMeta(inkadeHighlightsDecorationKey, REFRESH_HIGHLIGHT_DECORATIONS_META),
      );
      expect(markCount()).toBe(beforeEdit);
      expect(inkadeHighlightsDecorationKey.getState(editor.state)?.decorations).toBeDefined();
    } finally {
      editor.destroy();
      env.cleanup();
    }
  });

  it("does not rebuild the highlight index on every keystroke in a 120k-char document", () => {
    const env = installEditorDomEnv({ locale: "en-US" });
    highlights = buildHighlights();
    const editor = makeEditor(env);
    try {
      expect(editor.state.doc.textContent.length).toBeGreaterThan(100_000);
      expect(editor.view.dom.querySelectorAll('mark[data-inkade-mark="true"]').length).toBeGreaterThan(0);

      // Measure `state.apply` (where plugin decoration work happens) rather than `view.dispatch`,
      // so the number is not dominated by jsdom DOM patching. The editor's own plugin list is kept.
      let state = EditorState.create({
        doc: editor.state.doc,
        schema: editor.state.schema,
        plugins: editor.state.plugins,
      });
      const keystrokes = 40;
      for (let index = 0; index < 5; index += 1) {
        state = state.apply(state.tr.insertText("w", 1));
      }
      expect(inkadeHighlightsDecorationKey.getState(state)?.decorations).toBeDefined();
      const startedAt = performance.now();
      for (let index = 0; index < keystrokes; index += 1) {
        state = state.apply(state.tr.insertText("x", 1));
      }
      const perKeystroke = (performance.now() - startedAt) / keystrokes;

      // The whole-document index + 50 contextual anchor scans (~5.1ms for the index alone at this
      // size) must not run inside `apply`. Measured here: ~0.06ms per keystroke. The rebuild-count
      // regression test (`highlights-decoration-rebuild.test.ts`) pins `createNormalizedTextIndex`
      // to a single call, so this bound guards against a re-introduced rebuild inside plugin apply.
      expect(perKeystroke).toBeLessThan(0.5);
    } finally {
      editor.destroy();
      env.cleanup();
    }
  });
});
