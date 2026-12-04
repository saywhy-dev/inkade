import {
  InkadeError,
  isSafeExportHref,
  isSafeExportSrc,
  isSafeExternalUrl,
  parseInkadePendingPayload,
  parseInkadeViewBlock,
  stripMarkdownSpeakerNotes,
  type DocxExportMediaAsset,
  type DocxExtractedImage,
  type DocxPackageOutput,
  type MarkdownToDocxOptions,
  type ParsedDocxDocument,
} from "@inkade/core";
import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type IParagraphStyleOptions,
  type ISectionOptions,
  type ParagraphChild,
} from "docx";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { safeUnzipEntries } from "./safe-unzip.ts";
import type { BlockContent, Code, List, ListItem, Nodes, PhrasingContent, Root, Table as MdTable } from "mdast";
import { toString as mdastToString } from "mdast-util-to-string";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { parse as parseYaml } from "yaml";

type DocxDocChild = NonNullable<ISectionOptions["children"]>[number];
type RasterDocxImageType = "png" | "jpg" | "gif" | "bmp";

const DOCX_MARKDOWN_PARSER = unified()
  .use(remarkParse)
  .use(remarkFrontmatter, ["yaml"])
  .use(remarkGfm);

const DOCX_XML_PARSER = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  preserveOrder: true,
  trimValues: false,
  parseTagValue: false,
  processEntities: true,
});

const textDecoder = new TextDecoder("utf-8", { fatal: false });
const EMU_PER_PX = 9525;
const MAX_IMAGE_WIDTH_PX = Math.floor(5_715_000 / EMU_PER_PX);
const MAX_IMAGE_HEIGHT_PX = Math.floor(7_200_000 / EMU_PER_PX);
const MONOSPACE_FONT_PATTERN = /(?:consolas|courier|menlo|monaco|fira\s*code|jetbrains|monospace|source\s*code)/i;

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) >>> 0) +
    ((bytes[offset + 1] ?? 0) << 16) +
    ((bytes[offset + 2] ?? 0) << 8) +
    (bytes[offset + 3] ?? 0)
  );
}

function getImageDimensionsPx(bytes: Uint8Array, mimeType: string): { readonly width: number; readonly height: number } {
  const lowerMime = mimeType.toLowerCase();
  if (
    (lowerMime === "image/png" || bytes[0] === 0x89) &&
    bytes.byteLength >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const w = readUint32BE(bytes, 16);
    const h = readUint32BE(bytes, 20);
    if (w > 0 && h > 0) return { width: w, height: h };
  }
  if (
    bytes.byteLength >= 10 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    const w = readUint16LE(bytes, 6);
    const h = readUint16LE(bytes, 8);
    if (w > 0 && h > 0) return { width: w, height: h };
  }
  if (bytes.byteLength >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 9 < bytes.byteLength) {
      if (bytes[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = bytes[i + 1] ?? 0;
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      if (marker >= 0xc0 && marker <= 0xc3) {
        const h = readUint16BE(bytes, i + 5);
        const w = readUint16BE(bytes, i + 7);
        if (w > 0 && h > 0) return { width: w, height: h };
        break;
      }
      const segLen = readUint16BE(bytes, i + 2);
      if (segLen < 2) break;
      i += 2 + segLen;
    }
  }
  return { width: 480, height: 300 };
}

function clampImageTransformationPx(
  widthPx: number,
  heightPx: number,
): { readonly width: number; readonly height: number } {
  let width = Math.max(1, Math.round(widthPx));
  let height = Math.max(1, Math.round(heightPx));
  if (width > MAX_IMAGE_WIDTH_PX) {
    const ratio = MAX_IMAGE_WIDTH_PX / width;
    width = MAX_IMAGE_WIDTH_PX;
    height = Math.max(1, Math.round(height * ratio));
  }
  if (height > MAX_IMAGE_HEIGHT_PX) {
    const ratio = MAX_IMAGE_HEIGHT_PX / height;
    height = MAX_IMAGE_HEIGHT_PX;
    width = Math.max(1, Math.round(width * ratio));
  }
  return { width, height };
}

function normalizeMediaLookupKey(url: string): string {
  const trimmed = url.trim();
  const attMatch = /\/api\/v1\/attachments\/([^/?#]+)\/download/i.exec(trimmed);
  if (attMatch?.[1]) {
    return `/api/v1/attachments/${attMatch[1]}/download`;
  }
  return trimmed;
}

function toDocxRasterImageType(mimeType: string): RasterDocxImageType | null {
  const lower = mimeType.toLowerCase().split(";")[0]?.trim() ?? "";
  switch (lower) {
    case "image/png":
      return "png";
    case "image/jpeg":
    case "image/jpg":
      return "jpg";
    case "image/gif":
      return "gif";
    case "image/bmp":
      return "bmp";
    default:
      return null;
  }
}

function isSafeDocxHyperlinkUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith("#")) return false;
  // The shared allowlist rejects `javascript:`, `vbscript:`, `data:`, `file:` and
  // whitespace/entity obfuscations; DOCX links additionally need an explicit scheme.
  if (isSafeExternalUrl(trimmed)) return true;
  return isSafeExportHref(trimmed) && /^(?:mailto|tel):/i.test(trimmed);
}

/** Escapes Markdown link text so a title cannot break out of `[...]`. */
function escapeMarkdownLinkText(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/[[\]]/g, "\\$&").replace(/\r?\n/g, " ");
}

/** Escapes a validated URL for a Markdown link destination `(...)`. */
function escapeMarkdownLinkUrl(url: string): string {
  return url.replace(/\\/g, "\\\\").replace(/([()<>])/g, "\\$1");
}

interface InlineStyle {
  readonly bold?: boolean | undefined;
  readonly italic?: boolean | undefined;
  readonly strike?: boolean | undefined;
  readonly code?: boolean | undefined;
  readonly color?: string | undefined;
}

interface DocxBuildState {
  readonly mediaByLookupKey: ReadonlyMap<string, DocxExportMediaAsset>;
  readonly embeddedKeys: Set<string>;
  readonly codeLanguages: Map<string, string>;
  mediaCount: number;
  hyperlinkCount: number;
}

function createDocxBuildState(media: readonly DocxExportMediaAsset[] = []): DocxBuildState {
  const mediaByLookupKey = new Map<string, DocxExportMediaAsset>();
  for (const item of media) {
    mediaByLookupKey.set(item.url.trim(), item);
    mediaByLookupKey.set(normalizeMediaLookupKey(item.url), item);
  }
  return {
    mediaByLookupKey,
    embeddedKeys: new Set(),
    codeLanguages: new Map(),
    mediaCount: 0,
    hyperlinkCount: 0,
  };
}

