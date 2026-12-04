import GithubSlugger from "github-slugger";
import type { Nodes, Root } from "mdast";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

const markdownParser = unified().use(remarkParse).use(remarkFrontmatter, ["yaml"]).use(remarkGfm);

export function parseAst(markdown: string): Root {
  return markdownParser.parse(markdown);
}

export function walkNonCodeTextNodes(node: Nodes, visitText: (value: string) => void): void {
  if (node.type === "code" || node.type === "inlineCode" || node.type === "html") {
    return;
  }
  if (node.type === "text") {
    visitText(node.value);
    return;
  }
  if ("children" in node && Array.isArray(node.children)) {
    for (const child of node.children) {
      walkNonCodeTextNodes(child, visitText);
    }
  }
}

export function chooseFenceMarker(content: string): string {
  let maxRun = 2;
  const matches = content.match(/`+/g);
  if (matches) {
    for (const run of matches) {
      if (run.length > maxRun) maxRun = run.length;
    }
  }
  return "`".repeat(Math.max(3, maxRun + 1));
}

export function parseKeyValueLinesFallback(rawBody: string): Record<string, string> {
  const record: Record<string, string> = {};
  for (const rawLine of rawBody.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(trimmed);
    if (!match?.[1]) continue;
    let value = (match[2] ?? "").trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    record[match[1]] = value;
  }
  return record;
}

export function readFenceField(record: Record<string, unknown>, key: string): string {
  const val = record[key];
  if (typeof val === "string") return val.trim();
  if (typeof val === "number" || typeof val === "boolean") return String(val).trim();
  return "";
}

/**
 * Generates a URL-safe slug for spaces and documents (supporting Unicode fallback).
 */
export function slugifyTitle(input: string): string {
  const slugger = new GithubSlugger();
  const slug = slugger.slug(input.trim());
  return slug.length > 0 ? slug : "untitled";
}

/**
 * Strips a leading `# Title` heading from Markdown when it matches the document's
 * canonical title, preventing duplicated H1s when the page renders an inline title.
 */
export function stripLeadingDuplicateTitle(markdown: string, title: string): string {
  const safeMarkdown = typeof markdown === "string" ? markdown : "";
  const safeTitle = typeof title === "string" ? title : "";
  if (!safeTitle.trim()) return safeMarkdown;
  const lines = safeMarkdown.split("\n");
  let idx = 0;
  while (idx < lines.length && lines[idx]?.trim() === "") {
    idx += 1;
  }
  const first = lines[idx]?.trim() ?? "";
  const match = /^#\s+(.+?)\s*#*\s*$/.exec(first);
  if (match && match[1]?.trim().toLowerCase() === safeTitle.trim().toLowerCase()) {
    const rest = lines.slice(idx + 1);
    while (rest.length > 0 && rest[0]?.trim() === "") {
      rest.shift();
    }
    return rest.join("\n");
  }
  return safeMarkdown;
}
