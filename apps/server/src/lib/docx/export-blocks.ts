import {
  AlignmentType,
  BorderStyle,
  HeadingLevel,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type ParagraphChild,
} from "docx";
import type {
  BlockContent,
  Code,
  List,
  ListItem,
  Nodes,
  Table as MdTable,
} from "mdast";
import { toString as mdastToString } from "mdast-util-to-string";
import { parseInkadePendingPayload, parseInkadeViewBlock } from "@inkade/core";
import { parse as parseYaml } from "yaml";
import { createStyledTextRun, renderInlineNodes } from "./export-inline.ts";
import { DOCX_MARKDOWN_PARSER } from "./constants.ts";
import { registerCodeStyleId, type DocxBuildState, type DocxDocChild } from "./export-state.ts";

const HEADING_LEVEL_MAP = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
] as const;

export function renderSummaryBoxParagraph(
  headingLabel: string,
  lines: readonly string[],
  fillHex = "F4F4F5",
  borderHex = "6366F1",
): Paragraph {
  const runs: TextRun[] = [createStyledTextRun(headingLabel, { bold: true, color: "312E81" })];
  for (const line of lines) {
    if (!line.trim()) continue;
    runs.push(new TextRun({ text: line, break: 1, color: "3F3F46" }));
  }
  return new Paragraph({
    children: runs,
    border: {
      left: { style: BorderStyle.SINGLE, size: 18, space: 10, color: borderHex },
    },
    shading: { type: ShadingType.CLEAR, color: "auto", fill: fillHex },
    indent: { left: 240, right: 160 },
    spacing: { before: 120, after: 140 },
  });
}

/**
 * Fenced code blocks. Inkade-owned blocks (`inkade-pending` / `inkade-view` / `inkade-artifact`)
 * become readable summary boxes instead of raw YAML, so an export never hides a live section.
 */
export function renderCodeBlock(node: Code, state: DocxBuildState): DocxDocChild[] {
  const lang = (node.lang ?? "").trim().toLowerCase();

  if (lang === "inkade-pending") {
    const payload = parseInkadePendingPayload(node.value ?? "");
    const title = payload.label || payload.id || "Pending Section";
    const meta = [
      payload.id ? `id: ${payload.id}` : "",
      `status: ${payload.status}`,
      payload.bindingId ? `binding: ${payload.bindingId}` : "",
    ]
      .filter(Boolean)
      .join(" | ");
    return [
      renderSummaryBoxParagraph(
        `[Pending Section] ${title}`,
        meta ? [meta] : [],
        "FEF3C7",
        "D97706",
      ),
    ];
  }

  if (lang === "inkade-view" || lang === "inkade_view") {
    const parsed = parseInkadeViewBlock(node.value ?? "");
    if (parsed.ok) {
      const spec = parsed.spec;
      const summaryLines = [
        `mode: ${spec.mode}`,
        spec.spaceId ? `spaceId: ${spec.spaceId}` : "",
        spec.kind ? `kind: ${spec.kind}` : "",
        spec.tag ? `tag: ${spec.tag}` : "",
        spec.columns && spec.columns.length > 0 ? `columns: ${spec.columns.join(", ")}` : "",
        spec.groupBy ? `groupBy: ${spec.groupBy}` : "",
      ].filter(Boolean);
      return [renderSummaryBoxParagraph("[Inkade Live View]", summaryLines, "EEF2FF", "4F46E5")];
    }
    return [
      renderSummaryBoxParagraph(
        "[Inkade Live View]",
        [(node.value ?? "").trim()].filter(Boolean),
        "EEF2FF",
        "4F46E5",
      ),
    ];
  }

  if (lang === "inkade-artifact") {
    return renderArtifactBlock(node, state);
  }

  const lines = (node.value ?? "").replace(/\r\n?/g, "\n").split("\n");
  const codeStyleId = registerCodeStyleId(state, node.lang);
  const runs = lines.map(
    (line, idx) =>
      new TextRun({
        text: line,
        ...(idx > 0 ? { break: 1 } : {}),
      }),
  );
  return [new Paragraph({ style: codeStyleId, children: runs })];
}

