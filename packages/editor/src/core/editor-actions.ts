import {
  Heading1Icon,
  Heading2Icon,
  Heading3Icon,
} from "@inkade/ui";
import { ParagraphIcon } from "@solar-icons/react/linear/paragraph";
import { AltArrowRightIcon } from "@solar-icons/react/linear/alt-arrow-right";
import { ArrowDownIcon } from "@solar-icons/react/linear/arrow-down";
import { ArrowUpIcon } from "@solar-icons/react/linear/arrow-up";
import { CheckSquareIcon } from "@solar-icons/react/linear/check-square";
import { CodeIcon } from "@solar-icons/react/linear/code";
import { Code2Icon } from "@solar-icons/react/linear/code-2";
import { CopyIcon } from "@solar-icons/react/linear/copy";
import { ExportIcon } from "@solar-icons/react/linear/export";
import { InfoCircleIcon } from "@solar-icons/react/linear/info-circle";
import { ListIcon } from "@solar-icons/react/linear/list";
import { ListOrderedIcon } from "@solar-icons/react/linear/list-ordered";
import { QuoteIcon } from "@solar-icons/react/linear/quote";
import { TextBoldIcon } from "@solar-icons/react/linear/text-bold";
import { TextCrossIcon } from "@solar-icons/react/linear/text-cross";
import { TextItalicIcon } from "@solar-icons/react/linear/text-italic";
import { TextUnderlineIcon } from "@solar-icons/react/linear/text-underline";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import type { Editor } from "@tiptap/react";
import type React from "react";
import type { InkadeTranslationKey } from "./editor-formatters.ts";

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

export type BlockTurnIntoTarget =
  | "paragraph"
  | "h1"
  | "h2"
  | "h3"
  | "bullet"
  | "ordered"
  | "task"
  | "blockquote"
  | "code"
  | "callout"
  | "toggle";

export type ToolbarBlockGroup = "heading" | "block";

export interface BlockTypeActionSpec {
  readonly target: BlockTurnIntoTarget;
  readonly menuLabelKey: InkadeTranslationKey;
  readonly toolbarLabelKey?: InkadeTranslationKey | undefined;
  readonly bubbleLabelKey?: InkadeTranslationKey | undefined;
  readonly toolbarGroup?: ToolbarBlockGroup | undefined;
  readonly includeInBubbleTurn: boolean;
  readonly icon: React.ComponentType<{ className?: string }>;
  readonly toolbarIcon?: React.ComponentType<{ className?: string }> | undefined;
  readonly isActive: (editor: Editor) => boolean;
  readonly toggleFromToolbar: (editor: Editor) => boolean;
  readonly applyTurnIntoSelection: (editor: Editor) => boolean;
}

/**
 * Single source of truth driving `ArticleFormattingToolbar`, `EditorBubbleMenu`,
 * `EditorDragHandle`, and `block-turn-into.ts`.
 */
