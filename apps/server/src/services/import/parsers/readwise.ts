import { basename, extname } from "node:path";
import Papa from "papaparse";
import { hashTextForEmbedding, parseMarkdownWithFrontmatter, DOCUMENT_KINDS } from "@inkade/core";
import type {
  ParsedImportBundle,
  ParsedImportDocCandidate,
  ZipEntryFile,
} from "../types.ts";
import { normalizeFrontmatterTags } from "./common.ts";

interface ReadwiseGroup {
  readonly title: string;
  readonly author: string;
  readonly sourceUrl?: string | undefined;
  readonly tags: Set<string>;
  readonly highlights: Array<{ text: string; note?: string; location?: string }>;
}

/**
 * Readwise / Kindle highlights: a Readwise CSV export is grouped per book into one clip (bullets
 * of highlights, notes and locations); `My Clippings.txt` blocks or a Markdown export become clips
 * as well. Everything lands as `clip` documents in the inbox.
 */
export function parseReadwiseBundle(
  entries: readonly ZipEntryFile[],
  defaultTags: readonly string[],
): ParsedImportBundle {
  const docs: ParsedImportDocCandidate[] = [];
  const warnings: string[] = [];

  for (const entry of entries) {
    const ext = extname(entry.path).toLowerCase();
    const rawText = new TextDecoder().decode(entry.bytes).replace(/^\uFEFF/, "");
    if (ext === ".csv" || (!ext && rawText.includes(",") && rawText.includes("\n"))) {
      const parsedCsv = parseReadwiseCsv(entry, rawText, defaultTags);
      docs.push(...parsedCsv.docs);
      warnings.push(...parsedCsv.warnings);
      continue;
    }
    docs.push(...parseHighlightText(entry, ext, rawText, defaultTags));
  }

  return { docs, attachments: [], schemas: [], warnings, attachmentManifest: null, attachmentRestore: null };
}

function firstCsvField(row: Readonly<Record<string, string>>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = row[key];
    if (value !== undefined) return value;
  }
  return "";
}

function appendReadwiseRowToGroup(
  grouped: Map<string, ReadwiseGroup>,
  row: Readonly<Record<string, string>>,
  defaultTags: readonly string[],
): void {
  const title =
    firstCsvField(row, ["Book Title", "Title", "title", "Document"]).trim() || "Untitled Highlight";
  const author = firstCsvField(row, ["Author", "author"]).trim();
  const urlRaw = firstCsvField(row, ["URL", "Source URL", "url", "Amazon Book ID"]).trim();
  const sourceUrl = /^https?:\/\//i.test(urlRaw) ? urlRaw : undefined;
  const highlight = firstCsvField(row, ["Highlight", "Text", "Quote", "highlight"]).trim();
  const note = firstCsvField(row, ["Note", "note"]).trim();
  const location = firstCsvField(row, ["Location", "location"]).trim();
  const rowTags = normalizeFrontmatterTags(firstCsvField(row, ["Document Tags", "Tags", "tags"]));

  const groupKey = sourceUrl ? `url:${sourceUrl}` : `title:${title.toLowerCase()}`;
  let group = grouped.get(groupKey);
  if (!group) {
    group = {
      title,
      author,
      sourceUrl,
      tags: new Set(["readwise", ...defaultTags]),
      highlights: [],
    };
    grouped.set(groupKey, group);
  }
  for (const tg of rowTags) group.tags.add(tg);
  if (highlight || note) {
    group.highlights.push({
      text: highlight || note,
      ...(note && highlight ? { note } : {}),
      ...(location ? { location } : {}),
    });
  }
}

function parseReadwiseCsv(
  entry: ZipEntryFile,
  rawText: string,
  defaultTags: readonly string[],
): { readonly docs: readonly ParsedImportDocCandidate[]; readonly warnings: readonly string[] } {
  const warnings: string[] = [];
  const parsed = Papa.parse<Record<string, string>>(rawText, {
    header: true,
    skipEmptyLines: true,
  });
  if (parsed.errors.length > 0) {
    warnings.push(`Readwise CSV "${entry.path}": ${parsed.errors[0]?.message ?? "warning"}`);
  }

  const grouped = new Map<string, ReadwiseGroup>();
  for (const row of parsed.data) {
    appendReadwiseRowToGroup(grouped, row, defaultTags);
  }

  const docs: ParsedImportDocCandidate[] = [];
  let idx = 0;
  for (const group of grouped.values()) {
    idx += 1;
    docs.push(toReadwiseGroupDoc(entry.path, idx, group));
  }
  return { docs, warnings };
}

