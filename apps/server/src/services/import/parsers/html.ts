import { basename, extname } from "node:path";
import { hashTextForEmbedding, DOCUMENT_KINDS } from "@inkade/core";
import { parseClipHtml } from "../../../lib/clip-html-parser.ts";
import type {
  ParsedImportBundle,
  ParsedImportDocCandidate,
  ZipEntryFile,
} from "../types.ts";

const HTML_EXTENSIONS = new Set([".html", ".htm"]);
const HTML_SNIFF_PREFIX_BYTES = 16 * 1024;
const UTF16_LABELS = new Set(["utf-16", "utf-16le", "utf-16be"]);

function normalizeCharsetLabel(raw: string): string | null {
  const cleaned = raw.trim().replace(/^["']+|["']+$/g, "").trim();
  if (!cleaned || cleaned.length > 64) return null;
  if (/[\u0000-\u0020\u007f]/.test(cleaned)) return null;
  return cleaned.toLowerCase();
}

function sniffBomCharset(bytes: Uint8Array): string | null {
  if (bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return "utf-8";
  }
  if (bytes.byteLength >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return "utf-16be";
  }
  if (bytes.byteLength >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return "utf-16le";
  }
  return null;
}

function stripHtmlComments(input: string): string {
  let out = "";
  let cursor = 0;
  while (cursor < input.length) {
    const start = input.indexOf("<!--", cursor);
    if (start < 0) {
      out += input.slice(cursor);
      break;
    }
    out += input.slice(cursor, start);
    const end = input.indexOf("-->", start + 4);
    if (end < 0) break;
    out += " ";
    cursor = end + 3;
  }
  return out;
}

function extractCharsetFromMetaAttrs(attrs: string): string | null {
  const directMatch =
    /(?:^|\s)charset\s*=\s*(?:"([^"]{1,64})"|'([^']{1,64})'|([^\s"'=<>`;/]{1,64}))/i.exec(attrs);
  if (directMatch) {
    return normalizeCharsetLabel(directMatch[1] ?? directMatch[2] ?? directMatch[3] ?? "");
  }

  const hasContentTypeHttpEquiv =
    /(?:^|\s)http-equiv\s*=\s*(?:"\s*content-type\s*"|'\s*content-type\s*'|content-type)(?=\s|$|\/)/i.test(
      attrs,
    );
  if (!hasContentTypeHttpEquiv) return null;

  const contentMatch =
    /(?:^|\s)content\s*=\s*(?:"([^"]{1,256})"|'([^']{1,256})'|([^\s"'=<>`/]{1,256}))/i.exec(
      attrs,
    );
  const contentVal = contentMatch?.[1] ?? contentMatch?.[2] ?? contentMatch?.[3] ?? "";
  if (!contentVal) return null;

  const charsetInContent =
    /(?:^|;|\s)charset\s*=\s*(?:"([^";\s]{1,64})"|'([^';\s]{1,64})'|([^;\s"']{1,64}))/i.exec(
      contentVal,
    );
  if (!charsetInContent) return null;
  return normalizeCharsetLabel(
    charsetInContent[1] ?? charsetInContent[2] ?? charsetInContent[3] ?? "",
  );
}

/**
 * Sniffs HTML character encoding from BOM, `<meta charset>`, `<meta http-equiv="Content-Type">`,
 * or leading `<?xml encoding="...">` on raw bytes before decoding.
 */
function sniffHtmlCharset(bytes: Uint8Array): string {
  const bomCharset = sniffBomCharset(bytes);
  if (bomCharset) return bomCharset;

  const prefixLen = Math.min(bytes.byteLength, HTML_SNIFF_PREFIX_BYTES);
  const latin1Prefix = new TextDecoder("latin1").decode(bytes.subarray(0, prefixLen));
  const withoutComments = stripHtmlComments(latin1Prefix);

  const metaRegex = /<meta\b([^>]{1,512})>/gi;
  let match: RegExpExecArray | null;
  while ((match = metaRegex.exec(withoutComments)) !== null) {
    const charset = extractCharsetFromMetaAttrs(match[1] ?? "");
    if (charset) {
      // An ASCII-compatible <meta> scan cannot validly declare UTF-16 without a BOM.
      return UTF16_LABELS.has(charset) ? "utf-8" : charset;
    }
  }

  const xmlMatch = /^<\?xml\b[^>]{0,256}\bencoding\s*=\s*(?:"([^"]{1,64})"|'([^']{1,64})')/i.exec(
    withoutComments.trimStart(),
  );
  if (xmlMatch) {
    const xmlCharset = normalizeCharsetLabel(xmlMatch[1] ?? xmlMatch[2] ?? "");
    if (xmlCharset) {
      return UTF16_LABELS.has(xmlCharset) ? "utf-8" : xmlCharset;
    }
  }

  return "utf-8";
}

/** Decodes raw HTML bytes using the sniffed charset, falling back safely to UTF-8 on `RangeError`. */
function decodeHtmlBytes(bytes: Uint8Array): string {
  const charset = sniffHtmlCharset(bytes);
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    // intentional-fallback: best-effort operation failed; use safe fallback value
    return new TextDecoder("utf-8").decode(bytes);
  }
}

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
    const html = decodeHtmlBytes(entry.bytes);
    const parsed = parseClipHtml(html, `https://import.local/${encodeURIComponent(entry.path)}`);
    const title = parsed.title.trim() || basename(entry.path, ext) || "Imported Page";
    const markdownBody = parsed.markdown.trim() || title;
    docs.push({
      sourcePath: entry.path,
      folderSegments: [],
      title,
      kind: DOCUMENT_KINDS.byKey.Clip,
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

  return { docs, attachments: [], schemas: [], warnings, attachmentManifest: null, attachmentRestore: null };
}
