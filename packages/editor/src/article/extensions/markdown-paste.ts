import { Extension } from "@tiptap/react";
import { Plugin, PluginKey } from "@tiptap/pm/state";

const MARKDOWN_PASTE_PLUGIN_KEY = new PluginKey("inkadeMarkdownPaste");

const SINGLE_URL_REGEX = /^(?:https?:\/\/|mailto:)[^\s]+$/i;
const ATX_HEADING_REGEX = /^#{1,6}[ \t]+\S/;
const FENCED_CODE_REGEX = /^[ \t]*(`{3,}|~{3,})(?:[^\s`~]*)?[ \t]*$/;
const BLOCKQUOTE_REGEX = /^[ \t]*>[ \t]+\S/;
const TASK_LIST_REGEX = /^[ \t]*[-*+][ \t]+\[[ xX]\][ \t]+\S/;
const UNORDERED_LIST_REGEX = /^[ \t]*[-*+][ \t]+\S/;
const ORDERED_LIST_REGEX = /^[ \t]*\d+\.[ \t]+\S/;
const HORIZONTAL_RULE_REGEX = /^[ \t]*(?:---+|\*\*\*+|___+)[ \t]*$/;
const TABLE_ROW_REGEX = /^\|.+\|[ \t]*$/;
const TABLE_SEPARATOR_REGEX = /^\|?(?:[ \t]*:?-{3,}:?[ \t]*\|)+[ \t]*:?-{3,}:?[ \t]*\|?[ \t]*$/;
const MATH_FENCE_REGEX = /^[ \t]*\$\$[ \t]*$/;
const CALLOUT_OR_CONTAINER_REGEX = /^[ \t]*(?:>[ \t]*\[![\w-]+\]|:::[ \t]*\w+)/;

/**
 * Detects whether a plain-text clipboard payload contains block-level Markdown
 * syntax that TipTap's inline paste rules would otherwise leave as literal text.
 */
export function looksLikeBlockMarkdown(rawText: string): boolean {
  const normalized = rawText.replace(/\r\n?/g, "\n");
  const trimmed = normalized.trim();
  if (!trimmed || SINGLE_URL_REGEX.test(trimmed)) {
    return false;
  }

  const lines = normalized.split("\n");
  const hasMultipleLines = lines.length >= 2;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (
      ATX_HEADING_REGEX.test(line) ||
      FENCED_CODE_REGEX.test(line) ||
      BLOCKQUOTE_REGEX.test(line) ||
      TASK_LIST_REGEX.test(line) ||
      UNORDERED_LIST_REGEX.test(line) ||
      ORDERED_LIST_REGEX.test(line) ||
      CALLOUT_OR_CONTAINER_REGEX.test(line)
    ) {
      return true;
    }

    if (hasMultipleLines && (HORIZONTAL_RULE_REGEX.test(line) || MATH_FENCE_REGEX.test(line))) {
      return true;
    }

    if (
      i + 1 < lines.length &&
      TABLE_ROW_REGEX.test(line) &&
      TABLE_SEPARATOR_REGEX.test(lines[i + 1] ?? "")
    ) {
      return true;
    }
  }

  return false;
}

function isSelectionInsideCodeContext(state: import("@tiptap/pm/state").EditorState): boolean {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth >= 0; depth -= 1) {
    const node = $from.node(depth);
    if (node.type.spec.code || node.type.name === "codeBlock" || node.type.name === "inkadeMathBlock") {
      return true;
    }
  }
  return false;
}

/**
 * Parses plain-text block Markdown pastes through TipTap's registered `@tiptap/markdown`
 * parser so headings, lists, blockquotes, fenced code, tables, and custom blocks
 * become structured ProseMirror nodes instead of raw literal characters.
 */
export const InkadeMarkdownPasteExtension = Extension.create({
  name: "inkadeMarkdownPaste",

  addProseMirrorPlugins() {
    const editor = this.editor;

    return [
      new Plugin({
        key: MARKDOWN_PASTE_PLUGIN_KEY,
        props: {
          handlePaste(view, event) {
            if (!view.editable || !editor.markdown) {
              return false;
            }

            const clipboardData = event.clipboardData;
            if (!clipboardData) {
              return false;
            }

            if (clipboardData.files && clipboardData.files.length > 0) {
              return false;
            }

            // Preserve rich HTML pastes (web pages, Word/Docs, ProseMirror internal slices).
            const html = clipboardData.getData("text/html");
            if (html.trim().length > 0) {
              return false;
            }

            const plain = clipboardData.getData("text/plain");
            if (!plain || isSelectionInsideCodeContext(view.state) || !looksLikeBlockMarkdown(plain)) {
              return false;
            }

            const normalized = plain.replace(/\r\n?/g, "\n");
            try {
              const inserted = editor.commands.insertContent(normalized, {
                contentType: "markdown",
              });
              if (inserted) {
                event.preventDefault();
                return true;
              }
            } catch {
              // Fall back to default plain-text paste if Markdown parsing throws on malformed input.
            }

            return false;
          },
        },
      }),
    ];
  },
});
