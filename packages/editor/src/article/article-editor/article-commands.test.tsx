import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { asDocumentId, type DocumentRecord } from "@inkade/core";
import { initInkadeI18n, InkadeI18nProvider, t } from "@inkade/i18n";
import { Editor } from "@tiptap/react";
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { InkadeSearchReplaceExtension } from "../../core/tiptap-search-bridge.ts";
import {
  flushEditorTasks,
  installEditorDomEnv,
  type EditorDomEnv,
} from "../../test-utils/dom-env.ts";
import { ArticleEditor } from "../ArticleEditor.tsx";
import { computeArticleTriggerItems } from "./article-trigger-candidates.ts";
import { buildArticleSlashCommands } from "./slash-commands.tsx";
import { createArticleEditorExtensions } from "../extensions/create-extensions.ts";
import type { ArticleEditorHandle } from "../types.ts";
import {
  executeArticleEditorCommand,
  insertTextAtArticleEditorTrigger,
} from "./article-commands.ts";
import {
  clearArticleEditorFind,
  detectArticleEditorTrigger,
  readArticleEditorSelectionRange,
  readArticleEditorSelectionState,
  setArticleEditorFindQuery,
  setArticleEditorImeSuppressed,
  setArticleEditorSelectionRange,
  stepArticleEditorFindMatch,
} from "./article-selection-state.ts";

let domEnv: EditorDomEnv | null = null;
let activeRoot: Root | null = null;
let activeEditor: Editor | null = null;

function createFullArticleEditor(initialMarkdown: string): Editor {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const editor = new Editor({
    element: el,
    extensions: [
      ...createArticleEditorExtensions({
        emptyDocPlaceholder: "Write...",
        focusedLinePlaceholder: "Type / for commands",
        getBindingById: () => undefined,
      }),
      InkadeSearchReplaceExtension,
    ],
    content: initialMarkdown,
    contentType: "markdown",
  });
  activeEditor = editor;
  return editor;
}

