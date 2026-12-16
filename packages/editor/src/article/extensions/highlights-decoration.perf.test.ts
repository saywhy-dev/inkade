import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  asEntityCommentId,
  asSpaceId,
  asWorkspaceId,
  type EntityCommentRecord,
} from "@inkade/core";
import { initInkadeI18n } from "@inkade/i18n";
import { EditorState } from "@tiptap/pm/state";
import { Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { installEditorDomEnv, type EditorDomEnv } from "../../test-utils/dom-env.ts";
import {
  inkadeHighlightsDecorationKey,
  InkadeHighlightsDecorationExtension,
  REFRESH_HIGHLIGHT_DECORATIONS_META,
} from "./highlights-decoration.ts";

const COMMENT_COUNT = 50;
const PARAGRAPH_COUNT = 120;
const PARAGRAPH_CHARS = 1_000;

function markerFor(index: number): string {
  return `highlighted clause number ${index}`;
}

function buildContent(): string {
  const paragraphs: string[] = [];
  for (let index = 0; index < PARAGRAPH_COUNT; index += 1) {
    const filler = "lorem ipsum dolor sit amet ".repeat(Math.ceil(PARAGRAPH_CHARS / 27));
    const marker = index < COMMENT_COUNT ? ` ${markerFor(index)} ` : " ";
    paragraphs.push(`${filler.slice(0, PARAGRAPH_CHARS / 2)}${marker}${filler.slice(0, PARAGRAPH_CHARS / 2)}`);
  }
  return paragraphs.join("\n\n");
}

function buildComments(): EntityCommentRecord[] {
  return Array.from({ length: COMMENT_COUNT }, (_, index) => ({
    id: asEntityCommentId(`cmt_${index}`),
    workspaceId: asWorkspaceId("ws_perf"),
    spaceId: asSpaceId("spc_perf"),
    targetType: "document",
    targetId: "doc_perf",
    parentId: null,
    anchorKind: "text_quote",
    color: "amber",
    anchor: {
      quote: markerFor(index),
      prefixContext: "",
      suffixContext: "",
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
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    deletedAt: null,
  }));
}

function makeEditor(env: EditorDomEnv): Editor {
  return new Editor({
    element: env.document.createElement("div"),
    extensions: [
      StarterKit,
      InkadeHighlightsDecorationExtension.configure({
        getComments: () => comments,
        getActiveCommentId: () => null,
        getHoveredCommentId: () => null,
      }),
    ],
    content: buildContent(),
  });
}

let comments: EntityCommentRecord[] = [];

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

describe("comment decorations plugin state", () => {
  it("keeps anchored marks across document edits and re-anchors on explicit refresh", () => {
    const env = installEditorDomEnv({ locale: "en-US" });
    comments = buildComments();
    const editor = makeEditor(env);
    try {
      const markCount = (): number =>
        editor.view.dom.querySelectorAll(`mark[data-inkade-mark="true"]`).length;
      expect(markCount()).toBeGreaterThan(0);
      const beforeEdit = markCount();

      editor.view.dispatch(editor.state.tr.insertText("typed ", 1));
      expect(markCount()).toBe(beforeEdit);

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

  it("does not rebuild the comment anchor index on every keystroke in a 120k-char document", () => {
    const env = installEditorDomEnv({ locale: "en-US" });
    comments = buildComments();
    const editor = makeEditor(env);
    try {
      expect(editor.state.doc.textContent.length).toBeGreaterThan(100_000);
      expect(editor.view.dom.querySelectorAll('mark[data-inkade-mark="true"]').length).toBeGreaterThan(0);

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

      expect(perKeystroke).toBeLessThan(0.5);
    } finally {
      editor.destroy();
      env.cleanup();
    }
  });
});
