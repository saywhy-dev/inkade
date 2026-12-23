import { basename, extname } from "node:path";
import Papa from "papaparse";
import {
  extractInlineTags,
  hashTextForEmbedding,
  parseMarkdownWithFrontmatter,
  safeDecodeUriComponent,
  stripNotionUuidSuffix,
  DOCUMENT_KINDS,
} from "@inkade/core";
import { coerceCsvCellValue, inferCsvPropertySchema } from "../csv-schema.ts";
import { guessMimeTypeFromArchivePath } from "../../../lib/archive-mime.ts";
import { expandNestedZipEntries } from "../payload.ts";
import type {
  ParsedImportAttachmentCandidate,
  ParsedImportBundle,
  ParsedImportDocCandidate,
  ParsedSchemaFieldPlan,
  ZipEntryFile,
} from "../types.ts";
import { folderSegmentsOf, isNotionAttachment, normalizeFrontmatterTags } from "./common.ts";

/**
 * Notion workspace export: pages become articles with Notion's 32-hex suffixes stripped from
 * titles and folder names, exported databases (`.csv`) become one document per row plus an inferred
 * Space property schema, and relative `[Text](Page%20<uuid>.md)` links are recorded for rebinding.
 */
export function parseNotionBundle(
  entries: readonly ZipEntryFile[],
  defaultTags: readonly string[],
): ParsedImportBundle {
  const resolvedEntries = expandNestedZipEntries(entries);
  const docs: ParsedImportDocCandidate[] = [];
  const attachments: ParsedImportAttachmentCandidate[] = [];
  const schemas: ParsedSchemaFieldPlan[] = [];
  const warnings: string[] = [];

  for (const entry of resolvedEntries) {
    const ext = extname(entry.path).toLowerCase();
    const folderSegments = stripNotionFolderSegments(entry.path);

    if (ext === ".md" || ext === ".markdown") {
      docs.push(toNotionPageDoc(entry, folderSegments, defaultTags));
    } else if (ext === ".csv") {
      const parsedCsv = parseNotionCsvDatabase(entry, folderSegments, defaultTags);
      docs.push(...parsedCsv.docs);
      if (parsedCsv.schema) schemas.push(parsedCsv.schema);
      warnings.push(...parsedCsv.warnings);
    } else if (isNotionAttachment(entry.path)) {
      attachments.push({
        sourcePath: entry.path,
        filename: basename(entry.path),
        mimeType: guessMimeTypeFromArchivePath(entry.path, entry.bytes),
        bytes: entry.bytes,
      });
    }
  }

  return { docs, attachments, schemas, warnings, attachmentManifest: null, attachmentRestore: null };
}

function stripNotionFolderSegments(archivePath: string): string[] {
  return folderSegmentsOf(archivePath).map((seg) => stripNotionUuidSuffix(seg));
}

function toNotionPageDoc(
  entry: ZipEntryFile,
  folderSegments: readonly string[],
  defaultTags: readonly string[],
): ParsedImportDocCandidate {
  const rawMarkdown = new TextDecoder().decode(entry.bytes);
  const parsedFm = parseMarkdownWithFrontmatter(rawMarkdown);
  const title = stripNotionUuidSuffix(basename(entry.path));
  const tags = [
    ...new Set([
      ...defaultTags,
      ...normalizeFrontmatterTags(parsedFm.frontmatter.tags),
      ...extractInlineTags(parsedFm.bodyMarkdown),
    ]),
  ];

  // Collect relative Notion links `[Text](Some%20Page%20<32hex>.md)`
  const notionLinkTargets: Array<{ rawHref: string; strippedTitle: string }> = [];
  const linkMatches = parsedFm.bodyMarkdown.matchAll(/\[[^\]]*\]\(([^)]+\.md)\)/gi);
  for (const m of linkMatches) {
    const href = m[1] ?? "";
    const decoded = safeDecodeUriComponent(href.split("#")[0] ?? href);
    notionLinkTargets.push({
      rawHref: href,
      strippedTitle: stripNotionUuidSuffix(basename(decoded)),
    });
  }

  return {
    sourcePath: entry.path,
    folderSegments,
    title,
    kind: DOCUMENT_KINDS.byKey.Article,
    markdownBody: parsedFm.bodyMarkdown.trim(),
    tags,
    aliases: [],
    properties: parsedFm.frontmatter,
    contentFingerprint: hashTextForEmbedding(`${title}\n${parsedFm.bodyMarkdown}`),
    rawWikilinksCount: notionLinkTargets.length,
    localAttachmentRefs: [],
    notionLinkTargets,
  };
}

