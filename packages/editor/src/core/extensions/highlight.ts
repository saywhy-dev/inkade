import {
  HIGHLIGHT_COLOR_PATTERN,
  HIGHLIGHT_COLORS,
  normalizeHighlightColor,
} from "@inkade/core/pure";
import type { HighlightColor } from "@inkade/core";
import { Mark, mergeAttributes } from "@tiptap/react";
import { renderMarkdownChildren } from "./markdown-node-helpers.ts";

const HTML_MARK_ATTR_FIRST_RE = new RegExp(
  `^<mark\\b[^>]*data-inkade-mark=["']true["'][^>]*data-color=["'](${HIGHLIGHT_COLOR_PATTERN})["'][^>]*>([\\s\\S]+?)<\\/mark>`,
  "i",
);
const HTML_MARK_COLOR_FIRST_RE = new RegExp(
  `^<mark\\b[^>]*data-color=["'](${HIGHLIGHT_COLOR_PATTERN})["'][^>]*data-inkade-mark=["']true["'][^>]*>([\\s\\S]+?)<\\/mark>`,
  "i",
);
const EQUALS_HIGHLIGHT_RE = /^==(?!=)(?!\s)([^\n=]|[^\n=][^\n]*?[^\s=])==/;

export const InkadeHighlightMark = Mark.create({
  name: "inkadeHighlight",
  markdownTokenName: "inkadeHighlight",

  addAttributes() {
    return {
      color: { default: HIGHLIGHT_COLORS.byKey.Amber satisfies HighlightColor },
      hasNote: {
        default: false,
        parseHTML: (el) => el.getAttribute("data-has-note") === "true",
        renderHTML: (attrs) => (attrs.hasNote ? { "data-has-note": "true" } : {}),
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: "mark[data-inkade-mark]",
        getAttrs: (el) => {
          if (typeof el === "string") return false;
          return { color: normalizeHighlightColor(el.getAttribute("data-color")) };
        },
      },
      {
        tag: "mark",
        getAttrs: (el) => {
          if (typeof el === "string") return false;
          return { color: normalizeHighlightColor(el.getAttribute("data-color")) };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const color = normalizeHighlightColor(HTMLAttributes.color);
    const { hasNote, ...restAttrs } = HTMLAttributes;
    return [
      "mark",
      mergeAttributes(restAttrs, {
        "data-inkade-mark": "true",
        "data-color": color,
        ...(hasNote ? { "data-has-note": "true" } : {}),
      }),
      0,
    ];
  },

  markdownTokenizer: {
    name: "inkadeHighlight",
    level: "inline",
    start(src: string) {
      const eqIdx = src.indexOf("==");
      const markIdx = src.search(/<mark\b[^>]*data-inkade-mark/i);
      if (eqIdx === -1) return markIdx;
      if (markIdx === -1) return eqIdx;
      return Math.min(eqIdx, markIdx);
    },
    tokenize(src: string, _tokens, helpers) {
      const htmlMatch = HTML_MARK_ATTR_FIRST_RE.exec(src) ?? HTML_MARK_COLOR_FIRST_RE.exec(src);
      if (htmlMatch?.[2]) {
        return {
          type: "inkadeHighlight",
          raw: htmlMatch[0],
          color: normalizeHighlightColor(htmlMatch[1]),
          tokens: helpers.inlineTokens(htmlMatch[2]),
        };
      }

      const eqMatch = EQUALS_HIGHLIGHT_RE.exec(src);
      if (eqMatch?.[1]) {
        return {
          type: "inkadeHighlight",
          raw: eqMatch[0],
          color: HIGHLIGHT_COLORS.byKey.Amber satisfies HighlightColor,
          tokens: helpers.inlineTokens(eqMatch[1]),
        };
      }
      return undefined;
    },
  },

  parseMarkdown(token, helpers) {
    const color = normalizeHighlightColor((token as { color?: unknown }).color);
    return helpers.applyMark("inkadeHighlight", helpers.parseInline(token.tokens ?? []), { color });
  },

  renderMarkdown(node, h) {
    const color = normalizeHighlightColor(node.attrs?.color);
    const inner = renderMarkdownChildren(node, h);
    if (color === HIGHLIGHT_COLORS.byKey.Amber) {
      return `==${inner}==`;
    }
    return `<mark data-inkade-mark="true" data-color="${color}">${inner}</mark>`;
  },
});
