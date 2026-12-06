import { extractToc, type AdeThreadBinding, type SelectionAnchor } from "@inkade/core";
import type { Editor } from "@tiptap/react";
import { AltArrowRightIcon } from "@solar-icons/react/linear/alt-arrow-right";
import { CheckSquareIcon } from "@solar-icons/react/linear/check-square";
import { Code2Icon } from "@solar-icons/react/linear/code-2";
import { Columns2Icon } from "@solar-icons/react/linear/columns-2";
import { DangerCircleIcon } from "@solar-icons/react/linear/danger-circle";
import { DangerTriangleIcon } from "@solar-icons/react/linear/danger-triangle";
import { DatabaseIcon } from "@solar-icons/react/linear/database";
import { FileCodeIcon } from "@solar-icons/react/linear/file-code";
import { GalleryIcon } from "@solar-icons/react/linear/gallery";
import { InfoCircleIcon } from "@solar-icons/react/linear/info-circle";
import { LayoutFreeformIcon } from "@solar-icons/react/linear/layout-freeform";
import { LightbulbIcon } from "@solar-icons/react/linear/lightbulb";
import { ListIcon } from "@solar-icons/react/linear/list";
import { ListOrderedIcon } from "@solar-icons/react/linear/list-ordered";
import { MinusIcon } from "@solar-icons/react/linear/minus";
import { ParagraphIcon } from "@solar-icons/react/linear/paragraph";
import { QuoteIcon } from "@solar-icons/react/linear/quote";
import { ShieldWarningIcon } from "@solar-icons/react/linear/shield-warning";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import { TableIcon } from "@solar-icons/react/linear/table";
import {
  Heading1Icon,
  Heading2Icon,
  Heading3Icon,
  SigmaIcon,
} from "@inkade/ui";
import type React from "react";
import type { InkadeTranslate } from "../../core/editor-formatters.ts";
import {
  GFM_CALLOUT_SPECS,
  type CalloutIconId,
  type GfmCalloutKind,
} from "../../markdown/block-specs.ts";
import { sanitizeSerializedMarkdown } from "../../markdown/code-mask.ts";
import type { SlashCommandItem } from "../types.ts";

export { computeArticleTriggerItems } from "./article-trigger-candidates.ts";

const CALLOUT_SLASH_META: Readonly<
  Record<
    GfmCalloutKind,
    {
      readonly slashLabelKey:
        | "editor.slashCalloutNote"
        | "editor.slashCalloutTip"
        | "editor.slashCalloutImportant"
        | "editor.slashCalloutWarning"
        | "editor.slashCalloutCaution";
      readonly keywords: string;
    }
  >
> = {
  note: { slashLabelKey: "editor.slashCalloutNote", keywords: "callout alert note info" },
  tip: { slashLabelKey: "editor.slashCalloutTip", keywords: "callout alert tip" },
  important: { slashLabelKey: "editor.slashCalloutImportant", keywords: "callout alert important" },
  warning: { slashLabelKey: "editor.slashCalloutWarning", keywords: "callout alert warning" },
  caution: { slashLabelKey: "editor.slashCalloutCaution", keywords: "callout alert caution danger" },
};

const CALLOUT_SLASH_ICONS: Readonly<Record<CalloutIconId, React.ReactElement>> = {
  info: <InfoCircleIcon className="size-4 text-info-text" />,
  lightbulb: <LightbulbIcon className="size-4 text-success-text" />,
  "danger-circle": <DangerCircleIcon className="size-4 text-violet-600 dark:text-violet-400" />,
  "danger-triangle": <DangerTriangleIcon className="size-4 text-warning-text" />,
  "shield-warning": <ShieldWarningIcon className="size-4 text-destructive-text" />,
};

export interface BuildArticleSlashCommandsOptions {
  readonly editor: Editor;
  readonly t: InkadeTranslate;
  readonly docTitle: string;
  readonly bindings: readonly AdeThreadBinding[];
  readonly onOpenImageDialog: () => void;
  readonly onOpenTemplatePicker: () => void;
  readonly onOpenChipPicker: () => void;
  readonly onInsertBindingChip: (binding: AdeThreadBinding) => void;
  readonly onDispatchAde?: ((payload: { readonly anchor: SelectionAnchor }) => void) | undefined;
}