describe("ArticleEditor stable command executor, selection state, triggers, find & IME", () => {
  beforeEach(() => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
  });

  afterEach(async () => {
    if (activeRoot) {
      act(() => {
        activeRoot!.unmount();
      });
      activeRoot = null;
    }
    if (activeEditor) {
      activeEditor.destroy();
      activeEditor = null;
    }
    await flushEditorTasks();
    domEnv?.cleanup();
    domEnv = null;
  });

  it("executes inline marks, highlights, links, blocks, tables, callouts, dates & undo/redo", () => {
    const editor = createFullArticleEditor("Hello Inkade world");
    expect(setArticleEditorSelectionRange(editor, { from: 7, to: 13 })).toBe(true);

    expect(executeArticleEditorCommand(editor, "bold")).toBe(true);
    expect(executeArticleEditorCommand(editor, "italic")).toBe(true);
    expect(executeArticleEditorCommand(editor, "strike")).toBe(true);
    expect(executeArticleEditorCommand(editor, "toggle_highlight", { color: "amber" })).toBe(true);

    const stateWithMarks = readArticleEditorSelectionState(editor, true);
    expect(stateWithMarks.activeMarks).toContain("bold");
    expect(stateWithMarks.activeMarks).toContain("italic");
    expect(stateWithMarks.activeMarks).toContain("strike");
    expect(stateWithMarks.activeMarks).toContain("highlight");
    expect(stateWithMarks.activeBlock).toBe("paragraph");
    expect(stateWithMarks.canUndo).toBe(true);
    expect(stateWithMarks.isDirty).toBe(true);

    expect(executeArticleEditorCommand(editor, "toggle_highlight", { color: "amber" })).toBe(true);
    expect(readArticleEditorSelectionState(editor).activeMarks).not.toContain("highlight");

    expect(executeArticleEditorCommand(editor, "code")).toBe(true);
    expect(readArticleEditorSelectionState(editor).activeMarks).toContain("code");
    expect(executeArticleEditorCommand(editor, "code")).toBe(true);

    expect(executeArticleEditorCommand(editor, "edit_link", { href: "javascript:alert(1)" })).toBe(
      false,
    );
    expect(executeArticleEditorCommand(editor, "edit_link", { href: "https://inkade.app" })).toBe(
      true,
    );
    expect(readArticleEditorSelectionState(editor).activeMarks).toContain("link");
    expect(executeArticleEditorCommand(editor, "edit_link", { remove: true })).toBe(true);
    expect(readArticleEditorSelectionState(editor).activeMarks).not.toContain("link");

    expect(executeArticleEditorCommand(editor, "heading2")).toBe(true);
    expect(readArticleEditorSelectionState(editor).activeBlock).toBe("heading2");
    expect(executeArticleEditorCommand(editor, "undo")).toBe(true);
    expect(readArticleEditorSelectionState(editor).canRedo).toBe(true);
    expect(executeArticleEditorCommand(editor, "redo")).toBe(true);

    expect(executeArticleEditorCommand(editor, "insert_date", { date: "2026-12-08" })).toBe(true);
    expect(editor.getText()).toContain("2026-12-08");

    expect(
      executeArticleEditorCommand(editor, "insert_date", {
        date: "2026-12-09",
        asWikilink: true,
      }),
    ).toBe(true);
    expect(editor.getMarkdown()).toContain("[[2026-12-09]]");

    expect(executeArticleEditorCommand(editor, "insert_table", { rows: 1, cols: 99 })).toBe(true);
    expect(editor.getHTML()).toContain("<table");
    expect(executeArticleEditorCommand(editor, "insert_callout", { kind: "warning" })).toBe(true);
    expect(editor.getMarkdown()).toContain("[!WARNING]");
    expect(executeArticleEditorCommand(editor, "insert_divider")).toBe(true);
    expect(executeArticleEditorCommand(editor, "zoomIn")).toBe(false);
    expect(executeArticleEditorCommand(editor, "zoomOut")).toBe(false);
  });

  it("handles list indent/outdent, block moveUp/moveDown, surrogate-safe backspace, and preserveBlur", () => {
    const editor = createFullArticleEditor("- First\n- Second");
    // Move caret into second list item ("Second")
    const endPos = editor.state.doc.content.size - 2;
    setArticleEditorSelectionRange(editor, { from: endPos, to: endPos });
    expect(readArticleEditorSelectionState(editor).canIndent).toBe(true);
    expect(executeArticleEditorCommand(editor, "indent")).toBe(true);
    expect(readArticleEditorSelectionState(editor).canOutdent).toBe(true);
    expect(executeArticleEditorCommand(editor, "outdent")).toBe(true);

    editor.commands.setContent("Alpha\n\nBeta 😀", { contentType: "markdown", emitUpdate: false });
    const betaEnd = editor.state.doc.content.size - 1;
    setArticleEditorSelectionRange(editor, { from: betaEnd, to: betaEnd });
    expect(readArticleEditorSelectionState(editor).canMoveUp).toBe(true);
    expect(readArticleEditorSelectionState(editor).canMoveDown).toBe(false);
    expect(executeArticleEditorCommand(editor, "moveUp")).toBe(true);
    expect(editor.state.doc.child(0).textContent).toContain("Beta");

    // Surrogate-pair backspace deletes full emoji without leaving a lone surrogate
    const firstEnd = editor.state.doc.child(0).nodeSize - 1;
    setArticleEditorSelectionRange(editor, { from: firstEnd, to: firstEnd });
    expect(executeArticleEditorCommand(editor, "backspace")).toBe(true);
    expect(editor.state.doc.child(0).textContent).toBe("Beta ");

    // preserveBlur + savedSelection must restore selection and never call focus()
    let focusCalls = 0;
    const origFocus = editor.view.focus.bind(editor.view);
    editor.view.focus = () => {
      focusCalls += 1;
      origFocus();
    };
    setArticleEditorSelectionRange(editor, { from: 1, to: 1 });
    expect(
      executeArticleEditorCommand(
        editor,
        "bold",
        { preserveBlur: true },
        { preserveBlur: true, savedSelection: { from: 1, to: 5 } },
      ),
    ).toBe(true);
    expect(focusCalls).toBe(0);
    expect(editor.getMarkdown()).toContain("**Beta**");
  });

  it("detects /, [[, ((, @ and #tag triggers and replaces ranges with text or wikilinks", () => {
    const editor = createFullArticleEditor("Notes /head");
    const end = editor.state.doc.content.size - 1;
    setArticleEditorSelectionRange(editor, { from: end, to: end });
    const slash = detectArticleEditorTrigger(editor);
    expect(slash?.kind).toBe("slash");
    expect(slash?.query).toBe("head");

    expect(
      insertTextAtArticleEditorTrigger(editor, {
        text: "[[Architecture Spec]]",
        activeTrigger: slash,
      }),
    ).toBe(true);
    expect(editor.getMarkdown()).toContain("[[Architecture Spec]]");

    editor.commands.setContent("Check #proj-x", { contentType: "markdown", emitUpdate: false });
    const tagEnd = editor.state.doc.content.size - 1;
    setArticleEditorSelectionRange(editor, { from: tagEnd, to: tagEnd });
    const tagTrigger = detectArticleEditorTrigger(editor);
    expect(tagTrigger).toEqual({
      kind: "tag",
      query: "proj-x",
      from: tagEnd - "#proj-x".length,
      to: tagEnd,
    });
    expect(
      insertTextAtArticleEditorTrigger(editor, {
        text: "#enterprise ",
        activeTrigger: tagTrigger,
      }),
    ).toBe(true);
    expect(editor.getText()).toContain("#enterprise");
  });

  it("supports non-stealing find queries, wrapped next/prev stepping, clear, and IME suppression", () => {
    const editor = createFullArticleEditor("Inkade sync engine powers Inkade mobile and inkade web.");
    const beforeRange = readArticleEditorSelectionRange(editor);

    const firstReport = setArticleEditorFindQuery(editor, "inkade");
    expect(firstReport).toEqual({ current: 1, total: 3 });
    expect(readArticleEditorSelectionRange(editor)).toEqual(beforeRange);

    expect(stepArticleEditorFindMatch(editor, "next")).toEqual({ current: 2, total: 3 });
    expect(stepArticleEditorFindMatch(editor, "next")).toEqual({ current: 3, total: 3 });
    expect(stepArticleEditorFindMatch(editor, "next")).toEqual({ current: 1, total: 3 });
    expect(stepArticleEditorFindMatch(editor, "prev")).toEqual({ current: 3, total: 3 });

    expect(setArticleEditorFindQuery(editor, "Inkade", { caseSensitive: true })).toEqual({
      current: 1,
      total: 2,
    });

    clearArticleEditorFind(editor);
    expect(stepArticleEditorFindMatch(editor, "next")).toEqual({ current: 0, total: 0 });

    setArticleEditorImeSuppressed(editor, true, { suppressContentEditable: true });
    expect(editor.view.dom.getAttribute("inputmode")).toBe("none");
    expect(editor.view.dom.getAttribute("data-ime-suppressed")).toBe("true");
    expect(editor.view.dom.getAttribute("contenteditable")).toBe("false");

    setArticleEditorImeSuppressed(editor, false, { suppressContentEditable: true });
    expect(editor.view.dom.getAttribute("inputmode")).toBeNull();
    expect(editor.view.dom.getAttribute("data-ime-suppressed")).toBeNull();
    expect(editor.view.dom.getAttribute("contenteditable")).toBe("true");
  });

  it("exposes all stable command/selection/find/trigger/IME APIs directly on ArticleEditorHandle", async () => {
    const handleRef = createRef<ArticleEditorHandle>();
    const doc: Pick<DocumentRecord, "id" | "title" | "version" | "contentMarkdown" | "kind"> = {
      id: asDocumentId("doc_handle_test"),
      title: "Handle Contract",
      version: 1,
      contentMarkdown: "Alpha beta alpha",
      kind: "article",
    };
    const root = createRoot(domEnv!.container);
    activeRoot = root;

    await act(async () => {
      root.render(<ArticleEditor document={doc} hideTopChrome ref={handleRef} />);
      await Promise.resolve();
    });

    const handle = handleRef.current;
    expect(handle).not.toBeNull();
    if (!handle) throw new Error("Expected mounted ArticleEditorHandle");

    let selectionNotifications = 0;
    const unsubscribe = handle.subscribeSelectionChange(() => {
      selectionNotifications += 1;
    });
    expect(selectionNotifications).toBeGreaterThanOrEqual(1);

    expect(handle.setSelectionRange({ from: 1, to: 6 })).toBe(true);
    expect(handle.getSelectionRange()).toEqual({ from: 1, to: 6 });
    expect(handle.executeCommand("bold")).toBe(true);
    expect(handle.getSelectionState(true).activeMarks).toContain("bold");
    expect(handle.flushMarkdown()).toContain("**Alpha**");

    expect(handle.setFindQuery("alpha")).toEqual({ current: 1, total: 2 });
    expect(handle.stepFindMatch("next")).toEqual({ current: 2, total: 2 });
    handle.clearFind();

    handle.setImeSuppressed(true);
    const pm = domEnv!.container.querySelector<HTMLElement>(".ProseMirror");
    expect(pm?.getAttribute("inputmode")).toBe("none");
    handle.setImeSuppressed(false);
    expect(pm?.getAttribute("inputmode")).toBeNull();

    const countBeforeUnsub = selectionNotifications;
    unsubscribe();
    handle.setSelectionRange({ from: 1, to: 2 });
    expect(selectionNotifications).toBe(countBeforeUnsub);
  });
});