function registerCodeStyleId(state: DocxBuildState, rawLang: string | null | undefined): string {
  const lang = (rawLang ?? "").trim();
  if (!lang) return "Code";
  const safeSlug = lang.replace(/[^a-zA-Z0-9_-]/g, "_") || "plain";
  let candidate = `InkadeCode_${safeSlug}`;
  let suffix = 2;
  while (state.codeLanguages.has(candidate) && state.codeLanguages.get(candidate) !== lang) {
    candidate = `InkadeCode_${safeSlug}_${suffix}`;
    suffix += 1;
  }
  state.codeLanguages.set(candidate, lang);
  return candidate;
}

function resolveMediaAsset(
  state: DocxBuildState,
  rawUrl: string,
): { readonly asset: DocxExportMediaAsset; readonly imageType: RasterDocxImageType } | null {
  const key = normalizeMediaLookupKey(rawUrl);
  const asset = state.mediaByLookupKey.get(rawUrl.trim()) ?? state.mediaByLookupKey.get(key);
  if (!asset || asset.bytes.byteLength === 0) return null;
  const imageType = toDocxRasterImageType(asset.mimeType);
  if (!imageType) return null;
  if (!state.embeddedKeys.has(key)) {
    state.embeddedKeys.add(key);
    state.mediaCount += 1;
  }
  return { asset, imageType };
}

function createStyledTextRun(text: string, style: InlineStyle = {}): TextRun {
  return new TextRun({
    text,
    ...(style.bold !== undefined ? { bold: style.bold } : {}),
    ...(style.italic !== undefined ? { italics: style.italic } : {}),
    ...(style.strike !== undefined ? { strike: style.strike } : {}),
    ...(style.color !== undefined ? { color: style.color } : {}),
    ...(style.code
      ? {
          font: "Consolas",
          size: 20,
          shading: { type: ShadingType.CLEAR, color: "auto", fill: "F4F4F5" },
        }
      : {}),
  });
}

function renderLinkTextRuns(
  nodes: readonly PhrasingContent[],
  style: InlineStyle,
): TextRun[] {
  const runs: TextRun[] = [];
  for (const node of nodes) {
    switch (node.type) {
      case "text":
        runs.push(
          new TextRun({
            text: node.value,
            style: "Hyperlink",
            ...(style.bold !== undefined ? { bold: style.bold } : {}),
            ...(style.italic !== undefined ? { italics: style.italic } : {}),
            ...(style.strike !== undefined ? { strike: style.strike } : {}),
          }),
        );
        break;
      case "strong":
        runs.push(...renderLinkTextRuns(node.children, { ...style, bold: true }));
        break;
      case "emphasis":
        runs.push(...renderLinkTextRuns(node.children, { ...style, italic: true }));
        break;
      case "delete":
        runs.push(...renderLinkTextRuns(node.children, { ...style, strike: true }));
        break;
      case "inlineCode":
        runs.push(
          new TextRun({
            text: node.value,
            style: "Hyperlink",
            font: "Consolas",
          }),
        );
        break;
      case "break":
        runs.push(new TextRun({ text: "", break: 1 }));
        break;
      default: {
        const plain = mdastToString(node);
        if (plain) {
          runs.push(new TextRun({ text: plain, style: "Hyperlink" }));
        }
      }
    }
  }
  return runs;
}

function renderInlineNodes(
  nodes: readonly PhrasingContent[],
  state: DocxBuildState,
  style: InlineStyle = {},
): ParagraphChild[] {
  const children: ParagraphChild[] = [];
  for (const node of nodes) {
    switch (node.type) {
      case "text":
        children.push(createStyledTextRun(node.value, style));
        break;
      case "strong":
        children.push(...renderInlineNodes(node.children, state, { ...style, bold: true }));
        break;
      case "emphasis":
        children.push(...renderInlineNodes(node.children, state, { ...style, italic: true }));
        break;
      case "delete":
        children.push(...renderInlineNodes(node.children, state, { ...style, strike: true }));
        break;
      case "inlineCode":
        children.push(createStyledTextRun(node.value, { ...style, code: true }));
        break;
      case "break":
        children.push(new TextRun({ text: "", break: 1 }));
        break;
      case "link": {
        if (isSafeDocxHyperlinkUrl(node.url)) {
          state.hyperlinkCount += 1;
          const linkRuns = renderLinkTextRuns(node.children, style);
          children.push(
            new ExternalHyperlink({
              link: node.url.trim(),
              children: linkRuns.length > 0 ? linkRuns : [new TextRun({ text: node.url.trim(), style: "Hyperlink" })],
            }),
          );
        } else {
          children.push(...renderInlineNodes(node.children, state, style));
        }
        break;
      }
      case "image": {
        const resolved = resolveMediaAsset(state, node.url);
        if (resolved) {
          const dims = getImageDimensionsPx(resolved.asset.bytes, resolved.asset.mimeType);
          const transformation = clampImageTransformationPx(dims.width, dims.height);
          const alt = (node.alt ?? resolved.asset.filename ?? "Image").trim() || "Image";
          children.push(
            new ImageRun({
              type: resolved.imageType,
              data: resolved.asset.bytes,
              transformation,
              altText: {
                name: resolved.asset.filename || alt,
                title: alt,
                description: alt,
              },
            }),
          );
        } else if (isSafeDocxHyperlinkUrl(node.url)) {
          state.hyperlinkCount += 1;
          const label = node.alt?.trim() ? `[Image: ${node.alt.trim()}]` : `[Image: ${node.url}]`;
          children.push(
            new ExternalHyperlink({
              link: node.url.trim(),
              children: [new TextRun({ text: label, style: "Hyperlink", italics: true })],
            }),
          );
        } else {
          const label = node.alt?.trim() ? `[Image: ${node.alt.trim()}]` : "[Image]";
          children.push(createStyledTextRun(label, { ...style, italic: true, color: "6B7280" }));
        }
        break;
      }
      case "html": {
        const val = node.value.trim();
        if (val && !val.startsWith("<!--")) {
          children.push(createStyledTextRun(val, style));
        }
        break;
      }
      default: {
        const plain = mdastToString(node);
        if (plain) children.push(createStyledTextRun(plain, style));
      }
    }
  }
  return children;
}

