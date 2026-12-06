import { isSafeExportSrc, type DocxExtractedImage } from "@inkade/core";
import { guessMimeTypeFromArchivePath } from "../archive-mime.ts";
import {
  escapeMarkdownLinkText,
  escapeMarkdownLinkUrl,
  isSafeDocxHyperlinkUrl,
} from "./url-safety.ts";
import {
  isBooleanPropOn,
  mergeAndRenderInlineTokens,
  resolveWordTargetPath,
  type DocxRelTarget,
  type DocxStyleInfo,
  type InlineToken,
} from "./import-styles.ts";
import {
  findFirstChild,
  findFirstDescendant,
  getElementChildren,
  getXmlAttr,
  getXmlElementText,
  type XmlElementView,
} from "./xml-utils.ts";
import { MONOSPACE_FONT_PATTERN } from "./constants.ts";

/** Per-conversion import state: package contents, parsed part lookups, warnings, extracted media. */
export interface DocxImportContext {
  readonly files: ReadonlyMap<string, Uint8Array>;
  readonly relsMap: ReadonlyMap<string, DocxRelTarget>;
  readonly stylesMap: ReadonlyMap<string, DocxStyleInfo>;
  readonly isOrderedList: (numId: string, ilvl: string) => boolean;
  readonly warnings: string[];
  readonly imagesByPath: Map<string, DocxExtractedImage>;
}

/**
 * Collects the inline tokens of a container: runs (text/tab/line-break/embedding), hyperlinks
 * (allowlisted targets only), and revision/field wrappers. `preserveRawText` is used for code
 * paragraphs, where formatting is literal.
 */
export function collectRunTokens(
  ctx: DocxImportContext,
  container: XmlElementView,
  optionsRun: { readonly preserveRawText: boolean },
  out: InlineToken[],
): void {
  for (const child of getElementChildren(container)) {
    if (child.localName === "r") {
      collectRunChild(ctx, child, optionsRun, out);
      continue;
    }
    if (child.localName === "hyperlink") {
      collectHyperlink(ctx, child, optionsRun, out);
      continue;
    }
    if (
      child.localName === "ins" ||
      child.localName === "smartTag" ||
      child.localName === "fldSimple"
    ) {
      collectRunTokens(ctx, child, optionsRun, out);
    }
  }
}

function collectRunChild(
  ctx: DocxImportContext,
  child: XmlElementView,
  optionsRun: { readonly preserveRawText: boolean },
  out: InlineToken[],
): void {
  const rPr = findFirstChild(child, "rPr");
  const fmt = optionsRun.preserveRawText ? NO_FORMATTING : readRunFormatting(rPr);

  for (const rChild of getElementChildren(child)) {
    if (rChild.localName === "t") {
      const text = getXmlElementText(rChild);
      if (text) {
        out.push({ kind: "run", text, fmt });
      }
    } else if (rChild.localName === "tab") {
      out.push({ kind: "run", text: optionsRun.preserveRawText ? "\t" : " ", fmt });
    } else if (rChild.localName === "br" || rChild.localName === "cr") {
      out.push({ kind: "run", text: "\n", fmt: NO_FORMATTING });
    } else if (rChild.localName === "drawing" || rChild.localName === "pict") {
      const imgMd = registerImageFromRel(ctx, rChild);
      if (imgMd) {
        out.push({ kind: "raw", markdown: imgMd });
      }
    }
  }
}

const NO_FORMATTING = { bold: false, italic: false, strike: false, code: false } as const;

function readRunFormatting(rPr: XmlElementView | null): {
  readonly bold: boolean;
  readonly italic: boolean;
  readonly strike: boolean;
  readonly code: boolean;
} {
  if (!rPr) return NO_FORMATTING;
  const rStyleEl = findFirstChild(rPr, "rStyle");
  const rStyle = rStyleEl ? getXmlAttr(rStyleEl, "val") : undefined;
  const rFonts = findFirstChild(rPr, "rFonts");
  const fontName = rFonts
    ? (getXmlAttr(rFonts, "ascii") ?? getXmlAttr(rFonts, "hAnsi") ?? getXmlAttr(rFonts, "cs") ?? "")
    : "";
  const hasCodeStyle = Boolean(rStyle && /^(?:code|verbatim)/i.test(rStyle));
  const hasMonospaceShading =
    Boolean(fontName && MONOSPACE_FONT_PATTERN.test(fontName)) &&
    Boolean(findFirstChild(rPr, "shd"));

  return {
    bold: isBooleanPropOn(findFirstChild(rPr, "b")),
    italic: isBooleanPropOn(findFirstChild(rPr, "i")),
    strike:
      isBooleanPropOn(findFirstChild(rPr, "strike")) ||
      isBooleanPropOn(findFirstChild(rPr, "dstrike")),
    code: hasCodeStyle || hasMonospaceShading,
  };
}

