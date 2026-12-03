import type { HighlightColor } from "@inkade/core";
import type { Editor } from "@tiptap/react";
import { CodeIcon } from "@solar-icons/react/linear/code";
import { TextBoldIcon } from "@solar-icons/react/linear/text-bold";
import { TextCrossIcon } from "@solar-icons/react/linear/text-cross";
import { TextItalicIcon } from "@solar-icons/react/linear/text-italic";
import { TextUnderlineIcon } from "@solar-icons/react/linear/text-underline";
import type React from "react";

export type InlineFormattingMarkId = "bold" | "italic" | "underline" | "strike" | "code";

export interface InlineFormattingActionSpec {
  readonly id: InlineFormattingMarkId;
  readonly labelKey:
    | "editor.bold"
    | "editor.italic"
    | "editor.underline"
    | "editor.strike"
    | "editor.inlineCode";
  readonly icon: React.ComponentType<{ className?: string }>;
  readonly toggle: (editor: Editor) => void;
}

export const INLINE_MARK_ACTIONS: readonly InlineFormattingActionSpec[] = [
  {
    id: "bold",
    labelKey: "editor.bold",
    icon: TextBoldIcon,
    toggle: (editor) => {
      editor.chain().focus().toggleBold().run();
    },
  },
  {
    id: "italic",
    labelKey: "editor.italic",
    icon: TextItalicIcon,
    toggle: (editor) => {
      editor.chain().focus().toggleItalic().run();
    },
  },
  {
    id: "underline",
    labelKey: "editor.underline",
    icon: TextUnderlineIcon,
    toggle: (editor) => {
      editor.chain().focus().toggleUnderline().run();
    },
  },
  {
    id: "strike",
    labelKey: "editor.strike",
    icon: TextCrossIcon,
    toggle: (editor) => {
      editor.chain().focus().toggleStrike().run();
    },
  },
  {
    id: "code",
    labelKey: "editor.inlineCode",
    icon: CodeIcon,
    toggle: (editor) => {
      editor.chain().focus().toggleCode().run();
    },
  },
];

export const HIGHLIGHT_COLOR_SWATCHES: ReadonlyArray<{
  readonly color: HighlightColor;
  readonly cls: string;
}> = [
  { color: "amber", cls: "bg-amber-400" },
  { color: "emerald", cls: "bg-emerald-400" },
  { color: "blue", cls: "bg-blue-400" },
  { color: "rose", cls: "bg-rose-400" },
];
