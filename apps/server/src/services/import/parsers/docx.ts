import { basename } from "node:path";
import {
  extractInlineTags,
  hashTextForEmbedding,
  InkadeError,
  stripLeadingDuplicateTitle,
  DOCUMENT_KINDS,
} from "@inkade/core";
import { parseDocxPackageFiles } from "../../../lib/docx/import.ts";
import { decodeDocxArchive } from "../../../lib/docx/index.ts";
import { folderSegmentsOf } from "./common.ts";
import type {
  ParsedImportAttachmentCandidate,
  ParsedImportBundle,
  ParsedImportDocCandidate,
  ZipEntryFile,
} from "../types.ts";

const WORD_DOCUMENT_XML_PATH = "word/document.xml";

/**
 * DOCX payloads: either one unpacked OOXML archive (the entry list is the archive) or a ZIP of
 * `.docx` files. Embedded media become attachments keyed `docx_<n>/<archivePath>`, and each
 * document records the placeholder→attachment rewrites so the commit stage can re-link images.
 */
export function parseDocxBundle(
  entries: readonly ZipEntryFile[],
  defaultTags: readonly string[],
  rawFilename: string,
): ParsedImportBundle {
  const docs: ParsedImportDocCandidate[] = [];
  const attachments: ParsedImportAttachmentCandidate[] = [];
  const warnings: string[] = [];

  const hasWordDocumentXml = entries.some(
    (e) => e.path.toLowerCase() === WORD_DOCUMENT_XML_PATH,
  );

  if (hasWordDocumentXml) {
    const filesMap = new Map<string, Uint8Array>();
    for (const entry of entries) {
      filesMap.set(entry.path, entry.bytes);
    }
    const displayPath = rawFilename.trim() || "document.docx";
    appendParsedDocx({
      filesMap,
      sourcePath: displayPath,
      folderSegments: [],
      docIndex: 0,
      defaultTags,
      docs,
      attachments,
      warnings,
    });
    return { docs, attachments, schemas: [], warnings, attachmentManifest: null, attachmentRestore: null };
  }

  const docxEntries = entries.filter(
    (entry) => entry.path.toLowerCase().endsWith(".docx") && !basename(entry.path).startsWith("~$"),
  );
  if (docxEntries.length === 0) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "No valid .docx archive (word/document.xml) found in import payload",
    );
  }
  docxEntries.forEach((entry, idx) => {
    appendParsedDocx({
      filesMap: decodeDocxArchive(entry.bytes),
      sourcePath: entry.path,
      folderSegments: folderSegmentsOf(entry.path),
      docIndex: idx,
      defaultTags,
      docs,
      attachments,
      warnings,
    });
  });

  return { docs, attachments, schemas: [], warnings, attachmentManifest: null, attachmentRestore: null };
}

function appendParsedDocx(input: {
  readonly filesMap: ReadonlyMap<string, Uint8Array>;
  readonly sourcePath: string;
  readonly folderSegments: readonly string[];
  readonly docIndex: number;
  readonly defaultTags: readonly string[];
  readonly docs: ParsedImportDocCandidate[];
  readonly attachments: ParsedImportAttachmentCandidate[];
  readonly warnings: string[];
}): void {
  const parsed = parseDocxPackageFiles(input.filesMap, { filename: input.sourcePath });
  input.warnings.push(...parsed.warnings);

  const docKey = `docx_${input.docIndex}`;
  const docxMediaRewrites: Array<{ readonly placeholderUrl: string; readonly attachmentKey: string }> =
    [];
  for (const img of parsed.images) {
    const attachmentKey = `${docKey}/${img.archivePath}`;
    input.attachments.push({
      sourcePath: attachmentKey,
      filename: img.filename,
      mimeType: img.mimeType,
      bytes: img.bytes,
    });
    docxMediaRewrites.push({ placeholderUrl: img.placeholderUrl, attachmentKey });
  }

  const trimmedParsedMarkdown = parsed.markdown.trim();
  const bodyWithoutTitle = stripLeadingDuplicateTitle(trimmedParsedMarkdown, parsed.title);
  const markdownBody =
    bodyWithoutTitle ||
    (trimmedParsedMarkdown === `# ${parsed.title}` ? "" : trimmedParsedMarkdown) ||
    `# ${parsed.title}`;
  const tags = [...new Set([...input.defaultTags, ...extractInlineTags(markdownBody)])];
  input.docs.push({
    sourcePath: input.sourcePath,
    folderSegments: input.folderSegments,
    title: parsed.title,
    kind: DOCUMENT_KINDS.byKey.Article,
    markdownBody,
    tags,
    aliases: [],
    properties: {},
    sourceMeta: { importedFrom: "docx", sourceFilename: basename(input.sourcePath) },
    contentFingerprint: hashTextForEmbedding(`${parsed.title}\n${markdownBody}`),
    rawWikilinksCount: 0,
    localAttachmentRefs: parsed.images.map((img) => img.archivePath),
    docxMediaRewrites,
  });
}