export const ARTICLE_BLOCK_TYPES: readonly BlockTypeActionSpec[] = [
  {
    target: "paragraph",
    menuLabelKey: "editor.slashParagraph",
    bubbleLabelKey: "editor.slashParagraph",
    includeInBubbleTurn: true,
    icon: ParagraphIcon,
    isActive: (ed) => ed.isActive("paragraph"),
    toggleFromToolbar: (ed) => ed.chain().focus().setParagraph().run(),
    applyTurnIntoSelection: (ed) =>
      ed.isActive("paragraph") ? false : ed.chain().focus().setParagraph().run(),
  },
  {
    target: "h1",
    menuLabelKey: "editor.slashHeading1",
    toolbarLabelKey: "editor.heading1",
    bubbleLabelKey: "editor.heading1",
    toolbarGroup: "heading",
    includeInBubbleTurn: true,
    icon: Heading1Icon,
    isActive: (ed) => ed.isActive("heading", { level: 1 }),
    toggleFromToolbar: (ed) => ed.chain().focus().toggleHeading({ level: 1 }).run(),
    applyTurnIntoSelection: (ed) =>
      ed.isActive("heading", { level: 1 })
        ? false
        : ed.chain().focus().setHeading({ level: 1 }).run(),
  },
  {
    target: "h2",
    menuLabelKey: "editor.slashHeading2",
    toolbarLabelKey: "editor.heading2",
    bubbleLabelKey: "editor.heading2",
    toolbarGroup: "heading",
    includeInBubbleTurn: true,
    icon: Heading2Icon,
    isActive: (ed) => ed.isActive("heading", { level: 2 }),
    toggleFromToolbar: (ed) => ed.chain().focus().toggleHeading({ level: 2 }).run(),
    applyTurnIntoSelection: (ed) =>
      ed.isActive("heading", { level: 2 })
        ? false
        : ed.chain().focus().setHeading({ level: 2 }).run(),
  },
  {
    target: "h3",
    menuLabelKey: "editor.slashHeading3",
    toolbarLabelKey: "editor.heading3",
    bubbleLabelKey: "editor.heading3",
    toolbarGroup: "heading",
    includeInBubbleTurn: true,
    icon: Heading3Icon,
    isActive: (ed) => ed.isActive("heading", { level: 3 }),
    toggleFromToolbar: (ed) => ed.chain().focus().toggleHeading({ level: 3 }).run(),
    applyTurnIntoSelection: (ed) =>
      ed.isActive("heading", { level: 3 })
        ? false
        : ed.chain().focus().setHeading({ level: 3 }).run(),
  },
  {
    target: "bullet",
    menuLabelKey: "editor.slashBulletList",
    toolbarLabelKey: "editor.bulletList",
    bubbleLabelKey: "editor.bulletList",
    toolbarGroup: "block",
    includeInBubbleTurn: true,
    icon: ListIcon,
    isActive: (ed) => ed.isActive("bulletList"),
    toggleFromToolbar: (ed) => ed.chain().focus().toggleBulletList().run(),
    applyTurnIntoSelection: (ed) =>
      ed.isActive("bulletList") ? false : ed.chain().focus().toggleBulletList().run(),
  },
  {
    target: "ordered",
    menuLabelKey: "editor.slashOrderedList",
    toolbarLabelKey: "editor.orderedList",
    bubbleLabelKey: "editor.orderedList",
    toolbarGroup: "block",
    includeInBubbleTurn: true,
    icon: ListOrderedIcon,
    isActive: (ed) => ed.isActive("orderedList"),
    toggleFromToolbar: (ed) => ed.chain().focus().toggleOrderedList().run(),
    applyTurnIntoSelection: (ed) =>
      ed.isActive("orderedList") ? false : ed.chain().focus().toggleOrderedList().run(),
  },
  {
    target: "task",
    menuLabelKey: "editor.slashTaskList",
    toolbarLabelKey: "editor.taskList",
    bubbleLabelKey: "editor.taskList",
    toolbarGroup: "block",
    includeInBubbleTurn: true,
    icon: CheckSquareIcon,
    isActive: (ed) => ed.isActive("taskList"),
    toggleFromToolbar: (ed) => ed.chain().focus().toggleTaskList().run(),
    applyTurnIntoSelection: (ed) =>
      ed.isActive("taskList") ? false : ed.chain().focus().toggleTaskList().run(),
  },
  {
    target: "blockquote",
    menuLabelKey: "editor.blockquote",
    toolbarLabelKey: "editor.blockquote",
    bubbleLabelKey: "editor.blockquote",
    toolbarGroup: "block",
    includeInBubbleTurn: true,
    icon: QuoteIcon,
    isActive: (ed) => ed.isActive("blockquote"),
    toggleFromToolbar: (ed) => ed.chain().focus().toggleBlockquote().run(),
    applyTurnIntoSelection: (ed) =>
      ed.isActive("blockquote") ? false : ed.chain().focus().toggleBlockquote().run(),
  },
  {
    target: "code",
    menuLabelKey: "editor.slashCodeBlock",
    toolbarLabelKey: "editor.slashCodeBlock",
    toolbarGroup: "block",
    includeInBubbleTurn: false,
    icon: CodeIcon,
    toolbarIcon: Code2Icon,
    isActive: (ed) => ed.isActive("codeBlock"),
    toggleFromToolbar: (ed) => ed.chain().focus().toggleCodeBlock().run(),
    applyTurnIntoSelection: (ed) =>
      ed.isActive("codeBlock") ? false : ed.chain().focus().toggleCodeBlock().run(),
  },
  {
    target: "callout",
    menuLabelKey: "editor.slashCalloutNote",
    includeInBubbleTurn: false,
    icon: InfoCircleIcon,
    isActive: (ed) => ed.isActive("inkadeCallout"),
    toggleFromToolbar: () => false,
    applyTurnIntoSelection: () => false,
  },
  {
    target: "toggle",
    menuLabelKey: "editor.slashToggle",
    includeInBubbleTurn: false,
    icon: AltArrowRightIcon,
    isActive: (ed) => ed.isActive("inkadeToggle"),
    toggleFromToolbar: () => false,
    applyTurnIntoSelection: () => false,
  },
];