function renderSummaryBoxParagraph(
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

function renderCodeBlock(node: Code, state: DocxBuildState): DocxDocChild[] {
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
    return [renderSummaryBoxParagraph(`[Pending Section] ${title}`, meta ? [meta] : [], "FEF3C7", "D97706")];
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
    return [renderSummaryBoxParagraph("[Inkade Live View]", [(node.value ?? "").trim()].filter(Boolean), "EEF2FF", "4F46E5")];
  }

  if (lang === "inkade-artifact") {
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

  const lines = (node.value ?? "").replace(/\r\n?/g, "\n").split("\n");
  const codeStyleId = registerCodeStyleId(state, node.lang);
  const runs = lines.map(
    (line, idx) =>
      new TextRun({
        text: line,
        ...(idx > 0 ? { break: 1 } : {}),
      }),
  );
  return [
    new Paragraph({
      style: codeStyleId,
      children: runs,
    }),
  ];
}

function renderList(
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

function renderTable(table: MdTable, state: DocxBuildState): DocxDocChild[] {
  const rows = table.children;
  if (rows.length === 0) return [];
  const colCount = Math.max(1, ...rows.map((r) => r.children.length));
  const totalWidthDxa = 9000;
  const colWidthDxa = Math.max(600, Math.floor(totalWidthDxa / colCount));

  const tableRows = rows.map((row, rowIdx) => {
    const isHeader = rowIdx === 0;
    const cells: TableCell[] = [];
    for (let colIdx = 0; colIdx < colCount; colIdx += 1) {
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
      const children = cell
        ? renderInlineNodes(cell.children, state, isHeader ? { bold: true } : {})
        : [];
      cells.push(
        new TableCell({
          width: { size: colWidthDxa, type: WidthType.DXA },
          ...(isHeader
            ? { shading: { type: ShadingType.CLEAR, color: "auto", fill: "F4F4F5" } }
            : {}),
          margins: { top: 100, bottom: 100, left: 140, right: 140 },
          children: [
            new Paragraph({
              ...(alignment !== undefined ? { alignment } : {}),
              spacing: { before: 0, after: 0 },
              children,
            }),
          ],
        }),
      );
    }
    return new TableRow({
      tableHeader: isHeader,
      children: cells,
    });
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

const HEADING_LEVEL_MAP = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
] as const;

function renderBlockNode(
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
      return [
        new Paragraph({
          heading,
          children: renderInlineNodes(node.children, state),
        }),
      ];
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

function renderBlocks(nodes: readonly BlockContent[], state: DocxBuildState): DocxDocChild[] {
  return nodes.flatMap((node) => renderBlockNode(node, state, false));
}

function buildNumberingLevels(ordered: boolean) {
  const bulletChars = ["•", "◦", "▪"];
  return Array.from({ length: 9 }, (_, level) => {
    const indent = (level + 1) * 360;
    const orderedFmt =
      level % 3 === 1
        ? LevelFormat.LOWER_LETTER
        : level % 3 === 2
          ? LevelFormat.LOWER_ROMAN
          : LevelFormat.DECIMAL;
    return {
      level,
      format: ordered ? orderedFmt : LevelFormat.BULLET,
      text: ordered ? `%${level + 1}.` : (bulletChars[level % bulletChars.length] ?? "•"),
      alignment: AlignmentType.LEFT,
      style: {
        paragraph: {
          indent: { left: indent, hanging: 240 },
        },
      },
    };
  });
}

function buildDocxParagraphStyles(codeLanguages: ReadonlyMap<string, string>): IParagraphStyleOptions[] {
  const headingSpec = [
    { id: "Heading1", name: "heading 1", sz: 36, before: 280, after: 120, outlineLvl: 0 },
    { id: "Heading2", name: "heading 2", sz: 30, before: 240, after: 100, outlineLvl: 1 },
    { id: "Heading3", name: "heading 3", sz: 25, before: 200, after: 80, outlineLvl: 2 },
    { id: "Heading4", name: "heading 4", sz: 22, before: 160, after: 60, outlineLvl: 3 },
    { id: "Heading5", name: "heading 5", sz: 21, before: 140, after: 60, outlineLvl: 4 },
    { id: "Heading6", name: "heading 6", sz: 20, before: 120, after: 60, outlineLvl: 5 },
  ] as const;

  const baseStyles: IParagraphStyleOptions[] = [
    {
      id: "Title",
      name: "Title",
      basedOn: "Normal",
      next: "Normal",
      paragraph: { spacing: { before: 80, after: 200 } },
      run: { bold: true, size: 44, color: "111827" },
    },
    ...headingSpec.map((h) => ({
      id: h.id,
      name: h.name,
      basedOn: "Normal",
      next: "Normal",
      paragraph: {
        keepNext: true,
        spacing: { before: h.before, after: h.after },
        outlineLevel: h.outlineLvl,
      },
      run: { bold: true, size: h.sz, color: "111827" },
    })),
    {
      id: "Quote",
      name: "Quote",
      basedOn: "Normal",
      paragraph: {
        border: { left: { style: BorderStyle.SINGLE, size: 18, space: 12, color: "6366F1" } },
        indent: { left: 360 },
        spacing: { before: 100, after: 120 },
      },
      run: { color: "4B5563" },
    },
    {
      id: "Code",
      name: "Code",
      basedOn: "Normal",
      paragraph: {
        border: {
          top: { style: BorderStyle.SINGLE, size: 4, space: 6, color: "E4E4E7" },
          left: { style: BorderStyle.SINGLE, size: 4, space: 8, color: "E4E4E7" },
          bottom: { style: BorderStyle.SINGLE, size: 4, space: 6, color: "E4E4E7" },
          right: { style: BorderStyle.SINGLE, size: 4, space: 8, color: "E4E4E7" },
        },
        shading: { type: ShadingType.CLEAR, color: "auto", fill: "F4F4F5" },
        indent: { left: 140, right: 140 },
        spacing: { before: 120, after: 140, line: 240 },
      },
      run: { font: "Consolas", size: 19, color: "18181B" },
    },
  ];

  for (const [styleId, lang] of codeLanguages.entries()) {
    baseStyles.push({
      id: styleId,
      name: `Code (${lang})`,
      basedOn: "Code",
      next: "Normal",
    });
  }

  return baseStyles;
}

/**
 * Generates `.docx` archive bytes from Inkade Markdown via `docx` (MIT).
 */
export async function markdownToDocxBytes(options: MarkdownToDocxOptions): Promise<{
  readonly bytes: Uint8Array;
  readonly mediaCount: number;
  readonly hyperlinkCount: number;
}> {
  const cleanedMarkdown = stripMarkdownSpeakerNotes(options.markdown ?? "");
  const tree: Root = DOCX_MARKDOWN_PARSER.parse(cleanedMarkdown);
  const state = createDocxBuildState(options.media ?? []);

  const blocks = tree.children.filter((n) => n.type !== "yaml") as readonly BlockContent[];
  const trimmedTitle = options.title?.trim() ?? "";
  const children: DocxDocChild[] = [];

  if (trimmedTitle) {
    const firstBlock = blocks[0];
    const alreadyStartsWithSameH1 =
      firstBlock?.type === "heading" &&
      firstBlock.depth === 1 &&
      mdastToString(firstBlock).trim().toLowerCase() === trimmedTitle.toLowerCase();
    if (!alreadyStartsWithSameH1) {
      children.push(
        new Paragraph({
          style: "Title",
          children: [new TextRun(trimmedTitle)],
        }),
      );
    }
  }

  children.push(...renderBlocks(blocks, state));
  if (children.length === 0) {
    children.push(new Paragraph(""));
  }

  const doc = new Document({
    title: trimmedTitle || "Inkade Document",
    creator: options.creator?.trim() || "Inkade",
    styles: {
      default: {
        document: {
          run: {
            font: { ascii: "Calibri", hAnsi: "Calibri", eastAsia: "PingFang SC", cs: "Calibri" },
            size: 22,
            color: "18181B",
          },
          paragraph: {
            spacing: { after: 120, line: 276 },
          },
        },
      },
      paragraphStyles: buildDocxParagraphStyles(state.codeLanguages),
    },
    numbering: {
      config: [
        { reference: "inkade-ul", levels: buildNumberingLevels(false) },
        { reference: "inkade-ol", levels: buildNumberingLevels(true) },
      ],
    },
    sections: [
      {
        properties: {
          page: {
            size: { width: 11906, height: 16838 },
            margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 },
          },
        },
        children,
      },
    ],
  });

  const buffer = await Packer.toBuffer(doc);
  return {
    bytes: new Uint8Array(buffer),
    mediaCount: state.mediaCount,
    hyperlinkCount: state.hyperlinkCount,
  };
}

/**
 * Generates an unpacked OOXML `.docx` file map from Inkade Markdown via `docx` (MIT).
 */
export async function markdownToDocxFiles(options: MarkdownToDocxOptions): Promise<DocxPackageOutput> {
  const { bytes, mediaCount, hyperlinkCount } = await markdownToDocxBytes(options);
  return {
    files: Object.fromEntries(
      safeUnzipEntries(bytes, {
        maxEntries: 2000,
        maxTotalBytes: 50 * 1024 * 1024,
        archiveLabel: "DOCX",
      }).map((entry) => [entry.path, entry.bytes]),
    ),
    mediaCount,
    hyperlinkCount,
  };
}

// ---------------------------------------------------------------------------
// DOCX OOXML -> Markdown Import via fast-xml-parser (MIT)
// ---------------------------------------------------------------------------

type OrderedXmlEntry = Record<string, unknown>;

interface XmlElementView {
  readonly tag: string;
  readonly localName: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: readonly OrderedXmlEntry[];
}

function toXmlElementView(entry: OrderedXmlEntry): XmlElementView | null {
  for (const key of Object.keys(entry)) {
    if (key === ":@" || key === "#text" || key.startsWith("?")) continue;
    const rawChildren = entry[key];
    const children = Array.isArray(rawChildren) ? (rawChildren as OrderedXmlEntry[]) : [];
    const colonIdx = key.indexOf(":");
    const localName = colonIdx >= 0 ? key.slice(colonIdx + 1) : key;
    const rawAttrs = entry[":@"];
    const attrs: Record<string, string> = {};
    if (rawAttrs && typeof rawAttrs === "object") {
      for (const [attrKey, attrVal] of Object.entries(rawAttrs as Record<string, unknown>)) {
        attrs[attrKey] =
          typeof attrVal === "string" || typeof attrVal === "number" || typeof attrVal === "boolean"
            ? String(attrVal)
            : "";
      }
    }
    return { tag: key, localName, attrs, children };
  }
  return null;
}

function getXmlAttr(el: XmlElementView, localAttrName: string): string | undefined {
  const direct = el.attrs[`@_${localAttrName}`];
  if (direct !== undefined) return direct;
  const suffix = `:${localAttrName}`;
  for (const [key, val] of Object.entries(el.attrs)) {
    if (key.startsWith("@_") && key.endsWith(suffix)) {
      return val;
    }
  }
  return undefined;
}

function getElementChildren(el: XmlElementView, localName?: string): XmlElementView[] {
  const res: XmlElementView[] = [];
  for (const raw of el.children) {
    const view = toXmlElementView(raw);
    if (!view) continue;
    if (!localName || view.localName === localName) {
      res.push(view);
    }
  }
  return res;
}

function findFirstChild(el: XmlElementView, localName: string): XmlElementView | null {
  for (const raw of el.children) {
    const view = toXmlElementView(raw);
    if (view && view.localName === localName) {
      return view;
    }
  }
  return null;
}

function findFirstDescendant(el: XmlElementView, localName: string): XmlElementView | null {
  for (const raw of el.children) {
    const view = toXmlElementView(raw);
    if (!view) continue;
    if (view.localName === localName) return view;
    const nested = findFirstDescendant(view, localName);
    if (nested) return nested;
  }
  return null;
}

function getXmlElementText(el: XmlElementView): string {
  let out = "";
  for (const raw of el.children) {
    if (typeof raw["#text"] === "string" || typeof raw["#text"] === "number") {
      out += String(raw["#text"]);
      continue;
    }
    const view = toXmlElementView(raw);
    if (view) {
      out += getXmlElementText(view);
    }
  }
  return out;
}

function parseOrderedXmlRoot(xmlBytes: Uint8Array, required = false): XmlElementView | null {
  const xml = textDecoder.decode(xmlBytes);
  if (XMLValidator.validate(xml) !== true) {
    if (required) {
      throw new InkadeError("VALIDATION_ERROR", "Malformed XML in word/document.xml");
    }
    return null;
  }
  const parsed = DOCX_XML_PARSER.parse(xml) as OrderedXmlEntry[];
  for (const entry of parsed) {
    const view = toXmlElementView(entry);
    if (view) return view;
  }
  if (required) {
    throw new InkadeError("VALIDATION_ERROR", "Malformed XML in word/document.xml");
  }
  return null;
}

function normalizeArchiveMap(
  input: ReadonlyMap<string, Uint8Array> | Readonly<Record<string, Uint8Array>>,
): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  const entries: ReadonlyArray<readonly [string, Uint8Array]> =
    input instanceof Map ? [...input.entries()] : Object.entries(input);
  for (const [rawKey, bytes] of entries) {
    const norm = rawKey.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
    if (norm) out.set(norm, bytes);
  }
  return out;
}

function resolveWordTargetPath(rawTarget: string): string | null {
  const clean = rawTarget.replace(/\\/g, "/").trim();
  if (!clean) return null;
  if (/^(?:https?:|mailto:|tel:|data:|javascript:)/i.test(clean)) return null;
  const parts = clean.startsWith("/") ? clean.slice(1).split("/") : ["word", ...clean.split("/")];
  const resolved: string[] = [];
  for (const seg of parts) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (resolved.length === 0) return null;
      resolved.pop();
    } else {
      resolved.push(seg);
    }
  }
  return resolved.join("/");
}

function guessImageMimeFromArchivePath(archivePath: string, bytes?: Uint8Array): string {
  if (bytes && bytes.byteLength >= 8) {
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return "image/gif";
    if (
      bytes.byteLength >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    ) {
      return "image/webp";
    }
  }
  const lower = archivePath.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  return "application/octet-stream";
}

interface DocxRelTarget {
  readonly id: string;
  readonly type: string;
  readonly target: string;
  readonly targetMode?: string | undefined;
}

interface DocxStyleInfo {
  readonly headingLevel?: number | undefined;
  readonly isTitle: boolean;
  readonly isCode: boolean;
  readonly codeLang?: string | undefined;
  readonly isQuote: boolean;
}

interface DocxRunFormatting {
  readonly bold: boolean;
  readonly italic: boolean;
  readonly strike: boolean;
  readonly code: boolean;
}

type InlineToken =
  | { readonly kind: "run"; readonly text: string; readonly fmt: DocxRunFormatting }
  | { readonly kind: "raw"; readonly markdown: string };

function parseDocxRelsXml(xmlBytes: Uint8Array | undefined): Map<string, DocxRelTarget> {
  const map = new Map<string, DocxRelTarget>();
  if (!xmlBytes) return map;
  const root = parseOrderedXmlRoot(xmlBytes);
  if (!root) return map;
  for (const rel of getElementChildren(root, "Relationship")) {
    const id = getXmlAttr(rel, "Id");
    const type = getXmlAttr(rel, "Type") ?? "";
    const target = getXmlAttr(rel, "Target") ?? "";
    const targetMode = getXmlAttr(rel, "TargetMode");
    if (!id || !target) continue;
    map.set(id, { id, type, target, targetMode });
  }
  return map;
}

function matchHeadingLevelFromLabel(rawLabel: string): number | undefined {
  const m = /^(?:heading|h)\s*([1-6])$/i.exec(rawLabel.trim()) ?? /^标题\s*([1-6])$/.exec(rawLabel.trim());
  if (!m?.[1]) return undefined;
  return Number.parseInt(m[1], 10);
}

function parseDocxStylesXml(xmlBytes: Uint8Array | undefined): Map<string, DocxStyleInfo> {
  const map = new Map<string, DocxStyleInfo>();
  if (!xmlBytes) return map;
  const root = parseOrderedXmlRoot(xmlBytes);
  if (!root) return map;

  for (const styleEl of getElementChildren(root, "style")) {
    const styleId = getXmlAttr(styleEl, "styleId")?.trim();
    if (!styleId) continue;
    const nameEl = findFirstChild(styleEl, "name");
    const styleName = (nameEl ? getXmlAttr(nameEl, "val") : undefined)?.trim() ?? "";

    const pPr = findFirstChild(styleEl, "pPr");
    const outlineEl = pPr ? findFirstChild(pPr, "outlineLvl") : null;
    const outlineVal = outlineEl ? getXmlAttr(outlineEl, "val") : undefined;
    const parsedOutline =
      outlineVal !== undefined && /^[0-5]$/.test(outlineVal.trim())
        ? Number.parseInt(outlineVal.trim(), 10) + 1
        : undefined;

    const headingLevel =
      matchHeadingLevelFromLabel(styleId) ?? matchHeadingLevelFromLabel(styleName) ?? parsedOutline;

    const codeLang =
      /^code\s*\(([^)]+)\)$/i.exec(styleName)?.[1]?.trim() ??
      /^InkadeCode_(.+)$/i.exec(styleId)?.[1]?.trim() ??
      undefined;
    const isTitle = /^(?:title|标题)$/i.test(styleId) || /^(?:title|标题)$/i.test(styleName);
    const isCode =
      Boolean(codeLang) ||
      /^(?:code|sourcecode|codeblock|code\s*block|verbatim|macrotext|preformatted|代码块)$/i.test(styleId) ||
      /^(?:code|source\s*code|code\s*block|verbatim|preformatted|代码块)$/i.test(styleName);
    const isQuote =
      /^(?:quote|intense\s*quote|block\s*text|blockquote|引用)$/i.test(styleId) ||
      /^(?:quote|intense\s*quote|block\s*text|blockquote|引用)$/i.test(styleName);

    map.set(styleId.toLowerCase(), { headingLevel, isTitle, isCode, codeLang, isQuote });
  }

  return map;
}

