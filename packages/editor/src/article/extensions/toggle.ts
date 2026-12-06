import { mergeAttributes, Node, ReactNodeViewRenderer } from "@tiptap/react";
import {
  readBooleanAttr,
  readStringAttr,
  readTokenBoolean,
  readTokenString,
} from "../../core/extensions/markdown-node-helpers.ts";
import { maskMarkdownCodeBlocksAndSpans } from "../../markdown/code-mask.ts";
import { ToggleNodeView } from "../node-views/ToggleNodeView.tsx";

function unescapeSummary(raw: string): string {
  return raw
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .trim();
}

export const InkadeToggleExtension = Node.create({
  name: "inkadeToggle",
  group: "block",
  content: "block+",
  defining: true,
  markdownTokenName: "inkadeToggle",

  addAttributes() {
    return {
      summary: { default: "" },
      open: { default: true },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'details[data-type="inkade-toggle"]',
        getAttrs: (el) => {
          if (typeof el === "string") return false;
          return {
            summary: el.getAttribute("data-summary") ?? "",
            open: el.getAttribute("data-open") !== "false",
          };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "details",
      mergeAttributes(HTMLAttributes, {
        "data-type": "inkade-toggle",
        "data-summary": readStringAttr(HTMLAttributes, "summary"),
        "data-open": readBooleanAttr(HTMLAttributes, "open", true) ? "true" : "false",
      }),
      0,
    ];
  },

  markdownTokenizer: {
    name: "inkadeToggle",
    level: "block",
    start(src: string) {
      return src.search(/^<details(?:\s[^>]*)?>/im);
    },
    tokenize(src: string, _tokens, helpers) {
      const openMatch =
        /^<details(\s[^>]*)?>\s*\n?<summary>([\s\S]*?)<\/summary>\s*\n?/i.exec(src);
      if (!openMatch) return undefined;

      const attrs = openMatch[1] ?? "";
      const isOpen = !/\bdata-open=["']false["']/i.test(attrs);
      const summary = unescapeSummary(openMatch[2] ?? "");

      // Depth-count nested <details>...</details> pairs against a code-masked copy so
      // </details> inside fenced or inline code blocks never prematurely closes the toggle.
      const bodyOffset = openMatch[0].length;
      const startsAtLineBoundary = bodyOffset === 0 || src[bodyOffset - 1] === "\n";
      const maskedBody = maskMarkdownCodeBlocksAndSpans(
        src.slice(bodyOffset),
        startsAtLineBoundary,
      );
      const tagRegex = /<\/?details\b[^>]*>/gi;
      let depth = 1;
      let bodyEndIdx = -1;
      let rawEndIdx = -1;
      let tagMatch: RegExpExecArray | null;
      while ((tagMatch = tagRegex.exec(maskedBody)) !== null) {
        if (tagMatch[0].startsWith("</")) {
          depth -= 1;
          if (depth === 0) {
            bodyEndIdx = bodyOffset + tagMatch.index;
            rawEndIdx = bodyEndIdx + tagMatch[0].length;
            break;
          }
        } else {
          depth += 1;
        }
      }
      if (bodyEndIdx < 0 || rawEndIdx < 0) return undefined;

      const trailingWs = /^\s*(?:\n+|$)/.exec(src.slice(rawEndIdx));
      const fullRaw = src.slice(0, rawEndIdx + (trailingWs ? trailingWs[0].length : 0));
      const bodyMarkdown = src.slice(openMatch[0].length, bodyEndIdx).trim();

      return {
        type: "inkadeToggle",
        raw: fullRaw,
        summary,
        open: isOpen,
        tokens: bodyMarkdown ? helpers.blockTokens(`${bodyMarkdown}\n`) : [],
      };
    },
  },

  parseMarkdown(token, helpers) {
    const parsedChildren = helpers.parseChildren(token.tokens ?? []);
    return helpers.createNode(
      "inkadeToggle",
      {
        summary: readTokenString(token, "summary"),
        open: readTokenBoolean(token, "open", true),
      },
      parsedChildren.length > 0 ? parsedChildren : [helpers.createNode("paragraph", {}, [])],
    );
  },

  renderMarkdown(node, h) {
    const rawSummary = readStringAttr(node.attrs, "summary");
    const safeSummary = rawSummary
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
    const inner = h.renderChildren(node, "\n\n").trim();
    const openAttr = readBooleanAttr(node.attrs, "open", true) ? "" : ' data-open="false"';
    return `<details${openAttr}>\n<summary>${safeSummary}</summary>\n\n${inner}\n\n</details>`;
  },

  addNodeView() {
    return ReactNodeViewRenderer(ToggleNodeView);
  },
});
