/**
 * GFM table line scanning shared by the article Markdown tokenizer and the serializer sanitiser.
 *
 * A *ragged* table block is any GFM table candidate whose header, delimiter, or body/tail row
 * cell counts disagree (for example a 3-column header with a 4-column delimiter, a 1-column
 * header with a multi-column delimiter, or a body/tail row with missing or extra columns). GFM
 * either rejects it (letting `marked` turn a `#` cell into a heading) or silently truncates/pads
 * body cells. Both consumers therefore need to recognise the exact same block boundaries.
 */

const GFM_TABLE_DELIMITER_CELL = /^:?-+:?$/;
const BLOCKQUOTE_PREFIX_RE = /^ {0,3}>/;

export interface GfmTableLineClassification {
  readonly ragged: ReadonlySet<number>;
  readonly wellFormed: ReadonlySet<number>;
}

interface TableBlockMatch {
  readonly kind: "ragged" | "wellFormed";
  readonly lineCount: number;
}

function stripTrailingCr(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}

function countLeadingIndentColumns(line: string): number {
  let cols = 0;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === " ") {
      cols += 1;
    } else if (ch === "\t") {
      cols += 4 - (cols % 4);
    } else {
      break;
    }
  }
  return cols;
}

function countPrecedingBackslashes(line: string, index: number): number {
  let count = 0;
  for (let i = index - 1; i >= 0 && line[i] === "\\"; i -= 1) {
    count += 1;
  }
  return count;
}

/**
 * Returns the exclusive end index of an inline backtick code span starting at `openStart`
 * (with `runLen` opening backticks), or `-1` when no matching closing run exists on the line.
 */
function findInlineCodeSpanEnd(line: string, openStart: number, runLen: number): number {
  let j = openStart + runLen;
  while (j < line.length) {
    if (line[j] !== "`") {
      j += 1;
      continue;
    }
    let closeLen = 0;
    while (j + closeLen < line.length && line[j + closeLen] === "`") {
      closeLen += 1;
    }
    if (closeLen === runLen) {
      return j + closeLen;
    }
    j += closeLen;
  }
  return -1;
}

/**
 * Scans a table line segment and invokes `onSeparator` for every unescaped `|` delimiter outside
 * inline backtick code spans using even/odd backslash counting.
 */
export function findGfmTablePipePositions(segment: string): number[] {
  const positions: number[] = [];
  let i = 0;
  while (i < segment.length) {
    const ch = segment[i];
    if (ch === "`" && countPrecedingBackslashes(segment, i) % 2 === 0) {
      let runLen = 0;
      while (i + runLen < segment.length && segment[i + runLen] === "`") {
        runLen += 1;
      }
      const closeEnd = findInlineCodeSpanEnd(segment, i, runLen);
      if (closeEnd !== -1) {
        i = closeEnd;
        continue;
      }
      i += runLen;
      continue;
    }
    if (ch === "|" && countPrecedingBackslashes(segment, i) % 2 === 0) {
      positions.push(i);
    }
    i += 1;
  }
  return positions;
}

/** Splits a GFM table line into trimmed cells, or `null` when the line is not a table row. */
function splitGfmTableCells(line: string, minimumCells = 1): string[] | null {
  const withoutCr = stripTrailingCr(line);
  // CommonMark indented code blocks (4+ columns via spaces or tab stops) are never GFM table rows.
  if (countLeadingIndentColumns(withoutCr) >= 4) return null;
  const trimmed = withoutCr.trim();
  if (!trimmed || BLOCKQUOTE_PREFIX_RE.test(trimmed) || !trimmed.includes("|")) return null;
  const leading = trimmed.startsWith("|");
  const trailing =
    trimmed.length > (leading ? 1 : 0) &&
    trimmed.endsWith("|") &&
    countPrecedingBackslashes(trimmed, trimmed.length - 1) % 2 === 0;
  const body = trimmed.slice(leading ? 1 : 0, trailing ? -1 : undefined);
  const separators = findGfmTablePipePositions(body);
  const cells: string[] = [];
  let start = 0;
  for (const pos of separators) {
    cells.push(body.slice(start, pos).trim());
    start = pos + 1;
  }
  cells.push(body.slice(start).trim());
  if (cells.length < minimumCells) return null;
  return cells;
}

function isGfmTableDelimiterRow(line: string): boolean {
  const cells = splitGfmTableCells(line, 1);
  return cells !== null && cells.every((cell) => GFM_TABLE_DELIMITER_CELL.test(cell));
}

function isGfmTableContinuationRow(line: string): boolean {
  return splitGfmTableCells(line, 1) !== null;
}

/**
 * Classifies the GFM table block starting at `start` as either `ragged` (header/delimiter mismatch
 * or any body/tail row with missing or extra columns) or `wellFormed` (strictly rectangular).
 */
function classifyTableBlockAt(lines: readonly string[], start: number): TableBlockMatch | null {
  const header = lines[start];
  const delimiter = lines[start + 1];
  if (header === undefined || delimiter === undefined) return null;

  const headerCells = splitGfmTableCells(header, 1);
  const delimiterCells = splitGfmTableCells(delimiter, 1);
  if (
    headerCells === null ||
    delimiterCells === null ||
    !isGfmTableDelimiterRow(delimiter)
  ) {
    return null;
  }

  let hasMismatch = headerCells.length !== delimiterCells.length;
  let end = start + 2;
  while (end < lines.length && isGfmTableContinuationRow(lines[end] ?? "")) {
    const rowCells = splitGfmTableCells(lines[end] ?? "", 1);
    if (rowCells === null || rowCells.length !== headerCells.length) {
      hasMismatch = true;
    }
    end += 1;
  }

  return {
    kind: hasMismatch ? "ragged" : "wellFormed",
    lineCount: end - start,
  };
}

/**
 * Returns the leading ragged table block of `src` verbatim (preserving original line endings),
 * or `null` when `src` does not start with one.
 */
export function matchRaggedTableBlock(src: string): string | null {
  const lines = src.split("\n");
  const match = classifyTableBlockAt(lines, 0);
  if (match === null || match.kind !== "ragged") return null;
  return lines.slice(0, match.lineCount).join("\n");
}

/**
 * Partitions GFM table lines into ragged (verbatim preserved) and well-formed rectangular tables.
 */
export function classifyGfmTableLines(lines: readonly string[]): GfmTableLineClassification {
  const ragged = new Set<number>();
  const wellFormed = new Set<number>();
  let index = 0;
  while (index < lines.length) {
    const match = classifyTableBlockAt(lines, index);
    if (match === null) {
      index += 1;
      continue;
    }
    const target = match.kind === "ragged" ? ragged : wellFormed;
    for (let line = index; line < index + match.lineCount; line += 1) {
      target.add(line);
    }
    index += match.lineCount;
  }
  return { ragged, wellFormed };
}

/**
 * Returns the line indexes that belong to a ragged table block anywhere in `lines`.
 *
 * The serializer sanitiser uses this to leave the block byte-for-byte alone: its cells are literal
 * source text, so `&amp;`/`&lt;`/`\|`/`<BR>` must not be rewritten there.
 */
export function findRaggedTableLineIndexes(lines: readonly string[]): ReadonlySet<number> {
  return classifyGfmTableLines(lines).ragged;
}
