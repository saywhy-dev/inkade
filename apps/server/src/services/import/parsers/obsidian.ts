import { basename, extname } from "node:path";
import {
  extractInlineTags,
  hashTextForEmbedding,
  importMarkdownWithFrontmatter,
  parseMarkdownWithFrontmatter,
  SYSTEM_FRONTMATTER_KEYS,
} from "@inkade/core";
import { guessMimeTypeFromArchivePath } from "../../../lib/archive-mime.ts";
import { parseObsidianWikiLinks } from "../../../lib/wikilink-ast.ts";
import type {
  ParsedImportAttachmentCandidate,
  ParsedImportBundle,
  ParsedImportDocCandidate,
  ZipEntryFile,
} from "../types.ts";
import { folderSegmentsOf, isObsidianAttachment, normalizeFrontmatterTags } from "./common.ts";

/**
 * Obsidian vault export: every `.md` becomes an article (frontmatter title/tags/aliases preserved,
 * inline `#tags` collected, `![[embed]]` refs recorded), media files become attachments, and the
 * folder path becomes the target Space path.
 */
export function parseObsidianBundle(
  entries: readonly ZipEntryFile[],
  defaultTags: readonly string[],
): ParsedImportBundle {
  const docs: ParsedImportDocCandidate[] = [];
  const attachments: ParsedImportAttachmentCandidate[] = [];
  const warnings: string[] = [];

  for (const entry of entries) {
    const ext = extname(entry.path).toLowerCase();
    if (ext === ".md" || ext === ".markdown") {
      docs.push(toObsidianDoc(entry, ext, defaultTags));
    } else if (isObsidianAttachment(entry.path)) {
      attachments.push({
        sourcePath: entry.path,
        filename: basename(entry.path),
        mimeType: guessMimeTypeFromArchivePath(entry.path, entry.bytes),
        bytes: entry.bytes,
      });
    }
  }

  return { docs, attachments, schemas: [], warnings };
}

function toObsidianDoc(
  entry: ZipEntryFile,
  ext: string,
  defaultTags: readonly string[],
): ParsedImportDocCandidate {
  const rawMarkdown = new TextDecoder().decode(entry.bytes);
  const parsedFm = parseMarkdownWithFrontmatter(rawMarkdown);
  const imported = importMarkdownWithFrontmatter(rawMarkdown);
  const fileStem = basename(entry.path, ext).trim() || "Untitled";
  const fmTitle =
    typeof parsedFm.frontmatter.title === "string" && parsedFm.frontmatter.title.trim()
      ? parsedFm.frontmatter.title.trim()
      : fileStem;
  const tags = [
    ...new Set([
      ...defaultTags,
      ...normalizeFrontmatterTags(parsedFm.frontmatter.tags),
      ...extractInlineTags(parsedFm.bodyMarkdown),
    ]),
  ];
  const aliases = normalizeFrontmatterTags(parsedFm.frontmatter.aliases);

  const cleanProps: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(parsedFm.frontmatter)) {
    if (k === "aliases" || SYSTEM_FRONTMATTER_KEYS.includes(k as (typeof SYSTEM_FRONTMATTER_KEYS)[number])) continue;
    cleanProps[k] = v;
  }

  const wikiLinks = parseObsidianWikiLinks(parsedFm.bodyMarkdown);
  const localAttachmentRefs = wikiLinks
    .filter((link) => link.isEmbed)
    .map((link) => link.target.trim())
    .filter(Boolean);
  const relativeAttachmentRefs = [
    ...new Set(
      // Capture the destination before an optional Markdown title (e.g. `](x.png "Diagram")`).
      [...parsedFm.bodyMarkdown.matchAll(/(?:!?\[[^\]]*\]\()([^\s)]+)(?=\s|\))/g)]
        .map((match) => match[1] ?? "")
        .filter((target) => isObsidianAttachment(target) && !/^[a-z][a-z0-9+.-]*:/i.test(target)),
    ),
  ];

  return {
    sourcePath: entry.path,
    folderSegments: folderSegmentsOf(entry.path),
    title: fmTitle,
    kind: imported.kind ?? "article",
    ...(imported.sourceUrl ? { sourceUrl: imported.sourceUrl } : {}),
    createdAt: imported.createdAt,
    markdownBody: imported.bodyMarkdown.trim(),
    tags,
    aliases,
    properties: cleanProps,
    contentFingerprint: hashTextForEmbedding(`${fmTitle}\n${parsedFm.bodyMarkdown}`),
    rawWikilinksCount: wikiLinks.length,
    localAttachmentRefs,
    relativeAttachmentRefs,
  };
}
