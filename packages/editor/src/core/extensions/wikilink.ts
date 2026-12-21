import { parseWikilinkInner } from "@inkade/core/pure";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import {
  mergeAttributes,
  Node,
  type ReactNodeViewProps,
} from "@tiptap/react";
import type React from "react";
import { createAtomNodeViewRenderer } from "./atom-node-view-helpers.ts";
import { readStringAttr, readTokenString } from "./markdown-node-helpers.ts";

export interface InkadeWikilinkOptions {
  readonly onOpenWikilink?: ((target: string, event?: MouseEvent | React.MouseEvent) => void) | undefined;
}

const WIKILINK_CLICK_PLUGIN_KEY = new PluginKey("inkadeWikilinkClick");

export const InkadeWikilinkExtension = Node.create<InkadeWikilinkOptions>({
  name: "inkadeWikilink",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  markdownTokenName: "inkadeWikilink",

  addOptions() {
    return {
      onOpenWikilink: undefined,
    };
  },

  addAttributes() {
    return {
      target: { default: "" },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-type="inkade-wikilink"]',
        getAttrs: (el) => {
          if (typeof el === "string") return false;
          return { target: el.getAttribute("data-target") ?? "" };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const target = readStringAttr(HTMLAttributes, "target");
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        class:
          "inkade-wikilink-pill inline cursor-pointer rounded-sm bg-transparent px-0.5 py-[1px] font-medium text-foreground underline decoration-primary/45 underline-offset-[3px] hover:bg-brand-subtle/40 hover:decoration-primary",
        "data-type": "inkade-wikilink",
        "data-target": target,
      }),
      `[[${target}]]`,
    ];
  },

  renderText({ node }) {
    return `[[${readStringAttr(node.attrs, "target")}]]`;
  },

  markdownTokenizer: {
    name: "inkadeWikilink",
    level: "inline",
    start(src: string) {
      let idx = src.indexOf("[[");
      while (idx !== -1) {
        if (!src.slice(idx).startsWith("[[ade:")) {
          return idx;
        }
        idx = src.indexOf("[[", idx + 2);
      }
      return -1;
    },
    tokenize(src: string) {
      if (src.startsWith("[[ade:")) return undefined;
      const match = /^\[\[([^[\]\n]+?)\]\]/.exec(src);
      if (!match?.[1]) return undefined;
      return {
        type: "inkadeWikilink",
        raw: match[0],
        target: match[1],
        tokens: [],
      };
    },
  },

  parseMarkdown(token, helpers) {
    return helpers.createNode("inkadeWikilink", {
      target: readTokenString(token, "target"),
    });
  },

  renderMarkdown(node) {
    return `[[${readStringAttr(node.attrs, "target")}]]`;
  },

  addProseMirrorPlugins() {
    const onOpenWikilink = this.options.onOpenWikilink;
    return [
      new Plugin({
        key: WIKILINK_CLICK_PLUGIN_KEY,
        props: {
          handleClickOn: (_view, _pos, node, _nodePos, event) => {
            if (node.type.name !== this.name) return false;
            const rawTarget = readStringAttr(node.attrs, "target");
            const navTarget =
              parseWikilinkInner(rawTarget)?.fullTarget ??
              (rawTarget.split("|")[0]?.trim() || rawTarget);
            if (!navTarget || !onOpenWikilink) return false;
            onOpenWikilink(navTarget, event);
            return true;
          },
        },
      }),
    ];
  },
});

export function withWikilinkNodeView(
  nodeView: React.ComponentType<ReactNodeViewProps>,
) {
  return InkadeWikilinkExtension.extend({
    addNodeView() {
      return createAtomNodeViewRenderer(nodeView);
    },
  });
}
