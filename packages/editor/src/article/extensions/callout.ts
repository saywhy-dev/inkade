import {
  GFM_CALLOUT_BLOCK_REGEX,
  GFM_CALLOUT_LINE_START_REGEX,
  normalizeCalloutKind,
} from "@inkade/core/pure";
import type { GfmCalloutKind } from "@inkade/core";
import { mergeAttributes, Node, ReactNodeViewRenderer } from "@tiptap/react";
import {
  readStringAttr,
  readTokenString,
} from "../../core/extensions/markdown-node-helpers.ts";
import { CalloutNodeView } from "../node-views/CalloutNodeView.tsx";

export const InkadeCalloutExtension = Node.create({
  name: "inkadeCallout",
  group: "block",
  content: "block+",
  defining: true,
  markdownTokenName: "inkadeCallout",

  addAttributes() {
    return {
      kind: { default: "note" satisfies GfmCalloutKind },
      title: { default: "" },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'div[data-type="inkade-callout"]',
        getAttrs: (el) => {
          if (typeof el === "string") return false;
          return {
            kind: normalizeCalloutKind(el.getAttribute("data-callout") ?? el.getAttribute("kind")),
            title: el.getAttribute("data-title") ?? "",
          };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const title = typeof HTMLAttributes.title === "string" ? HTMLAttributes.title : "";
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-type": "inkade-callout",
        "data-callout": normalizeCalloutKind(HTMLAttributes.kind),
        ...(title ? { "data-title": title } : {}),
      }),
      0,
    ];
  },

  markdownTokenizer: {
    name: "inkadeCallout",
    level: "block",
    start(src: string) {
      return src.search(GFM_CALLOUT_LINE_START_REGEX);
    },
    tokenize(src: string, _tokens, helpers) {
      const match = GFM_CALLOUT_BLOCK_REGEX.exec(src);
      if (!match || !match[1]) return undefined;
      const kind = normalizeCalloutKind(match[2]);
      const title = (match[3] ?? "").trim();
      const bodyLines = match[1]
        .split("\n")
        .slice(1)
        .map((line) => line.replace(/^>[ \t]?/, ""));
      const bodyMarkdown = bodyLines.join("\n").trim();
      return {
        type: "inkadeCallout",
        raw: match[0],
        kind,
        title,
        tokens: bodyMarkdown ? helpers.blockTokens(`${bodyMarkdown}\n`) : [],
      };
    },
  },

  parseMarkdown(token, helpers) {
    const kind = normalizeCalloutKind(readTokenString(token, "kind", "note"));
    const title = readTokenString(token, "title");
    const parsedChildren = helpers.parseChildren(token.tokens ?? []);
    return helpers.createNode(
      "inkadeCallout",
      { kind, title },
      parsedChildren.length > 0 ? parsedChildren : [helpers.createNode("paragraph", {}, [])],
    );
  },

  renderMarkdown(node, h) {
    const kind = normalizeCalloutKind(readStringAttr(node.attrs, "kind", "note")).toUpperCase();
    const title = readStringAttr(node.attrs, "title").trim();
    const header = title ? `> [!${kind}] ${title}` : `> [!${kind}]`;
    const inner = h.renderChildren(node, "\n\n").trim();
    if (!inner) return header;
    const quoted = inner
      .split("\n")
      .map((line) => (line.length > 0 ? `> ${line}` : ">"))
      .join("\n");
    return `${header}\n${quoted}`;
  },

  addNodeView() {
    return ReactNodeViewRenderer(CalloutNodeView);
  },
});
