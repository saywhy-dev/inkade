import { basename, extname } from "node:path";
import {
  extractInlineTags,
  hashTextForEmbedding,
  parseMarkdownWithFrontmatter,
} from "@inkade/core";
import { guessMimeType } from "../payload.ts";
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
        mimeType: guessMimeType(entry.path),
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
    if (k === "title" || k === "tags" || k === "aliases" || k === "id") continue;
    cleanProps[k] = v;
  }

  const wikiLinks = parsedFm.bodyMarkdown.includes("[[")
    ? Array.from(parsedFm.bodyMarkdown.matchAll(/(!)?\[\[([^[\]]+?)\]\]/g))
    : [];
  const localAttachmentRefs = wikiLinks
    .filter((m) => Boolean(m[1]))
    .map((m) => (m[2] ?? "").split("|")[0]?.trim() ?? "")
    .filter(Boolean);

  return {
    sourcePath: entry.path,
    folderSegments: folderSegmentsOf(entry.path),
    title: fmTitle,
    kind: "article",
    markdownBody: parsedFm.bodyMarkdown.trim(),
    tags,
    aliases,
    properties: cleanProps,
    contentFingerprint: hashTextForEmbedding(`${fmTitle}\n${parsedFm.bodyMarkdown}`),
    rawWikilinksCount: wikiLinks.filter((m) => !m[1]).length,
    localAttachmentRefs,
  };
}