function toReadwiseGroupDoc(
  sourcePath: string,
  idx: number,
  group: ReadwiseGroup,
): ParsedImportDocCandidate {
  const lines: string[] = [];
  if (group.author) lines.push(`*By ${group.author}*`, "");
  for (const hl of group.highlights) {
    lines.push(`> ${hl.text.replace(/\n+/g, "\n> ")}`);
    if (hl.note) lines.push("", `- Note: ${hl.note}`);
    if (hl.location) lines.push("", `- Location: ${hl.location}`);
    lines.push("");
  }
  const markdownBody = lines.join("\n").trim() || group.title;
  return {
    sourcePath: `${sourcePath}#group=${idx}`,
    folderSegments: [],
    title: group.title,
    kind: DOCUMENT_KINDS.byKey.Clip,
    markdownBody,
    tags: [...group.tags],
    aliases: [],
    properties: group.author ? { author: group.author } : {},
    sourceUrl: group.sourceUrl,
    sourceMeta: { importedFrom: "readwise", highlightCount: group.highlights.length },
    contentFingerprint: hashTextForEmbedding(`${group.title}\n${markdownBody}`),
    rawWikilinksCount: 0,
    localAttachmentRefs: [],
  };
}

/** `My Clippings.txt` blocks (`title / meta / quote`, blocks separated by `==========`). */
function parseHighlightText(
  entry: ZipEntryFile,
  ext: string,
  rawText: string,
  defaultTags: readonly string[],
): ParsedImportDocCandidate[] {
  const blocks = rawText
    .split(/\n==========\r?\n/)
    .map((b) => b.trim())
    .filter(Boolean);
  if (blocks.length > 1) {
    const byTitle = new Map<string, string[]>();
    for (const block of blocks) {
      const lines = block.split(/\r?\n/);
      const title = (lines[0] ?? "Kindle Clipping").trim();
      const quote = lines.slice(2).join("\n").trim();
      if (!quote) continue;
      const list = byTitle.get(title) ?? [];
      list.push(`> ${quote.replace(/\n+/g, "\n> ")}`);
      byTitle.set(title, list);
    }
    const docs: ParsedImportDocCandidate[] = [];
    let i = 0;
    for (const [title, quotes] of byTitle.entries()) {
      i += 1;
      const markdownBody = quotes.join("\n\n");
      docs.push({
        sourcePath: `${entry.path}#kindle=${i}`,
        folderSegments: [],
        title,
        kind: DOCUMENT_KINDS.byKey.Clip,
        markdownBody,
        tags: ["kindle", ...defaultTags],
        aliases: [],
        properties: {},
        sourceMeta: { importedFrom: "kindle", highlightCount: quotes.length },
        contentFingerprint: hashTextForEmbedding(`${title}\n${markdownBody}`),
        rawWikilinksCount: 0,
        localAttachmentRefs: [],
      });
    }
    return docs;
  }

  const parsedFm = parseMarkdownWithFrontmatter(rawText);
  const title =
    typeof parsedFm.frontmatter.title === "string" && parsedFm.frontmatter.title.trim()
      ? parsedFm.frontmatter.title.trim()
      : basename(entry.path, ext) || "Readwise Import";
  const sourceUrl =
    typeof parsedFm.frontmatter.url === "string" && /^https?:\/\//i.test(parsedFm.frontmatter.url)
      ? parsedFm.frontmatter.url
      : undefined;
  return [{
    sourcePath: entry.path,
    folderSegments: [],
    title,
    kind: DOCUMENT_KINDS.byKey.Clip,
    markdownBody: parsedFm.bodyMarkdown.trim(),
    tags: [
      ...new Set([
        "readwise",
        ...defaultTags,
        ...normalizeFrontmatterTags(parsedFm.frontmatter.tags),
      ]),
    ],
    aliases: [],
    properties: parsedFm.frontmatter,
    sourceUrl,
    contentFingerprint: hashTextForEmbedding(`${title}\n${parsedFm.bodyMarkdown}`),
    rawWikilinksCount: 0,
    localAttachmentRefs: [],
  }];
}