export function buildArticleSlashCommands({
  editor,
  t,
  docTitle,
  bindings,
  onOpenImageDialog,
  onOpenTemplatePicker,
  onOpenChipPicker,
  onInsertBindingChip,
  onDispatchAde,
}: BuildArticleSlashCommandsOptions): readonly SlashCommandItem[] {
  const calloutItems: SlashCommandItem[] = GFM_CALLOUT_SPECS.map((spec) => {
    const meta = CALLOUT_SLASH_META[spec.kind];
    return {
      id: `callout-${spec.kind}`,
      category: "layout",
      label: t(meta.slashLabelKey),
      description: t("editor.slashCalloutDesc"),
      keywords: meta.keywords,
      icon: CALLOUT_SLASH_ICONS[spec.iconId],
      run: () =>
        editor
          .chain()
          .focus()
          .insertContent({
            type: "inkadeCallout",
            attrs: { kind: spec.kind },
            content: [{ type: "paragraph" }],
          })
          .run(),
    };
  });

  return [
    {
      id: "paragraph",
      category: "basic",
      label: t("editor.slashParagraph"),
      description: t("editor.slashParagraphDesc"),
      keywords: "text paragraph p body",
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
      id: "bullet",
      category: "basic",
      label: t("editor.slashBulletList"),
      description: t("editor.slashBulletListDesc"),
      keywords: "list bullet ul -",
      shortcut: "-",
      icon: <ListIcon className="size-4" />,
      run: () => editor.chain().focus().toggleBulletList().run(),
    },
    {
      id: "ordered",
      category: "basic",
      label: t("editor.slashOrderedList"),
      description: t("editor.slashOrderedListDesc"),
      keywords: "list ordered ol number 1.",
      shortcut: "1.",
      icon: <ListOrderedIcon className="size-4" />,
      run: () => editor.chain().focus().toggleOrderedList().run(),
    },
    {
      id: "task",
      category: "basic",
      label: t("editor.slashTaskList"),
      description: t("editor.slashTaskListDesc"),
      keywords: "todo task check checklist []",
      shortcut: "[]",
      icon: <CheckSquareIcon className="size-4" />,
      run: () => editor.chain().focus().toggleTaskList().run(),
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
    {
      id: "code",
      category: "media",
      label: t("editor.slashCodeBlock"),
      description: t("editor.slashCodeBlockDesc"),
      keywords: "code block snippet syntax ```",
      shortcut: "```",
      icon: <Code2Icon className="size-4" />,
      run: () => editor.chain().focus().toggleCodeBlock().run(),
    },
    {
      id: "mermaid",
      category: "media",
      label: t("editor.slashMermaid"),
      description: t("editor.slashMermaidDesc"),
      keywords: "mermaid diagram flowchart sequence chart",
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
      id: "image",
      category: "media",
      label: t("editor.slashImage"),
      description: t("editor.slashImageDesc"),
      keywords: "image photo picture upload img",
      icon: <GalleryIcon className="size-4" />,
      run: onOpenImageDialog,
    },
    {
      id: "table",
      category: "media",
      label: t("editor.slashTable"),
      description: t("editor.slashTableDesc"),
      keywords: "table grid spreadsheet",
      icon: <TableIcon className="size-4" />,
      run: () =>
        editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
    },
    ...calloutItems,
    {
      id: "toggle",
      category: "layout",
      label: t("editor.slashToggle"),
      description: t("editor.slashToggleDesc"),
      keywords: "toggle collapse details fold accordion",
      icon: <AltArrowRightIcon className="size-4" />,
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
      id: "columns",
      category: "layout",
      label: t("editor.slashColumns"),
      description: t("editor.slashColumnsDesc"),
      keywords: "columns layout grid split 2col",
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
      category: "layout",
      label: t("editor.slashMathBlock"),
      description: t("editor.slashMathBlockDesc"),
      keywords: "math katex latex formula equation block $$",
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
      id: "inline-math",
      category: "layout",
      label: t("editor.slashInlineMath"),
      description: t("editor.slashInlineMathDesc"),
      keywords: "inline math katex latex formula $",
      shortcut: "$",
      icon: <SigmaIcon className="size-4" />,
      run: () =>
        editor
          .chain()
          .focus()
          .insertContent({
            type: "inkadeInlineMath",
            attrs: { latex: "" },
          })
          .run(),
    },
    {
      id: "inkade-view",
      category: "layout",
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
    {
      id: "inkade-artifact",
      category: "layout",
      label: t("editor.slashInkadeArtifact"),
      description: t("editor.slashInkadeArtifactDesc"),
      keywords: "artifact interactive sandbox widget chart inkade-artifact",
      shortcut: "/artifact",
      icon: <SparklesIcon className="size-4 text-primary" />,
      run: () =>
        editor
          .chain()
          .focus()
          .insertContent({
            type: "inkadeArtifact",
            attrs: { artifactId: "", title: "", height: 420 },
          })
          .run(),
    },
    {
      id: "divider",
      category: "layout",
      label: t("editor.slashDivider"),
      description: t("editor.slashDividerDesc"),
      keywords: "hr divider line separator ---",
      shortcut: "---",
      icon: <MinusIcon className="size-4" />,
      run: () => editor.chain().focus().setHorizontalRule().run(),
    },
    {
      id: "template",
      category: "knowledge",
      label: t("editor.slashTemplate"),
      description: t("editor.slashTemplateDesc"),
      keywords: "template snippet",
      icon: <LayoutFreeformIcon className="size-4" />,
      run: onOpenTemplatePicker,
    },
    {
      id: "embed-ade",
      category: "knowledge",
      label: t("editor.slashEmbedAde"),
      description: t("editor.slashEmbedAdeDesc"),
      keywords: "ade thread agent embed card",
      icon: <SparklesIcon className="size-4 text-primary" />,
      run: () => {
        const firstBinding = bindings[0];
        if (firstBinding) {
          onInsertBindingChip(firstBinding);
        } else if (onDispatchAde) {
          onDispatchAde({ anchor: { quote: docTitle } });
        } else {
          onOpenChipPicker();
        }
      },
    },
  ];
}

export function extractArticleDocToc(
  mode: "rich" | "source",
  sourceDraft: string,
  editor: Editor | null,
) {
  const currentMd =
    mode === "source"
      ? sourceDraft
      : editor
        ? sanitizeSerializedMarkdown(editor.getMarkdown())
        : sourceDraft;
  return extractToc(currentMd);
}
