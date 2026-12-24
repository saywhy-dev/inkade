import { normalizeCalloutKind } from "@inkade/core/pure";
import type { MobileEditorCommand } from "@inkade/core/pure";
import type { Editor } from "@tiptap/react";
import type {
  ArticleTriggerInsertInput,
  ExecuteArticleCommandOptions,
} from "../types.ts";
import {
  blurDocumentActiveElement,
  clampTableDimension,
  executeBackspace,
  executeEditLink,
  executeInsertDate,
  executeInsertNewline,
  executeListIndent,
  executeToggleHighlight,
  moveTopLevelBlock,
  startCommandChain,
  type ArticleEditorChain,
} from "./article-command-helpers.ts";

const WIKILINK_INSERT_RE = /^\[\[([^[\]]+)\]\]\s*$/;

type SimpleArticleCommand = Extract<
  MobileEditorCommand,
  | "bold"
  | "italic"
  | "strike"
  | "code"
  | "heading1"
  | "heading2"
  | "heading3"
  | "bulletList"
  | "orderedList"
  | "taskList"
  | "blockquote"
  | "codeBlock"
  | "horizontalRule"
  | "insert_divider"
  | "undo"
  | "redo"
>;

const SIMPLE_CHAIN_COMMANDS: Readonly<
  Record<SimpleArticleCommand, (chain: ArticleEditorChain) => boolean>
> = {
  bold: (chain) => chain.toggleBold().run(),
  italic: (chain) => chain.toggleItalic().run(),
  strike: (chain) => chain.toggleStrike().run(),
  code: (chain) => chain.toggleCode().run(),
  heading1: (chain) => chain.toggleHeading({ level: 1 }).run(),
  heading2: (chain) => chain.toggleHeading({ level: 2 }).run(),
  heading3: (chain) => chain.toggleHeading({ level: 3 }).run(),
  bulletList: (chain) => chain.toggleBulletList().run(),
  orderedList: (chain) => chain.toggleOrderedList().run(),
  taskList: (chain) => chain.toggleTaskList().run(),
  blockquote: (chain) => chain.toggleBlockquote().run(),
  codeBlock: (chain) => chain.toggleCodeBlock().run(),
  horizontalRule: (chain) => chain.setHorizontalRule().run(),
  insert_divider: (chain) => chain.setHorizontalRule().run(),
  undo: (chain) => chain.undo().run(),
  redo: (chain) => chain.redo().run(),
};

function isSimpleArticleCommand(command: MobileEditorCommand): command is SimpleArticleCommand {
  return Object.hasOwn(SIMPLE_CHAIN_COMMANDS, command);
}

/**
 * Executes any `MobileEditorCommand` against a live TipTap `Editor` instance with
 * optional blur preservation and selection restoration for external toolbars/overlays.
 */
export function executeArticleEditorCommand(
  editor: Editor | null,
  command: MobileEditorCommand,
  payload?: Readonly<Record<string, unknown>>,
  options?: ExecuteArticleCommandOptions,
): boolean {
  if (!editor || editor.isDestroyed) {
    if (command === "blur") {
      blurDocumentActiveElement();
      return true;
    }
    return false;
  }

  const preserveBlur = Boolean(options?.preserveBlur || payload?.preserveBlur === true);
  const savedSelection = options?.savedSelection;
  const chain = (): ArticleEditorChain => startCommandChain(editor, preserveBlur, savedSelection);

  if (isSimpleArticleCommand(command)) {
    return SIMPLE_CHAIN_COMMANDS[command](chain());
  }

  switch (command) {
    case "insert_date":
      return executeInsertDate(chain(), payload);
    case "insert_table": {
      const tableChain = chain();
      if (typeof tableChain.insertTable !== "function") return false;
      return tableChain
        .insertTable({
          rows: clampTableDimension(payload?.rows, 3),
          cols: clampTableDimension(payload?.cols, 3),
          withHeaderRow: true,
        })
        .run();
    }
    case "insert_callout": {
      const kind = normalizeCalloutKind(typeof payload?.kind === "string" ? payload.kind : "note");
      return chain()
        .insertContent({
          type: "inkadeCallout",
          attrs: { kind },
          content: [{ type: "paragraph" }],
        })
        .run();
    }
    case "toggle_highlight":
      return executeToggleHighlight(editor, chain(), payload);
    case "backspace":
      return executeBackspace(editor, preserveBlur, savedSelection);
    case "insert_newline":
      return executeInsertNewline(editor, chain(), payload);
    case "edit_link":
      return executeEditLink(editor, payload, preserveBlur, savedSelection);
    case "indent":
      return executeListIndent(editor, "indent", chain);
    case "outdent":
      return executeListIndent(editor, "outdent", chain);
    case "moveUp":
      return moveTopLevelBlock(editor, "up", preserveBlur, savedSelection);
    case "moveDown":
      return moveTopLevelBlock(editor, "down", preserveBlur, savedSelection);
    case "focus":
      return editor.commands.focus();
    case "blur": {
      const ok = editor.commands.blur();
      editor.view.dom.blur();
      blurDocumentActiveElement();
      return ok;
    }
    case "zoomIn":
    case "zoomOut":
      return false;
  }
}

/**
 * Replaces a trigger range (or current selection) with plain text or an `inkadeWikilink` node
 * when `text` matches `[[target]]`.
 */
export function insertTextAtArticleEditorTrigger(
  editor: Editor | null,
  input: ArticleTriggerInsertInput,
): boolean {
  if (!editor || editor.isDestroyed) return false;
  const docSize = editor.state.doc.content.size;
  const sel = editor.state.selection;
  const rawFrom = input.replaceFrom ?? input.activeTrigger?.from ?? sel.from;
  const rawTo = input.replaceTo ?? input.activeTrigger?.to ?? sel.to;
  const from = Math.max(0, Math.min(rawFrom, docSize));
  const to = Math.max(from, Math.min(rawTo, docSize));

  const wikiMatch = WIKILINK_INSERT_RE.exec(input.text.trim());
  if (wikiMatch?.[1]) {
    return editor
      .chain()
      .focus()
      .insertContentAt({ from, to }, [
        { type: "inkadeWikilink", attrs: { target: wikiMatch[1] } },
        { type: "text", text: " " },
      ])
      .run();
  }

  return editor.chain().focus().insertContentAt({ from, to }, input.text).run();
}
