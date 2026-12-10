/**
 * GFM table line scanning shared by the article Markdown tokenizer and the serializer sanitiser.
 *
 * A *ragged* table block is a header row plus a delimiter row whose cell counts disagree (for
 * example a 3-column header with a 4-column delimiter). GFM rejects it, and `marked` then
 * re-tokenizes the raw rows as ordinary Markdown, which turns a `#` cell into a heading. Both
 * consumers therefore need to recognise the exact same block boundaries.
 */

const GFM_TABLE_DELIMITER_CELL = /^:?-+:?$/;

/** Splits a GFM table line into trimmed cells, or `null` when the line is not a table row. */
function splitGfmTableCells(line: string, minimumCells = 2): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return null;
  const leading = trimmed.startsWith("|");
  const trailing = trimmed.endsWith("|");
  const body = trimmed.slice(leading ? 1 : 0, trailing ? -1 : undefined);
  const cells = body.split(/(?<!\\)\|/);
  if (cells.length < minimumCells) return null;
  return cells.map((cell) => cell.trim());
}

function isGfmTableDelimiterRow(line: string): boolean {
  const cells = splitGfmTableCells(line, 1);
  return cells !== null && cells.every((cell) => GFM_TABLE_DELIMITER_CELL.test(cell));
}

function isGfmTableRow(line: string): boolean {
  return splitGfmTableCells(line) !== null;
}

/**
 * Counts the lines of a ragged table block starting at `start`, or returns `null` when no ragged
 * table starts there. A well-formed table (equal header/delimiter cell counts) returns `null` so
 * both callers keep rendering it as a real table.
 */
function countRaggedTableBlockLines(lines: readonly string[], start: number): number | null {
  const header = lines[start];
  const delimiter = lines[start + 1];
  if (header === undefined || delimiter === undefined) return null;

  const headerCells = splitGfmTableCells(header);
  const delimiterCells = splitGfmTableCells(delimiter, 1);
  if (
    headerCells === null ||
    delimiterCells === null ||
    delimiterCells.length < 1 ||
    headerCells.length < 2 ||
    headerCells.length === delimiterCells.length ||
    !isGfmTableDelimiterRow(delimiter)
  ) {
    return null;
  }

  let end = start + 2;
  while (end < lines.length && isGfmTableRow(lines[end] ?? "")) end += 1;
  return end - start;
}

/**
 * Returns the leading ragged table block of `src` verbatim, or `null` when `src` does not start
 * with one. Used by the marked block tokenizer, which always sees the block at offset 0.
 */
export function matchRaggedTableBlock(src: string): string | null {
  const lines = src.split("\n");
  const lineCount = countRaggedTableBlockLines(lines, 0);
  if (lineCount === null) return null;
  return lines.slice(0, lineCount).join("\n");
}

/**
 * Returns the line indexes that belong to a ragged table block anywhere in `lines`.
 *
 * The serializer sanitiser uses this to leave the block byte-for-byte alone: its cells are literal
 * source text, so `&amp;`/`\|` must not be rewritten there.
 */
export function findRaggedTableLineIndexes(lines: readonly string[]): ReadonlySet<number> {
  const indexes = new Set<number>();
  let index = 0;
  while (index < lines.length) {
    const lineCount = countRaggedTableBlockLines(lines, index);
    if (lineCount === null) {
      index += 1;
      continue;
    }
    for (let line = index; line < index + lineCount; line += 1) indexes.add(line);
    index += lineCount;
  }
  return indexes;
}