function parseDocxNumberingXml(xmlBytes: Uint8Array | undefined): {
  readonly isOrdered: (numId: string, ilvl: string) => boolean;
} {
  const abstractFormats = new Map<string, Map<string, string>>();
  const numToAbstract = new Map<string, string>();
  const numOverrides = new Map<string, Map<string, string>>();

  if (xmlBytes) {
    const root = parseOrderedXmlRoot(xmlBytes);
    if (root) {
      for (const abs of getElementChildren(root, "abstractNum")) {
        const absId = getXmlAttr(abs, "abstractNumId");
        if (!absId) continue;
        const lvls = new Map<string, string>();
        for (const lvl of getElementChildren(abs, "lvl")) {
          const ilvl = getXmlAttr(lvl, "ilvl") ?? "0";
          const numFmtEl = findFirstChild(lvl, "numFmt");
          const numFmt = numFmtEl ? getXmlAttr(numFmtEl, "val") : undefined;
          if (numFmt) lvls.set(ilvl, numFmt);
        }
        abstractFormats.set(absId, lvls);
      }

      for (const num of getElementChildren(root, "num")) {
        const numId = getXmlAttr(num, "numId");
        if (!numId) continue;
        const absRef = findFirstChild(num, "abstractNumId");
        const absId = absRef ? getXmlAttr(absRef, "val") : undefined;
        if (absId) numToAbstract.set(numId, absId);

        for (const ov of getElementChildren(num, "lvlOverride")) {
          const ilvl = getXmlAttr(ov, "ilvl") ?? "0";
          const lvl = findFirstChild(ov, "lvl");
          const numFmtEl = lvl ? findFirstChild(lvl, "numFmt") : null;
          const numFmt = numFmtEl ? getXmlAttr(numFmtEl, "val") : undefined;
          if (numFmt) {
            const byLvl = numOverrides.get(numId) ?? new Map<string, string>();
            byLvl.set(ilvl, numFmt);
            numOverrides.set(numId, byLvl);
          }
        }
      }
    }
  }

  return {
    isOrdered: (numId: string, ilvl: string) => {
      const overrideFmt = numOverrides.get(numId)?.get(ilvl);
      const absId = numToAbstract.get(numId);
      const absFmt = absId ? abstractFormats.get(absId)?.get(ilvl) : undefined;
      const fmt = (overrideFmt ?? absFmt ?? "bullet").toLowerCase();
      return fmt !== "bullet" && fmt !== "none";
    },
  };
}

