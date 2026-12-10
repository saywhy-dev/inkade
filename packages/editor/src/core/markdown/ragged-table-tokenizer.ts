/**
 * GFM tables require the header row and the delimiter row to have the same number of cells.
 * `marked` (the tokenizer behind `@tiptap/markdown`) quietly rejects a ragged table and then
 * re-tokenizes the raw text as ordinary Markdown: a `#` cell becomes an H1 and a plain header
 * degrades into one character per line. Saving that parse permanently overwrites the source
 * document with the mangled text.
 *
 * This tokenizer claims a ragged table block before `marked` sees it and emits it as one intact
 * paragraph. Well-formed tables are left untouched, so TipTap/TableKit still renders them as real
 * tables. Because the paragraph keeps the original text verbatim, serialization preserves the
 * source Markdown byte for byte (including the mismatched delimiter row).
 */

import { Markdown } from "@tiptap/markdown";

type MarkdownConfigureOptions = NonNullable<Parameters<typeof Markdown.configure>[0]>;
type MarkedOptions = NonNullable<MarkdownConfigureOptions["markedOptions"]>;
type BlockTokenizer = NonNullable<NonNullable<MarkedOptions["extensions"]>["block"]>[number];

const DELIMITER_CELL = /^:?-+:?$/;

function splitTableCells(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return null;
  const leading = trimmed.startsWith("|");
  const trailing = trimmed.endsWith("|");
  const body = trimmed.slice(leading ? 1 : 0, trailing ? -1 : undefined);
  const cells = body.split(/(?<!\\)\|/);
  if (cells.length < 2) return null;
  return cells.map((cell) => cell.trim());
}

function isDelimiterRow(line: string): boolean {
  const cells = splitTableCells(line);
  return cells !== null && cells.every((cell) => DELIMITER_CELL.test(cell));
}

function isTableRow(line: string): boolean {
  return splitTableCells(line) !== null;
}

const raggedTableTokenizer: BlockTokenizer = function raggedTableTokenizer(src) {
  const lines = src.split("\n");
  const header = lines[0];
  const delimiter = lines[1];
  if (header === undefined || delimiter === undefined) return undefined;

  const headerCells = splitTableCells(header);
  const delimiterCells = splitTableCells(delimiter);
  if (
    headerCells === null ||
    delimiterCells === null ||
    headerCells.length === delimiterCells.length ||
    !isDelimiterRow(delimiter)
  ) {
    return undefined;
  }

  const blockLines = [header, delimiter];
  for (let index = 2; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined || !isTableRow(line)) break;
    blockLines.push(line);
  }

  const text = blockLines.join("\n");
  return { type: "paragraph", raw: text, text, tokens: this.lexer.inline(text) };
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
