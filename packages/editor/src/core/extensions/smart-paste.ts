import type { EditorState } from "@tiptap/pm/state";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Extension } from "@tiptap/react";
import { sanitizeExternalHtml, sanitizeMarkdownRawHtml } from "../html-sanitize.ts";
import { normalizeExternalUrl } from "../url-utils.ts";

const SMART_PASTE_PLUGIN_KEY = new PluginKey("inkadeSmartPaste");

const SINGLE_URL_REGEX = /^(?:https?:\/\/|mailto:)[^\s]+$/i;
const ATX_HEADING_REGEX = /^#{1,6}[ \t]+\S/;
const FENCED_CODE_REGEX = /^[ \t]*(`{3,}|~{3,})(?:[^\s`~]*)?[ \t]*$/;
const BLOCKQUOTE_REGEX = /^[ \t]*>[ \t]+\S/;
const TASK_LIST_REGEX = /^[ \t]*[-*+][ \t]+\[[ xX]\][ \t]+\S/;
const UNORDERED_LIST_REGEX = /^[ \t]*[-*+][ \t]+\S/;
const ORDERED_LIST_REGEX = /^[ \t]*\d+\.[ \t]+\S/;
const HORIZONTAL_RULE_REGEX = /^[ \t]*(?:---+|\*\*\*+|___+)[ \t]*$/;
const TABLE_ROW_REGEX = /^(?! {0,3}>).*\|.*$/;
const TABLE_SEPARATOR_REGEX =
  /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+\|?[ \t]*$|^[ \t]*\|[ \t]*:?-+:?[ \t]*\|[ \t]*$/;
const MATH_FENCE_REGEX = /^[ \t]*\$\$[ \t]*$/;
const CALLOUT_OR_CONTAINER_REGEX = /^[ \t]*(?:>[ \t]*\[![\w-]+\]|:::[ \t]*\w+)/;

export interface BareUrlPastePayload {
  readonly url: string;
  readonly from: number;
  readonly to: number;
}

export interface InkadeSmartPasteOptions {
  readonly readOnly?: boolean | undefined;
  readonly onUploadFiles?: ((files: File[]) => void) | undefined;
  readonly onBareUrlPaste?: ((payload: BareUrlPastePayload) => void) | undefined;
}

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

function isSelectionInsideCodeContext(state: EditorState): boolean {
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
 * Shared smart clipboard paste extension used across both `ArticleEditor` and
 * `@inkade/editor/composer`: parses block-level Markdown pastes cleanly, wraps selected
 * prose in safe links on URL paste, and optionally raises bare HTTP(S) URLs for inline
 * bookmark/clip enrichment without ever mutating read-only editors or rich HTML pastes.
 */
export function createInkadeSmartPasteExtension(config?: {
  readonly getOptions?: (() => InkadeSmartPasteOptions) | undefined;
}): Extension {
  return Extension.create({
    name: "inkadeMarkdownPaste",

    addProseMirrorPlugins() {
      const editor = this.editor;

      return [
        new Plugin({
          key: SMART_PASTE_PLUGIN_KEY,
          props: {
            transformPastedHTML(html) {
              return sanitizeExternalHtml(html);
            },
            handlePaste(view, event) {
              const opts = config?.getOptions?.();
              if (!view.editable || opts?.readOnly || !editor.markdown) {
                return false;
              }

              const clipboardData = event.clipboardData;
              if (!clipboardData) {
                return false;
              }

              if (clipboardData.files && clipboardData.files.length > 0) {
                if (opts?.onUploadFiles) {
                  event.preventDefault();
                  opts.onUploadFiles(Array.from(clipboardData.files));
                  return true;
                }
                return false;
              }

              const html = clipboardData.getData("text/html");
              if (html.trim().length > 0) {
                return false;
              }

              const plain = clipboardData.getData("text/plain");
              if (!plain || isSelectionInsideCodeContext(view.state)) {
                return false;
              }

              const trimmed = plain.trim();
              if (SINGLE_URL_REGEX.test(trimmed)) {
                const safeUrl = normalizeExternalUrl(trimmed);
                if (!safeUrl) {
                  return false;
                }
                if (!view.state.selection.empty) {
                  const updated = editor.chain().focus().setLink({ href: safeUrl }).run();
                  if (updated) {
                    event.preventDefault();
                    return true;
                  }
                } else if (/^https?:\/\//i.test(safeUrl) && opts?.onBareUrlPaste) {
                  const insertFrom = view.state.selection.from;
                  const inserted = editor
                    .chain()
                    .focus()
                    .insertContent({
                      type: "text",
                      text: safeUrl,
                      marks: [{ type: "link", attrs: { href: safeUrl } }],
                    })
                    .run();
                  if (inserted) {
                    opts.onBareUrlPaste({
                      url: safeUrl,
                      from: insertFrom,
                      to: insertFrom + safeUrl.length,
                    });
                    event.preventDefault();
                    return true;
                  }
                }
                return false;
              }

              if (!looksLikeBlockMarkdown(plain)) {
                return false;
              }

              const normalized = plain.replace(/\r\n?/g, "\n");
              try {
                const inserted = editor.commands.insertContent(
                  sanitizeMarkdownRawHtml(normalized),
                  {
                    contentType: "markdown",
                  },
                );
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
}

export const InkadeMarkdownPasteExtension = createInkadeSmartPasteExtension();
