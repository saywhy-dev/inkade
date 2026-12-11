import type { Editor } from "@tiptap/react";
import { Heading1Icon, Heading2Icon, Heading3Icon, SigmaIcon } from "@inkade/ui";
import {
  CheckSquareIcon,
  ChevronRightIcon,
  Code2Icon,
  Columns2Icon,
  DatabaseIcon,
  FileCodeIcon,
  ImageIcon,
  InfoCircleIcon,
  ListCheckIcon,
  ListIcon,
  ListOrderedIcon,
  MinusIcon,
  ParagraphIcon,
  QuoteIcon,
  TableIcon,
} from "@inkade/ui/icons";
import type { InkadeTranslate } from "../../core/editor-formatters.ts";
import type { QuickCreateTaskEmbedHandler } from "../../core/task-embed-types.ts";
import type { SlashCommandItem } from "../types.ts";

/**
 * The Linear-parity slash catalog, split into its four contiguous menu groups so each builder
 * stays a small declarative table. `buildArticleSlashCommands` concatenates them in order.
 */
export interface ArticleSlashGroupDeps {
  readonly editor: Editor;
  readonly t: InkadeTranslate;
}

export interface ArticleSlashBlockGroupDeps extends ArticleSlashGroupDeps {
  readonly onOpenImageDialog: () => void;
}

export interface ArticleSlashKnowledgeGroupDeps extends ArticleSlashGroupDeps {
  readonly onQuickCreateTask?: QuickCreateTaskEmbedHandler | undefined;
}

/** Group 1 — text blocks (5): paragraph, h1–h3, blockquote. */
export function buildTextSlashCommands({
  editor,
  t,
}: ArticleSlashGroupDeps): readonly SlashCommandItem[] {
  return [
    {
      id: "paragraph",
      category: "basic",
      label: t("editor.slashParagraph"),
      description: t("editor.slashParagraphDesc"),
      keywords: "text paragraph p body plain",
      icon: <ParagraphIcon className="size-4" />,
      run: () => editor.chain().focus().setParagraph().run(),
    },
    {
      id: "h1",
      category: "basic",
      label: t("editor.slashHeading1"),
      description: t("editor.slashHeading1Desc"),
      keywords: "heading h1 title #",
      shortcut: "#",
      icon: <Heading1Icon className="size-4" />,
      run: () => editor.chain().focus().toggleHeading({ level: 1 }).run(),
    },
    {
      id: "h2",
      category: "basic",
      label: t("editor.slashHeading2"),
      description: t("editor.slashHeading2Desc"),
      keywords: "heading h2 subtitle ##",
      shortcut: "##",
      icon: <Heading2Icon className="size-4" />,
      run: () => editor.chain().focus().toggleHeading({ level: 2 }).run(),
    },
    {
      id: "h3",
      category: "basic",
      label: t("editor.slashHeading3"),
      description: t("editor.slashHeading3Desc"),
      keywords: "heading h3 ###",
      shortcut: "###",
      icon: <Heading3Icon className="size-4" />,
      run: () => editor.chain().focus().toggleHeading({ level: 3 }).run(),
    },
    {
      id: "blockquote",
      category: "basic",
      label: t("editor.slashBlockquote"),
      description: t("editor.slashBlockquoteDesc"),
      keywords: "quote blockquote >",
      shortcut: ">",
      icon: <QuoteIcon className="size-4" />,
      run: () => editor.chain().focus().toggleBlockquote().run(),
    },
  ];
}

/** Group 2 — lists (3): bullet, ordered, task. */
export function buildListSlashCommands({
  editor,
  t,
}: ArticleSlashGroupDeps): readonly SlashCommandItem[] {
  return [
    {
      id: "bullet",
      category: "media",
      label: t("editor.slashBulletList"),
      description: t("editor.slashBulletListDesc"),
      keywords: "list bullet ul unordered -",
      shortcut: "-",
      icon: <ListIcon className="size-4" />,
      run: () => editor.chain().focus().toggleBulletList().run(),
    },
    {
      id: "ordered",
      category: "media",
      label: t("editor.slashOrderedList"),
      description: t("editor.slashOrderedListDesc"),
      keywords: "list ordered ol number 1.",
      shortcut: "1.",
      icon: <ListOrderedIcon className="size-4" />,
      run: () => editor.chain().focus().toggleOrderedList().run(),
    },
    {
      id: "checklist",
      category: "media",
      label: t("editor.slashTaskList"),
      description: t("editor.slashTaskListDesc"),
      keywords: "todo check checklist []",
      shortcut: "[]",
      icon: <CheckSquareIcon className="size-4" />,
      run: () => editor.chain().focus().toggleTaskList().run(),
    },
  ];
}