/** `inkade-artifact` blocks: header box plus, when present, the artifact's Markdown fallback. */
function renderArtifactBlock(node: Code, state: DocxBuildState): DocxDocChild[] {
  let parsedObj: Record<string, unknown> | null = null;
  try {
    const raw: unknown = parseYaml(node.value ?? "");
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      parsedObj = raw as Record<string, unknown>;
    }
  } catch {
    parsedObj = null;
  }
  const title =
    parsedObj && typeof parsedObj.title === "string" && parsedObj.title.trim()
      ? parsedObj.title.trim()
      : "Interactive Artifact";
  const kind =
    parsedObj && typeof parsedObj.kind === "string" && parsedObj.kind.trim()
      ? parsedObj.kind.trim()
      : parsedObj && typeof parsedObj.type === "string" && parsedObj.type.trim()
        ? parsedObj.type.trim()
        : "";
  const fallbackMd =
    parsedObj && typeof parsedObj.fallbackMarkdown === "string" && parsedObj.fallbackMarkdown.trim()
      ? parsedObj.fallbackMarkdown.trim()
      : parsedObj && typeof parsedObj.summary === "string" && parsedObj.summary.trim()
        ? parsedObj.summary.trim()
        : "";

  const headerBox = renderSummaryBoxParagraph(
    `[Interactive Artifact] ${title}`,
    [kind ? `type: ${kind}` : "", !fallbackMd ? (node.value ?? "").trim() : ""].filter(Boolean),
    "F0FDFA",
    "0D9488",
  );
  if (fallbackMd) {
    const fallbackTree = DOCX_MARKDOWN_PARSER.parse(fallbackMd);
    return [headerBox, ...renderBlocks(fallbackTree.children as readonly BlockContent[], state)];
  }
  return [headerBox];
}

export function renderList(
  list: List,
  state: DocxBuildState,
  depth: number,
  blockquoteIndent: boolean,
): DocxDocChild[] {
  const reference = list.ordered ? "inkade-ol" : "inkade-ul";
  const clampedDepth = Math.min(8, Math.max(0, depth));
  const out: DocxDocChild[] = [];

  for (const item of list.children as readonly ListItem[]) {
    let usedTaskPrefix = false;
    for (const child of item.children) {
      if (child.type === "paragraph") {
        const prefixChildren: ParagraphChild[] =
          !usedTaskPrefix && typeof item.checked === "boolean"
            ? [new TextRun(item.checked ? "☑ " : "☐ ")]
            : [];
        usedTaskPrefix = true;
        out.push(
          new Paragraph({
            numbering: { reference, level: clampedDepth },
            ...(blockquoteIndent
              ? {
                  border: {
                    left: { style: BorderStyle.SINGLE, size: 16, space: 10, color: "9CA3AF" },
                  },
                }
              : {}),
            children: [...prefixChildren, ...renderInlineNodes(child.children, state)],
          }),
        );
      } else if (child.type === "list") {
        out.push(...renderList(child, state, clampedDepth + 1, blockquoteIndent));
      } else {
        out.push(...renderBlockNode(child, state, blockquoteIndent));
      }
    }
  }

  return out;
}