function parseCoreTitleXml(xmlBytes: Uint8Array | undefined): string {
  if (!xmlBytes) return "";
  const root = parseOrderedXmlRoot(xmlBytes);
  if (!root) return "";
  const titleEl = findFirstDescendant(root, "title");
  return titleEl ? getXmlElementText(titleEl).trim() : "";
}

function isBooleanPropOn(el: XmlElementView | null): boolean {
  if (!el) return false;
  const val = getXmlAttr(el, "val")?.trim().toLowerCase();
  return val !== "0" && val !== "false" && val !== "off";
}

function formatRunTextToken(text: string, fmt: DocxRunFormatting): string {
  if (!text) return "";
  if (fmt.code) {
    const maxTicks = Math.max(0, ...(text.match(/`+/g) ?? []).map((s) => s.length));
    const ticks = "`".repeat(maxTicks + 1);
    const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
    return `${ticks}${pad}${text}${pad}${ticks}`;
  }

  let prefix = "";
  let core = text;
  let suffix = "";
  if (fmt.bold || fmt.italic || fmt.strike) {
    const leadMatch = /^(\s+)/.exec(core);
    if (leadMatch?.[1]) {
      prefix = leadMatch[1];
      core = core.slice(prefix.length);
    }
    const trailMatch = /(\s+)$/.exec(core);
    if (trailMatch?.[1]) {
      suffix = trailMatch[1];
      core = core.slice(0, core.length - suffix.length);
    }
  }
  if (!core) return text;
  if (fmt.strike) core = `~~${core}~~`;
  if (fmt.italic) core = `*${core}*`;
  if (fmt.bold) core = `**${core}**`;
  return `${prefix}${core}${suffix}`;
}

function mergeAndRenderInlineTokens(tokens: readonly InlineToken[]): string {
  const merged: InlineToken[] = [];
  for (const tok of tokens) {
    if (tok.kind === "raw") {
      merged.push(tok);
      continue;
    }
    const prev = merged.at(-1);
    if (
      prev &&
      prev.kind === "run" &&
      prev.fmt.bold === tok.fmt.bold &&
      prev.fmt.italic === tok.fmt.italic &&
      prev.fmt.strike === tok.fmt.strike &&
      prev.fmt.code === tok.fmt.code
    ) {
      merged[merged.length - 1] = {
        kind: "run",
        text: `${prev.text}${tok.text}`,
        fmt: prev.fmt,
      };
    } else {
      merged.push(tok);
    }
  }

  return merged
    .map((tok) => (tok.kind === "raw" ? tok.markdown : formatRunTextToken(tok.text, tok.fmt)))
    .join("");
}

/**
 * Parses an extracted OOXML `.docx` file map into clean Inkade Markdown, extracted embedded images,
 * and document title metadata using `fast-xml-parser` (MIT).
 */
export function parseDocxPackageFiles(
  inputFiles: ReadonlyMap<string, Uint8Array> | Readonly<Record<string, Uint8Array>>,
  options?: { readonly filename?: string | undefined },
): ParsedDocxDocument {
  const files = normalizeArchiveMap(inputFiles);
  const documentXmlBytes = files.get("word/document.xml");
  if (!documentXmlBytes) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid DOCX archive: missing word/document.xml");
  }

  const root = parseOrderedXmlRoot(documentXmlBytes, true)!;
  const bodyEl = findFirstChild(root, "body");
  if (!bodyEl) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid DOCX archive: missing w:body element");
  }

  const relsMap = parseDocxRelsXml(files.get("word/_rels/document.xml.rels"));
  const stylesMap = parseDocxStylesXml(files.get("word/styles.xml"));
  const numbering = parseDocxNumberingXml(files.get("word/numbering.xml"));
  const coreTitle = parseCoreTitleXml(files.get("docProps/core.xml"));

  const warnings: string[] = [];
  const extractedImagesByPath = new Map<string, DocxExtractedImage>();

  const registerImageFromRel = (rId: string | undefined, altText: string): string | null => {
    if (!rId) return null;
    const rel = relsMap.get(rId);
    if (!rel) return null;
    if (rel.targetMode?.toLowerCase() === "external") {
      // Only allowlisted image URLs (http(s) or base64 raster data URIs) survive import.
      if (!isSafeExportSrc(rel.target)) {
        warnings.push("Skipped external image with unsafe URL in DOCX archive");
        return null;
      }
      return `![${escapeMarkdownLinkText(altText)}](${escapeMarkdownLinkUrl(rel.target)})`;
    }
    const resolvedPath = resolveWordTargetPath(rel.target);
    if (!resolvedPath) return null;
    const bytes = files.get(resolvedPath.toLowerCase());
    if (!bytes) {
      warnings.push(`Embedded image "${resolvedPath}" not found in DOCX archive`);
      return null;
    }
    const lowerPath = resolvedPath.toLowerCase();
    let img = extractedImagesByPath.get(lowerPath);
    if (!img) {
      const slashIdx = resolvedPath.lastIndexOf("/");
      const filename = slashIdx >= 0 ? resolvedPath.slice(slashIdx + 1) : resolvedPath;
      img = {
        archivePath: resolvedPath,
        placeholderUrl: `docx-media://${resolvedPath}`,
        filename,
        mimeType: guessImageMimeFromArchivePath(resolvedPath, bytes),
        bytes,
      };
      extractedImagesByPath.set(lowerPath, img);
    }
    const safeAlt = (altText || img.filename).replace(/[\[\]]/g, "");
    return `![${safeAlt}](${img.placeholderUrl})`;
  };

  const collectRunTokens = (
    container: XmlElementView,
    optionsRun: { readonly preserveRawText: boolean },
    out: InlineToken[],
  ): void => {
    for (const child of getElementChildren(container)) {
      if (child.localName === "r") {
        const rPr = findFirstChild(child, "rPr");
        const rStyleEl = rPr ? findFirstChild(rPr, "rStyle") : null;
        const rStyle = rStyleEl ? getXmlAttr(rStyleEl, "val") : undefined;
        const rFonts = rPr ? findFirstChild(rPr, "rFonts") : null;
        const fontName = rFonts
          ? (getXmlAttr(rFonts, "ascii") ?? getXmlAttr(rFonts, "hAnsi") ?? getXmlAttr(rFonts, "cs") ?? "")
          : "";
        const hasCodeStyle = Boolean(rStyle && /^(?:code|verbatim)/i.test(rStyle));
        const hasMonospaceShading =
          Boolean(fontName && MONOSPACE_FONT_PATTERN.test(fontName)) &&
          Boolean(rPr && findFirstChild(rPr, "shd"));

        const fmt: DocxRunFormatting = optionsRun.preserveRawText
          ? { bold: false, italic: false, strike: false, code: false }
          : {
              bold: Boolean(rPr && isBooleanPropOn(findFirstChild(rPr, "b"))),
              italic: Boolean(rPr && isBooleanPropOn(findFirstChild(rPr, "i"))),
              strike: Boolean(
                rPr &&
                  (isBooleanPropOn(findFirstChild(rPr, "strike")) ||
                    isBooleanPropOn(findFirstChild(rPr, "dstrike"))),
              ),
              code: hasCodeStyle || hasMonospaceShading,
            };

        for (const rChild of getElementChildren(child)) {
          if (rChild.localName === "t") {
            const text = getXmlElementText(rChild);
            if (text) {
              out.push({ kind: "run", text, fmt });
            }
          } else if (rChild.localName === "tab") {
            out.push({ kind: "run", text: optionsRun.preserveRawText ? "\t" : " ", fmt });
          } else if (rChild.localName === "br" || rChild.localName === "cr") {
            out.push({
              kind: "run",
              text: "\n",
              fmt: { bold: false, italic: false, strike: false, code: false },
            });
          } else if (rChild.localName === "drawing" || rChild.localName === "pict") {
            const blip = findFirstDescendant(rChild, "blip");
            const vImage = findFirstDescendant(rChild, "imagedata");
            const docPr = findFirstDescendant(rChild, "docPr");
            const altText =
              (docPr
                ? (getXmlAttr(docPr, "descr") ?? getXmlAttr(docPr, "title") ?? getXmlAttr(docPr, "name"))
                : undefined) ?? "";
            const rId =
              (blip ? (getXmlAttr(blip, "embed") ?? getXmlAttr(blip, "link")) : undefined) ??
              (vImage ? getXmlAttr(vImage, "id") : undefined);
            const imgMd = registerImageFromRel(rId, altText);
            if (imgMd) {
              out.push({ kind: "raw", markdown: imgMd });
            }
          }
        }
        continue;
      }

      if (child.localName === "hyperlink") {
        const innerTokens: InlineToken[] = [];
        collectRunTokens(child, optionsRun, innerTokens);
        const linkText = mergeAndRenderInlineTokens(innerTokens).trim();
        const rId = getXmlAttr(child, "id");
        const anchor = getXmlAttr(child, "anchor");
        const rel = rId ? relsMap.get(rId) : undefined;
        const safeLinkText = escapeMarkdownLinkText(linkText);
        if (rel?.target && linkText && isSafeDocxHyperlinkUrl(rel.target)) {
          out.push({
            kind: "raw",
            markdown: `[${safeLinkText}](${escapeMarkdownLinkUrl(rel.target.trim())})`,
          });
        } else if (rel?.target && linkText) {
          warnings.push("Skipped hyperlink with unsafe URL in DOCX archive");
          out.push({ kind: "raw", markdown: safeLinkText });
        } else if (anchor && linkText && /^[A-Za-z0-9_.:-]+$/.test(anchor)) {
          out.push({ kind: "raw", markdown: `[${safeLinkText}](#${anchor})` });
        } else if (linkText) {
          out.push({ kind: "raw", markdown: safeLinkText });
        }
        continue;
      }

      if (child.localName === "ins" || child.localName === "smartTag" || child.localName === "fldSimple") {
        collectRunTokens(child, optionsRun, out);
      }
    }
  };

  const renderParagraphInline = (pEl: XmlElementView, preserveRawText = false): string => {
    const tokens: InlineToken[] = [];
    collectRunTokens(pEl, { preserveRawText }, tokens);
    return preserveRawText
      ? tokens.map((t) => (t.kind === "raw" ? t.markdown : t.text)).join("")
      : mergeAndRenderInlineTokens(tokens);
  };

  const mdBlocks: string[] = [];
  let codeLinesBuffer: string[] = [];
  let codeLangBuffer: string | undefined;
  let titleFromParagraph = "";
  let firstH1Text = "";

  const flushCodeBuffer = (): void => {
    if (codeLinesBuffer.length === 0) return;
    const joined = codeLinesBuffer.join("\n").replace(/\n+$/, "");
    const lang = codeLangBuffer?.trim() ?? "";
    codeLinesBuffer = [];
    codeLangBuffer = undefined;
    let maxRun = 2;
    for (const m of joined.match(/`+/g) ?? []) {
      if (m.length > maxRun) maxRun = m.length;
    }
    const fence = "`".repeat(Math.max(3, maxRun + 1));
    mdBlocks.push(`${fence}${lang}\n${joined}\n${fence}`);
  };

  for (const child of getElementChildren(bodyEl)) {
    if (child.localName === "p") {
      const pPr = findFirstChild(child, "pPr");
      const pStyleEl = pPr ? findFirstChild(pPr, "pStyle") : null;
      const pStyleId = pStyleEl ? (getXmlAttr(pStyleEl, "val")?.trim() ?? "") : "";
      const styleInfo = pStyleId ? stylesMap.get(pStyleId.toLowerCase()) : undefined;
      const fallbackCodeLang = /^InkadeCode_(.+)$/i.exec(pStyleId)?.[1]?.trim() || undefined;
      const isCodeStyleFallback =
        Boolean(fallbackCodeLang) ||
        /^(?:code|sourcecode|codeblock|code\s*block|verbatim|macrotext|preformatted|代码块)$/i.test(pStyleId);
      const isQuoteStyleFallback =
        /^(?:quote|intense\s*quote|block\s*text|blockquote|引用)$/i.test(pStyleId);

      if (styleInfo?.isCode || isCodeStyleFallback) {
        const nextLang = styleInfo?.codeLang ?? fallbackCodeLang;
        if (codeLinesBuffer.length > 0 && (codeLangBuffer ?? "") !== (nextLang ?? "")) {
          flushCodeBuffer();
        }
        if (codeLinesBuffer.length === 0) {
          codeLangBuffer = nextLang;
        }
        codeLinesBuffer.push(renderParagraphInline(child, true));
        continue;
      }
      flushCodeBuffer();

      const outlineEl = pPr ? findFirstChild(pPr, "outlineLvl") : null;
      const outlineVal = outlineEl ? getXmlAttr(outlineEl, "val")?.trim() : undefined;
      const directOutlineLevel =
        outlineVal !== undefined && /^[0-5]$/.test(outlineVal)
          ? Number.parseInt(outlineVal, 10) + 1
          : undefined;
      const headingLevel =
        styleInfo?.headingLevel ?? matchHeadingLevelFromLabel(pStyleId) ?? directOutlineLevel;

      const numPr = pPr ? findFirstChild(pPr, "numPr") : null;
      const numIdEl = numPr ? findFirstChild(numPr, "numId") : null;
      const ilvlEl = numPr ? findFirstChild(numPr, "ilvl") : null;
      const numId = numIdEl ? getXmlAttr(numIdEl, "val")?.trim() : undefined;
      const ilvl = ilvlEl ? (getXmlAttr(ilvlEl, "val")?.trim() ?? "0") : "0";

      const pBdr = pPr ? findFirstChild(pPr, "pBdr") : null;
      const hasLeftBorder = Boolean(pBdr && findFirstChild(pBdr, "left"));
      const hasBottomBorder = Boolean(pBdr && findFirstChild(pBdr, "bottom"));

      const inlineMd = renderParagraphInline(child, false).trim();

      if (!inlineMd && hasBottomBorder && !headingLevel && !numId) {
        mdBlocks.push("---");
        continue;
      }
      if (!inlineMd) {
        continue;
      }

      if (styleInfo?.isTitle || /^(?:title|标题)$/i.test(pStyleId)) {
        const plainTitle = inlineMd.replace(/[*_`~]/g, "").trim();
        if (!titleFromParagraph && plainTitle) {
          titleFromParagraph = plainTitle;
        }
        mdBlocks.push(`# ${inlineMd}`);
        continue;
      }

      if (headingLevel && headingLevel >= 1 && headingLevel <= 6) {
        if (headingLevel === 1 && !firstH1Text) {
          firstH1Text = inlineMd.replace(/[*_`~]/g, "").trim();
        }
        mdBlocks.push(`${"#".repeat(headingLevel)} ${inlineMd}`);
        continue;
      }

      if (numId && numId !== "0") {
        const depth = Math.min(8, Math.max(0, Number.parseInt(ilvl, 10) || 0));
        const indent = "  ".repeat(depth);
        const normalizedTaskLine = inlineMd.replace(/^\*{1,2}(☑|☐|✅)\*{1,2}\s+/, "$1 ");
        if (/^(?:\[x\]|☑|✅)\s+/i.test(normalizedTaskLine)) {
          const rest = normalizedTaskLine.replace(/^(?:\[x\]|☑|✅)\s+/i, "");
          mdBlocks.push(`${indent}- [x] ${rest}`);
        } else if (/^(?:\[\s*\]|☐)\s+/i.test(normalizedTaskLine)) {
          const rest = normalizedTaskLine.replace(/^(?:\[\s*\]|☐)\s+/i, "");
          mdBlocks.push(`${indent}- [ ] ${rest}`);
        } else {
          const marker = numbering.isOrdered(numId, ilvl) ? "1." : "-";
          mdBlocks.push(`${indent}${marker} ${inlineMd}`);
        }
        continue;
      }

      if (styleInfo?.isQuote || isQuoteStyleFallback || hasLeftBorder) {
        const quoteLines = inlineMd.split("\n").map((line) => `> ${line}`);
        mdBlocks.push(quoteLines.join("\n"));
        continue;
      }

      mdBlocks.push(inlineMd.replace(/\n/g, "  \n"));
      continue;
    }

    if (child.localName === "tbl") {
      flushCodeBuffer();
      const rawRows: string[][] = [];
      for (const tr of getElementChildren(child, "tr")) {
        const rowCells: string[] = [];
        for (const tc of getElementChildren(tr, "tc")) {
          const cellParts: string[] = [];
          for (const tcPara of getElementChildren(tc, "p")) {
            const pText = renderParagraphInline(tcPara, false).trim();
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
      if (rawRows.length > 0) {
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
        mdBlocks.push([headerLine, sepLine, ...bodyLines].join("\n"));
      }
    }
  }

  flushCodeBuffer();

  const joinedBlocks: string[] = [];
  for (const current of mdBlocks) {
    const prev = joinedBlocks.at(-1);
    const isListLine = (s: string): boolean => /^\s*(?:[-*+]|\d+\.)\s+/.test(s) && !s.includes("\n");
    const isQuoteLine = (s: string): boolean => s.startsWith("> ") && !s.includes("\n");
    if (prev && ((isListLine(prev) && isListLine(current)) || (isQuoteLine(prev) && isQuoteLine(current)))) {
      joinedBlocks[joinedBlocks.length - 1] = `${prev}\n${current}`;
    } else {
      joinedBlocks.push(current);
    }
  }

  const filenameStem = options?.filename
    ? options.filename
        .replace(/^.*[\\/]/, "")
        .replace(/\.docx$/i, "")
        .trim()
    : "";

  const resolvedTitle =
    titleFromParagraph || coreTitle || firstH1Text || filenameStem || "Imported Document";

  return {
    title: resolvedTitle,
    markdown: joinedBlocks.join("\n\n"),
    images: [...extractedImagesByPath.values()],
    warnings,
  };
}