/** Group 3 — blocks & media (6): code, image, table, callout, toggle, divider. */
export function buildBlockSlashCommands({
  editor,
  t,
  onOpenImageDialog,
}: ArticleSlashBlockGroupDeps): readonly SlashCommandItem[] {
  return [
    {
      id: "code",
      category: "layout",
      label: t("editor.slashCodeBlock"),
      description: t("editor.slashCodeBlockDesc"),
      keywords: "code block snippet syntax ```",
      shortcut: "```",
      icon: <Code2Icon className="size-4" />,
      run: () => editor.chain().focus().toggleCodeBlock().run(),
    },
    {
      id: "image",
      category: "layout",
      label: t("editor.slashImage"),
      description: t("editor.slashImageDesc"),
      keywords: "image photo picture upload img file",
      icon: <ImageIcon className="size-4" />,
      run: onOpenImageDialog,
    },
    {
      id: "table",
      category: "layout",
      label: t("editor.slashTable"),
      description: t("editor.slashTableDesc"),
      keywords: "table grid spreadsheet data",
      icon: <TableIcon className="size-4" />,
      run: () =>
        editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
    },
    {
      id: "callout-note",
      category: "layout",
      label: t("editor.slashCalloutNote"),
      description: t("editor.slashCalloutDesc"),
      keywords: "callout alert note tip important warning caution info",
      icon: <InfoCircleIcon className="size-4 text-info-text" />,
      run: () =>
        editor
          .chain()
          .focus()
          .insertContent({
            type: "inkadeCallout",
            attrs: { kind: "note" },
            content: [{ type: "paragraph" }],
          })
          .run(),
    },
    {
      id: "toggle",
      category: "layout",
      label: t("editor.slashToggle"),
      description: t("editor.slashToggleDesc"),
      keywords: "toggle collapse details fold accordion",
      icon: <ChevronRightIcon className="size-4" />,
      run: () =>
        editor
          .chain()
          .focus()
          .insertContent({
            type: "inkadeToggle",
            attrs: { summary: "", open: true },
            content: [{ type: "paragraph" }],
          })
          .run(),
    },
    {
      id: "divider",
      category: "layout",
      label: t("editor.slashDivider"),
      description: t("editor.slashDividerDesc"),
      keywords: "hr divider line separator rule ---",
      shortcut: "---",
      icon: <MinusIcon className="size-4" />,
      run: () => editor.chain().focus().setHorizontalRule().run(),
    },
  ];
}

function buildTaskSlashCommand({
  editor,
  t,
  onQuickCreateTask,
}: ArticleSlashKnowledgeGroupDeps): SlashCommandItem {
  return {
    id: "task",
    category: "knowledge",
    label: t("editor.slashInkadeTask"),
    description: t("editor.slashInkadeTaskDesc"),
    keywords: "task formal embed inkade-task /task",
    shortcut: "/task",
    icon: <ListCheckIcon className="size-4 text-primary" />,
    run: () => {
      if (onQuickCreateTask) {
        void Promise.resolve(onQuickCreateTask())
          .then((created) => {
            if (!created || !created.id.trim() || editor.isDestroyed) return;
            editor
              .chain()
              .focus()
              .insertContent({
                type: "inkadeTask",
                attrs: {
                  taskId: created.id.trim(),
                  title: created.title ?? "",
                  display: created.display ?? "card",
                  rawBody: "",
                },
              })
              .run();
          })
          .catch(() => {
            /* intentional-fallback: host handles task creation error toast */
          });
        return;
      }
      editor
        .chain()
        .focus()
        .insertContent({
          type: "inkadeTask",
          attrs: {
            taskId: "",
            title: t("editor.inkadeTaskDraftTitle"),
            display: "card",
            rawBody: "",
          },
        })
        .run();
    },
  };
}

/** Group 4 — knowledge & extensions (5): columns, math, mermaid, inkade view, inkade task. */
export function buildKnowledgeSlashCommands({
  editor,
  t,
  onQuickCreateTask,
}: ArticleSlashKnowledgeGroupDeps): readonly SlashCommandItem[] {
  return [
    {
      id: "columns",
      category: "knowledge",
      label: t("editor.slashColumns"),
      description: t("editor.slashColumnsDesc"),
      keywords: "columns layout grid split 2col two-column multi",
      icon: <Columns2Icon className="size-4" />,
      run: () =>
        editor
          .chain()
          .focus()
          .insertContent({
            type: "inkadeColumns",
            content: [
              {
                type: "inkadeColumn",
                content: [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: t("editor.columnLeftLabel") }],
                  },
                ],
              },
              {
                type: "inkadeColumn",
                content: [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: t("editor.columnRightLabel") }],
                  },
                ],
              },
            ],
          })
          .run(),
    },
    {
      id: "math",
      category: "knowledge",
      label: t("editor.slashMathBlock"),
      description: t("editor.slashMathBlockDesc"),
      keywords: "math katex latex formula equation inline block $$ $",
      shortcut: "$$",
      icon: <SigmaIcon className="size-4" />,
      run: () =>
        editor
          .chain()
          .focus()
          .insertContent({
            type: "inkadeMathBlock",
            attrs: { latex: "" },
          })
          .run(),
    },
    {
      id: "mermaid",
      category: "knowledge",
      label: t("editor.slashMermaid"),
      description: t("editor.slashMermaidDesc"),
      keywords: "mermaid diagram flowchart sequence chart graph",
      icon: <FileCodeIcon className="size-4" />,
      run: () =>
        editor
          .chain()
          .focus()
          .insertContent({
            type: "codeBlock",
            attrs: { language: "mermaid" },
            content: [{ type: "text", text: "flowchart LR\n  A[Start] --> B[Done]" }],
          })
          .run(),
    },
    {
      id: "inkade-view",
      category: "knowledge",
      label: t("editor.slashInkadeView"),
      description: t("editor.slashInkadeViewDesc"),
      keywords: "view database live query table board inkade-view",
      shortcut: "/view",
      icon: <DatabaseIcon className="size-4 text-primary" />,
      run: () =>
        editor
          .chain()
          .focus()
          .insertContent({
            type: "inkadeView",
            attrs: { rawYaml: "mode: table\ncolumns:\n  - title\n  - updatedAt\nlimit: 12" },
          })
          .run(),
    },
    buildTaskSlashCommand({ editor, t, onQuickCreateTask }),
  ];
}
