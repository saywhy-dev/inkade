import {
  ExternalHyperlink,
  ImageRun,
  ShadingType,
  TextRun,
  type ParagraphChild,
} from "docx";
import type { PhrasingContent } from "mdast";
import { toString as mdastToString } from "mdast-util-to-string";
import { clampImageTransformationPx, getImageDimensionsPx } from "./images.ts";
import { resolveMediaAsset, type DocxBuildState, type InlineStyle } from "./export-state.ts";
import { isSafeDocxHyperlinkUrl } from "./url-safety.ts";

export function createStyledTextRun(text: string, style: InlineStyle = {}): TextRun {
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

/** Inline nodes inside a hyperlink keep the `Hyperlink` character style but not the link itself. */
export function renderLinkTextRuns(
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
        runs.push(new TextRun({ text: node.value, style: "Hyperlink", font: "Consolas" }));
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

export function renderInlineNodes(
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
      case "link":
        children.push(...renderLinkNodes(node, state, style));
        break;
      case "image":
        children.push(renderImageNode(node, state, style));
        break;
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

function renderLinkNodes(
  node: Extract<PhrasingContent, { type: "link" }>,
  state: DocxBuildState,
  style: InlineStyle,
): ParagraphChild[] {
  if (!isSafeDocxHyperlinkUrl(node.url)) {
    return renderInlineNodes(node.children, state, style);
  }
  state.hyperlinkCount += 1;
  const linkRuns = renderLinkTextRuns(node.children, style);
  return [
    new ExternalHyperlink({
      link: node.url.trim(),
      children:
        linkRuns.length > 0
          ? linkRuns
          : [new TextRun({ text: node.url.trim(), style: "Hyperlink" })],
    }),
  ];
}

function renderImageNode(
  node: Extract<PhrasingContent, { type: "image" }>,
  state: DocxBuildState,
  style: InlineStyle,
): ParagraphChild {
  const resolved = resolveMediaAsset(state, node.url);
  if (resolved) {
    const dims = getImageDimensionsPx(resolved.asset.bytes, resolved.asset.mimeType);
    const transformation = clampImageTransformationPx(dims.width, dims.height);
    const alt = (node.alt ?? resolved.asset.filename ?? "Image").trim() || "Image";
    return new ImageRun({
      type: resolved.imageType,
      data: resolved.asset.bytes,
      transformation,
      altText: {
        name: resolved.asset.filename || alt,
        title: alt,
        description: alt,
      },
    });
  }
  if (isSafeDocxHyperlinkUrl(node.url)) {
    state.hyperlinkCount += 1;
    const label = node.alt?.trim() ? `[Image: ${node.alt.trim()}]` : `[Image: ${node.url}]`;
    return new ExternalHyperlink({
      link: node.url.trim(),
      children: [new TextRun({ text: label, style: "Hyperlink", italics: true })],
    });
  }
  const label = node.alt?.trim() ? `[Image: ${node.alt.trim()}]` : "[Image]";
  return createStyledTextRun(label, { ...style, italic: true, color: "6B7280" });
}
