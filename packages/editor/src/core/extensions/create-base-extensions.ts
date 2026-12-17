import Link from "@tiptap/extension-link";
import Placeholder, { type PlaceholderOptions } from "@tiptap/extension-placeholder";
import TaskList from "@tiptap/extension-task-list";
import Typography from "@tiptap/extension-typography";
import { Markdown } from "@tiptap/markdown";
import type { AnyExtension, Extensions, ReactNodeViewProps } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import type React from "react";
import {
  INKADE_RAGGED_TABLE_GUARD,
  INKADE_RAGGED_TABLE_MARKED_OPTIONS,
} from "../markdown/ragged-table-tokenizer.ts";
import { InkadeHighlightMark } from "./highlight.ts";
import {
  createInkadeSmartPasteExtension,
  InkadeMarkdownPasteExtension,
  type InkadeSmartPasteOptions,
} from "./smart-paste.ts";
import { InkadeTaskItem } from "./task-item.ts";
import { InkadeWikilinkExtension, withWikilinkNodeView } from "./wikilink.ts";

export type InkadeEditorPreset = "inline" | "composer" | "full";

/**
 * Disable Tiptap's multiplication rule (`/\d+\s?([*x])\s?\d+$/`) because it lacks
 * word boundaries and corrupts alphanumeric IDs, hex literals, and `@` inline queries into `×`.
 */
export const ARTICLE_TYPOGRAPHY_EXTENSION = Typography.configure({
  multiplication: false,
});

export interface CreateInkadeBaseExtensionsOptions {
  readonly preset: InkadeEditorPreset;
  readonly disableUndoRedo?: boolean | undefined;
  readonly linkOnPaste?: boolean | undefined;
  readonly includeTypography?: boolean | undefined;
  readonly placeholder?: PlaceholderOptions["placeholder"] | undefined;
  readonly getSmartPasteOptions?: (() => InkadeSmartPasteOptions) | undefined;
  readonly onOpenWikilink?:
    | ((target: string, event?: MouseEvent | React.MouseEvent) => void)
    | undefined;
  readonly wikilinkNodeView?:
    | React.ComponentType<ReactNodeViewProps>
    | undefined;
  readonly extraExtensions?: readonly AnyExtension[] | undefined;
}

/**
 * Unified TipTap preset factory shared across inline/composer surfaces and full `ArticleEditor`,
 * guaranteeing consistent StarterKit, Link, TaskItem, Highlight, Wikilink, SmartPaste, and Markdown wiring.
 */
export function createInkadeBaseExtensions({
  preset,
  disableUndoRedo = false,
  linkOnPaste = false,
  includeTypography = preset === "full",
  placeholder,
  getSmartPasteOptions,
  onOpenWikilink,
  wikilinkNodeView,
  extraExtensions = [],
}: CreateInkadeBaseExtensionsOptions): Extensions {
  const isInline = preset === "inline";
  const wikilinkBase = wikilinkNodeView
    ? withWikilinkNodeView(wikilinkNodeView)
    : InkadeWikilinkExtension;

  const extensions: Extensions = [
    StarterKit.configure({
      link: false,
      codeBlock: false,
      ...(preset === "full" ? { dropcursor: { color: "var(--primary)", width: 2 } } : {}),
      ...(disableUndoRedo ? { undoRedo: false } : {}),
      ...(isInline
        ? {
            heading: false,
            blockquote: false,
            bulletList: false,
            orderedList: false,
            horizontalRule: false,
          }
        : {}),
    }),
    Link.configure({
      openOnClick: false,
      autolink: true,
      linkOnPaste,
    }),
    ...(includeTypography ? [ARTICLE_TYPOGRAPHY_EXTENSION] : []),
    ...(placeholder
      ? [
          Placeholder.configure({
            showOnlyCurrent: true,
            includeChildren: false,
            placeholder,
          }),
        ]
      : []),
    ...(isInline
      ? []
      : [
          TaskList,
          InkadeTaskItem.configure({
            nested: true,
            HTMLAttributes: {
              "data-type": "taskItem",
            },
          }),
        ]),
    InkadeHighlightMark,
    wikilinkBase.configure({
      onOpenWikilink,
    }),
    Markdown.configure({ markedOptions: INKADE_RAGGED_TABLE_MARKED_OPTIONS }),
    getSmartPasteOptions
      ? createInkadeSmartPasteExtension({ getOptions: getSmartPasteOptions })
      : InkadeMarkdownPasteExtension,
    ...extraExtensions,
    INKADE_RAGGED_TABLE_GUARD,
  ];

  return extensions;
}
