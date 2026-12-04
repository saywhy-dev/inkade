import { extname, posix } from "node:path";

/** Normalizes frontmatter `tags`/`aliases` (array or comma/space separated string) into tag names. */
export function normalizeFrontmatterTags(rawTags: unknown): string[] {
  if (Array.isArray(rawTags)) {
    return rawTags.map((item) => String(item).trim().replace(/^#+/, "")).filter(Boolean);
  }
  if (typeof rawTags === "string") {
    return rawTags
      .split(/[,\s]+/)
      .map((item) => item.trim().replace(/^#+/, ""))
      .filter(Boolean);
  }
  return [];
}

/** Directory segments of an archive path, used to recreate Obsidian/Notion folder Spaces. */
export function folderSegmentsOf(archivePath: string): string[] {
  const dir = posix.dirname(archivePath);
  return dir === "." ? [] : dir.split("/").filter((seg) => Boolean(seg) && seg !== ".");
}

const OBSIDIAN_ATTACHMENT_EXTENSIONS = [
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".svg",
  ".pdf",
  ".mp3",
  ".wav",
  ".m4a",
] as const;

const NOTION_ATTACHMENT_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".pdf"] as const;

export function isObsidianAttachment(archivePath: string): boolean {
  return OBSIDIAN_ATTACHMENT_EXTENSIONS.includes(
    extname(archivePath).toLowerCase() as (typeof OBSIDIAN_ATTACHMENT_EXTENSIONS)[number],
  );
}

export function isNotionAttachment(archivePath: string): boolean {
  return NOTION_ATTACHMENT_EXTENSIONS.includes(
    extname(archivePath).toLowerCase() as (typeof NOTION_ATTACHMENT_EXTENSIONS)[number],
  );
}
