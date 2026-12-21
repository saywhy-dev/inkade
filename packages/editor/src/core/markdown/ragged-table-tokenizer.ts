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

import { matchRaggedTableBlock } from "@inkade/core/pure";
import { preprocessTablePipes } from "@tiptap/extension-table";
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
const TABLE_BR_TAG_RE = /^<br\s*\/?>$/i;
const TABLE_SEPARATOR_LINE_RE =
  /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+\|?[ \t]*$|^[ \t]*\|[ \t]*:?-+:?[ \t]*\|[ \t]*$/;
const BLOCKQUOTE_PREFIX_RE = /^ {0,3}>/;
const INDENTED_CODE_LINE_RE = /^(?: {4}| {0,3}\t)/;

interface MarkedInlineTokenLike {
  type?: string;
  raw?: string;
  text?: string;
  tokens?: MarkedInlineTokenLike[];
}

interface MarkedTableCellLike {
  text?: string;
  tokens?: MarkedInlineTokenLike[];
}

interface MarkedTableTokenLike {
  type?: string;
  raw?: string;
  header?: MarkedTableCellLike[];
  rows?: MarkedTableCellLike[][];
}

let isDelegatingTableTokenize = false;

function stripTrailingCr(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}

function isTableSeparatorCandidate(line: string): boolean {
  return TABLE_SEPARATOR_LINE_RE.test(stripTrailingCr(line));
}

function extractLeadingHtmlTableCandidate(src: string): string | null {
  const blankLineIndex = src.search(/\r?\n[ \t]*\r?\n/);
  const candidate = blankLineIndex >= 0 ? src.slice(0, blankLineIndex) : src;
  if (!candidate.includes("<")) return null;
  const firstNl = candidate.indexOf("\n");
  if (firstNl < 0) return null;
  const secondNl = candidate.indexOf("\n", firstNl + 1);
  const header = stripTrailingCr(candidate.slice(0, firstNl));
  const delimiter = candidate.slice(firstNl + 1, secondNl < 0 ? candidate.length : secondNl);
  if (INDENTED_CODE_LINE_RE.test(header)) return null;
  if (!header.includes("|") || BLOCKQUOTE_PREFIX_RE.test(header.trim())) return null;
  if (!isTableSeparatorCandidate(delimiter)) return null;
  if (matchRaggedTableBlock(candidate) !== null) return null;
  return candidate;
}

function rewriteTableCellWithInlineTokens(
  cell: MarkedTableCellLike,
  helper: { readonly inlineTokens: (src: string) => unknown[] },
): void {
  const cellText = typeof cell.text === "string" ? cell.text : "";
  const freshTokens = helper.inlineTokens(cellText) as MarkedInlineTokenLike[];
  rewriteTableCellHtmlTokens(freshTokens);
  // Replace the array reference so marked's deferred inlineQueue writes to the discarded array
  // rather than overwriting or duplicating the sanitized token list.
  cell.tokens = freshTokens;
}
function rewriteTableCellHtmlTokens(tokens: MarkedInlineTokenLike[] | undefined): void {
  if (!Array.isArray(tokens)) return;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token) continue;
    if (token.type === "html") {
      let raw = "";
      if (typeof token.raw === "string") {
        raw = token.raw;
      } else if (typeof token.text === "string") {
        raw = token.text;
      }
      if (TABLE_BR_TAG_RE.test(raw.trim())) {
        token.raw = "<br>";
        token.text = "<br>";
      } else {
        tokens[i] = { ...token, type: "escape", raw, text: raw };
      }
      continue;
    }
    if (Array.isArray(token.tokens)) {
      rewriteTableCellHtmlTokens(token.tokens);
    }
  }
}

function findTableGuardStart(src: string): number {
  let offset = 0;
  while (offset < src.length) {
    const nl = src.indexOf("\n", offset);
    if (nl === -1) break;
    const line = src.slice(offset, nl);
    if (line.includes("|")) {
      const nextNl = src.indexOf("\n", nl + 1);
      const nextLine = src.slice(nl + 1, nextNl === -1 ? src.length : nextNl);
      if (nextLine.includes("|")) {
        const slice = src.slice(offset);
        if (matchRaggedTableBlock(slice) !== null || extractLeadingHtmlTableCandidate(slice) !== null) {
          return offset;
        }
      }
    }
    offset = nl + 1;
  }
  return -1;
}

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
 *
 * It also intercepts well-formed GFM tables containing raw `<...>` markup so non-`<br>` HTML
 * tokens (such as `<script>`, `<img onerror=...>`, `<T>`, or `a<b and c>d`) are preserved as
 * literal text instead of being silently dropped or parsed into executable/mangled DOM nodes.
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
    start: (src: string) => (isDelegatingTableTokenize ? -1 : findTableGuardStart(src)),
    tokenize(src: string, _tokens, helper) {
      if (isDelegatingTableTokenize) return undefined;
      const ragged = matchRaggedTableBlock(src);
      if (ragged !== null) {
        return { type: RAGGED_TABLE_NODE, raw: ragged, text: ragged };
      }
      const candidate = extractLeadingHtmlTableCandidate(src);
      if (candidate === null) return undefined;

      const preprocessed = preprocessTablePipes(candidate);
      let tableToken: MarkedTableTokenLike | undefined;
      isDelegatingTableTokenize = true;
      try {
        tableToken = helper.blockTokens(preprocessed)[0];
        if (tableToken?.type === "table" && typeof tableToken.raw === "string") {
          for (const cell of tableToken.header ?? []) {
            rewriteTableCellWithInlineTokens(cell, helper);
          }
          for (const row of tableToken.rows ?? []) {
            for (const cell of row) {
              rewriteTableCellWithInlineTokens(cell, helper);
            }
          }
        }
      } finally {
        isDelegatingTableTokenize = false;
      }
      if (tableToken?.type !== "table" || typeof tableToken.raw !== "string") {
        return undefined;
      }
      const lineCount = tableToken.raw.split("\n").length;
      const raw = src.split("\n").slice(0, lineCount).join("\n");
      return {
        ...tableToken,
        type: "table",
        raw,
      };
    },
  },

  parseMarkdown(token, helpers: MarkdownParseHelpers): JSONContent {
    const raw =
      typeof token.raw === "string" && token.raw.length > 0 ? token.raw : String(token.text ?? "");
    return helpers.createNode(RAGGED_TABLE_NODE, { raw }, [helpers.createTextNode(raw)]);
  },

  renderMarkdown(node: JSONContent, helpers: MarkdownRendererHelpers): string {
    const raw = typeof node.attrs?.raw === "string" ? node.attrs.raw : "";
    const text = collectNodeText(node);
    if (!raw) return text;
    if (text === raw) return raw;
    // Keep edited text verbatim when it is still a ragged table block so inline Markdown
    // escaping never doubles `&amp;`, `\|`, `_`, or `[` on subsequent saves.
    const normalized = text.replace(/\r\n?/g, "\n");
    if (matchRaggedTableBlock(normalized) === normalized) {
      return text;
    }
    return helpers.renderChildren(node.content ?? [], "");
  },
});
