import GithubSlugger from "github-slugger";
import type { Nodes, Root } from "mdast";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

function createMarkdownParser() {
  return unified().use(remarkParse).use(remarkFrontmatter, ["yaml"]).use(remarkGfm);
}

function createMarkdownParserWithoutFrontmatter() {
  return unified().use(remarkParse).use(remarkGfm);
}

let cachedMarkdownParser: ReturnType<typeof createMarkdownParser> | null = null;
let cachedMarkdownParserWithoutFrontmatter: ReturnType<typeof createMarkdownParserWithoutFrontmatter> | null = null;

export function parseAst(markdown: string): Root {
  cachedMarkdownParser ??= createMarkdownParser();
  return cachedMarkdownParser.parse(markdown);
}

export function parseAstWithoutFrontmatter(markdown: string): Root {
  cachedMarkdownParserWithoutFrontmatter ??= createMarkdownParserWithoutFrontmatter();
  return cachedMarkdownParserWithoutFrontmatter.parse(markdown);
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

import { slugifyTitle } from "./slug.ts";
export { slugifyTitle };

/**
 * Canonicalizes an explicit document slug using the shared GithubSlugger pipeline.
 * Returns `null` when the input collapses to an empty slug (e.g. "   ", "///") or exceeds 160 chars.
 * Idempotent: for any non-null output `s`, `normalizeDocumentSlug(s) === s`.
 */
export function normalizeDocumentSlug(raw: string): string | null {
  const slug = new GithubSlugger().slug(raw.trim());
  return slug.length > 0 && slug.length <= 160 ? slug : null;
}