describe("Article slash catalog Linear parity", () => {
  beforeEach(() => {
    domEnv = installEditorDomEnv({ locale: "zh-CN" });
  });

  afterEach(async () => {
    activeEditor?.destroy();
    activeEditor = null;
    await flushEditorTasks();
    domEnv?.cleanup();
    domEnv = null;
  });

  it("omits /task when onQuickCreateTask is absent and keeps 19 commands in 4 contiguous groups when provided", () => {
    const editor = createFullArticleEditor("Hello");
    activeEditor = editor;
    const withoutTaskCommands = buildArticleSlashCommands({
      editor,
      t,
      docTitle: "Doc",
      bindings: [],
      onOpenImageDialog: () => undefined,
      onOpenTemplatePicker: () => undefined,
      onOpenChipPicker: () => undefined,
      onInsertBindingChip: () => undefined,
    });
    expect(withoutTaskCommands).toHaveLength(18);
    expect(withoutTaskCommands.some((cmd) => cmd.id === "task")).toBe(false);

    const commands = buildArticleSlashCommands({
      editor,
      t,
      docTitle: "Doc",
      bindings: [],
      onOpenImageDialog: () => undefined,
      onOpenTemplatePicker: () => undefined,
      onOpenChipPicker: () => undefined,
      onInsertBindingChip: () => undefined,
      onQuickCreateTask: () => Promise.resolve({ id: "tsk_slash_1", title: "Created" }),
    });

    expect(commands).toHaveLength(19);
    const categories = commands.map((command) => command.category);
    expect(categories.filter((category, index) => index === 0 || category !== categories[index - 1])).toEqual([
      "basic",
      "media",
      "layout",
      "knowledge",
    ]);

    const rank = (query: string): string[] =>
      computeArticleTriggerItems({
        triggerMatch: { kind: "slash", query, rangeFrom: 0, rangeTo: query.length + 1 },
        slashCommands: commands,
        mentionCandidates: [],
        docId: "doc_self",
        docTitle: "Doc",
        docTocEntries: [],
        t,
      }).map((item) => (item.triggerKind === "slash" ? item.id : ""));

    expect(rank("col")[0]).toBe("columns");
    expect(rank("table")[0]).toBe("table");
    expect(rank("callout")[0]).toBe("callout-note");
    expect(rank("mermaid")[0]).toBe("mermaid");
    expect(rank("math")[0]).toBe("math");
    expect(rank("toggle")[0]).toBe("toggle");
    expect(rank("view")[0]).toBe("inkade-view");
    expect(rank("task")[0]).toBe("task");
    expect(rank("bt")[0]).toBe("h1");
    expect(rank("bg")[0]).toBe("table");
    expect(rank("dm")[0]).toBe("code");
    expect(rank("tp")[0]).toBe("image");
    expect(rank("rw")[0]).toBe("task");
    expect(rank("fl")[0]).toBe("columns");
    expect(rank("yy")[0]).toBe("blockquote");
    expect(rank("lb")[0]).toBe("bullet");
    expect(rank("gs")[0]).toBe("math");
    expect(rank("fgx")[0]).toBe("divider");
    expect(rank("tsh")[0]).toBe("callout-note");
    expect(rank("表格")[0]).toBe("table");
    expect(rank("公式")[0]).toBe("math");
    expect(rank("分栏")[0]).toBe("columns");
  });

  it("WikilinkNodeView passes parsed.fullTarget (stripping |Alias) on click and AdeThreadChipNodeView reacts to locale changes", async () => {
    const openedTargets: string[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    const doc = {
      id: asDocumentId("doc_wiki_test"),
      kind: "article" as const,
      title: "Wiki Host",
      contentMarkdown: "[[Architecture Spec#Rollout|Friendly Alias]] [[ade:bnd_missing:codex|   ]]",
      version: 1,
    };

    try {
      await act(async () => {
        root.render(
          <InkadeI18nProvider locale="en-US">
            <ArticleEditor
              document={doc}
              onChangeMarkdown={() => undefined}
              onOpenWikilink={(target) => openedTargets.push(target)}
              workspaceDocs={[
                {
                  id: asDocumentId("doc_arch"),
                  title: "Architecture Spec",
                  slug: "architecture-spec",
                  kind: "article",
                  excerpt: "",
                },
              ]}
            />
          </InkadeI18nProvider>,
        );
        await flushEditorTasks();
      });

      const wikiBtn = container.querySelector<HTMLButtonElement>('[data-type="inkade-wikilink"] button');
      expect(wikiBtn).not.toBeNull();
      expect(wikiBtn?.textContent).toBe("Friendly Alias");
      act(() => {
        wikiBtn?.click();
      });
      expect(openedTargets).toEqual(["Architecture Spec#Rollout"]);

      await act(async () => {
        root.render(
          <InkadeI18nProvider locale="en-US">
            <ArticleEditor
              document={{
                ...doc,
                contentMarkdown: "[[ade:bnd_1:codex| ]]",
              }}
              onChangeMarkdown={() => undefined}
            />
          </InkadeI18nProvider>,
        );
        await flushEditorTasks();
      });

      const chipTrigger = container.querySelector<HTMLButtonElement>('[data-ade-kind="codex"]');
      expect(chipTrigger).not.toBeNull();
      expect(chipTrigger?.textContent).toContain("Queued");

      await act(async () => {
        initInkadeI18n("zh-CN");
        await flushEditorTasks();
      });
      expect(chipTrigger?.textContent).toContain("排队中");
    } finally {
      await act(async () => {
        root.unmount();
        await flushEditorTasks();
      });
    }
  });
});