export function renderTable(table: MdTable, state: DocxBuildState): DocxDocChild[] {
  const rows = table.children;
  if (rows.length === 0) return [];
  const colCount = Math.max(1, ...rows.map((r) => r.children.length));
  const totalWidthDxa = 9000;
  const colWidthDxa = Math.max(600, Math.floor(totalWidthDxa / colCount));

  const tableRows = rows.map((row, rowIdx) => {
    const isHeader = rowIdx === 0;
    const cells: TableCell[] = [];
    for (let colIdx = 0; colIdx < colCount; colIdx += 1) {
      cells.push(renderTableCell(table, row, rowIdx, colIdx, isHeader, colWidthDxa, state));
    }
    return new TableRow({ tableHeader: isHeader, children: cells });
  });

  return [
    new Table({
      width: { size: totalWidthDxa, type: WidthType.DXA },
      borders: {
        top: { style: BorderStyle.SINGLE, size: 6, color: "D4D4D8" },
        bottom: { style: BorderStyle.SINGLE, size: 6, color: "D4D4D8" },
        left: { style: BorderStyle.SINGLE, size: 6, color: "D4D4D8" },
        right: { style: BorderStyle.SINGLE, size: 6, color: "D4D4D8" },
        insideHorizontal: { style: BorderStyle.SINGLE, size: 4, color: "E4E4E7" },
        insideVertical: { style: BorderStyle.SINGLE, size: 4, color: "E4E4E7" },
      },
      rows: tableRows,
    }),
  ];
}

function renderTableCell(
  table: MdTable,
  row: MdTable["children"][number],
  rowIdx: number,
  colIdx: number,
  isHeader: boolean,
  colWidthDxa: number,
  state: DocxBuildState,
): TableCell {
  const cell = row.children[colIdx];
  const align = table.align?.[colIdx];
  const alignment =
    align === "center"
      ? AlignmentType.CENTER
      : align === "right"
        ? AlignmentType.RIGHT
        : align === "left"
          ? AlignmentType.LEFT
          : undefined;
  const children = cell ? renderInlineNodes(cell.children, state, isHeader ? { bold: true } : {}) : [];
  return new TableCell({
    width: { size: colWidthDxa, type: WidthType.DXA },
    ...(isHeader ? { shading: { type: ShadingType.CLEAR, color: "auto", fill: "F4F4F5" } } : {}),
    margins: { top: 100, bottom: 100, left: 140, right: 140 },
    children: [
      new Paragraph({
        ...(alignment !== undefined ? { alignment } : {}),
        spacing: { before: 0, after: 0 },
        children,
      }),
    ],
  });
}

export function renderBlockNode(
  node: BlockContent | Nodes,
  state: DocxBuildState,
  insideQuote = false,
): DocxDocChild[] {
  switch (node.type) {
    case "yaml":
      return [];
    case "heading": {
      const idx = Math.min(5, Math.max(0, node.depth - 1));
      const heading = HEADING_LEVEL_MAP[idx] ?? HeadingLevel.HEADING_1;
      return [new Paragraph({ heading, children: renderInlineNodes(node.children, state) })];
    }
    case "paragraph":
      return [
        new Paragraph({
          ...(insideQuote ? { style: "Quote" } : {}),
          children: renderInlineNodes(node.children, state),
        }),
      ];
    case "blockquote":
      return node.children.flatMap((child) => renderBlockNode(child, state, true));
    case "list":
      return renderList(node, state, 0, insideQuote);
    case "code":
      return renderCodeBlock(node, state);
    case "table":
      return renderTable(node, state);
    case "thematicBreak":
      return [
        new Paragraph({
          border: {
            bottom: { style: BorderStyle.SINGLE, size: 6, space: 1, color: "D4D4D8" },
          },
          spacing: { before: 140, after: 140 },
        }),
      ];
    case "html": {
      const raw = (node.value ?? "").trim();
      if (!raw || raw.startsWith("<!--")) return [];
      return [new Paragraph({ children: [createStyledTextRun(raw)] })];
    }
    default: {
      const fallback = mdastToString(node).trim();
      if (!fallback) return [];
      return [new Paragraph({ children: [createStyledTextRun(fallback)] })];
    }
  }
}

export function renderBlocks(
  nodes: readonly BlockContent[],
  state: DocxBuildState,
): DocxDocChild[] {
  return nodes.flatMap((node) => renderBlockNode(node, state, false));
}
