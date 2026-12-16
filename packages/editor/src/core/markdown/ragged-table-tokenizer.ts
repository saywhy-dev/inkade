/**
 * GFM tables require the header row and the delimiter row to have the same number of cells.
 * `marked` (the tokenizer behind `@tiptap/markdown`) quietly rejects a ragged table and then
 * re-tokenizes the raw text as ordinary Markdown: a `#` cell becomes an H1 and a plain header
 * degrades into one character per line. Saving that parse permanently overwrites the source
 * document with the mangled text.
 *
 * This tokenizer claims a ragged table block before `marked` sees it and keeps it as one verbatim
 * block. Well-formed tables are left untouched, so TipTap/TableKit still renders them as real
 * tables.
 *
 * The block is not a plain paragraph on purpose. A paragraph's text goes back through the inline
 * Markdown pipeline on both ends: parsing turns `a\|b` into `a|b` and `&amp;` into `&`, while
 * serializing re-escapes `[`, `]`, `_`, `~`, `*` and `&`, so no text-node spelling round-trips
 * `| a\|b | &amp; |` byte for byte. `inkadeRaggedTable` stores the source line block in its `raw`
 * attribute, renders it as a paragraph (`<p>`) so the reading surface is unchanged, and serializes
 * that attribute verbatim. If the user edits the block, the attribute stops matching the visible
 * text and serialization falls back to the edited content instead of restoring stale source.
 */

import { matchRaggedTableBlock } from "@inkade/core";
import { Markdown } from "@tiptap/markdown";
import {
  Node,
  type JSONContent,
  type MarkdownParseHelpers,
  type MarkdownRendererHelpers,
} from "@tiptap/react";

type MarkdownConfigureOptions = NonNullable<Parameters<typeof Markdown.configure>[0]>;
type MarkedOptions = NonNullable<MarkdownConfigureOptions["markedOptions"]>;
type BlockTokenizer = NonNullable<NonNullable<MarkedOptions["extensions"]>["block"]>[number];

const RAGGED_TABLE_NODE = "inkadeRaggedTable";

const raggedTableTokenizer: BlockTokenizer = function raggedTableTokenizer(src: string) {
  const text = matchRaggedTableBlock(src);
  if (text === null) return undefined;
  return { type: RAGGED_TABLE_NODE, raw: text, text };
};

/**
 * Pass this to `Markdown.configure({ markedOptions })` and to every standalone `MarkdownManager`
 * that parses article Markdown, so initial load, `setContent`/`insertContent` and paste all share
 * the same ragged-table degradation.
 */
export const INKADE_RAGGED_TABLE_MARKED_OPTIONS: MarkedOptions = {
  extensions: {
    renderers: {},
    childTokens: {},
    block: [raggedTableTokenizer],
  },
};

function collectNodeText(node: JSONContent): string {
  const content = Array.isArray(node.content) ? node.content : [];
  return content.map((child: JSONContent) => child.text ?? collectNodeText(child)).join("");
}

/**
 * TableKit's own marked tokenizer is registered after `markedOptions`, so a 1-column delimiter
 * (which GFM tolerates) would otherwise win before the ragged guard above runs. This low-priority
 * Tiptap extension registers last and therefore takes first tokenizer precedence in marked.
 */
export const INKADE_RAGGED_TABLE_GUARD = Node.create({
  name: RAGGED_TABLE_NODE,
  group: "block",
  content: "text*",
  marks: "",
  priority: 1,
  markdownTokenName: RAGGED_TABLE_NODE,
  defining: true,

  addAttributes() {
    return { raw: { default: "", rendered: false } };
  },

  parseHTML() {
    return [
      {
        tag: `p[data-type="${RAGGED_TABLE_NODE}"]`,
        getAttrs: (el) => {
          if (typeof el === "string") return false;
          return { raw: el.textContent ?? "" };
        },
      },
    ];
  },

  renderHTML() {
    return [
      "p",
      {
        "data-type": RAGGED_TABLE_NODE,
        "data-inkade-ragged-table": "true",
        class: "inkade-ragged-table",
        // Keep the source line breaks visible instead of collapsing the whole table into one line.
        style: "white-space: pre-wrap;",
      },
      0,
    ];
  },

  markdownTokenizer: {
    name: RAGGED_TABLE_NODE,
    level: "block",
    start: (src: string) => (matchRaggedTableBlock(src) === null ? -1 : 0),
    tokenize(src: string) {
      const text = matchRaggedTableBlock(src);
      if (text === null) return undefined;
      return { type: RAGGED_TABLE_NODE, raw: text, text };
    },
  },

  parseMarkdown(token, helpers: MarkdownParseHelpers): JSONContent {
    const raw =
      typeof token.raw === "string" && token.raw.length > 0 ? token.raw : String(token.text ?? "");
    return helpers.createNode(RAGGED_TABLE_NODE, { raw }, [helpers.createTextNode(raw)]);
  },

  renderMarkdown(node: JSONContent, helpers: MarkdownRendererHelpers): string {
    const raw = typeof node.attrs?.raw === "string" ? node.attrs.raw : "";
    if (!raw) return "";
    // A user edit changes the visible text but not the stored source. Never resurrect the old
    // source: fall back to the edited content so the edit is what actually gets saved.
    if (collectNodeText(node) !== raw) return helpers.renderChildren(node.content ?? [], "");
    return raw;
  },
});
