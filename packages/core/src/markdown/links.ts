import type { Nodes } from "mdast";
import { resolveDocumentDisplayTitle } from "../document-text.ts";
import type { ExtractedWikilink } from "../types/index.ts";
import { parseAst, walkNonCodeTextNodes } from "./ast.ts";
import { isCssHexColorLiteral } from "./syntax-wikilink.ts";

const WIKILINK_REGEX = /\[\[([^[\]]+?)\]\]/g;
const INLINE_TAG_REGEX = /(?:^|[\s(])#([a-zA-Z0-9_\u4e00-\u9fa5][a-zA-Z0-9_/\-\u4e00-\u9fa5]*)/g;

export function collectWikilinksFromText(value: string, results: ExtractedWikilink[]): void {
  if (!value.includes("[[")) return;
  WIKILINK_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = WIKILINK_REGEX.exec(value)) !== null) {
    const inner = (match[1] ?? "").trim();
    if (!inner) continue;

    const pipeIndex = inner.indexOf("|");
    const targetPart = (pipeIndex >= 0 ? inner.slice(0, pipeIndex) : inner).trim();
    const aliasRaw = pipeIndex >= 0 ? inner.slice(pipeIndex + 1).trim() : "";
    const alias = aliasRaw.length > 0 ? aliasRaw : null;

    const hashIndex = targetPart.indexOf("#");
    const targetSlugOrTitle = (
      hashIndex >= 0 ? targetPart.slice(0, hashIndex) : targetPart
    ).trim();
    const anchorRaw = hashIndex >= 0 ? targetPart.slice(hashIndex + 1).trim() : "";
    const anchorText = anchorRaw.length > 0 ? anchorRaw : null;

    if (!targetSlugOrTitle) continue;

    const snippetStart = Math.max(0, match.index - 40);
    const snippetEnd = Math.min(value.length, match.index + match[0].length + 40);
    const contextSnippet = value.slice(snippetStart, snippetEnd).replace(/\s+/g, " ").trim();

    results.push({
      raw: match[0],
      targetSlugOrTitle,
      anchorText,
      alias,
      contextSnippet,
    });
  }
}

export function collectInlineTagsFromText(value: string, seen: Set<string>): void {
  if (!value.includes("#")) return;
  INLINE_TAG_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_TAG_REGEX.exec(value)) !== null) {
    const tag = match[1];
    if (tag && !isCssHexColorLiteral(tag)) {
      seen.add(tag);
    }
  }
}

/**
 * Extracts `[[target]]`, `[[target#anchor]]`, `[[target|alias]]`, and `[[target#anchor|alias]]`
 * from Markdown text nodes (ignoring fenced and inline code).
 */
export function extractWikilinks(markdown: string): ExtractedWikilink[] {
  if (!markdown.includes("[[")) return [];
  const tree = parseAst(markdown);
  const results: ExtractedWikilink[] = [];

  walkNonCodeTextNodes(tree, (value) => {
    collectWikilinksFromText(value, results);
  });

  return results;
}

