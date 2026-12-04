import {
  findFirstChild,
  getElementChildren,
  getXmlAttr,
  type XmlElementView,
} from "./xml-utils.ts";
import {
  isCodeStyleLabel,
  isQuoteStyleLabel,
  matchHeadingLevelFromLabel,
  type DocxStyleInfo,
} from "./import-styles.ts";
import { renderParagraphInline, type DocxImportContext } from "./import-inline.ts";

/** Accumulates Markdown while walking `w:body`: blocks, the fenced-code buffer, and title hints. */
export interface DocxBodyRenderState {
  readonly blocks: string[];
  codeLines: string[];
  codeLang: string | undefined;
  titleFromParagraph: string;
  firstH1Text: string;
}

const TITLE_STYLE_PATTERN = /^(?:title|标题)$/i;

/**
 * Walks `w:body` in document order and renders each paragraph or table to Markdown blocks.
 * Consecutive code-styled paragraphs become one fence; the first title/heading text is remembered
 * so the archive can still get a title when `docProps/core.xml` has none.
 */
export function renderDocxBody(
  ctx: DocxImportContext,
  bodyEl: XmlElementView,
): DocxBodyRenderState {
  const state: DocxBodyRenderState = {
    blocks: [],
    codeLines: [],
    codeLang: undefined,
    titleFromParagraph: "",
    firstH1Text: "",
  };

  for (const child of getElementChildren(bodyEl)) {
    if (child.localName === "p") {
      renderParagraphBlock(ctx, state, child);
      continue;
    }
    if (child.localName === "tbl") {
      flushCodeBuffer(state);
      renderTableBlock(ctx, state, child);
    }
  }
  flushCodeBuffer(state);
  return state;
}

interface ParagraphFacts {
  readonly styleInfo: DocxStyleInfo | undefined;
  readonly isCode: boolean;
  readonly codeLang: string | undefined;
  readonly isTitle: boolean;
  readonly isQuote: boolean;
  readonly headingLevel: number | undefined;
  readonly numId: string | undefined;
  readonly ilvl: string;
  readonly hasLeftBorder: boolean;
  readonly hasBottomBorder: boolean;
}

/** Resolves style id, heading level, list numbering and border facts for one paragraph. */
function readParagraphFacts(ctx: DocxImportContext, pEl: XmlElementView): ParagraphFacts {
  const pPr = findFirstChild(pEl, "pPr");
  const pStyleEl = pPr ? findFirstChild(pPr, "pStyle") : null;
  const pStyleId = pStyleEl ? (getXmlAttr(pStyleEl, "val")?.trim() ?? "") : "";
  const styleInfo = pStyleId ? ctx.stylesMap.get(pStyleId.toLowerCase()) : undefined;
  const fallbackCodeLang = /^InkadeCode_(.+)$/i.exec(pStyleId)?.[1]?.trim() || undefined;

  const outlineEl = pPr ? findFirstChild(pPr, "outlineLvl") : null;
  const outlineVal = outlineEl ? getXmlAttr(outlineEl, "val")?.trim() : undefined;
  const directOutlineLevel =
    outlineVal !== undefined && /^[0-5]$/.test(outlineVal)
      ? Number.parseInt(outlineVal, 10) + 1
      : undefined;

  const numPr = pPr ? findFirstChild(pPr, "numPr") : null;
  const numIdEl = numPr ? findFirstChild(numPr, "numId") : null;
  const ilvlEl = numPr ? findFirstChild(numPr, "ilvl") : null;
  const pBdr = pPr ? findFirstChild(pPr, "pBdr") : null;

  return {
    styleInfo,
    isCode: Boolean(styleInfo?.isCode) || Boolean(fallbackCodeLang) || isCodeStyleLabel(pStyleId),
    codeLang: styleInfo?.codeLang ?? fallbackCodeLang,
    isTitle: Boolean(styleInfo?.isTitle) || TITLE_STYLE_PATTERN.test(pStyleId),
    isQuote: Boolean(styleInfo?.isQuote) || isQuoteStyleLabel(pStyleId),
    headingLevel:
      styleInfo?.headingLevel ?? matchHeadingLevelFromLabel(pStyleId) ?? directOutlineLevel,
    numId: numIdEl ? getXmlAttr(numIdEl, "val")?.trim() : undefined,
    ilvl: ilvlEl ? (getXmlAttr(ilvlEl, "val")?.trim() ?? "0") : "0",
    hasLeftBorder: Boolean(pBdr && findFirstChild(pBdr, "left")),
    hasBottomBorder: Boolean(pBdr && findFirstChild(pBdr, "bottom")),
  };
}