/**
 * One exported Notion database: the CSV header row becomes the Space's property schema and each
 * data row becomes a document whose body lists the non-title columns as bullets.
 */
function parseNotionCsvDatabase(
  entry: ZipEntryFile,
  folderSegments: readonly string[],
  defaultTags: readonly string[],
): {
  readonly docs: readonly ParsedImportDocCandidate[];
  readonly schema: ParsedSchemaFieldPlan | null;
  readonly warnings: readonly string[];
} {
  const warnings: string[] = [];
  const csvText = new TextDecoder().decode(entry.bytes).replace(/^\uFEFF/, "");
  const parsed = Papa.parse<Record<string, string>>(csvText, {
    header: true,
    skipEmptyLines: true,
  });
  if (parsed.errors.length > 0) {
    warnings.push(`CSV "${entry.path}": ${parsed.errors[0]?.message ?? "parse warning"}`);
  }
  const headers = parsed.meta.fields ?? [];
  if (headers.length === 0) return { docs: [], schema: null, warnings };

  const dbName = stripNotionUuidSuffix(basename(entry.path));
  const dbFolderPath = [...folderSegments, dbName].join("/");
  const { fields, keyByHeader } = inferCsvPropertySchema(headers, parsed.data);
  const fieldByKey = new Map(fields.map((f) => [f.key, f]));

  const titleHeader = headers[0];
  if (!titleHeader) return { docs: [], schema: null, warnings };
  const docs = parsed.data.map((row, rowIdx) =>
    toNotionRowDoc({
      entry,
      row,
      rowIdx,
      headers,
      keyByHeader,
      fieldByKey,
      dbName,
      folderSegments,
      defaultTags,
      titleHeader,
    }),
  );

  return { docs, schema: fields.length > 0 ? { folderPath: dbFolderPath, fields } : null, warnings };
}

function toNotionRowDoc(input: {
  readonly entry: ZipEntryFile;
  readonly row: Record<string, string>;
  readonly rowIdx: number;
  readonly headers: readonly string[];
  readonly keyByHeader: ReadonlyMap<string, string>;
  readonly fieldByKey: ReadonlyMap<string, { readonly type: import("@inkade/core").PropertyFieldType }>;
  readonly dbName: string;
  readonly folderSegments: readonly string[];
  readonly defaultTags: readonly string[];
  readonly titleHeader: string;
}): ParsedImportDocCandidate {
  const rawTitle = (input.row[input.titleHeader] ?? "").trim();
  const title = rawTitle
    ? stripNotionUuidSuffix(rawTitle)
    : `${input.dbName} #${input.rowIdx + 1}`;
  const properties: Record<string, unknown> = {};
  const mdLines: string[] = [`# ${title}`, ""];

  for (const h of input.headers.slice(1)) {
    const propKey = input.keyByHeader.get(h);
    if (!propKey) continue;
    const fieldDef = input.fieldByKey.get(propKey);
    const rawVal = (input.row[h] ?? "").trim();
    if (!rawVal) continue;
    properties[propKey] = coerceCsvCellValue(rawVal, fieldDef?.type ?? "text");
    mdLines.push(`- **${h}**: ${rawVal}`);
  }

  const body = mdLines.join("\n");
  return {
    sourcePath: `${input.entry.path}#row=${input.rowIdx + 1}`,
    folderSegments: [...input.folderSegments, input.dbName],
    title,
    kind: DOCUMENT_KINDS.byKey.Article,
    markdownBody: body,
    tags: [...input.defaultTags],
    aliases: [],
    properties,
    contentFingerprint: hashTextForEmbedding(`${title}\n${body}`),
    rawWikilinksCount: 0,
    localAttachmentRefs: [],
  };
}