const INLINE_TAG_COMPLEX_SYNTAX_RE =
  /[\r\n\t`\\<>*~&]|(?:^|[^a-zA-Z0-9\u4e00-\u9fa5])_|\]\(|\]\[|\]:|:\/\/|www\.|[ ]{4}/;

function canUseFastInlineTagScan(markdown: string): boolean {
  return !INLINE_TAG_COMPLEX_SYNTAX_RE.test(markdown);
}

function computeInlineTagsFast(markdown: string): string[] {
  const seen = new Set<string>();
  collectInlineTagsFromText(markdown, seen);
  return [...seen];
}

/**
 * Extracts inline `#tags` from Markdown prose while ignoring headings, code blocks, and URL fragments.
 *
 * Plain single-line inputs (task bullets, card titles, list rows without code/links/HTML/emphasis)
 * scan directly via {@link collectInlineTagsFromText} so both cold and warm passes stay sub-millisecond
 * across thousands of tasks; complex Markdown falls back to full `remark-parse` AST traversal.
 */
export function extractInlineTags(markdown: string): string[] {
  if (!markdown.includes("#")) return [];
  const memoizable = markdown.length <= INLINE_TAG_CACHE_MAX_INPUT_CHARS;
  if (memoizable) {
    const cached = inlineTagCache.get(markdown);
    if (cached) return [...cached];
  }

  const tags = canUseFastInlineTagScan(markdown)
    ? computeInlineTagsFast(markdown)
    : computeInlineTags(markdown);

  if (memoizable) {
    if (inlineTagCache.size >= INLINE_TAG_CACHE_MAX_ENTRIES) {
      const oldestKey = inlineTagCache.keys().next().value;
      if (oldestKey !== undefined) inlineTagCache.delete(oldestKey);
    }
    inlineTagCache.set(markdown, tags);
  }
  return [...tags];
}

const INLINE_TAG_CACHE_MAX_ENTRIES = 2_048;
/**
 * Only inline-sized inputs are memoized (task bullets, card titles, list rows). Whole documents are
 * parsed on demand so bulk import/index paths never pin hundreds of KB per cache entry.
 */
const INLINE_TAG_CACHE_MAX_INPUT_CHARS = 4_096;

/** Insertion-ordered memo (FIFO eviction); the parse result depends only on the input string. */
const inlineTagCache = new Map<string, readonly string[]>();

function computeInlineTags(markdown: string): string[] {
  const tree = parseAst(markdown);
  const seen = new Set<string>();

  function walkForTags(node: Nodes): void {
    if (
      node.type === "code" ||
      node.type === "inlineCode" ||
      node.type === "html" ||
      node.type === "link" ||
      node.type === "definition"
    ) {
      return;
    }
    if (node.type === "text") {
      collectInlineTagsFromText(node.value, seen);
      return;
    }
    if ("children" in node && Array.isArray(node.children)) {
      for (const child of node.children) {
        walkForTags(child);
      }
    }
  }

  walkForTags(tree);
  return [...seen];
}

/**
 * Rewrites `[[target]]`, `[[target#anchor]]`, `[[target|alias]]`, and `[[target#anchor|alias]]`
 * occurrences matching `oldTitle` or `oldSlug` (case-insensitive) to `newTitle` inside
 * non-code Markdown text nodes.
 */
export function rewriteWikilinksTitle(
  markdown: string,
  oldTitle: string,
  oldSlug: string,
  newTitle: string,
): { readonly markdown: string; readonly changed: boolean } {
  if (!markdown.includes("[[")) {
    return { markdown, changed: false };
  }

  const normalizedTargets = new Set(
    [oldTitle.trim().toLowerCase(), oldSlug.trim().toLowerCase()].filter((t) => t.length > 0),
  );
  if (normalizedTargets.size === 0) {
    return { markdown, changed: false };
  }

  const tree = parseAst(markdown);
  const edits: Array<{ start: number; end: number; replacement: string }> = [];

  function walkPositions(node: Nodes): void {
    if (node.type === "code" || node.type === "inlineCode" || node.type === "html") {
      return;
    }
    if (
      node.type === "text" &&
      node.position?.start.offset !== undefined &&
      node.position?.end.offset !== undefined
    ) {
      const startOffset = node.position.start.offset;
      const endOffset = node.position.end.offset;
      const slice = markdown.slice(startOffset, endOffset);
      WIKILINK_REGEX.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = WIKILINK_REGEX.exec(slice)) !== null) {
        const inner = match[1] ?? "";
        const pipeIndex = inner.indexOf("|");
        const targetPart = pipeIndex >= 0 ? inner.slice(0, pipeIndex) : inner;
        const aliasSuffix = pipeIndex >= 0 ? inner.slice(pipeIndex) : "";
        const hashIndex = targetPart.indexOf("#");
        const targetName = (hashIndex >= 0 ? targetPart.slice(0, hashIndex) : targetPart).trim();
        const anchorSuffix = hashIndex >= 0 ? targetPart.slice(hashIndex) : "";

        if (normalizedTargets.has(targetName.toLowerCase())) {
          const replacement = `[[${newTitle}${anchorSuffix}${aliasSuffix}]]`;
          if (replacement !== match[0]) {
            edits.push({
              start: startOffset + match.index,
              end: startOffset + match.index + match[0].length,
              replacement,
            });
          }
        }
      }
      return;
    }
    if ("children" in node && Array.isArray(node.children)) {
      for (const child of node.children) {
        walkPositions(child);
      }
    }
  }

  walkPositions(tree);
  if (edits.length === 0) {
    return { markdown, changed: false };
  }

  edits.sort((a, b) => b.start - a.start);
  let output = markdown;
  for (const edit of edits) {
    output = `${output.slice(0, edit.start)}${edit.replacement}${output.slice(edit.end)}`;
  }
  return { markdown: output, changed: output !== markdown };
}

export interface DocumentWikilinkTargetInput {
  readonly title?: string | null | undefined;
  readonly slug: string;
  readonly excerpt?: string | null | undefined;
  readonly contentText?: string | null | undefined;
}

/**
 * Builds a canonical `[[...]]` wikilink reference for any document,
 * emitting `[[Title]]` when titled and `[[slug|Display Title]]` when untitled
 * so empty-title drafts stay uniquely addressable across the knowledge graph.
 */
export function formatDocumentWikilinkTarget(
  doc: DocumentWikilinkTargetInput,
  fallbackUntitled = "Untitled",
): string {
  const safeTitle = (doc.title?.trim() ?? "").replace(/\]\]/g, "] ]");
  if (safeTitle.length > 0 && !safeTitle.includes("|")) {
    return `[[${safeTitle}]]`;
  }
  const safeSlug = doc.slug.trim().replace(/[|\]]+/g, "-");
  const display =
    resolveDocumentDisplayTitle(doc, fallbackUntitled).replace(/[|\]]+/g, " ").trim() ||
    fallbackUntitled;
  const target = safeSlug.length > 0 ? safeSlug : display;
  if (safeTitle.length > 0) {
    return `[[${target}|${safeTitle}]]`;
  }
  return `[[${target}|${display}]]`;
}