function renderParagraphBlock(
  ctx: DocxImportContext,
  state: DocxBodyRenderState,
  pEl: XmlElementView,
): void {
  const facts = readParagraphFacts(ctx, pEl);
  if (facts.isCode) {
    if (state.codeLines.length > 0 && (state.codeLang ?? "") !== (facts.codeLang ?? "")) {
      flushCodeBuffer(state);
    }
    if (state.codeLines.length === 0) {
      state.codeLang = facts.codeLang;
    }
    state.codeLines.push(renderParagraphInline(ctx, pEl, true));
    return;
  }
  flushCodeBuffer(state);

  const inlineMd = renderParagraphInline(ctx, pEl, false).trim();
  if (!inlineMd) {
    if (facts.hasBottomBorder && !facts.headingLevel && !facts.numId) {
      state.blocks.push("---");
    }
    return;
  }
  if (facts.isTitle) {
    const plainTitle = stripInlineMarkers(inlineMd);
    if (!state.titleFromParagraph && plainTitle) {
      state.titleFromParagraph = plainTitle;
    }
    state.blocks.push(`# ${inlineMd}`);
    return;
  }
  if (facts.headingLevel && facts.headingLevel >= 1 && facts.headingLevel <= 6) {
    if (facts.headingLevel === 1 && !state.firstH1Text) {
      state.firstH1Text = stripInlineMarkers(inlineMd);
    }
    state.blocks.push(`${"#".repeat(facts.headingLevel)} ${inlineMd}`);
    return;
  }
  if (facts.numId && facts.numId !== "0") {
    state.blocks.push(renderListItem(ctx, inlineMd, facts.numId, facts.ilvl));
    return;
  }
  if (facts.isQuote || facts.hasLeftBorder) {
    state.blocks.push(inlineMd.split("\n").map((line) => `> ${line}`).join("\n"));
    return;
  }
  state.blocks.push(inlineMd.replace(/\n/g, "  \n"));
}

function stripInlineMarkers(markdown: string): string {
  return markdown.replace(/[*_`~]/g, "").trim();
}

/** `1.` for ordered numbering levels, `-` for bullet levels, `- [x]` / `- [ ]` for task glyphs. */
function renderListItem(
  ctx: DocxImportContext,
  inlineMd: string,
  numId: string,
  ilvl: string,
): string {
  const depth = Math.min(8, Math.max(0, Number.parseInt(ilvl, 10) || 0));
  const indent = "  ".repeat(depth);
  const normalizedTaskLine = inlineMd.replace(/^\*{1,2}(☑|☐|✅)\*{1,2}\s+/, "$1 ");
  if (/^(?:\[x\]|☑|✅)\s+/i.test(normalizedTaskLine)) {
    return `${indent}- [x] ${normalizedTaskLine.replace(/^(?:\[x\]|☑|✅)\s+/i, "")}`;
  }
  if (/^(?:\[\s*\]|☐)\s+/i.test(normalizedTaskLine)) {
    return `${indent}- [ ] ${normalizedTaskLine.replace(/^(?:\[\s*\]|☐)\s+/i, "")}`;
  }
  const marker = ctx.isOrderedList(numId, ilvl) ? "1." : "-";
  return `${indent}${marker} ${inlineMd}`;
}

/** Appends the buffered code lines as one fence sized to survive backticks in the body. */
function flushCodeBuffer(state: DocxBodyRenderState): void {
  if (state.codeLines.length === 0) return;
  const joined = state.codeLines.join("\n").replace(/\n+$/, "");
  const lang = state.codeLang?.trim() ?? "";
  state.codeLines = [];
  state.codeLang = undefined;
  let maxRun = 2;
  for (const m of joined.match(/`+/g) ?? []) {
    if (m.length > maxRun) maxRun = m.length;
  }
  const fence = "`".repeat(Math.max(3, maxRun + 1));
  state.blocks.push(`${fence}${lang}\n${joined}\n${fence}`);
}

/** Renders `w:tbl` as a GFM table; the first row is treated as the header. */
function renderTableBlock(
  ctx: DocxImportContext,
  state: DocxBodyRenderState,
  tblEl: XmlElementView,
): void {
  const rawRows: string[][] = [];
  for (const tr of getElementChildren(tblEl, "tr")) {
    const rowCells: string[] = [];
    for (const tc of getElementChildren(tr, "tc")) {
      const cellParts: string[] = [];
      for (const tcPara of getElementChildren(tc, "p")) {
        const pText = renderParagraphInline(ctx, tcPara, false).trim();
        if (pText) cellParts.push(pText);
      }
      const cellText = cellParts
        .join(" ")
        .replace(/\s*\n+\s*/g, " ")
        .replace(/\|/g, "\\|")
        .trim();
      rowCells.push(cellText);
    }
    if (rowCells.length > 0) {
      rawRows.push(rowCells);
    }
  }
  if (rawRows.length === 0) return;

  const colCount = Math.max(1, ...rawRows.map((r) => r.length));
  const headerCells = rawRows[0]!.map((cell) => {
    const wholeBold = /^\*\*([^*]+)\*\*$/.exec(cell);
    return wholeBold?.[1] ? wholeBold[1].trim() : cell;
  });
  const padRow = (r: string[]): string => {
    const cells = Array.from({ length: colCount }, (_, idx) => r[idx] ?? "");
    return `| ${cells.join(" | ")} |`;
  };
  const headerLine = padRow(headerCells);
  const sepLine = `| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`;
  const bodyLines = rawRows.slice(1).map(padRow);
  state.blocks.push([headerLine, sepLine, ...bodyLines].join("\n"));
}