export const BLOCK_TURN_INTO_OPTIONS: readonly BlockTypeActionSpec[] = ARTICLE_BLOCK_TYPES;

export const ARTICLE_BLOCK_TYPE_MAP: Readonly<Record<BlockTurnIntoTarget, BlockTypeActionSpec>> =
  Object.fromEntries(ARTICLE_BLOCK_TYPES.map((spec) => [spec.target, spec])) as Readonly<
    Record<BlockTurnIntoTarget, BlockTypeActionSpec>
  >;

export type BlockHandleActionId =
  | "moveUp"
  | "moveDown"
  | "turnInto"
  | "calloutBelow"
  | "toggleBelow"
  | "duplicate"
  | "copyText"
  | "extract"
  | "delete";

export interface BlockHandleActionDescriptor {
  readonly id: BlockHandleActionId;
  readonly labelKey: InkadeTranslationKey;
  readonly keywords: string;
  readonly icon: React.ComponentType<{ className?: string }>;
  readonly variant?: "destructive" | undefined;
}

/**
 * Declarative action descriptor table driving `EditorDragHandle` filtering and menu rendering.
 */
export const BLOCK_ACTION_DESCRIPTORS: readonly BlockHandleActionDescriptor[] = [
  { id: "moveUp", labelKey: "editor.blockMoveUp", keywords: "move up 上移", icon: ArrowUpIcon },
  {
    id: "moveDown",
    labelKey: "editor.blockMoveDown",
    keywords: "move down 下移",
    icon: ArrowDownIcon,
  },
  {
    id: "turnInto",
    labelKey: "editor.blockTurnInto",
    keywords: "turn into heading list quote code callout toggle 转换",
    icon: ParagraphIcon,
  },
  {
    id: "calloutBelow",
    labelKey: "editor.blockInsertCalloutBelow",
    keywords: "callout alert 提示",
    icon: InfoCircleIcon,
  },
  {
    id: "toggleBelow",
    labelKey: "editor.blockInsertToggleBelow",
    keywords: "toggle collapse 折叠",
    icon: AltArrowRightIcon,
  },
  {
    id: "duplicate",
    labelKey: "editor.blockDuplicate",
    keywords: "duplicate copy 复制",
    icon: CopyIcon,
  },
  {
    id: "copyText",
    labelKey: "editor.blockCopyLink",
    keywords: "copy text 复制",
    icon: CopyIcon,
  },
  {
    id: "extract",
    labelKey: "editor.extractToDocument",
    keywords: "extract split document 拆出 独立文档",
    icon: ExportIcon,
  },
  {
    id: "delete",
    labelKey: "editor.blockDelete",
    keywords: "delete remove 删除",
    icon: TrashBinMinimalisticIcon,
    variant: "destructive",
  },
];
