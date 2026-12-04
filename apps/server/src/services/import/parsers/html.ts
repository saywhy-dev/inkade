import { basename, extname } from "node:path";
import { hashTextForEmbedding } from "@inkade/core";
import { parseClipHtml } from "../../../lib/clip-html-parser.ts";
import type {
  ParsedImportBundle,
  ParsedImportDocCandidate,
  ZipEntryFile,
} from "../types.ts";

const HTML_EXTENSIONS = new Set([".html", ".htm"]);

/**
 * HTML payloads: every `.html`/`.htm` entry is run through the shared clip extractor so imported
 * pages get the same clean Markdown, metadata and extractor name as the Web Clipper.
 */
export function parseHtmlBundle(
  entries: readonly ZipEntryFile[],
  defaultTags: readonly string[],
): ParsedImportBundle {
  const docs: ParsedImportDocCandidate[] = [];
  const warnings: string[] = [];

  for (const entry of entries) {
    const ext = extname(entry.path).toLowerCase();
    if (ext && !HTML_EXTENSIONS.has(ext)) continue;
    const html = new TextDecoder().decode(entry.bytes);
    const parsed = parseClipHtml(html, `https://import.local/${encodeURIComponent(entry.path)}`);
    const title = parsed.title.trim() || basename(entry.path, ext) || "Imported Page";
    const markdownBody = parsed.markdown.trim() || title;
    docs.push({
      sourcePath: entry.path,
      folderSegments: [],
      title,
      kind: "clip",
      markdownBody,
      tags: [...new Set(["html-import", ...defaultTags])],
      aliases: [],
      properties: {},
      sourceMeta: { ...parsed.meta, importedFrom: "html", extractor: parsed.extractor },
      contentFingerprint: hashTextForEmbedding(`${title}\n${markdownBody}`),
      rawWikilinksCount: 0,
      localAttachmentRefs: [],
    });
  }

  return { docs, attachments: [], schemas: [], warnings };
}
