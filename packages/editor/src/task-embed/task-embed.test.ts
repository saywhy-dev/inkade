import { afterAll, afterEach, beforeAll, describe, expect, it, mock } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  formatInkadeTaskFence,
  parseInkadeTaskPayload,
  type TaskEmbedDisplayMode,
} from "@inkade/core";
import { initInkadeI18n, t } from "@inkade/i18n";
import { Markdown, MarkdownManager } from "@tiptap/markdown";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import { Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import fc from "fast-check";
import * as ts from "typescript";
import { buildArticleSlashCommands } from "../article/article-editor/slash-commands.tsx";
import { InkadeCodeBlockExtension } from "../article/extensions/code-block.ts";
import { createArticleEditorExtensions } from "../article/extensions/create-extensions.ts";
import { flushEditorTasks, installEditorDomEnv, type EditorDomEnv } from "../test-utils/dom-env.ts";
import {
  InkadeTaskExtension,
  promoteChecklistItemToTask,
} from "./index.ts";

let domEnv: EditorDomEnv | null = null;

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

afterEach(async () => {
  await flushEditorTasks();
  domEnv?.cleanup();
  domEnv = null;
});

function createTaskRoundtripManager(): MarkdownManager {
  return new MarkdownManager({
    extensions: [
      StarterKit.configure({ codeBlock: false }),
      TaskList,
      TaskItem.configure({ nested: true }),
      InkadeTaskExtension,
      InkadeCodeBlockExtension,
    ],
  });
}

describe("@inkade/editor/task-embed (M5-01)", () => {
  it("parses and serializes ```inkade-task``` blocks with MarkdownManager while ignoring nested code blocks", () => {
    const manager = createTaskRoundtripManager();
    const input = [
      "# Launch Plan",
      "",
      "```inkade-task",
      "id: tsk_launch_1",
      "title: Finalize Kernel V2 migration",
      "display: compact",
      "```",
      "",
      "````markdown",
      "```inkade-task",
      "id: tsk_nested_doc_only",
      "title: Example snippet inside markdown block",
      "```",
      "````",
    ].join("\n");

    const parsed = manager.parse(input);
    const taskNodes = (parsed.content ?? []).filter((node) => node.type === "inkadeTask");
    expect(taskNodes).toHaveLength(1);
    expect(taskNodes[0]?.attrs).toMatchObject({
      taskId: "tsk_launch_1",
      title: "Finalize Kernel V2 migration",
      display: "compact",
    });

    const serialized = manager.serialize(parsed);
    expect(serialized).toContain("```inkade-task");
    expect(serialized).toContain("id: tsk_launch_1");
    expect(serialized).toContain("display: compact");
    expect(serialized).toContain("id: tsk_nested_doc_only");

    const reparsed = manager.parse(serialized);
    const reparsedTaskNodes = (reparsed.content ?? []).filter((node) => node.type === "inkadeTask");
    expect(reparsedTaskNodes).toHaveLength(1);
    expect(reparsedTaskNodes[0]?.attrs).toMatchObject({
      taskId: "tsk_launch_1",
      title: "Finalize Kernel V2 migration",
      display: "compact",
    });
  });

  it("property-tests lossless Markdown <-> TipTap Doc <-> Markdown roundtrip across 150 arbitrary payloads", () => {
    const manager = createTaskRoundtripManager();
    const idArb = fc.stringMatching(/^tsk_[A-Za-z0-9_-]{3,20}$/);
    const titleArb = fc
      .string({ minLength: 1, maxLength: 80 })
      .map((s) => s.replace(/[\r\n\0\u0000-\u001f]/g, " ").trim())
      .filter((s) => s.length > 0 && !s.startsWith("#"));
    const displayArb = fc.constantFrom<TaskEmbedDisplayMode | undefined>(
      undefined,
      "card",
      "compact",
      "inline",
    );

    fc.assert(
      fc.property(idArb, titleArb, displayArb, (id, title, display) => {
        const fence = formatInkadeTaskFence({
          id,
          title,
          ...(display ? { display } : {}),
        });
        const md = `Intro paragraph.\n\n${fence}\n\nOutro paragraph.`;
        const doc1 = manager.parse(md);
        const taskNodes1 = (doc1.content ?? []).filter((n) => n.type === "inkadeTask");
        expect(taskNodes1).toHaveLength(1);
        expect(taskNodes1[0]?.attrs).toMatchObject({
          taskId: id,
          title,
          ...(display ? { display } : {}),
        });

        const serialized = manager.serialize(doc1);
        const doc2 = manager.parse(serialized);
        const taskNodes2 = (doc2.content ?? []).filter((n) => n.type === "inkadeTask");
        expect(taskNodes2).toHaveLength(1);
        expect(taskNodes2[0]?.attrs).toMatchObject({
          taskId: id,
          title,
          ...(display ? { display } : {}),
        });

        const extracted = parseInkadeTaskPayload(
          serialized.replace(/^[\s\S]*?`{3,}inkade-task[^\n]*\n([\s\S]*?)\n`{3,}[\s\S]*$/m, "$1"),
        );
        expect(extracted.id).toBe(id);
        expect(extracted.title).toBe(title);
        expect(extracted.display).toBe(display);
      }),
      { numRuns: 150, seed: 20260501 },
    );
  });

  it("enforces zero datepicker, calendar, or top-level @inkade/ui barrel imports inside packages/editor/src/task-embed/", async () => {
    const taskEmbedDir = import.meta.dir;
    const entries = await readdir(taskEmbedDir);
    const prodFiles = entries.filter(
      (name) => (name.endsWith(".ts") || name.endsWith(".tsx")) && !name.includes(".test."),
    );
    expect(prodFiles.length).toBeGreaterThanOrEqual(4);

    const bannedPatterns = [
      /datepicker/i,
      /calendar/i,
      /react-day-picker/i,
      /fullcalendar/i,
    ];

    for (const fileName of prodFiles) {
      const fullPath = join(taskEmbedDir, fileName);
      const sourceText = await readFile(fullPath, "utf8");
      const sf = ts.createSourceFile(
        fileName,
        sourceText,
        ts.ScriptTarget.Latest,
        true,
        fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );

      for (const stmt of sf.statements) {
        if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
        const spec = stmt.moduleSpecifier.text;
        expect(spec).not.toBe("@inkade/ui");
        for (const pat of bannedPatterns) {
          expect(pat.test(spec)).toBe(false);
        }
        if (stmt.importClause?.namedBindings && ts.isNamedImports(stmt.importClause.namedBindings)) {
          for (const el of stmt.importClause.namedBindings.elements) {
            const sym = (el.propertyName ?? el.name).text;
            for (const pat of bannedPatterns) {
              expect(pat.test(sym)).toBe(false);
            }
          }
        }
      }
    }
  });

  it("inserts an inkadeTask embed via the /task slash command with onQuickCreateTask", async () => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
    const host = domEnv.document.createElement("div");
    domEnv.document.body.appendChild(host);

    const editor = new Editor({
      element: host,
      extensions: createArticleEditorExtensions({
        emptyDocPlaceholder: "Write...",
        focusedLinePlaceholder: "Slash...",
        getBindingById: () => undefined,
      }),
      content: "Header line",
      contentType: "markdown",
    });

    try {
      const quickCreate = mock(() =>
        Promise.resolve({
          id: "tsk_quick_77",
          title: "Quick Created Task",
          display: "card" as const,
        }),
      );
      const commands = buildArticleSlashCommands({
        editor,
        t,
        docTitle: "Doc",
        bindings: [],
        onOpenImageDialog: () => undefined,
        onOpenTemplatePicker: () => undefined,
        onOpenChipPicker: () => undefined,
        onInsertBindingChip: () => undefined,
        onQuickCreateTask: quickCreate,
      });

      const taskCmd = commands.find((c) => c.id === "task");
      expect(taskCmd).toBeDefined();
      taskCmd!.run();
      await flushEditorTasks();

      expect(quickCreate).toHaveBeenCalledTimes(1);
      const md = editor.getMarkdown();
      expect(md).toContain("```inkade-task");
      expect(md).toContain("id: tsk_quick_77");
      expect(md).toContain("title: Quick Created Task");
    } finally {
      editor.destroy();
    }
  });

  it("promotes an active checklist taskItem to a formal inkadeTask while preserving sibling items", async () => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
    const host = domEnv.document.createElement("div");
    domEnv.document.body.appendChild(host);

    const editor = new Editor({
      element: host,
      extensions: [
        StarterKit.configure({ codeBlock: false }),
        TaskList,
        TaskItem.configure({ nested: true }),
        Markdown,
        InkadeTaskExtension,
        InkadeCodeBlockExtension,
      ],
      content: [
        "- [ ] Keep first checklist item",
        "- [ ] Promote middle checklist item",
        "- [x] Keep last checked item",
      ].join("\n"),
      contentType: "markdown",
    });

    try {
      let middlePos = -1;
      editor.state.doc.descendants((node, pos) => {
        if (middlePos === -1 && node.isText && node.text?.includes("Promote middle checklist item")) {
          middlePos = pos + 2;
        }
      });
      expect(middlePos).toBeGreaterThan(0);
      editor.commands.setTextSelection(middlePos);

      const receivedCalls: Array<{ readonly title: string; readonly checked: boolean | undefined }> = [];
      const outcome = await promoteChecklistItemToTask(
        editor,
        (title, ctx) => {
          receivedCalls.push({ title, checked: ctx?.checked });
          return Promise.resolve({
            id: "tsk_promoted_2",
            title,
            display: "card",
          });
        },
      );

      expect(outcome).toEqual({
        promoted: true,
        taskId: "tsk_promoted_2",
        title: "Promote middle checklist item",
        display: "card",
      });
      expect(receivedCalls).toEqual([
        { title: "Promote middle checklist item", checked: false },
      ]);

      const md = editor.getMarkdown();
      expect(md).toContain("Keep first checklist item");
      expect(md).toContain("Keep last checked item");
      expect(md).not.toContain("- [ ] Promote middle checklist item");
      expect(md).toContain("```inkade-task");
      expect(md).toContain("id: tsk_promoted_2");
      expect(md).toContain("title: Promote middle checklist item");

      // Rejects malformed / non-tsk_ shadow IDs without mutating remaining checklist items
      let firstPos = -1;
      editor.state.doc.descendants((node, pos) => {
        if (firstPos === -1 && node.isText && node.text?.includes("Keep first checklist item")) {
          firstPos = pos + 2;
        }
      });
      editor.commands.setTextSelection(firstPos);
      const rejectedOutcome = await promoteChecklistItemToTask(editor, (title) =>
        Promise.resolve({ id: "shadow_legacy_1", title }),
      );
      expect(rejectedOutcome).toEqual({ promoted: false, reason: "invalid_task_id" });
      expect(editor.getMarkdown()).toContain("Keep first checklist item");
      expect(editor.getMarkdown()).not.toContain("shadow_legacy_1");

      // Null callback return reports callback_cancelled distinctly from invalid_task_id
      const cancelledOutcome = await promoteChecklistItemToTask(editor, () => Promise.resolve(null));
      expect(cancelledOutcome).toEqual({ promoted: false, reason: "callback_cancelled" });

      // Trims surrounding whitespace before validating tsk_ prefix
      const trimmedOutcome = await promoteChecklistItemToTask(editor, (title) =>
        Promise.resolve({ id: "  tsk_trimmed_1  ", title }),
      );
      expect(trimmedOutcome).toEqual({
        promoted: true,
        taskId: "tsk_trimmed_1",
        title: "Keep first checklist item",
        display: "card",
      });
    } finally {
      editor.destroy();
    }
  });
});
