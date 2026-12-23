import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId, asWorkspaceId } from "@inkade/core";
import { enUS, InkadeI18nProvider } from "@inkade/i18n";
import { TextSelection } from "@tiptap/pm/state";
import { Editor } from "@tiptap/react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInkadeBaseExtensions } from "../../index.ts";
import { ArticleEditor } from "../ArticleEditor.tsx";
import { ArticleEditorOverlays } from "../article-editor/ArticleEditorOverlays.tsx";
import { createArticleEditorExtensions } from "../extensions/index.ts";
import {
  flushEditorTasks,
  installEditorDomEnv,
  type EditorDomEnv,
} from "../../test-utils/dom-env.ts";
import { AdeInlineActionMenu } from "./AdeInlineActionMenu.tsx";
import {
  applyExactTextRewriteSingleTx,
  applyInlineRewriteSingleTransaction,
  INLINE_ATOM_PLACEHOLDER,
  revertInlineRewriteTransaction,
  validateInlineRewriteTarget,
} from "./inline-rewrite-transaction.ts";
import { InlineLookupPopover } from "./InlineLookupPopover.tsx";

function findButtonByText(root: ParentNode, text: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
    btn.textContent?.includes(text),
  );
}

describe("inline-rewrite-transaction & InlineLookupPopover", () => {
  let domEnv: EditorDomEnv | null = null;
  let root: Root | null = null;
  let editor: Editor | null = null;

  beforeEach(() => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
    domEnv.window.scrollBy = () => {};
    domEnv.window.scrollTo = () => {};
  });

  afterEach(async () => {
    if (root) {
      const current = root;
      root = null;
      await act(async () => {
        current.unmount();
        await Promise.resolve();
      });
    }
    editor?.destroy();
    editor = null;
    await flushEditorTasks();
    domEnv?.cleanup();
    domEnv = null;
  });

  it("validates workspace, document, version, range, and exact text before single-step undoable replace", () => {
    const editorHost = domEnv!.document.createElement("div");
    domEnv!.document.body.appendChild(editorHost);
    editor = new Editor({
      element: editorHost,
      extensions: createInkadeBaseExtensions({ preset: "full" }),
      content: "<p>Alpha original sentence beta.</p>",
    });

    const originalText = "original sentence";
    const from = 7;
    const to = from + originalText.length;
    const baseCtx = { workspaceId: "ws_1", documentId: "doc_1", expectedVersion: 3 };

    expect(
      validateInlineRewriteTarget(editor.state.doc, { from, to, originalText }, baseCtx, {
        ...baseCtx,
        workspaceId: "ws_2",
      }),
    ).toEqual({ ok: false, reason: "WORKSPACE_MISMATCH" });

    expect(
      validateInlineRewriteTarget(editor.state.doc, { from, to, originalText }, baseCtx, {
        ...baseCtx,
        documentId: "doc_2",
      }),
    ).toEqual({ ok: false, reason: "DOCUMENT_MISMATCH" });

    expect(
      validateInlineRewriteTarget(editor.state.doc, { from, to, originalText }, baseCtx, {
        ...baseCtx,
        expectedVersion: 4,
      }),
    ).toEqual({ ok: false, reason: "VERSION_MISMATCH" });

    expect(
      validateInlineRewriteTarget(editor.state.doc, { from: 0, to: 999, originalText }, baseCtx, baseCtx),
    ).toEqual({ ok: false, reason: "RANGE_INVALID" });

    const changedCheck = validateInlineRewriteTarget(
      editor.state.doc,
      { from, to, originalText: "different text" },
      baseCtx,
      baseCtx,
    );
    expect(changedCheck.ok).toBe(false);
    if (!changedCheck.ok) {
      expect(changedCheck.reason).toBe("TEXT_CHANGED");
      expect(changedCheck.currentText).toBe(originalText);
    }

    const applied = applyInlineRewriteSingleTransaction(
      editor,
      { from, to, originalText },
      "refined phrase",
      baseCtx,
      baseCtx,
    );
    expect(applied.applied).toBe(true);
    expect(editor.getText()).toBe("Alpha refined phrase beta.");

    // Single Undo step restores the exact original sentence.
    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).toBe("Alpha original sentence beta.");

    // Exact text helper also replaces in one undoable transaction.
    const exactRes = applyExactTextRewriteSingleTx(editor, {
      originalText: "original sentence",
      rewrittenText: "atomic replacement",
    });
    expect(exactRes).toEqual({ applied: true });
    expect(editor.getText()).toBe("Alpha atomic replacement beta.");
    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).toBe("Alpha original sentence beta.");
  });

  it("refuses concurrent manual edits without overwriting and exposes copyable candidate + single-step undo bar", async () => {
    const editorHost = domEnv!.document.createElement("div");
    domEnv!.document.body.appendChild(editorHost);
    editor = new Editor({
      element: editorHost,
      extensions: createInkadeBaseExtensions({ preset: "full" }),
      content: "<p>Hello draft world.</p>",
    });

    const mountRoot = createRoot(domEnv!.container);
    root = mountRoot;
    let closed = 0;

    await act(async () => {
      mountRoot.render(
        <InkadeI18nProvider locale="en-US">
          <AdeInlineActionMenu
            docTitle="Test"
            documentId="doc_1"
            editor={editor!}
            expectedVersion={1}
            onAiRewriteStream={({ onDelta }) => {
              onDelta("Hello ", "Hello ");
              return Promise.resolve("polished world");
            }}
            onClose={() => {
              closed += 1;
            }}
            personalPrompts={[
              { id: "ppt_custom", title: "Tighten", prompt: "Make this tighter." },
            ]}
            selectionRange={{ from: 7, to: 12, text: "draft" }}
            workspaceId="ws_1"
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    // Personal prompt template chip is rendered and triggers generation.
    const chip = domEnv!.document.querySelector<HTMLButtonElement>(
      '[data-testid="ai-personal-prompt-chip-ppt_custom"]',
    );
    expect(chip).not.toBeNull();
    await act(async () => {
      chip?.click();
      await Promise.resolve();
    });

    // Simulate user manually editing the selected word before clicking Accept & Replace.
    editor.view.dispatch(
      editor.state.tr.insertText("MANUAL", 7, 12),
    );
    const manualSnapshot = editor.getText();
    expect(manualSnapshot).toBe("Hello MANUAL world.");

    await act(async () => {
      findButtonByText(domEnv!.document.body, enUS.editor.aiAcceptReplace)?.click();
      await Promise.resolve();
    });

    // Must refuse overwrite, keep manual edit intact, show conflict callout + copy button.
    expect(editor.getText()).toBe(manualSnapshot);
    const conflict = domEnv!.document.body.querySelector('[data-testid="ai-rewrite-conflict-callout"]');
    expect(conflict).not.toBeNull();
    expect(conflict?.textContent).toContain("polished world");
    expect(domEnv!.document.body.querySelector('[data-testid="ai-rewrite-copy-candidate-btn"]')).not.toBeNull();
    expect(closed).toBe(0);
  });

  it("renders InlineLookupPopover as strictly read-only and restores selection & scroll on close", async () => {
    const editorHost = domEnv!.document.createElement("div");
    domEnv!.document.body.appendChild(editorHost);
    editor = new Editor({
      element: editorHost,
      extensions: createInkadeBaseExtensions({ preset: "full" }),
      content: "<p>Glossary term inside article.</p>",
    });
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 10, 14)));
    const initialText = editor.getText();
    const scrollCalls: number[] = [];
    domEnv!.window.scrollTo = (arg?: ScrollToOptions | number) => {
      if (typeof arg === "object" && arg !== null && typeof arg.top === "number") {
        scrollCalls.push(arg.top);
      }
    };
    Object.defineProperty(domEnv!.window, "scrollY", { value: 240, configurable: true });

    const mountRoot = createRoot(domEnv!.container);
    root = mountRoot;
    let closed = 0;

    await act(async () => {
      mountRoot.render(
        <InkadeI18nProvider locale="en-US">
          <InlineLookupPopover
            editor={editor!}
            onClose={() => {
              closed += 1;
            }}
            onLookupStream={({ onDelta }) => {
              onDelta("Definition: ", "Definition: ");
              return Promise.resolve("Definition: a word or phrase used to describe a concept.");
            }}
            selectionRange={{ from: 10, to: 14, text: "term" }}
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    const popover = domEnv!.document.body.querySelector('[data-testid="editor-inline-lookup-popover"]');
    expect(popover).not.toBeNull();
    expect(popover?.textContent).toContain("Definition: a word or phrase");
    expect(popover?.textContent).toContain(enUS.editor.inlineLookupReadOnlyBadge);
    // Strictly zero overwrite / replace buttons!
    expect(findButtonByText(popover!, enUS.editor.aiAcceptReplace)).toBeUndefined();
    expect(findButtonByText(popover!, enUS.editor.aiInsertBelow)).toBeUndefined();
    expect(editor.getText()).toBe(initialText);

    // Move selection away before closing to prove restore puts it back accurately.
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1, 1)));
    await act(async () => {
      domEnv!.document.body
        .querySelector<HTMLButtonElement>('[data-testid="inline-lookup-close-btn"]')
        ?.click();
      await Promise.resolve();
    });

    expect(closed).toBe(1);
    expect(editor.state.selection.from).toBe(10);
    expect(editor.state.selection.to).toBe(14);
    expect(scrollCalls.at(-1)).toBe(240);
    expect(editor.getText()).toBe(initialText);
  });

  it("rejects empty replacements and never silently deletes selection on empty-AST markdown", () => {
    const editorHost = domEnv!.document.createElement("div");
    domEnv!.document.body.appendChild(editorHost);
    editor = new Editor({
      element: editorHost,
      extensions: createArticleEditorExtensions({
        emptyDocPlaceholder: "",
        focusedLinePlaceholder: "",
        getBindingById: () => undefined,
      }),
      content: "<p>Hello world.</p>",
    });

    // Empty / whitespace-only replacement is explicitly rejected.
    const emptyRes = applyInlineRewriteSingleTransaction(
      editor,
      { from: 1, to: 6, originalText: "Hello" },
      "   ",
    );
    expect(emptyRes).toEqual({ applied: false, reason: "EMPTY_REPLACEMENT" });
    expect(editor.getHTML()).toBe("<p>Hello world.</p>");

    const exactEmpty = applyExactTextRewriteSingleTx(editor, {
      originalText: "Hello",
      rewrittenText: "",
    });
    expect(exactEmpty).toEqual({ applied: false, error: "EMPTY_REPLACEMENT" });
    expect(editor.getHTML()).toBe("<p>Hello world.</p>");

    // Non-empty markdown that parses to empty AST falls back to literal text instead of deleting.
    for (const tricky of ["<!-- comment -->", "[^1]: note", "```\n```"]) {
      const applied = applyInlineRewriteSingleTransaction(
        editor,
        { from: 1, to: 6, originalText: "Hello" },
        tricky,
      );
      expect(applied.applied).toBe(true);
      expect(editor.getText()).toContain(tricky);
      expect(editor.commands.undo()).toBe(true);
      expect(editor.getHTML()).toBe("<p>Hello world.</p>");
    }

    // Schema without codeBlock extension also falls back to literal text instead of deleting.
    const baseHost = domEnv!.document.createElement("div");
    domEnv!.document.body.appendChild(baseHost);
    const baseEditor = new Editor({
      element: baseHost,
      extensions: createInkadeBaseExtensions({ preset: "full" }),
      content: "<p>Hello world.</p>",
    });
    try {
      const fenced = "```js\nconst x = 1;\n```";
      const baseRes = applyInlineRewriteSingleTransaction(
        baseEditor,
        { from: 1, to: 6, originalText: "Hello" },
        fenced,
      );
      expect(baseRes.applied).toBe(true);
      expect(baseEditor.getText()).toContain("const x = 1;");
      expect(baseEditor.commands.undo()).toBe(true);
      expect(baseEditor.getHTML()).toBe("<p>Hello world.</p>");
    } finally {
      baseEditor.destroy();
    }
  });

  it("preserves block structure (codeBlock, heading, bulletList) without empty paragraphs and supports single-step undo", () => {
    const editorHost = domEnv!.document.createElement("div");
    domEnv!.document.body.appendChild(editorHost);
    editor = new Editor({
      element: editorHost,
      extensions: createArticleEditorExtensions({
        emptyDocPlaceholder: "",
        focusedLinePlaceholder: "",
        getBindingById: () => undefined,
      }),
      content: "<p>Hello world.</p>",
    });

    // Replace leading word with fenced code block: preserves <pre><code> and leaves no empty <p></p>.
    const codeRes = applyInlineRewriteSingleTransaction(
      editor,
      { from: 1, to: 6, originalText: "Hello" },
      "```js\nconst x = 1;\n```",
    );
    expect(codeRes.applied).toBe(true);
    const codeHtml = editor.getHTML();
    expect(codeHtml).toContain("<pre>");
    expect(codeHtml).toContain("language-js");
    expect(codeHtml).toContain("const x = 1;");
    expect(codeHtml).toContain("<p> world.</p>");
    expect(codeHtml).not.toContain("<p></p>");
    expect(editor.commands.undo()).toBe(true);
    expect(editor.getHTML()).toBe("<p>Hello world.</p>");

    // Replace leading word with heading: preserves <h1> and leaves no empty <p></p>.
    const headingLeadRes = applyInlineRewriteSingleTransaction(
      editor,
      { from: 1, to: 6, originalText: "Hello" },
      "# Title",
    );
    expect(headingLeadRes.applied).toBe(true);
    expect(editor.getHTML()).toBe("<h1>Title</h1><p> world.</p>");
    expect(editor.commands.undo()).toBe(true);
    expect(editor.getHTML()).toBe("<p>Hello world.</p>");

    // Replace full paragraph text with heading: preserves <h1> (with no leading <p></p>) and single-step undo.
    const headingRes = applyInlineRewriteSingleTransaction(
      editor,
      { from: 1, to: 13, originalText: "Hello world." },
      "# Title",
    );
    expect(headingRes.applied).toBe(true);
    expect(editor.state.doc.firstChild?.type.name).toBe("heading");
    expect(editor.state.doc.firstChild?.attrs.level).toBe(1);
    expect(editor.getHTML()).not.toContain("<p></p><h1>");
    expect(editor.commands.undo()).toBe(true);
    expect(editor.getHTML()).toBe("<p>Hello world.</p>");

    // Replace trailing text with bullet list: preserves <ul> and leaves no leading empty <p></p>.
    const listRes = applyInlineRewriteSingleTransaction(
      editor,
      { from: 7, to: 13, originalText: "world." },
      "- one\n- two",
    );
    expect(listRes.applied).toBe(true);
    const listHtml = editor.getHTML();
    expect(listHtml).toContain("<ul>");
    expect(listHtml).toContain("<p>Hello </p>");
    expect(listHtml).not.toContain("<p></p><ul>");
    expect(editor.commands.undo()).toBe(true);
    expect(editor.getHTML()).toBe("<p>Hello world.</p>");
  });

  it("hides AI rewrite triggers across top chrome and formatting toolbar when showAiShortcuts is false", async () => {
    const mountRoot = createRoot(domEnv!.container);
    root = mountRoot;
    const baseDoc = {
      id: asDocumentId("doc_ai_toggle"),
      workspaceId: asWorkspaceId("ws_1"),
      spaceId: asSpaceId("spc_1"),
      kind: "article" as const,
      title: "AI Toggle",
      contentMarkdown: "Sample article text.",
      contentText: "Sample article text.",
      version: 1,
      trustTier: "owner_authored" as const,
      pinned: false,
      sourceUrl: null,
      sourceTitle: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      deletedAt: null,
      tags: [],
    };

    await act(async () => {
      mountRoot.render(
        <InkadeI18nProvider locale="en-US">
          <ArticleEditor
            defaultShowToolbar
            document={baseDoc}
            showAiShortcuts={false}
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    expect(domEnv!.document.querySelector('[data-testid="editor-static-toolbar"]')).not.toBeNull();
    expect(findButtonByText(domEnv!.document.body, enUS.editor.bubbleAiRewrite)).toBeUndefined();

    await act(async () => {
      mountRoot.render(
        <InkadeI18nProvider locale="en-US">
          <ArticleEditor
            defaultShowToolbar
            document={baseDoc}
            showAiShortcuts
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    const aiButtons = [...domEnv!.document.querySelectorAll<HTMLButtonElement>("button")].filter((btn) =>
      btn.textContent?.includes(enUS.editor.bubbleAiRewrite),
    );
    expect(aiButtons.length).toBe(2);
  });

  it("isolates rewrite history from immediate typing and reverts via inverse transaction", () => {
    const editorHost = domEnv!.document.createElement("div");
    domEnv!.document.body.appendChild(editorHost);
    editor = new Editor({
      element: editorHost,
      extensions: createInkadeBaseExtensions({ preset: "full" }),
      content: "<p>Hello world.</p>",
    });

    // Type immediately before rewriting (<500ms): history must not merge the two edits.
    editor.view.dispatch(editor.state.tr.insertText("X", 1));
    expect(editor.getText()).toBe("XHello world.");
    const applied = applyInlineRewriteSingleTransaction(
      editor,
      { from: 2, to: 7, originalText: "Hello" },
      "Hi",
    );
    expect(applied.applied).toBe(true);
    if (!applied.applied) throw new Error("expected applied");
    expect(applied.appliedFrom).toBe(2);
    expect(applied.appliedTo).toBe(4);
    expect(applied.originalText).toBe("Hello");
    expect(applied.replacementText).toBe("Hi");
    expect(editor.getText()).toBe("XHi world.");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).toBe("XHello world.");

    const reapplied = applyInlineRewriteSingleTransaction(
      editor,
      { from: 2, to: 7, originalText: "Hello" },
      "Hi",
    );
    expect(reapplied.applied).toBe(true);
    if (!reapplied.applied) throw new Error("expected applied");
    expect(revertInlineRewriteTransaction(editor, reapplied)).toEqual({ reverted: true });
    expect(editor.getText()).toBe("XHello world.");

    const third = applyInlineRewriteSingleTransaction(
      editor,
      { from: 2, to: 7, originalText: "Hello" },
      "Hi",
    );
    if (!third.applied) throw new Error("expected applied");
    // Manual edit inside the applied range must fail-closed instead of deleting user input.
    editor.view.dispatch(editor.state.tr.insertText("MANUAL", 2, 4));
    const conflict = revertInlineRewriteTransaction(editor, third);
    expect(conflict.reverted).toBe(false);
    if (conflict.reverted) throw new Error("expected conflict");
    expect(conflict.reason).toBe("TEXT_CHANGED");
    expect(editor.getText()).toBe("XMANUAL world.");
  });

  it("returns precise block replacement endpoints and restores original block via inverse transaction", () => {
    const editorHost = domEnv!.document.createElement("div");
    domEnv!.document.body.appendChild(editorHost);
    editor = new Editor({
      element: editorHost,
      extensions: createInkadeBaseExtensions({ preset: "full" }),
      content: "<p>Hello world.</p>",
    });

    const originalHtml = editor.getHTML();
    const heading = applyInlineRewriteSingleTransaction(
      editor,
      { from: 1, to: 6, originalText: "Hello" },
      "# Title",
    );
    expect(heading.applied).toBe(true);
    if (!heading.applied) throw new Error("expected applied");
    expect(
      editor.state.doc.textBetween(
        heading.appliedFrom,
        heading.appliedTo,
        "\n",
        INLINE_ATOM_PLACEHOLDER,
      ),
    ).toBe("Title");
    expect(heading.appliedTo).toBeLessThan(editor.state.doc.content.size);
    expect(editor.getHTML()).toBe("<h1>Title</h1><p> world.</p>");

    expect(revertInlineRewriteTransaction(editor, heading)).toEqual({ reverted: true });
    expect(editor.getHTML()).toBe(originalHtml);

    const list = applyInlineRewriteSingleTransaction(
      editor,
      { from: 7, to: 13, originalText: "world." },
      "- one\n- two",
    );
    expect(list.applied).toBe(true);
    if (!list.applied) throw new Error("expected applied");
    expect(
      editor.state.doc.textBetween(
        list.appliedFrom,
        list.appliedTo,
        "\n",
        INLINE_ATOM_PLACEHOLDER,
      ),
    ).toContain("one");
    expect(editor.getHTML()).toContain("<ul>");
    expect(revertInlineRewriteTransaction(editor, list)).toEqual({ reverted: true });
    expect(editor.getHTML()).toBe(originalHtml);
  });

  it("protects inline atom nodes from single-transaction rewrite and keeps linearized offsets aligned", () => {
    const editorHost = domEnv!.document.createElement("div");
    domEnv!.document.body.appendChild(editorHost);
    editor = new Editor({
      element: editorHost,
      extensions: createInkadeBaseExtensions({ preset: "full" }),
      content: "<p>placeholder</p>",
    });
    editor.commands.setContent("Before [[Target]] after", { contentType: "markdown" });
    const atomText = editor.state.doc.textBetween(
      1,
      editor.state.doc.content.size - 1,
      "\n",
      INLINE_ATOM_PLACEHOLDER,
    );
    expect(atomText).toBe(`Before ${INLINE_ATOM_PLACEHOLDER} after`);
    const atomOffset = atomText.indexOf(INLINE_ATOM_PLACEHOLDER);
    const from = 1 + atomOffset;

    const rejected = applyInlineRewriteSingleTransaction(
      editor,
      { from, to: from + 1, originalText: INLINE_ATOM_PLACEHOLDER },
      "replacement",
    );
    expect(rejected).toEqual({ applied: false, reason: "INLINE_ATOM_PROTECTED" });
    expect(editor.getMarkdown()).toContain("[[Target]]");

    const acrossAtom = applyExactTextRewriteSingleTx(editor, {
      originalText: `Before ${INLINE_ATOM_PLACEHOLDER} after`,
      rewrittenText: "broken",
    });
    expect(acrossAtom.applied).toBe(false);
    expect(editor.getMarkdown()).toContain("[[Target]]");

    const afterAtom = applyExactTextRewriteSingleTx(editor, {
      originalText: "after",
      rewrittenText: "later",
    });
    expect(afterAtom.applied).toBe(true);
    expect(editor.getMarkdown()).toContain("later");
    expect(editor.getMarkdown()).toContain("[[Target]]");
  });

  it("undo button uses inverse replacement and fails closed after a manual edit", async () => {
    const editorHost = domEnv!.document.createElement("div");
    domEnv!.document.body.appendChild(editorHost);
    editor = new Editor({
      element: editorHost,
      extensions: createInkadeBaseExtensions({ preset: "full" }),
      content: "<p>Hello draft world.</p>",
    });
    let mountRoot: Root = createRoot(domEnv!.container);
    root = mountRoot;
    let closed = 0;
    const renderMenu = async () => {
      await act(async () => {
        mountRoot.render(
          <InkadeI18nProvider locale="en-US">
            <AdeInlineActionMenu
              docTitle="Test"
              documentId="doc_1"
              editor={editor!}
              expectedVersion={1}
              onAiRewriteStream={({ onDelta }) => {
                onDelta("polished world", "polished world");
                return Promise.resolve("polished world");
              }}
              onClose={() => {
                closed += 1;
              }}
              selectionRange={{ from: 7, to: 12, text: "draft" }}
              workspaceId="ws_1"
            />
          </InkadeI18nProvider>,
        );
        await Promise.resolve();
      });
    };
    await renderMenu();
    await act(async () => {
      findButtonByText(domEnv!.document.body, enUS.editor.aiPolish)?.click();
      await Promise.resolve();
    });
    await act(async () => {
      findButtonByText(domEnv!.document.body, enUS.editor.aiAcceptReplace)?.click();
      await Promise.resolve();
    });
    expect(editor.getText()).toContain("polished world");
    await act(async () => {
      domEnv!.document.body
        .querySelector<HTMLButtonElement>('[data-testid="ai-rewrite-undo-btn"]')
        ?.click();
      await Promise.resolve();
    });
    expect(editor.getText()).toBe("Hello draft world.");
    expect(closed).toBe(1);

    // Second pass: manual edit inside rewritten range makes undo fail closed with conflict UI.
    editor.commands.setContent("<p>Hello draft world.</p>", { contentType: "markdown" });
    await act(async () => {
      mountRoot.unmount();
      await Promise.resolve();
    });
    mountRoot = createRoot(domEnv!.container);
    root = mountRoot;
    await renderMenu();
    await act(async () => {
      findButtonByText(domEnv!.document.body, enUS.editor.aiPolish)?.click();
      await Promise.resolve();
    });
    await act(async () => {
      findButtonByText(domEnv!.document.body, enUS.editor.aiAcceptReplace)?.click();
      await Promise.resolve();
    });
    const replacedStart = editor.getText().indexOf("polished world");
    editor.view.dispatch(
      editor.state.tr.insertText("MANUAL", 1 + replacedStart, 1 + replacedStart + 3),
    );
    const manualText = editor.getText();
    await act(async () => {
      domEnv!.document.body
        .querySelector<HTMLButtonElement>('[data-testid="ai-rewrite-undo-btn"]')
        ?.click();
      await Promise.resolve();
    });
    expect(editor.getText()).toBe(manualText);
    expect(
      domEnv!.document.body.querySelector('[data-testid="ai-rewrite-conflict-callout"]'),
    ).not.toBeNull();
  });

  it("keeps lookup stream stable across callback rerenders, uses i18n prompt, and reports clipboard failure", async () => {
    const editorHost = domEnv!.document.createElement("div");
    domEnv!.document.body.appendChild(editorHost);
    editor = new Editor({
      element: editorHost,
      extensions: createInkadeBaseExtensions({ preset: "full" }),
      content: "<p>Glossary term inside article.</p>",
    });
    const mountRoot = createRoot(domEnv!.container);
    root = mountRoot;
    const prompts: string[] = [];
    let streamCalls = 0;
    const renderPopover = async (suffix: string) => {
      await act(async () => {
        mountRoot.render(
          <InkadeI18nProvider locale="en-US">
            <InlineLookupPopover
              editor={editor!}
              onClose={() => {}}
              onLookupStream={(payload) => {
                streamCalls += 1;
                prompts.push(payload.prompt);
                return Promise.resolve(`Definition ${suffix}`);
              }}
              selectionRange={{ from: 10, to: 14, text: "term" }}
            />
          </InkadeI18nProvider>,
        );
        await Promise.resolve();
      });
    };
    await renderPopover("A");
    expect(streamCalls).toBe(1);
    expect(prompts[0]).toBe(enUS.editor.inlineLookupPrompt);
    expect(prompts[0]).not.toContain("[INKADE_LOOKUP_READ_ONLY]");

    await renderPopover("B");
    expect(streamCalls).toBe(1);

    Object.defineProperty(domEnv!.window.navigator, "clipboard", {
      value: { writeText: () => Promise.reject(new Error("denied")) },
      configurable: true,
    });
    await act(async () => {
      domEnv!.document.body
        .querySelector<HTMLButtonElement>('[data-testid="inline-lookup-copy-btn"]')
        ?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(domEnv!.document.body.textContent).toContain(enUS.editor.inlineLookupCopyFailed);
  });

  it("refreshes rewrite context baseline on retry so self-induced version progression does not false-conflict", async () => {
    const editorHost = domEnv!.document.createElement("div");
    domEnv!.document.body.appendChild(editorHost);
    editor = new Editor({
      element: editorHost,
      extensions: createInkadeBaseExtensions({ preset: "full" }),
      content: "<p>Hello draft world.</p>",
    });
    const mountRoot = createRoot(domEnv!.container);
    root = mountRoot;
    let streamCalls = 0;
    const renderMenu = async (expectedVersion: number | undefined) => {
      await act(async () => {
        mountRoot.render(
          <InkadeI18nProvider locale="en-US">
            <AdeInlineActionMenu
              docTitle="Test"
              documentId="doc_retry"
              editor={editor!}
              expectedVersion={expectedVersion}
              onAiRewriteStream={({ onDelta }) => {
                streamCalls += 1;
                onDelta("polished", "polished");
                return Promise.resolve("polished");
              }}
              onClose={() => {}}
              selectionRange={{ from: 7, to: 12, text: "draft" }}
              workspaceId="ws_1"
            />
          </InkadeI18nProvider>,
        );
        await Promise.resolve();
      });
    };
    await renderMenu(undefined);
    await renderMenu(1);
    await act(async () => {
      findButtonByText(domEnv!.document.body, enUS.editor.aiPolish)?.click();
      await Promise.resolve();
    });
    // Version becomes ready/advances while request is in flight -> must still guard.
    await renderMenu(2);
    await act(async () => {
      findButtonByText(domEnv!.document.body, enUS.editor.aiAcceptReplace)?.click();
      await Promise.resolve();
    });
    expect(
      domEnv!.document.body.querySelector('[data-testid="ai-rewrite-conflict-callout"]'),
    ).not.toBeNull();
    expect(editor.getText()).toBe("Hello draft world.");

    // Retry refreshes the initial context baseline to expectedVersion=2 and succeeds.
    await act(async () => {
      const retryBtn = [...domEnv!.document.body.querySelectorAll<HTMLButtonElement>("button")].find(
        (btn) =>
          btn.textContent?.includes(enUS.editor.aiRegenerate) &&
          btn.closest('[data-testid="ai-rewrite-conflict-callout"]') !== null,
      );
      retryBtn?.click();
      await Promise.resolve();
    });
    expect(streamCalls).toBe(2);
    await act(async () => {
      findButtonByText(domEnv!.document.body, enUS.editor.aiAcceptReplace)?.click();
      await Promise.resolve();
    });
    expect(editor.getText()).toBe("Hello polished world.");
  });

  it("EXT-38: ArticleEditorOverlays forwards documentId to InlineLookupPopover so doc switches abort and close", async () => {
    const editorHost = domEnv!.document.createElement("div");
    domEnv!.document.body.appendChild(editorHost);
    editor = new Editor({
      element: editorHost,
      extensions: createInkadeBaseExtensions({ preset: "full" }),
      content: "<p>Lookup target sentence.</p>",
    });
    const mountRoot = createRoot(domEnv!.container);
    root = mountRoot;
    const surfaceRef = { current: editorHost };
    let activeSignal: AbortSignal | null = null;
    let closeCount = 0;

    const renderOverlays = async (documentId: string) => {
      await act(async () => {
        mountRoot.render(
          <InkadeI18nProvider locale="en-US">
            <ArticleEditorOverlays
              activeTriggerItems={[]}
              aiSelectionRange={null}
              contextMenuState={null}
              creatingMentionDoc={false}
              docTitle="Overlay Test"
              documentId={documentId}
              editor={editor!}
              editorSurfaceRef={surfaceRef}
              isMarqueeDragging={false}
              lookupSelectionRange={{ from: 1, to: 7, text: "Lookup" }}
              onAiLookupStream={({ signal }) => {
                activeSignal = signal;
                return new Promise<string>(() => undefined);
              }}
              onCloseAiMenu={() => {}}
              onCloseContextMenu={() => {}}
              onCloseLookup={() => {
                closeCount += 1;
              }}
              onDraggingChange={() => {}}
              onHoverTriggerIndex={() => {}}
              onOpenAiMenu={() => {}}
              onOpenLookup={() => {}}
              onSelectTriggerIndex={() => {}}
              triggerMatch={null}
              triggerSelectedIdx={0}
            />
          </InkadeI18nProvider>,
        );
        await Promise.resolve();
      });
    };

    await renderOverlays("doc_ext38_a");
    expect(activeSignal).not.toBeNull();
    expect(activeSignal!.aborted).toBe(false);
    expect(closeCount).toBe(0);

    await renderOverlays("doc_ext38_b");
    expect(activeSignal!.aborted).toBe(true);
    expect(closeCount).toBe(1);
  });
});
