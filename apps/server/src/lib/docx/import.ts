import { InkadeError, type ParsedDocxDocument } from "@inkade/core";
import {
  normalizeArchiveMap,
  parseCoreTitleXml,
  parseDocxNumberingXml,
  parseDocxRelsXml,
  parseDocxStylesXml,
} from "./import-styles.ts";
import { renderDocxBody } from "./import-blocks.ts";
import type { DocxImportContext } from "./import-inline.ts";
import { findFirstChild, parseOrderedXmlRoot } from "./xml-utils.ts";

/**
 * Parses an extracted OOXML `.docx` file map into clean Inkade Markdown, the embedded images that
 * were referenced, and the document title. Imported links and image targets pass the shared
 * `isSafeExportSrc` / DOCX hyperlink allowlists, so an archive can never inject a `javascript:` or
 * `file:` target into saved Markdown.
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

  const root = parseOrderedXmlRoot(documentXmlBytes, true);
  if (!root) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid DOCX archive: malformed word/document.xml");
  }
  const bodyEl = findFirstChild(root, "body");
  if (!bodyEl) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid DOCX archive: missing w:body element");
  }

  const ctx: DocxImportContext = {
    files,
    relsMap: parseDocxRelsXml(files.get("word/_rels/document.xml.rels")),
    stylesMap: parseDocxStylesXml(files.get("word/styles.xml")),
    isOrderedList: parseDocxNumberingXml(files.get("word/numbering.xml")).isOrdered,
    warnings: [],
    imagesByPath: new Map(),
  };
  const coreTitle = parseCoreTitleXml(files.get("docProps/core.xml"));

  const rendered = renderDocxBody(ctx, bodyEl);
  const filenameStem = options?.filename
    ? options.filename
        .replace(/^.*[\\/]/, "")
        .replace(/\.docx$/i, "")
        .trim()
    : "";
  const resolvedTitle =
    rendered.titleFromParagraph ||
    coreTitle ||
    rendered.firstH1Text ||
    filenameStem ||
    "Imported Document";

  return {
    title: resolvedTitle,
    markdown: joinMarkdownBlocks(rendered.blocks),
    images: [...ctx.imagesByPath.values()],
    warnings: ctx.warnings,
  };
}

/**
 * Merges adjacent list/quote blocks into single Markdown blocks so a bulleted or quoted run does
 * not get blank lines between its items.
 */
function joinMarkdownBlocks(blocks: readonly string[]): string {
  const joined: string[] = [];
  for (const current of blocks) {
    const prev = joined.at(-1);
    const isListLine = (s: string): boolean => /^\s*(?:[-*+]|\d+\.)\s+/.test(s) && !s.includes("\n");
    const isQuoteLine = (s: string): boolean => s.startsWith("> ") && !s.includes("\n");
    if (prev && ((isListLine(prev) && isListLine(current)) || (isQuoteLine(prev) && isQuoteLine(current)))) {
      joined[joined.length - 1] = `${prev}\n${current}`;
    } else {
      joined.push(current);
    }
  }
  return joined.join("\n\n");
}