/** Registers (once) the image behind a `drawing`/`pict` and returns its Markdown embed. */
function registerImageFromRel(ctx: DocxImportContext, drawing: XmlElementView): string | null {
  const blip = findFirstDescendant(drawing, "blip");
  const vImage = findFirstDescendant(drawing, "imagedata");
  const docPr = findFirstDescendant(drawing, "docPr");
  const altText =
    (docPr
      ? (getXmlAttr(docPr, "descr") ?? getXmlAttr(docPr, "title") ?? getXmlAttr(docPr, "name"))
      : undefined) ?? "";
  const rId =
    (blip ? (getXmlAttr(blip, "embed") ?? getXmlAttr(blip, "link")) : undefined) ??
    (vImage ? getXmlAttr(vImage, "id") : undefined);
  return registerImageFromRelId(ctx, rId, altText);
}

function registerImageFromRelId(
  ctx: DocxImportContext,
  rId: string | undefined,
  altText: string,
): string | null {
  if (!rId) return null;
  const rel = ctx.relsMap.get(rId);
  if (!rel) return null;
  if (rel.targetMode?.toLowerCase() === "external") {
    // Only allowlisted image URLs (http(s) or base64 raster data URIs) survive import.
    if (!isSafeExportSrc(rel.target)) {
      ctx.warnings.push("Skipped external image with unsafe URL in DOCX archive");
      return null;
    }
    return `![${escapeMarkdownLinkText(altText)}](${escapeMarkdownLinkUrl(rel.target)})`;
  }
  const resolvedPath = resolveWordTargetPath(rel.target);
  if (!resolvedPath) return null;
  const bytes = ctx.files.get(resolvedPath.toLowerCase());
  if (!bytes) {
    ctx.warnings.push(`Embedded image "${resolvedPath}" not found in DOCX archive`);
    return null;
  }
  const lowerPath = resolvedPath.toLowerCase();
  let img = ctx.imagesByPath.get(lowerPath);
  if (!img) {
    const slashIdx = resolvedPath.lastIndexOf("/");
    const filename = slashIdx >= 0 ? resolvedPath.slice(slashIdx + 1) : resolvedPath;
    img = {
      archivePath: resolvedPath,
      placeholderUrl: `docx-media://${resolvedPath}`,
      filename,
      mimeType: guessMimeTypeFromArchivePath(resolvedPath, bytes),
      bytes,
    };
    ctx.imagesByPath.set(lowerPath, img);
  }
  const safeAlt = (altText || img.filename).replace(/[\[\]]/g, "");
  return `![${safeAlt}](${img.placeholderUrl})`;
}

function collectHyperlink(
  ctx: DocxImportContext,
  child: XmlElementView,
  optionsRun: { readonly preserveRawText: boolean },
  out: InlineToken[],
): void {
  const innerTokens: InlineToken[] = [];
  collectRunTokens(ctx, child, optionsRun, innerTokens);
  const linkText = mergeAndRenderInlineTokens(innerTokens).trim();
  const rId = getXmlAttr(child, "id");
  const anchor = getXmlAttr(child, "anchor");
  const rel = rId ? ctx.relsMap.get(rId) : undefined;
  const safeLinkText = escapeMarkdownLinkText(linkText);
  if (rel?.target && linkText && isSafeDocxHyperlinkUrl(rel.target)) {
    out.push({
      kind: "raw",
      markdown: `[${safeLinkText}](${escapeMarkdownLinkUrl(rel.target.trim())})`,
    });
  } else if (rel?.target && linkText) {
    ctx.warnings.push("Skipped hyperlink with unsafe URL in DOCX archive");
    out.push({ kind: "raw", markdown: safeLinkText });
  } else if (anchor && linkText && /^[A-Za-z0-9_.:-]+$/.test(anchor)) {
    out.push({ kind: "raw", markdown: `[${safeLinkText}](#${anchor})` });
  } else if (linkText) {
    out.push({ kind: "raw", markdown: safeLinkText });
  }
}

/** Renders a paragraph's inline content as Markdown text. */
export function renderParagraphInline(
  ctx: DocxImportContext,
  pEl: XmlElementView,
  preserveRawText = false,
): string {
  const tokens: InlineToken[] = [];
  collectRunTokens(ctx, pEl, { preserveRawText }, tokens);
  return preserveRawText
    ? tokens.map((t) => (t.kind === "raw" ? t.markdown : t.text)).join("")
    : mergeAndRenderInlineTokens(tokens);
}
